// FORZAR PROXY CORPORATIVO GLOBAL PARA TODO EL ENTORNO DE NODE.JS

const http = require('http');
const https = require('https');
const { exec } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const pdfParse = require('pdf-parse');
const { APP_ROOT, PUBLIC_DIR, AUTOMATIONS_DIR, DATA_DIR } = require('./appPaths');
const { generateSignoAutomationsFromGherkin } = require('./signoGenerator');
const { handleJiraExplorerRoutes, fetchQaLibraryTestCase } = require('./jiraExplorerBackend');
const { handleTestPlanHubRoutes } = require('./testPlanHubBackend');
const { getDocument, setDocument } = require('./database');
const { parseApprovedGherkin } = require('./gherkinAutomation');
const { MAX_AUTOMATION_RUNTIME_MS, recoverStaleAutomationRuns } = require('./automationState');

const PORT = 3000;
const EVIDENCE_SUBDIRS = ['screenshots', 'screenshots_tc'];

fs.mkdirSync(PUBLIC_DIR, { recursive: true });
fs.mkdirSync(AUTOMATIONS_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const importJobs = new Map();

// Actualiza el progreso en memoria de una tarea de importación.
function updateImportJob(jobId, patch) {
  const current = importJobs.get(jobId) || {
    percent: 5,
    step: 'Iniciando importación...',
    done: false,
    error: null
  };
  const next = { ...current, ...patch, updatedAt: Date.now() };
  importJobs.set(jobId, next);
  return next;
}

// Localiza las carpetas de evidencias existentes de un proyecto.
function getEvidenceDirs(projectName) {
  return EVIDENCE_SUBDIRS
    .map(sub => ({ sub, fullPath: path.join(/*turbopackIgnore: true*/ AUTOMATIONS_DIR, projectName, sub) }))
    .filter(d => fs.existsSync(/*turbopackIgnore: true*/ d.fullPath));
}

// Resuelve un archivo de features y rechaza rutas fuera del proyecto permitido.
function resolveProjectFileSafe(projName, requestedRelPath) {
  const safeProj = path.basename(projName || '');
  const projectRoot = path.resolve(AUTOMATIONS_DIR, safeProj);
  if (!projectRoot.startsWith(path.resolve(AUTOMATIONS_DIR) + path.sep) && projectRoot !== path.resolve(AUTOMATIONS_DIR)) {
    return null;
  }
  if (!requestedRelPath || typeof requestedRelPath !== 'string') return null;

  const cleanRel = requestedRelPath.replace(/^[/\\]+/, '');
  const candidate = path.resolve(projectRoot, cleanRel);
  const featuresRoot = path.resolve(projectRoot, 'features');

  // Permitir únicamente ficheros dentro de features/
  if (!candidate.startsWith(featuresRoot + path.sep)) {
    return null;
  }
  return candidate;
}

// Enumera recursivamente los archivos editables dentro de features/.
function listProjectFeatureFiles(projName) {
  const safeProj = path.basename(projName || '');
  const featuresDir = path.join(AUTOMATIONS_DIR, safeProj, 'features');
  if (!fs.existsSync(featuresDir) || !fs.statSync(featuresDir).isDirectory()) {
    return [];
  }

  const results = [];
  // Recorre subcarpetas y agrega rutas relativas de archivos compatibles.
  function walk(currentDir, relPrefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const entryRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const entryFull = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(entryFull, entryRel);
      } else if (entry.isFile() && /\.(feature|js|mjs|cjs|ts|json|txt)$/i.test(entry.name)) {
        results.push(`features/${entryRel}`);
      }
    }
  }

  walk(featuresDir, '');
  return results;
}

// Carga el estado de automatizaciones y recupera ejecuciones vencidas.
async function loadState() {
  const state = await getDocument('automation_state', {}, 'state.json');
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('El estado de automatizaciones en PostgreSQL no tiene un formato válido.');
  }
  if (recoverStaleAutomationRuns(state)) await saveState(state);
  return state;
}

// Persiste el estado completo de automatizaciones en PostgreSQL.
async function saveState(state) {
  await setDocument('automation_state', state);
}

// Sincroniza el estado persistido con las carpetas de proyectos existentes.
async function syncAutomations() {
  const state = await loadState();
  const folders = fs.readdirSync(AUTOMATIONS_DIR, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  folders.forEach(folder => {
    if (!state[folder]) {
      state[folder] = {
        name: folder,
        group: 'SIGNO BDD',
        cron: '',
        enabled: false,
        status: 'IDLE',
        lastRun: null,
        duration: null,
        logs: 'Aún no se ha ejecutado.',
        history: [],
        envVars: {}
      };
    }
    if (!state[folder].group) state[folder].group = 'SIGNO BDD';
    if (!state[folder].history) state[folder].history = [];
    if (!state[folder].envVars) state[folder].envVars = {};
  });

  Object.keys(state).forEach(key => {
    if (!folders.includes(key)) delete state[key];
  });

  await saveState(state);
  return state;
}

// Inicia una automatización y registra el resultado cuando termina el proceso.
async function runAutomation(name) {
  const state = await loadState();
  const autoPath = path.join(AUTOMATIONS_DIR, name);

  if (!fs.existsSync(autoPath)) return;
  if (state[name] && state[name].status === 'RUNNING') return;

  state[name].status = 'RUNNING';
  state[name].lastRun = new Date().toISOString();
  const runId = randomUUID();
  state[name].runId = runId;
  state[name].logs = 'Verificando dependencias e iniciando ejecución...';
  await saveState(state);

  const startTime = Date.now();
  let customEnv = {};
  if (state[name].envVars && typeof state[name].envVars === 'object') {
    customEnv = state[name].envVars;
  }
  const env = { ...process.env, HEADLESS: 'true', ...customEnv };

  const nodeModulesPath = path.join(autoPath, 'node_modules');
  let setupCommand = '';

  if (!fs.existsSync(nodeModulesPath)) {
    console.log(`[Auto-setup] node_modules no encontrado en ${name}. Instalando dependencias...`);
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    setupCommand = `${npmCmd} install && `;
  }

  const command = `${setupCommand}npx cucumber-js`;

  exec(command, {
    cwd: autoPath,
    env,
    maxBuffer: 1024 * 1024 * 10,
    timeout: MAX_AUTOMATION_RUNTIME_MS
  }, async (error, stdout, stderr) => {
    const durationSec = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
    try {
      const currentState = await loadState();

      if (currentState[name]) {
        if (currentState[name].runId && currentState[name].runId !== runId) return;
        const status = error ? 'FAILED' : 'PASS';
        currentState[name].status = status;
        currentState[name].duration = durationSec;
        const output = (stdout + '\n' + stderr).trim();
        currentState[name].logs = error?.code === 'ETIMEDOUT'
          ? [output, 'Ejecución cancelada: superó el límite de 6 horas.'].filter(Boolean).join('\n')
          : output || 'Ejecución completada sin salida de consola.';
        delete currentState[name].runId;

        if (!currentState[name].history) currentState[name].history = [];
        currentState[name].history.unshift({
          date: new Date().toLocaleString(),
          status: status,
          duration: durationSec
        });
        if (currentState[name].history.length > 10) {
          currentState[name].history.pop();
        }

        await saveState(currentState);
      }
    } catch (dbError) {
      console.error(`[Automation] No se pudo guardar el resultado de ${name} en PostgreSQL:`, dbError);
    }
  });
}

// MOTOR CRON EN SEGUNDO PLANO
// Comprueba la programación y lanza los proyectos cuyo horario ha llegado.
async function checkScheduledAutomations() {
  const state = await loadState();
  const now = new Date();
  const currentMinute = now.getMinutes();
  const currentHour = now.getHours();
  const currentDayOfWeek = now.getDay();

  Object.values(state).forEach(auto => {
    if (!auto.enabled || !auto.cron || auto.status === 'RUNNING') return;
    let shouldRun = false;
    const cron = auto.cron.trim();

    if (cron === '*/30 * * * *' && (currentMinute === 0 || currentMinute === 30)) shouldRun = true;
    else if (cron === '0 * * * *' && currentMinute === 0) shouldRun = true;
    else if (cron === '0 8 * * *' && currentHour === 8 && currentMinute === 0) shouldRun = true;
    else if (cron === '0 8 * * 1-5' && currentHour === 8 && currentMinute === 0 && currentDayOfWeek >= 1 && currentDayOfWeek <= 5) shouldRun = true;

    if (shouldRun) {
      void runAutomation(auto.name).catch(error => {
        console.error(`[Scheduler] No se pudo lanzar ${auto.name}:`, error);
      });
    }
  });
}
const schedulerKey = Symbol.for('qa-automation-hub.scheduler');
if (!globalThis[schedulerKey]) {
  globalThis[schedulerKey] = setInterval(() => {
    checkScheduledAutomations().catch(error => {
      console.error('[Scheduler] No se pudo consultar la programación en PostgreSQL:', error);
    });
  }, 60 * 1000);
}

// =========================================================================
// Extracción robusta de texto PDF con trazas de consola
// =========================================================================
// Extrae texto de archivos adjuntos según su tipo sin interrumpir la petición.
async function extractFileTextSafe(fileObj) {
  const fileName = fileObj?.name || 'archivo';
  const ext = path.extname(fileName).toLowerCase();
  const mimeType = String(fileObj?.type || fileObj?.mimeType || '').toLowerCase();

  try {
    // 1. PDF
    if (ext === '.pdf' || mimeType.includes('pdf') || (fileObj?.type === 'pdf' && fileObj?.base64)) {
      if (!fileObj?.base64) return fileObj?.content || '';
      const pdfBuffer = Buffer.from(fileObj.base64, 'base64');
      console.log(`[FILE] 📄 Extrayendo texto de PDF: ${fileName}...`);

      if (typeof pdfParse === 'function') {
        try {
          const parsed = await pdfParse(pdfBuffer);
          if (parsed && parsed.text && parsed.text.trim().length > 30) {
            return parsed.text;
          }
        } catch (_) {}
      }

      const rawString = pdfBuffer.toString('latin1');
      const matches = rawString.match(/\(([^)]+)\)/g);
      if (matches && matches.length > 0) {
        const extracted = matches.map(m => m.slice(1, -1)).join(' ');
        if (extracted.length > 40) return extracted;
      }
      return rawString.replace(/[^\x20-\x7E\n]/g, ' ').replace(/\s+/g, ' ');
    }

    // 2. Obtener contenido de texto (desde content o base64)
    let rawContent = '';
    if (typeof fileObj?.content === 'string') {
      rawContent = fileObj.content;
    } else if (fileObj?.base64) {
      rawContent = Buffer.from(fileObj.base64, 'base64').toString('utf8');
    }

    if (!rawContent) return '';

    // 3. Limpieza ligera según formato
    if (ext === '.json' || mimeType.includes('json')) {
      try {
        return JSON.stringify(JSON.parse(rawContent), null, 2);
      } catch (_) {
        return rawContent;
      }
    }

    if (ext === '.html' || ext === '.htm' || ext === '.xml') {
      return rawContent
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    // .txt, .md, .csv, .tsv, .log, .feature, etc.
    return rawContent;
  } catch (err) {
    console.warn(`[FILE Warning] Error leyendo ${fileName}:`, err.message);
    return '';
  }
}

// Limpia una respuesta del modelo y la convierte a un objeto JSON.
function cleanAndParseJson(rawText) {
  try {
    return JSON.parse(rawText);
  } catch (e) {
    const firstBrace = rawText.indexOf('{');
    const lastBrace = rawText.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(rawText.substring(firstBrace, lastBrace + 1));
      } catch (innerErr) {}
    }
    throw new Error("No se encontró ningún objeto JSON válido en la respuesta.");
  }
}

// Normaliza el plan generado al formato que usa la aplicación.
function normalizeTestPlan(rawObj, projectKey, description, targetBlock) {
  const safeKey = `${projectKey}-TC01`;
  const contextHint = String(targetBlock || description || 'Flujo SIGNO')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  const fallbackPlan = {
    testPlanTitle: `Plan de Pruebas E2E - ${projectKey}`,
    objective: description || `Validar el flujo funcional descrito: ${contextHint}`,
    scope: ['SIGNO', projectKey],
    testCases: [
      {
        tcKey: safeKey,
        tcName: `Validación E2E - ${contextHint || projectKey}`,
        csvRows: [
          {
            'Acción': 'Acceder a SIGNO e iniciar sesión con usuario habilitado',
            'Datos': `Proyecto: ${projectKey}`,
            'Resultados Esperados': 'Se muestra la pantalla principal de trabajo'
          },
          {
            'Acción': `Ejecutar el flujo principal asociado a: ${contextHint}`,
            'Datos': 'Datos de prueba válidos del expediente/trámite',
            'Resultados Esperados': 'La operación se completa sin errores ni bloqueos'
          },
          {
            'Acción': 'Verificar el estado final y los datos registrados',
            'Datos': 'Consulta del registro tramitado',
            'Resultados Esperados': 'El resultado coincide con lo esperado en el requisito'
          }
        ]
      }
    ]
  };

  if (!rawObj || typeof rawObj !== 'object') return fallbackPlan;

  // Buscar un array de casos bajo distintos nombres posibles
  const rawCases = Array.isArray(rawObj.testCases)
    ? rawObj.testCases
    : Array.isArray(rawObj.test_cases)
      ? rawObj.test_cases
      : Array.isArray(rawObj.cases)
        ? rawObj.cases
        : [];

  const firstCase = rawCases[0] && typeof rawCases[0] === 'object' ? rawCases[0] : rawObj;

  // Buscar filas/pasos bajo distintos nombres posibles
  const rawSteps = Array.isArray(firstCase.csvRows)
    ? firstCase.csvRows
    : Array.isArray(firstCase.steps)
      ? firstCase.steps
      : Array.isArray(rawObj.csvRows)
        ? rawObj.csvRows
        : Array.isArray(rawObj.steps)
          ? rawObj.steps
          : [];

  const cleanRows = rawSteps
    .map((row, idx) => {
      if (typeof row === 'string' && row.trim()) {
        return {
          'Acción': row.trim(),
          'Datos': `Paso ${idx + 1}`,
          'Resultados Esperados': 'Comportamiento esperado validado'
        };
      }
      if (!row || typeof row !== 'object') return null;

      const accion = String(row['Acción'] || row.accion || row.action || row.step || '').trim();
      const datos = String(row['Datos'] || row.datos || row.data || row.input || `Paso ${idx + 1}`).trim();
      const esperado = String(
        row['Resultados Esperados'] || row.resultadosEsperados || row.expected || row.expectedResult || 'Se cumple el resultado esperado'
      ).trim();

      if (!accion && !esperado) return null;
      return {
        'Acción': accion || `Ejecutar paso ${idx + 1}`,
        'Datos': datos,
        'Resultados Esperados': esperado
      };
    })
    .filter(Boolean);

  const title = String(rawObj.testPlanTitle || rawObj.title || fallbackPlan.testPlanTitle).trim();
  const objective = String(rawObj.objective || description || fallbackPlan.objective).trim();
  const tcName = String(
    firstCase.tcName || firstCase.name || firstCase.summary || `Flujo E2E ${projectKey}`
  ).trim();

  return {
    testPlanTitle: title || fallbackPlan.testPlanTitle,
    objective: objective || fallbackPlan.objective,
    scope: Array.isArray(rawObj.scope) && rawObj.scope.length ? rawObj.scope : fallbackPlan.scope,
    testCases: [
      {
        tcKey: String(firstCase.tcKey || safeKey).trim() || safeKey,
        tcName: tcName || fallbackPlan.testCases[0].tcName,
        csvRows: cleanRows.length > 0 ? cleanRows : fallbackPlan.testCases[0].csvRows
      }
    ]
  };
}

// LLAMADA A OLLAMA OPTIMIZADA CON MAYOR MARGEN DE TOKENS Y PROMPT CONCISO
// Solicita a Ollama un plan exhaustivo de pruebas end-to-end.
function callOllamaExhaustiveE2E(description, blockContext, modelName = 'llama3:latest') {
  return new Promise((resolve, reject) => {
    console.log(`[OLLAMA-TP] 🤖 Procesando bloque de contexto (${blockContext.length} chars)...`);

const prompt = `Actúa como un QA Senior especialista en diseño de Casos de Prueba End-to-End (E2E) granulares y estructurados para importación en Jira / Xray.
Tu única fuente de verdad es el contexto proporcionado. NO asumas reglas de negocio, menús, botones, campos ni comportamientos que no estén respaldados por el contexto.

REGLAS OBLIGATORIAS:
1. AGNÓSTICO AL PROYECTO: Cada ejecución puede pertenecer a un sistema, aplicación o módulo distinto. Adapta terminología, rutas, pantallas, botones, roles y estados al dominio exacto del contexto. No arrastres términos de otros sistemas salvo que aparezcan explícitamente en el contexto.
2. GRANULARIDAD "CLIC A CLIC": Escribe pasos operativos y detallados. Prohibido resumir múltiples acciones o validaciones en un solo paso (evita "Rellenar formulario y guardar" o "Completar flujo"). Desglosa navegación, apertura de formularios/modales, introducción de datos, pulsación de botones y validaciones/errores. Incluye happy path, validaciones, campos obligatorios y errores documentados.
3. MODALES Y CONFIRMACIONES: Trata cada ventana modal, popup o diálogo emergente como un cambio de contexto explícito. Indica qué ocurre dentro de la modal, qué botón guarda/confirma y qué ocurre al cerrarla. Si tras guardar/procesar aparece un aviso de confirmación o resultado, incluye SIEMPRE el paso de pulsar el botón de confirmación/cierre (p. ej. "Aceptar" o el indicado en el contexto) para cerrar la modal y volver a la pantalla base.
4. SALIDA ESTRICTA: Responde ÚNICAMENTE con un objeto JSON válido, sin texto adicional, sin explicaciones ni bloques markdown (\`\`\`json). Escapa correctamente cualquier comilla o salto de línea dentro de los valores de texto.

Contexto:
${blockContext}

Estructura JSON exacta obligatoria:
{
  "testPlanTitle": "Plan de Pruebas E2E - [Sistema/Módulo según contexto]",
  "objective": "Validación granular de flujos E2E y modales según documentación",
  "scope": ["Alcance principal según contexto"],
  "testCases": [
    {
      "tcKey": "TC-E2E-001",
      "tcName": "Nombre descriptivo del caso de prueba",
      "csvRows": [
        {
          "Acción": "Acción concreta clic a clic",
          "Datos": "Datos de prueba o criterio del contexto",
          "Resultados Esperados": "Resultado observable, estado o mensaje esperado"
        }
      ]
    }
  ]
}`;

    const payload = JSON.stringify({
      model: modelName,
      prompt: prompt,
      format: "json",
      stream: false,
      options: {
        num_predict: 450,
        num_ctx: 2048,
        temperature: 0.2,
        repeat_penalty: 1.2,
        repeat_last_n: 64
      }
    });

    const options = {
      hostname: 'localhost',
      port: 11434,
      path: '/api/generate',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      timeout: 300000
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) {
            console.error(`[OLLAMA-TP] ❌ Ollama respondió HTTP ${res.statusCode}. Cuerpo:`, data.slice(0, 1000));
            return reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
          }
          const jsonResponse = JSON.parse(data.trim());
          let modelText = jsonResponse.response ? jsonResponse.response.trim() : '';

          const jsonMatch = modelText.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            modelText = jsonMatch[0];
          }

          resolve(cleanAndParseJson(modelText));
        } catch (err) {
          console.warn("[OLLAMA-TP] ⚠️ Respuesta raw del modelo:", data.slice(0, 500));
          reject(new Error("Error al parsear el JSON de Ollama: " + err.message));
        }
      });
    });

    req.on('error', (err) => {
      console.error("[OLLAMA-TP] ❌ Error de red con Ollama:", err.message);
      reject(err);
    });
    req.on('timeout', () => {
      console.warn("[OLLAMA-TP] ⏳ Timeout superado en Ollama.");
      req.destroy();
      reject(new Error("Timeout en Ollama analizando el bloque"));
    });
    req.write(payload);
    req.end();
  });
}

// Convierte filas de casos de prueba en una cadena CSV descargable.
function generateCsvString(rows) {
  const headers = ['Acción', 'Datos', 'Resultados Esperados'];
  let csv = headers.join(',') + '\n';
  (rows || []).forEach(r => {
    const accion = `"${(r['Acción'] || '').replace(/"/g, '""')}"`;
    const datos = `"${(r['Datos'] || '').replace(/"/g, '""')}"`;
    const resultados = `"${(r['Resultados Esperados'] || '').replace(/"/g, '""')}"`;
    csv += `${accion},${datos},${resultados}\n`;
  });
  return csv;
}

// Crea en Jira los Test Cases generados para un objetivo y proyecto.
async function createJiraTestCases(jiraConfig, projectKey, objective, testCases) {
  if (!jiraConfig.baseUrl || !jiraConfig.userEmail || !jiraConfig.apiToken) {
    throw new Error("Faltan credenciales de Jira.");
  }
  const authHeader = 'Basic ' + Buffer.from(`${jiraConfig.userEmail}:${jiraConfig.apiToken}`).toString('base64');
  const jiraUrl = new URL(jiraConfig.baseUrl);
  const createdIssues = [];

  for (const tc of testCases) {
    const issuePayload = JSON.stringify({
      fields: {
        project: { key: projectKey },
        summary: tc.tcName || 'Caso de Prueba E2E SIGNO',
        description: `Objetivo del Plan: ${objective}\nGenerado por QA Forge.`,
        issuetype: { name: 'Test' }
      }
    });

    const createdIssue = await new Promise((resolve, reject) => {
      const reqOptions = {
        hostname: jiraUrl.hostname,
        port: jiraUrl.port || (jiraUrl.protocol === 'https:' ? 443 : 80),
        path: '/rest/api/2/issue',
        method: 'POST',
        headers: { 'Authorization': authHeader, 'Content-Type': 'application/json', 'Accept': 'application/json', 'Content-Length': Buffer.byteLength(issuePayload) }
      };
      const protocolLib = jiraUrl.protocol === 'https:' ? https : http;
      const req = protocolLib.request(reqOptions, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(body));
          else reject(new Error(`Error Jira (${res.statusCode}): ${body}`));
        });
      });
      req.on('error', reject);
      req.write(issuePayload);
      req.end();
    });

    createdIssues.push({ key: createdIssue.key, url: `${jiraConfig.baseUrl.replace(/\/$/, '')}/browse/${createdIssue.key}`, summary: tc.tcName });
  }
  return createdIssues;
}

// PROCESAMIENTO ESTRICTO POR BLOQUES INDEPENDIENTES
// Extrae el contexto de documentos y genera un plan de pruebas con Ollama.
async function processDocumentsAndGenerateWithOllama(projectKey, description, filesData) {
  let combinedFilesText = "";
  if (filesData && Array.isArray(filesData)) {
  for (const fileObj of filesData) {
    const extracted = await extractFileTextSafe(fileObj);
    if (extracted && extracted.trim().length > 0) {
      combinedFilesText += `\n--- Archivo: ${fileObj.name || 'adjunto'} ---\n` + extracted;
    }
  }
}

  if (!combinedFilesText || combinedFilesText.trim().length === 0) {
    combinedFilesText = description || "Validación general del sistema ITP y SIGNO";
  }

  // Limpieza ligera de ruido de control/espacios para mejorar el contexto del bloque
  const cleanContext = combinedFilesText
    .replace(/[^\x20-\x7E\n\r\táéíóúÁÉÍÓÚñÑüÜ¿¡€.,;:/()\-_]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const BLOCK_SIZE = 400;
  const blocks = [];
  for (let i = 0; i < cleanContext.length; i += BLOCK_SIZE) {
    blocks.push(cleanContext.substr(i, BLOCK_SIZE));
  }

  const targetBlock = blocks[0] || description || "Tramitación ITP SIGNO";
  console.log(`[OLLAMA-TP] 📦 Total bloques extraídos: ${blocks.length}. Procesando bloque prioritario (${targetBlock.length} chars)...`);

  // 👇 AQUÍ VA TU BLOQUE DE MICRO-PASOS
  const microChunks = blocks.slice(0, 3);
  const steps = [];

for (let i = 0; i < microChunks.length; i++) {
    const chunk = microChunks[i].slice(0, 250);
    try {
      const stepPrompt = `Responde SOLO con un JSON válido usando EXACTAMENTE estas 3 claves:
{"Acción":"...","Datos":"...","Resultados Esperados":"..."}
Genera 1 paso de prueba QA concreto y detallado en español a partir de:
${chunk}`;
      const stepObj = await callOllamaMicroStep(stepPrompt, 'llama3:latest', 160);
      steps.push(stepObj);
    } catch (stepErr) {
      console.warn(`[OLLAMA-TP] ⚠️ Falló micro-paso ${i + 1} (${stepErr.message}), usando respaldo del bloque.`);
      steps.push({
        'Acción': `Ejecutar y validar el flujo del bloque ${i + 1}: ${chunk.replace(/\s+/g, ' ').slice(0, 110)}`,
        'Datos': `Bloque ${i + 1} (${projectKey})`,
        'Resultados Esperados': 'Se completa el paso sin errores ni bloqueos'
      });
    }
  }

  return normalizeTestPlan(
    {
      testPlanTitle: `Plan de Pruebas E2E - ${projectKey}`,
      objective: description || `Validación detallada del flujo E2E para ${projectKey}`,
      scope: [projectKey, 'Flujo E2E'],
      testCases: [
        {
          tcKey: `${projectKey}-TC01`,
          tcName: 'Flujo E2E Completo Detallado',
          csvRows: steps
        }
      ]
    },
    projectKey,
    description,
    targetBlock
  );
}

// Ejecuta una solicitud breve a Ollama para generar un paso o fragmento.
async function callOllamaMicroStep(prompt, modelName = 'llama3:latest', maxTokens = 160) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      model: modelName,
      prompt,
      format: 'json',
      stream: false,
      options: {
        num_predict: maxTokens,
        num_ctx: 1536,
        temperature: 0.25,
        repeat_penalty: 1.35,
        repeat_last_n: 128
      }
    });

    const req = http.request({
      hostname: '127.0.0.1',
      port: 11434,
      path: '/api/generate',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      },
      timeout: 120000
    }, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode}: ${raw.slice(0, 200)}`));
        }
        try {
          const parsed = JSON.parse(raw);
          const text = (parsed.response || '').trim();
          console.log('[MICRO-STEP RAW]:', text.slice(0, 300));
          const match = text.match(/\{[\s\S]*\}/);
          resolve(cleanAndParseJson(match ? match[0] : text));
        } catch (err) {
          reject(new Error(`JSON inválido en micro-paso: ${err.message}`));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout en micro-paso de Ollama'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// Despacha las rutas HTTP heredadas del dashboard y sus servicios.
async function handleAppRequest(req, res) {
  const urlParams = new URL(req.url, `http://${req.headers.host}`);

// Rutas aisladas del Explorador de Listados de Jira
  if (await handleJiraExplorerRoutes(req, res, urlParams)) return;

  // Rutas aisladas de Test Plans, Test Cases, Jira y Aprendizaje Ollama
  if (await handleTestPlanHubRoutes(req, res, urlParams)) return;

  // Servir script del Hub de Test Plans desde public/
  if (req.method === 'GET' && urlParams.pathname === '/test-plan-hub.js') {
    const tpJsPath = path.join(PUBLIC_DIR, 'test-plan-hub.js');
    if (fs.existsSync(tpJsPath) && fs.statSync(tpJsPath).isFile()) {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(tpJsPath).pipe(res);
    }
  }

  // Servir script del Explorador de Listados de Jira desde public/
  if (req.method === 'GET' && urlParams.pathname === '/jira-explorer.js') {
    const jsPath = path.join(PUBLIC_DIR, 'jira-explorer.js');
    if (fs.existsSync(jsPath) && fs.statSync(jsPath).isFile()) {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(jsPath).pipe(res);
    }
  }

  if (urlParams.pathname === '/api/automations' && req.method === 'GET') {
    const state = await syncAutomations();
    const list = Object.values(state).map(auto => {
      let evidences = [];
      getEvidenceDirs(auto.name).forEach(({ sub, fullPath }) => {
        const files = fs.readdirSync(fullPath)
          .filter(f => /\.(png|jpg|jpeg)$/i.test(f))
          .map(f => `${sub}/${f}`);
        evidences.push(...files);
      });
      evidences.sort((a, b) => a.localeCompare(b));
      return { ...auto, evidences };
    });

    const total = list.length;
    let passed = 0, failed = 0, running = 0;
    const groupStats = {};

    list.forEach(item => {
      if (item.status === 'PASS') passed++;
      if (item.status === 'FAILED') failed++;
      if (item.status === 'RUNNING') running++;
      const grp = item.group || 'General';
      if (!groupStats[grp]) groupStats[grp] = { total: 0, pass: 0, fail: 0 };
      groupStats[grp].total++;
      if (item.status === 'PASS') groupStats[grp].pass++;
      if (item.status === 'FAILED') groupStats[grp].fail++;
    });

    const passRate = total > 0 ? ((passed / (passed + failed || 1)) * 100).toFixed(1) : 0;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ projects: list, kpis: { total, passed, failed, running, passRate, groupStats } }));
  }

  // Listar ficheros dinámicos dentro de features/ para el Editor Web
  if (urlParams.pathname.startsWith('/api/automations/') && urlParams.pathname.endsWith('/files') && req.method === 'GET') {
    const parts = urlParams.pathname.split('/');
    const projName = decodeURIComponent(parts[3] || '');
    const files = listProjectFeatureFiles(projName);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ files }));
  }

  // Endpoints de edición de archivos de feature/steps para el Editor Web
  if (urlParams.pathname.startsWith('/api/automations/') && urlParams.pathname.endsWith('/file') && req.method === 'GET') {
    const parts = urlParams.pathname.split('/');
    const projName = decodeURIComponent(parts[3] || '');
    const filePath = urlParams.searchParams.get('path');
    const fullPath = resolveProjectFileSafe(projName, filePath);
    if (
      fullPath &&
      fs.existsSync(/*turbopackIgnore: true*/ fullPath) &&
      fs.statSync(/*turbopackIgnore: true*/ fullPath).isFile()
    ) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(fs.readFileSync(/*turbopackIgnore: true*/ fullPath, 'utf8'));
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Archivo no encontrado');
  }

  if (urlParams.pathname.startsWith('/api/automations/') && urlParams.pathname.endsWith('/file') && req.method === 'POST') {
    const parts = urlParams.pathname.split('/');
    const projName = decodeURIComponent(parts[3] || '');
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { filePath, content } = JSON.parse(body);
        const fullPath = resolveProjectFileSafe(projName, filePath);
        if (!fullPath) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Ruta de fichero no permitida' }));
        }
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, content, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Error al guardar archivo' }));
      }
    });
    return;
  }

  if (urlParams.pathname === '/api/jira/generate-testplan' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const { projectKey, description, filesData } = JSON.parse(body || '{}');
        const projKey = projectKey ? projectKey.trim().toUpperCase() : 'ITP';
        console.log(`\n[OLLAMA-TP] 🚀 Iniciando generación E2E por bloques para proyecto: ${projKey}`);

        const testPlanData = await processDocumentsAndGenerateWithOllama(projKey, description, filesData);
        const processedTestCases = (testPlanData.testCases || []).map((tc, idx) => ({
          tcKey: tc.tcKey || `${projKey}-TC0${idx + 1}`,
          tcName: tc.tcName || `Caso E2E`,
          csvRows: tc.csvRows || [],
          csvContent: generateCsvString(tc.csvRows)
        }));

        console.log(`[OLLAMA-TP] ✨ Plan de Pruebas E2E generado con éxito (${processedTestCases.length} Casos de Prueba).\n`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, projectKey: projKey, testPlanTitle: testPlanData.testPlanTitle, objective: testPlanData.objective, scope: testPlanData.scope, testCases: processedTestCases }));
      } catch (e) {
        console.error('[OLLAMA-TP] ❌ Error crítico:', e);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Error al procesar Test Plan' }));
      }
    });
    return;
  }

  if (urlParams.pathname === '/api/jira/create-testcases' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const { projectKey, description, filesData, jiraBaseUrl, jiraUserEmail, jiraApiToken } = JSON.parse(body || '{}');
        const projKey = projectKey ? projectKey.trim().toUpperCase() : 'SIGNO';
        const testPlanData = await processDocumentsAndGenerateWithOllama(projKey, description, filesData);
        const createdIssues = await createJiraTestCases({ baseUrl: jiraBaseUrl, userEmail: jiraUserEmail, apiToken: jiraApiToken }, projKey, testPlanData.objective, testPlanData.testCases || []);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, projectKey: projKey, createdIssues, testCases: testPlanData.testCases }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: e.message || 'Error en Jira' }));
      }
    });
    return;
  }

  if (urlParams.pathname === '/api/jira/run-testcase' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const { testCaseKey, jiraBaseUrl, jiraUserEmail, jiraApiToken } = JSON.parse(body || '{}');
        const authHeader = 'Basic ' + Buffer.from(`${jiraUserEmail}:${jiraApiToken}`).toString('base64');
        const jiraUrl = new URL(jiraBaseUrl);

        const issueData = await new Promise((resolve, reject) => {
          const reqOptions = { hostname: jiraUrl.hostname, port: jiraUrl.port || (jiraUrl.protocol === 'https:' ? 443 : 80), path: `/rest/api/2/issue/${encodeURIComponent(testCaseKey)}`, method: 'GET', headers: { 'Authorization': authHeader, 'Accept': 'application/json' } };
          const protocolLib = jiraUrl.protocol === 'https:' ? https : http;
          const req = protocolLib.request(reqOptions, (apiRes) => {
            let data = '';
            apiRes.on('data', chunk => { data += chunk; });
            apiRes.on('end', () => apiRes.statusCode >= 200 && apiRes.statusCode < 300 ? resolve(JSON.parse(data)) : reject(new Error(`Error Jira`)));
          });
          req.on('error', reject);
          req.end();
        });

        const summary = issueData.fields?.summary || testCaseKey;
        const safeProjectName = `jira-${testCaseKey.toLowerCase().replace(/[^a-z0-9-_]/g, '-')}`;
        const projectPath = path.join(AUTOMATIONS_DIR, safeProjectName);

        if (!fs.existsSync(projectPath)) {
          fs.mkdirSync(projectPath, { recursive: true });
          fs.mkdirSync(path.join(projectPath, 'features'), { recursive: true });
          fs.writeFileSync(path.join(projectPath, 'package.json'), JSON.stringify({ name: safeProjectName, version: "1.0.0", scripts: { test: "cucumber-js" }, dependencies: { "@cucumber/cucumber": "^10.3.2", "playwright": "^1.42.1" } }, null, 2));
          fs.writeFileSync(path.join(projectPath, 'cucumber.js'), `module.exports = { default: { require: ['features/steps.js'] } };`);
          fs.writeFileSync(path.join(projectPath, 'features/test.feature'), `# language: es\nFeature: ${summary}\n  Scenario: Ejecución\n    Given que el usuario accede\n    Then verifica éxito\n`);
          fs.writeFileSync(path.join(projectPath, 'features/steps.js'), `const { Given, Then } = require('@cucumber/cucumber');\n`);

          const state = await loadState();
          state[safeProjectName] = { name: safeProjectName, group: 'JIRA SYNC', cron: '', enabled: false, status: 'IDLE', lastRun: null, duration: null, logs: 'Sincronizado.', history: [], envVars: {} };
          await saveState(state);
        }

        await runAutomation(safeProjectName);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, message: `Caso ${testCaseKey} en ejecución.` }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: e.message || 'Error' }));
      }
    });
    return;
  }

  if (urlParams.pathname.startsWith('/api/import-status/') && req.method === 'GET') {
    const jobId = urlParams.pathname.split('/')[3];
    const job = importJobs.get(jobId);
    if (!job) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Trabajo de importación no encontrado' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(job));
  }

  if (
    (urlParams.pathname === '/api/import-project/from-jira' || urlParams.pathname === '/api/import-project') &&
    req.method === 'POST'
  ) {
    let body = '';
    let bodySize = 0;
    let bodyTooLarge = false;
    req.on('data', chunk => {
      bodySize += chunk.length;
      if (bodySize > 100000) {
        bodyTooLarge = true;
        return;
      }
      body += chunk.toString('utf8');
    });
    req.on('end', async () => {
      if (bodyTooLarge) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'La petición supera el tamaño máximo permitido.' }));
      }

      let parsedBody = {};
      try {
        parsedBody = JSON.parse(body || '{}');
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'JSON inválido en la petición.' }));
      }

      if (urlParams.pathname === '/api/import-project' && parsedBody.csvData && !parsedBody.gherkinContent) {
        res.writeHead(410, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          ok: false,
          error: 'La creación desde CSV ya no está disponible. Selecciona un Test Case de QA_Library y aprueba su Gherkin.'
        }));
      }

      const requestedJobId = String(parsedBody.jobId || '');
      const jobId = /^imp-[a-z0-9-]{1,80}$/i.test(requestedJobId)
        ? requestedJobId
        : `imp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      let projectPath = '';
      let projectDirectoryCreated = false;
      try {
        const requestedName = String(parsedBody.projectName || '').trim();
        const safeName = requestedName
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 80);
        const group = String(parsedBody.group || 'QA_Library').trim();
        const sourceIssueKey = String(parsedBody.sourceIssueKey || '').trim().toUpperCase();
        const gherkinContent = parsedBody.gherkinContent;
        if (!requestedName || requestedName.length > 80 || !safeName) {
          const error = new Error('El nombre del proyecto debe tener entre 1 y 80 caracteres válidos.');
          error.statusCode = 400;
          throw error;
        }
        if (group.length > 120) {
          const error = new Error('El grupo no puede superar los 120 caracteres.');
          error.statusCode = 400;
          throw error;
        }
        try {
          parseApprovedGherkin(gherkinContent);
        } catch (error) {
          error.statusCode = 400;
          throw error;
        }

        updateImportJob(jobId, { percent: 15, step: `Validando ${sourceIssueKey} en QA_Library...`, done: false, error: null });
        const state = await loadState();
        projectPath = path.join(AUTOMATIONS_DIR, safeName);
        if (state[safeName] || fs.existsSync(/*turbopackIgnore: true*/ projectPath)) {
          const error = new Error(`Ya existe un proyecto o una carpeta llamada '${safeName}'.`);
          error.statusCode = 409;
          throw error;
        }

        const testCase = await fetchQaLibraryTestCase(sourceIssueKey);
        updateImportJob(jobId, { percent: 45, step: 'Generando los pasos Playwright desde el Gherkin aprobado...' });
        const generated = generateSignoAutomationsFromGherkin({
          gherkinContent,
          moduleName: safeName
        });

        fs.mkdirSync(projectPath);
        projectDirectoryCreated = true;
        const featuresPath = path.join(projectPath, 'features');
        fs.mkdirSync(featuresPath);

        updateImportJob(jobId, { percent: 75, step: 'Escribiendo archivos del proyecto...' });
        fs.writeFileSync(path.join(projectPath, 'package.json'), JSON.stringify({
          name: safeName,
          version: '1.0.0',
          scripts: { test: 'cucumber-js' },
          dependencies: {
            '@cucumber/cucumber': '^10.3.2',
            playwright: '^1.42.1'
          }
        }, null, 2));
        fs.writeFileSync(
          path.join(projectPath, 'cucumber.js'),
          `module.exports = { default: { require: ['features/signo_steps.js'] } };`
        );
        fs.writeFileSync(path.join(featuresPath, 'signo.feature'), generated.featureContent, 'utf8');
        fs.writeFileSync(path.join(featuresPath, 'signo_steps.js'), generated.stepContent, 'utf8');

        updateImportJob(jobId, { percent: 90, step: 'Registrando el proyecto en QA Forge...' });
        state[safeName] = {
          name: safeName,
          group: group || 'QA_Library',
          cron: '',
          enabled: false,
          status: 'IDLE',
          lastRun: null,
          duration: null,
          logs: `Generado desde ${testCase.key} con Gherkin aprobado.`,
          history: [],
          envVars: {},
          sourceIssueKey: testCase.key,
          sourceIssueSummary: testCase.summary,
          sourceIssueUrl: testCase.url,
          gherkinApprovedAt: new Date().toISOString()
        };
        await saveState(state);

        updateImportJob(jobId, { percent: 100, step: `Proyecto '${safeName}' generado desde ${testCase.key}.`, done: true });

        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, folder: safeName, sourceIssueKey: testCase.key, jobId }));
      } catch (error) {
        if (projectDirectoryCreated && projectPath && fs.existsSync(/*turbopackIgnore: true*/ projectPath)) {
          fs.rmSync(projectPath, { recursive: true, force: true });
        }
        console.error('[AUTOMATION CREATE] No se pudo crear el proyecto:', error);
        updateImportJob(jobId, {
          percent: 100,
          step: error.message || 'No se pudo crear la automatización.',
          done: true,
          error: error.message || 'No se pudo crear la automatización.'
        });
        res.writeHead(error.statusCode || 500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: error.message || 'No se pudo crear la automatización.', jobId }));
      }
    });
    req.on('error', error => {
      console.error('[AUTOMATION CREATE] Error leyendo la petición:', error);
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' });
      if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: 'No se pudo leer la petición.' }));
    });
    return;
  }

  if (urlParams.pathname.startsWith('/api/automations/') && urlParams.pathname.endsWith('/delete') && req.method === 'POST') {
    const name = urlParams.pathname.split('/')[3];
    const projectPath = path.join(AUTOMATIONS_DIR, name);
    if (fs.existsSync(projectPath)) fs.rmSync(projectPath, { recursive: true, force: true });
    const state = await loadState();
    if (state[name]) { delete state[name]; await saveState(state); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (urlParams.pathname.startsWith('/api/automations/') && urlParams.pathname.endsWith('/run') && req.method === 'POST') {
    await runAutomation(urlParams.pathname.split('/')[3]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (urlParams.pathname.startsWith('/api/automations/') && urlParams.pathname.endsWith('/config') && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      const name = urlParams.pathname.split('/')[3];
      const { cron, enabled, group, envVars } = JSON.parse(body);
      const state = await loadState();
      if (state[name]) {
        state[name].cron = cron || '';
        state[name].enabled = Boolean(enabled);
        if (group) state[name].group = group.trim();
        if (envVars) state[name].envVars = envVars;
        await saveState(state);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    });
    return;
  }

  if (urlParams.pathname.startsWith('/api/automations/') && urlParams.pathname.endsWith('/clear-evidences') && req.method === 'POST') {
    const projectName = urlParams.pathname.split('/')[3];
    getEvidenceDirs(projectName).forEach(({ fullPath }) => {
      fs.readdirSync(fullPath).forEach(f => fs.unlinkSync(path.join(fullPath, f)));
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (urlParams.pathname.startsWith('/evidences/')) {
    const parts = urlParams.pathname.split('/');
    const projectName = parts[2];
    const relPath = decodeURIComponent(parts.slice(3).join('/'));

    const directPath = path.join(AUTOMATIONS_DIR, projectName, relPath);
    if (directPath.startsWith(path.join(AUTOMATIONS_DIR, projectName)) && fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      res.writeHead(200, { 'Content-Type': path.extname(directPath).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg' });
      return fs.createReadStream(directPath).pipe(res);
    }

    for (const { fullPath } of getEvidenceDirs(projectName)) {
      const fallbackPath = path.join(fullPath, relPath);
      if (fallbackPath.startsWith(fullPath) && fs.existsSync(fallbackPath) && fs.statSync(fallbackPath).isFile()) {
        res.writeHead(200, { 'Content-Type': path.extname(fallbackPath).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg' });
        return fs.createReadStream(fallbackPath).pipe(res);
      }
    }
  }

  if (urlParams.pathname === '/' || urlParams.pathname === '/index.html') {
    const htmlPath = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(htmlPath)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(htmlPath).pipe(res);
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  return res.end('No encontrado');
}

if (require.main === module) {
  const server = http.createServer(handleAppRequest);
  server.listen(PORT, () => {
    console.log(`\n==================================================`);
    console.log(`  QA Forge activo: http://localhost:${PORT}`);
    console.log(`  Motor de Cron y soporte de Editor Web activos.`);
    console.log(`==================================================\n`);
  });
}

module.exports = { handleAppRequest };