const http = require('http');
const https = require('https');
const tls = require('tls');
const { URL } = require('url');
const { createGherkinDraft } = require('./gherkinAutomation');

const DEFAULT_JIRA_CONFIG = {
  baseUrl: process.env.JIRA_BASE_URL || 'https://api.atlassian.com/ex/jira/e8ce07cf-6a65-473c-9c1b-ad855bd6aec2/rest/api/3/',
  userEmail: process.env.JIRA_USER_EMAIL || '',
  apiToken: process.env.JIRA_READ_API_TOKEN || process.env.JIRA_API_TOKEN || '',
  defaultProjects: ['QAL', 'QAS', 'QAT']
};
const QAS_GENERATION_PROJECT = 'QAS';

// Resuelve el proxy aplicable al host según la configuración del entorno.
function getProxyConfigForHost(targetHostname) {
  const noProxyRaw = process.env.NO_PROXY || process.env.no_proxy || '';
  const noProxyList = noProxyRaw
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

  const hostLower = String(targetHostname || '').toLowerCase();
  const excluded = noProxyList.some(entry => {
    if (entry === '*') return true;
    const cleanEntry = entry.replace(/^\./, '');
    return hostLower === cleanEntry || hostLower.endsWith(`.${cleanEntry}`);
  });

  if (excluded) return null;

  const proxyUrlStr =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    '';

  if (!proxyUrlStr.trim()) return null;

  try {
    const parsed = new URL(proxyUrlStr.trim());
    return {
      url: parsed,
      hostname: parsed.hostname,
      port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
      auth: parsed.username
        ? `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password || '')}`
        : null
    };
  } catch (_) {
    return null;
  }
}

// Abre un túnel HTTP CONNECT a través del proxy para conectar con Jira por TLS.
function openTunnelViaProxy(proxyCfg, targetHostname, targetPort, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const connectHeaders = {
      'Host': `${targetHostname}:${targetPort}`,
      'Proxy-Connection': 'Keep-Alive'
    };
    if (proxyCfg.auth) {
      connectHeaders['Proxy-Authorization'] = 'Basic ' + Buffer.from(proxyCfg.auth).toString('base64');
    }

    const req = http.request({
      hostname: proxyCfg.hostname,
      port: proxyCfg.port,
      method: 'CONNECT',
      path: `${targetHostname}:${targetPort}`,
      headers: connectHeaders,
      timeout: timeoutMs
    });

    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`El proxy respondió ${res.statusCode} al abrir túnel hacia ${targetHostname}:${targetPort}`));
      }
      resolve(socket);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout abriendo túnel CONNECT hacia ${proxyCfg.hostname}:${proxyCfg.port}`));
    });

    req.on('error', (err) => {
      reject(new Error(`Error conectando con el proxy (${proxyCfg.hostname}:${proxyCfg.port}): ${err.message}`));
    });

    req.end();
  });
}

// Normaliza la URL base y construye la dirección REST solicitada a Jira.
function resolveJiraEndpoint(baseUrl, apiPath) {
  const cleanBase = String(baseUrl || DEFAULT_JIRA_CONFIG.baseUrl).trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(apiPath)) {
    return new URL(apiPath);
  }

  let normalizedPath = String(apiPath || '').trim();
  if (/\/rest\/api\/[23]$/i.test(cleanBase) && /^\/?rest\/api\/[23]\//i.test(normalizedPath)) {
    normalizedPath = normalizedPath.replace(/^\/?rest\/api\/[23]\//i, '');
  }

  const finalPath = normalizedPath.startsWith('/') ? normalizedPath.slice(1) : normalizedPath;
  return new URL(`${cleanBase}/${finalPath}`);
}

// Obtiene la URL base del navegador de Jira sin añadir rutas REST.
function getSiteBrowseBase(baseUrl) {
  const cleanBase = String(baseUrl || DEFAULT_JIRA_CONFIG.baseUrl).trim().replace(/\/+$/, '');
  return cleanBase.replace(/\/rest\/api\/[23]$/i, '');
}

// Envía una petición autenticada a Jira y gestiona redirecciones y proxy.
function jiraRequest({ baseUrl, userEmail, apiToken, apiPath, method = 'GET', bodyObj = null, authScheme = 'Basic', _redirectCount = 0 }) {
  return new Promise(async (resolve, reject) => {
    if (_redirectCount > 5) {
      return reject(new Error('Demasiadas redirecciones al consultar Jira.'));
    }

    const email = String(userEmail || DEFAULT_JIRA_CONFIG.userEmail).trim();
    const token = String(apiToken || DEFAULT_JIRA_CONFIG.apiToken).trim();

    if (!email || !token) {
      return reject(new Error('Faltan credenciales o URL de Jira.'));
    }

    let targetUrl;
    try {
      targetUrl = resolveJiraEndpoint(baseUrl, apiPath);
    } catch (err) {
      return reject(new Error(`URL de Jira inválida: ${err.message}`));
    }

    const authHeader = authScheme === 'Bearer'
      ? `Bearer ${token}`
      : 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');

    const payload = bodyObj ? JSON.stringify(bodyObj) : null;

    const headers = {
      'Authorization': authHeader,
      'Accept': 'application/json',
      'User-Agent': 'QA-Forge/1.0'
    };

    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const isHttps = targetUrl.protocol === 'https:';
    const targetPort = Number(targetUrl.port) || (isHttps ? 443 : 80);
    const proxyCfg = getProxyConfigForHost(targetUrl.hostname);
    const strictTls = String(process.env.JIRA_STRICT_TLS || '').toLowerCase() === 'true';

    let customAgent = null;
    if (proxyCfg) {
      try {
        const tunnelSocket = await openTunnelViaProxy(proxyCfg, targetUrl.hostname, targetPort, 20000);
        const agentClass = isHttps ? https.Agent : http.Agent;
        customAgent = new agentClass({ keepAlive: false });

        if (isHttps) {
          customAgent.createConnection = (_opts, cb) => {
            const tlsSocket = tls.connect({
              socket: tunnelSocket,
              servername: targetUrl.hostname,
              rejectUnauthorized: strictTls
            }, () => {
              if (typeof cb === 'function') cb(null, tlsSocket);
            });
            tlsSocket.on('error', err => {
              if (typeof cb === 'function') cb(err);
            });
            return tlsSocket;
          };
        } else {
          customAgent.createConnection = (_opts, cb) => {
            if (typeof cb === 'function') cb(null, tunnelSocket);
            return tunnelSocket;
          };
        }
      } catch (proxyErr) {
        return reject(new Error(`Error de red/proxy hacia Jira: ${proxyErr.message}`));
      }
    }

    const reqOptions = {
      hostname: targetUrl.hostname,
      port: targetPort,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method,
      headers,
      timeout: 25000,
      ...(customAgent ? { agent: customAgent } : {}),
      ...(isHttps && !customAgent ? { rejectUnauthorized: strictTls } : {})
    };

    const transport = isHttps ? https : http;
    const req = transport.request(reqOptions, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          const nextMethod = res.statusCode === 303 ? 'GET' : method;
          return jiraRequest({
            baseUrl: `${targetUrl.protocol}//${targetUrl.host}`,
            userEmail: email,
            apiToken: token,
            apiPath: nextUrl,
            method: nextMethod,
            bodyObj: nextMethod === 'GET' ? null : bodyObj,
            authScheme,
            _redirectCount: _redirectCount + 1
          }).then(resolve).catch(reject);
        }

        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(raw ? JSON.parse(raw) : {});
          } catch (err) {
            reject(new Error(`Respuesta JSON inválida de Jira: ${err.message}`));
          }
        } else {
          const error = new Error(`Error Jira (${res.statusCode}) en ${targetUrl.pathname}: ${raw.slice(0, 350)}`);
          error.statusCode = res.statusCode;
          error.rawBody = raw;
          reject(error);
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout conectando con Jira (${targetUrl.hostname}:${targetPort})`));
    });

    req.on('error', (err) => {
      reject(new Error(`Error de red/proxy hacia Jira: ${err.message}`));
    });

    if (payload) req.write(payload);
    req.end();
  });
}

// Registra en el log el resultado de una comprobación de conectividad Jira.
function logPingResult(result, error = null) {
  console.log('\n================ [JIRA PING CHECK] ================');
  if (error) {
    console.error('❌ Conexión con Jira FALLIDA');
    console.error('   Detalle:', error.message || error);
    console.log('===================================================\n');
    return;
  }

  const hasValidPayload = Boolean(
    result &&
    (result.accountId || result.displayName || result.emailAddress || typeof result.projectsCount === 'number')
  );
  console.log('✅ Conexión con Jira CORRECTA');
  console.log('   Endpoint probado :', result.endpointTested);
  console.log('   Ruta de red      :', result.viaProxy ? `Proxy (${result.proxyHost})` : 'Conexión directa');
  console.log('   Esquema Auth   :', result.authSchemeUsed);
  if (result.accountId || result.displayName || result.emailAddress) {
    console.log('   Usuario / Cuenta :', result.displayName || 'N/D');
    console.log('   Account ID     :', result.accountId || 'N/D');
    console.log('   Email          :', result.emailAddress || 'N/D');
  }
  if (typeof result.projectsCount === 'number') {
    console.log('   Proyectos vistos :', result.projectsCount, result.projectKeys?.length ? `(${result.projectKeys.join(', ')})` : '');
  }
  console.log('   Datos recibidos:', hasValidPayload ? 'OK (respuesta válida)' : 'WARN (respuesta vacía/parcial)');
  console.log('===================================================\n');
}

// Comprueba las credenciales y la conectividad con el endpoint de Jira.
async function testJiraConnection(creds = {}, options = { log: true }) {
  const cfg = { ...DEFAULT_JIRA_CONFIG, ...creds };
  const resolvedMyself = resolveJiraEndpoint(cfg.baseUrl, 'myself').toString();
  const resolvedProjects = resolveJiraEndpoint(cfg.baseUrl, 'project').toString();
  const parsedMyself = new URL(resolvedMyself);
  const proxyCfg = getProxyConfigForHost(parsedMyself.hostname);
  const attempts = [];

  for (const scheme of ['Basic', 'Bearer']) {
    try {
      const me = await jiraRequest({
        ...cfg,
        apiPath: 'myself',
        method: 'GET',
        authScheme: scheme
      });

      const pingResult = {
        ok: true,
        probe: 'myself',
        authSchemeUsed: scheme,
        endpointTested: resolvedMyself,
        viaProxy: Boolean(proxyCfg),
        proxyHost: proxyCfg ? `${proxyCfg.hostname}:${proxyCfg.port}` : null,
        accountId: me.accountId || null,
        displayName: me.displayName || me.name || cfg.userEmail,
        emailAddress: me.emailAddress || cfg.userEmail
      };

      if (options.log !== false) logPingResult(pingResult, null);
      return pingResult;
    } catch (meErr) {
      attempts.push(`myself[${scheme}] -> ${meErr.message}`);
      if (meErr.statusCode !== 401 && meErr.statusCode !== 403) {
        if (options.log !== false) logPingResult(null, meErr);
        throw meErr;
      }
    }
  }

  for (const scheme of ['Bearer', 'Basic']) {
    try {
      const projRaw = await jiraRequest({
        ...cfg,
        apiPath: 'project',
        method: 'GET',
        authScheme: scheme
      });

      const list = Array.isArray(projRaw) ? projRaw : (projRaw?.values || []);
      const pingResult = {
        ok: true,
        probe: 'project',
        authSchemeUsed: scheme,
        endpointTested: resolvedProjects,
        viaProxy: Boolean(proxyCfg),
        proxyHost: proxyCfg ? `${proxyCfg.hostname}:${proxyCfg.port}` : null,
        displayName: `Service Account (${cfg.userEmail})`,
        projectsCount: list.length,
        projectKeys: list.slice(0, 10).map(p => p.key).filter(Boolean)
      };

      if (options.log !== false) logPingResult(pingResult, null);
      return pingResult;
    } catch (projErr) {
      attempts.push(`project[${scheme}] -> ${projErr.message}`);
    }
  }

  const combinedErr = new Error(
    `Fallo de autenticación en Jira (${resolvedMyself} / ${resolvedProjects}). ${attempts.join(' | ')}`
  );
  if (options.log !== false) logPingResult(null, combinedErr);
  throw combinedErr;
}

// Convierte una descripción Jira en texto legible, incluidos documentos ADF.
function extractDescriptionText(desc) {
  if (!desc) return '';
  if (typeof desc === 'string') return desc;
  const parts = [];
  // Recorre recursivamente nodos ADF y recoge el texto de cada bloque.
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (typeof node.text === 'string') parts.push(node.text);
    if (Array.isArray(node.content)) node.content.forEach(walk);
  }
  walk(desc);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extrae pasos del TC desde campos personalizados o estructuras habituales de pasos/pruebas
 * evitando confundirlos con la descripción general.
 */
// Extrae acciones, datos y resultados esperados desde los campos de un Test Case.
function extractTestSteps(fields = {}, explicitStepField = '') {
  const steps = [];
  const candidateKeys = [];

  if (explicitStepField && String(explicitStepField).trim()) {
    candidateKeys.push(String(explicitStepField).trim());
  }

  for (const [key, val] of Object.entries(fields || {})) {
    if (val == null || key === 'description' || key === 'summary') continue;
    if (/^customfield_/i.test(key) || /step|paso|test/i.test(key)) {
      candidateKeys.push(key);
    }
  }

  for (const key of candidateKeys) {
    const val = fields[key];
    if (!val) continue;

    if (Array.isArray(val)) {
      val.forEach((entry, idx) => {
        if (typeof entry === 'string' && entry.trim()) {
          steps.push({ step: idx + 1, action: entry.trim(), data: '', expected: '', sourceField: key });
        } else if (entry && typeof entry === 'object') {
          const action =
            entry.action ||
            entry.step ||
            entry.name ||
            entry.fields?.action ||
            extractDescriptionText(entry.fields?.action) ||
            extractDescriptionText(entry.step) ||
            '';
          const data =
            entry.data ||
            entry.input ||
            entry.fields?.data ||
            extractDescriptionText(entry.fields?.data) ||
            '';
          const expected =
            entry.expected ||
            entry.expectedResult ||
            entry.result ||
            entry.fields?.result ||
            extractDescriptionText(entry.fields?.result) ||
            '';

          if (String(action).trim() || String(expected).trim()) {
            steps.push({
              step: entry.index || entry.order || entry.rank || idx + 1,
              action: String(action).trim(),
              data: String(data).trim(),
              expected: String(expected).trim(),
              sourceField: key
            });
          }
        }
      });
    } else if (typeof val === 'object' && val.steps && Array.isArray(val.steps)) {
      val.steps.forEach((entry, idx) => {
        const action = entry?.action || entry?.step || extractDescriptionText(entry) || '';
        const expected = entry?.expected || entry?.expectedResult || entry?.result || '';
        if (String(action).trim() || String(expected).trim()) {
          steps.push({
            step: idx + 1,
            action: String(action).trim(),
            data: String(entry?.data || '').trim(),
            expected: String(expected).trim(),
            sourceField: key
          });
        }
      });
    } else if (typeof val === 'object' && val.type === 'doc') {
      const txt = extractDescriptionText(val);
      if (txt) {
        steps.push({ step: 1, action: txt, data: '', expected: '', sourceField: key });
      }
    } else if (typeof val === 'string' && val.trim()) {
      const lines = val.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      lines.forEach((line, idx) => {
        steps.push({ step: idx + 1, action: line, data: '', expected: '', sourceField: key });
      });
    }

    if (steps.length > 0) break;
  }

  const stepsText = steps
    .map(s => {
      const base = `Paso ${s.step}: ${s.action || '(sin acción)'}`;
      const extra = [
        s.data ? `Datos: ${s.data}` : '',
        s.expected ? `Resultado esperado: ${s.expected}` : ''
      ].filter(Boolean).join(' | ');
      return extra ? `${base} (${extra})` : base;
    })
    .join('\n');

  return { steps, stepsText };
}

// Resume en los logs cuántos issues y tipos encontró la consulta.
function logDiscoverySummary(issues) {
  const foundProjects = [...new Set((issues || []).map(i => i.project).filter(Boolean))];
  const foundTypes = [...new Set((issues || []).map(i => i.issueType).filter(Boolean))];
  const foundStatuses = [...new Set((issues || []).map(i => i.status).filter(Boolean))];
  const sampleKeys = (issues || []).slice(0, 10).map(i => `${i.key} [${i.project || '?'}/${i.issueType || '?'}/${i.status || '?'}]`);

  console.log('[JIRA DISCOVERY] 🔎 Información disponible sin filtros:');
  console.log('   Issues encontradas :', (issues || []).length);
  console.log('   Proyectos en issues:', foundProjects.length ? foundProjects.join(', ') : 'Ninguno');
  console.log('   Tipos de incidencia:', foundTypes.length ? foundTypes.join(', ') : 'Ninguno');
  console.log('   Estados visibles   :', foundStatuses.length ? foundStatuses.join(', ') : 'Ninguno');
  console.log('   Muestra (hasta 10) :', sampleKeys.length ? sampleKeys.join(' | ') : 'Sin elementos');
}

// Obtiene proyectos y tipos de issue disponibles para los selectores Jira.
async function fetchJiraMetadata(creds) {
  const cfg = { ...DEFAULT_JIRA_CONFIG, ...creds };

  let authScheme = 'Basic';
  try {
    const ping = await testJiraConnection(cfg, { log: true });
    authScheme = ping.authSchemeUsed || 'Basic';
  } catch (pingErr) {
    return {
      projects: [{ key: 'ALL', name: 'Todos los elementos (sin filtro)' }],
      savedFilters: [],
      statuses: [],
      issueTypes: [],
      issues: [],
      total: 0,
      jqlUsed: 'ORDER BY updated DESC',
      connectionOk: false,
      authSchemeUsed: authScheme,
      connectionWarning: pingErr.message
    };
  }

  const [projectsRes, filtersRes, statusesRes, issueTypesRes] = await Promise.allSettled([
    jiraRequest({ ...cfg, apiPath: 'project', authScheme }),
    jiraRequest({ ...cfg, apiPath: 'filter/favourite', authScheme }),
    jiraRequest({ ...cfg, apiPath: 'status', authScheme }),
    jiraRequest({ ...cfg, apiPath: 'issuetype', authScheme })
  ]);

  const rawProjects = projectsRes.status === 'fulfilled'
    ? (Array.isArray(projectsRes.value) ? projectsRes.value : (projectsRes.value?.values || []))
    : [];

  const discoveredProjectKeys = [
    ...new Set([
      ...DEFAULT_JIRA_CONFIG.defaultProjects,
      ...rawProjects.map(p => p.key).filter(Boolean)
    ])
  ];

  const projects = [
    { key: 'ALL', name: 'Todos los elementos (sin filtro)' },
    ...discoveredProjectKeys.map(key => {
      const found = rawProjects.find(p => p.key === key);
      return { key, name: found?.name ? `${key} — ${found.name}` : `Proyecto ${key}` };
    })
  ];

  const savedFilters = filtersRes.status === 'fulfilled' && Array.isArray(filtersRes.value)
    ? filtersRes.value.map(f => ({
        id: String(f.id),
        name: f.name,
        jql: f.jql || `filter = ${f.id}`
      }))
    : [];

  const statuses = statusesRes.status === 'fulfilled' && Array.isArray(statusesRes.value)
    ? [...new Set(statusesRes.value.map(s => s.name).filter(Boolean))].sort()
    : [];

  const issueTypes = issueTypesRes.status === 'fulfilled' && Array.isArray(issueTypesRes.value)
    ? [...new Set(issueTypesRes.value.map(t => t.name).filter(Boolean))].sort()
    : [];

  return {
    projects,
    savedFilters,
    statuses,
    issueTypes,
    connectionOk: true,
    authSchemeUsed: authScheme,
    connectionWarning: projectsRes.status === 'rejected' ? projectsRes.reason?.message : null
  };
}

// Carga los catálogos de Jira usados por el formulario de generación de Test Plans.
async function fetchQasGenerationOptions(creds = {}) {
  const cfg = { ...DEFAULT_JIRA_CONFIG, ...creds };
  const ping = await testJiraConnection(cfg, { log: false });
  const authScheme = ping.authSchemeUsed || 'Basic';
  const projectPath = `project/${QAS_GENERATION_PROJECT}`;

  const [componentsRaw, epicsRaw, usersRaw] = await Promise.all([
    jiraRequest({ ...cfg, apiPath: `${projectPath}/components`, authScheme }),
    jiraRequest({
      ...cfg,
      apiPath: 'search/jql',
      method: 'POST',
      authScheme,
      bodyObj: {
        jql: `project = ${QAS_GENERATION_PROJECT} AND issuetype in ("Epic", "Épica") ORDER BY summary ASC`,
        maxResults: 100,
        fields: ['summary']
      }
    }),
    jiraRequest({
      ...cfg,
      apiPath: `user/assignable/search?project=${QAS_GENERATION_PROJECT}&maxResults=100`,
      authScheme
    })
  ]);

  const components = (Array.isArray(componentsRaw) ? componentsRaw : [])
    .filter(component => component?.id && component?.name)
    .map(component => ({ id: String(component.id), name: String(component.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const epics = (Array.isArray(epicsRaw?.issues) ? epicsRaw.issues : [])
    .filter(issue => issue?.key && issue?.fields?.summary)
    .map(issue => ({ key: String(issue.key), summary: String(issue.fields.summary) }))
    .sort((a, b) => a.summary.localeCompare(b.summary, 'es'));
  const users = (Array.isArray(usersRaw) ? usersRaw : [])
    .map(user => ({
      id: String(user?.accountId || user?.key || user?.name || ''),
      displayName: String(user?.displayName || user?.name || '')
    }))
    .filter(user => user.id && user.displayName)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'es'));

  return { components, epics, users };
}

function buildQasGenerationJql({ componentId, epicKey }) {
  const cleanComponentId = String(componentId || '').trim();
  const cleanEpicKey = String(epicKey || '').trim().toUpperCase();
  if (!/^\d+$/.test(cleanComponentId)) {
    throw makeRouteError(400, 'Selecciona un componente de QAS válido.');
  }
  if (!/^QAS-\d+$/.test(cleanEpicKey)) {
    throw makeRouteError(400, 'Selecciona una épica de QAS válida.');
  }

  const clauses = [
    `project = ${QAS_GENERATION_PROJECT}`,
    `component = ${cleanComponentId}`,
    `parent = ${cleanEpicKey}`
  ];

  return `${clauses.join(' AND ')} ORDER BY updated DESC`;
}

async function fetchQasGenerationIssues(params = {}) {
  const cfg = { ...DEFAULT_JIRA_CONFIG, ...(params.jiraCreds || params) };
  const jql = buildQasGenerationJql(params);
  const ping = await testJiraConnection(cfg, { log: false });
  const authScheme = ping.authSchemeUsed || 'Basic';
  let result;
  try {
    result = await runSearchJql(cfg, authScheme, jql, 200, ['summary', 'project', 'issuetype']);
  } catch (err) {
    if (err.statusCode !== 400) throw err;
    const legacyEpicJql = jql.replace(
      `parent = ${String(params.epicKey).trim().toUpperCase()}`,
      `"Epic Link" = ${String(params.epicKey).trim().toUpperCase()}`
    );
    result = await runSearchJql(cfg, authScheme, legacyEpicJql, 200, ['summary', 'project', 'issuetype']);
  }
  const browseBase = getSiteBrowseBase(cfg.baseUrl);

  const issues = (Array.isArray(result?.issues) ? result.issues : [])
    .filter(issue => issue?.key)
    .map(issue => ({
      key: String(issue.key),
      summary: String(issue.fields?.summary || ''),
      url: `${browseBase}/browse/${issue.key}`
    }));
  return {
    issues,
    total: Number.isFinite(result?.total) ? result.total : issues.length
  };
}

function buildQasRelatedIssuesJql(qasIssueKey) {
  const cleanIssueKey = String(qasIssueKey || '').trim().toUpperCase();
  if (!/^QAS-\d+$/.test(cleanIssueKey)) {
    throw makeRouteError(400, 'Selecciona una solicitud QAS válida.');
  }
  return `project = ${QAS_GENERATION_PROJECT} AND (parent = ${cleanIssueKey} OR issue in linkedIssues("${cleanIssueKey}")) ORDER BY updated DESC`;
}

async function fetchQasRelatedIssues(params = {}) {
  const qasIssueKey = String(params.qasIssueKey || '').trim().toUpperCase();
  const jql = buildQasRelatedIssuesJql(qasIssueKey);
  const cfg = { ...DEFAULT_JIRA_CONFIG, ...(params.jiraCreds || params) };
  const ping = await testJiraConnection(cfg, { log: false });
  const authScheme = ping.authSchemeUsed || 'Basic';
  let result;
  try {
    result = await runSearchJql(cfg, authScheme, jql, 200, ['summary', 'project', 'issuetype']);
  } catch (err) {
    if (err.statusCode !== 400) throw err;
    result = await runSearchJql(
      cfg,
      authScheme,
      `project = ${QAS_GENERATION_PROJECT} AND issue in linkedIssues("${qasIssueKey}") ORDER BY updated DESC`,
      200,
      ['summary', 'project', 'issuetype']
    );
  }
  const browseBase = getSiteBrowseBase(cfg.baseUrl);
  const issues = (Array.isArray(result?.issues) ? result.issues : [])
    .filter(issue => issue?.key)
    .map(issue => ({
      key: String(issue.key),
      project: String(issue.fields?.project?.key || QAS_GENERATION_PROJECT),
      issueType: String(issue.fields?.issuetype?.name || ''),
      summary: String(issue.fields?.summary || ''),
      url: `${browseBase}/browse/${issue.key}`
    }));
  return {
    issues,
    total: Number.isFinite(result?.total) ? result.total : issues.length
  };
}

// Ejecuta una búsqueda JQL paginada y devuelve los issues encontrados.
async function runSearchJql(cfg, authScheme, jql, maxResults, fieldsList) {
  return jiraRequest({
    ...cfg,
    apiPath: 'search/jql',
    method: 'POST',
    authScheme,
    bodyObj: {
      jql,
      maxResults,
      fields: fieldsList
    }
  });
}

// Construye y ejecuta la búsqueda Jira con los filtros recibidos.
async function queryJiraIssues(params = {}) {
  const cfg = { ...DEFAULT_JIRA_CONFIG, ...params };
  const ping = await testJiraConnection(cfg, { log: params.silentPing !== true });
  const authScheme = ping.authSchemeUsed || 'Basic';

  const clauses = [];
  const forceUnfiltered = Boolean(params.unfiltered);

  if (!forceUnfiltered) {
    if (params.customJql && String(params.customJql).trim()) {
      clauses.push(`(${String(params.customJql).trim()})`);
    } else {
      const rawProjectKey = String(params.projectKey ?? '').trim();
      const hasExplicitProject =
        rawProjectKey &&
        !['ALL', '__ALL__', 'NONE', 'UNDEFINED', 'NULL'].includes(rawProjectKey.toUpperCase());

      if (hasExplicitProject) {
        clauses.push(`project = "${rawProjectKey.replace(/"/g, '')}"`);
      }

      if (params.listType === 'test-cases') {
        clauses.push('issuetype in ("Test", "Caso de prueba", "Test Case")');
      } else if (params.listType === 'test-plans') {
        clauses.push('issuetype in ("Test Plan", "Plan de pruebas")');
      } else if (params.listType === 'test-executions') {
        clauses.push('issuetype in ("Test Execution", "Ejecución de pruebas")');
      } else if (params.listType === 'bugs') {
        clauses.push('issuetype in ("Bug", "Error", "Defecto", "Incidencia")');
      } else if (params.listType === 'open-only') {
        clauses.push('statusCategory != Done');
      }

      if (params.issueType && String(params.issueType).toUpperCase() !== 'ALL') {
        clauses.push(`issuetype = "${String(params.issueType).replace(/"/g, '')}"`);
      }

      if (params.status && String(params.status).toUpperCase() !== 'ALL') {
        clauses.push(`status = "${String(params.status).replace(/"/g, '')}"`);
      }

      if (params.searchText && String(params.searchText).trim()) {
        const cleanTxt = String(params.searchText).trim().replace(/"/g, '\\"');
        if (/^[A-Z][A-Z0-9]+-\d+$/i.test(cleanTxt)) {
          clauses.push(`key = "${cleanTxt.toUpperCase()}"`);
        } else {
          clauses.push(`summary ~ "${cleanTxt}"`);
        }
      }
    }
  }

  let finalJql = clauses.length > 0
    ? `${clauses.join(' AND ')} ORDER BY updated DESC`
    : 'ORDER BY updated DESC';

  const maxResults = Math.min(200, Math.max(10, Number(params.maxResults) || 60));
  const fieldsList = params.includeAllFields
    ? ['*all']
    : ['summary', 'status', 'issuetype', 'priority', 'assignee', 'updated', 'project', 'description'];

  let data;
  try {
    data = await runSearchJql(cfg, authScheme, finalJql, maxResults, fieldsList);
  } catch (jqlErr) {
    if (clauses.length === 0) {
      finalJql = 'key is not EMPTY ORDER BY updated DESC';
      data = await runSearchJql(cfg, authScheme, finalJql, maxResults, fieldsList);
    } else {
      throw jqlErr;
    }
  }

  const browseBase = getSiteBrowseBase(cfg.baseUrl);
  const issues = (data.issues || []).map(item => {
    const rawFields = item.fields || {};
    const { steps, stepsText } = extractTestSteps(rawFields, params.stepField);

    return {
      key: item.key,
      project: rawFields.project?.key || '',
      issueType: rawFields.issuetype?.name || '',
      summary: rawFields.summary || '',
      status: rawFields.status?.name || '',
      priority: rawFields.priority?.name || '',
      assignee: rawFields.assignee?.displayName || 'Sin asignar',
      updated: rawFields.updated || '',
      description: extractDescriptionText(rawFields.description),
      testSteps: steps,
      stepsText,
      url: `${browseBase}/browse/${item.key}`
    };
  });

  const reportedTotal = typeof data.total === 'number'
    ? data.total
    : (typeof data.issuesCount === 'number' ? data.issuesCount : issues.length);

  console.log(`[JIRA LIST] 📋 JQL: ${finalJql} | Devueltos: ${issues.length} (Total Jira: ${reportedTotal})`);
  logDiscoverySummary(issues);

  return {
    total: reportedTotal,
    jqlUsed: finalJql,
    authSchemeUsed: authScheme,
    discovered: {
      projects: [...new Set(issues.map(i => i.project).filter(Boolean))],
      issueTypes: [...new Set(issues.map(i => i.issueType).filter(Boolean))],
      statuses: [...new Set(issues.map(i => i.status).filter(Boolean))]
    },
    issues
  };
}

// Recupera los campos completos de un issue Jira por su clave.
async function fetchIssueRawFields(issueKey, creds = {}) {
  const cfg = { ...DEFAULT_JIRA_CONFIG, ...creds };
  const ping = await testJiraConnection(cfg, { log: false });
  const authScheme = ping.authSchemeUsed || 'Basic';
  const cleanKey = encodeURIComponent(String(issueKey || '').trim());
  const issue = await jiraRequest({
    ...cfg,
    apiPath: `issue/${cleanKey}`,
    method: 'GET',
    authScheme
  });

  const populatedFields = {};
  for (const [k, v] of Object.entries(issue.fields || {})) {
    if (v !== null && v !== undefined && v !== '') {
      populatedFields[k] = v;
    }
  }

  return {
    key: issue.key,
    populatedFields
  };
}

// Lee y analiza el cuerpo JSON de una petición HTTP heredada.
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

// Envía una respuesta JSON con el código HTTP indicado.
function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

// Crea un error de ruta que conserva el código HTTP que debe responderse.
function makeRouteError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

// Comprueba si el tipo Jira corresponde a un Test Case.
function isTestCaseIssueType(issueType) {
  return /^(test|test case|caso de prueba)$/i.test(String(issueType || '').trim());
}

// Busca Test Cases en QA_Library y aplica filtros de texto y tipo.
async function searchQaLibraryTestCases(searchText = '', issueType = '') {
  const query = String(searchText || '').trim();
  const issueKey = /^QAL-\d+$/i.test(query) ? query.toUpperCase() : '';
  const selectedIssueType = String(issueType || '').trim();
  if (selectedIssueType && selectedIssueType !== 'ALL' && !isTestCaseIssueType(selectedIssueType)) {
    throw makeRouteError(400, 'El tipo seleccionado no corresponde a un Test Case.');
  }

  const result = await queryJiraIssues({
    projectKey: issueKey ? '' : 'QAL',
    customJql: issueKey ? `project = "QAL" AND key = "${issueKey}"` : '',
    searchText: issueKey ? '' : query,
    issueType: selectedIssueType || 'ALL',
    maxResults: 50,
    silentPing: true
  });

  return {
    total: result.total,
    issues: result.issues
      .filter(issue =>
        issue.project.toUpperCase() === 'QAL' &&
        isTestCaseIssueType(issue.issueType) &&
        (!selectedIssueType || selectedIssueType === 'ALL' || issue.issueType === selectedIssueType)
      )
      .map(issue => ({
        key: issue.key,
        project: issue.project,
        issueType: issue.issueType,
        summary: issue.summary,
        status: issue.status,
        url: issue.url
      }))
  };
}

// Carga un Test Case de QA_Library y prepara sus pasos y borrador Gherkin.
async function fetchQaLibraryTestCase(issueKey) {
  const key = String(issueKey || '').trim().toUpperCase();
  if (!/^QAL-\d+$/.test(key)) {
    throw makeRouteError(400, 'Indica una clave de Test Case válida del proyecto QAL.');
  }

  const issue = await fetchIssueRawFields(key);
  const fields = issue.populatedFields;
  const projectKey = String(fields.project?.key || '').toUpperCase();
  const issueType = String(fields.issuetype?.name || '').trim();
  if (projectKey !== 'QAL' || !isTestCaseIssueType(issueType)) {
    throw makeRouteError(404, `${key} no es un Test Case de QA_Library (QAL).`);
  }

  const extracted = extractTestSteps(fields);
  const steps = extracted.steps.map(({ step, action, data, expected }) => ({
    step,
    action,
    data,
    expected
  }));
  if (steps.length === 0) {
    throw makeRouteError(422, `Jira no devolvió pasos Xray para ${key}. Comprueba que el TC tenga pasos y que la cuenta tenga permiso para leerlos.`);
  }

  const summary = extractDescriptionText(fields.summary) || String(fields.summary || key);
  const browseBase = getSiteBrowseBase(DEFAULT_JIRA_CONFIG.baseUrl);
  return {
    key,
    project: projectKey,
    issueType,
    summary,
    description: extractDescriptionText(fields.description),
    url: `${browseBase}/browse/${key}`,
    steps,
    gherkinDraft: createGherkinDraft({ issueKey: key, summary, steps })
  };
}

// Atiende las rutas HTTP del explorador Jira y la selección QA_Library.
async function handleJiraExplorerRoutes(req, res, urlParams) {
  if (urlParams.pathname === '/api/qa-library/test-cases/metadata' && req.method === 'GET') {
    try {
      const metadata = await fetchJiraMetadata({});
      if (!metadata.connectionOk) {
        throw makeRouteError(502, metadata.connectionWarning || 'No se pudo conectar con Jira.');
      }

      sendJson(res, 200, {
        ok: true,
        project: metadata.projects.find(project => project.key === 'QAL') || {
          key: 'QAL',
          name: 'QA_Library'
        },
        issueTypes: metadata.issueTypes.filter(isTestCaseIssueType)
      });
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message || 'No se pudieron cargar las opciones de QA_Library.' });
    }
    return true;
  }

  if (urlParams.pathname === '/api/qa-library/test-cases' && req.method === 'GET') {
    try {
      const result = await searchQaLibraryTestCases(
        urlParams.searchParams.get('q') || '',
        urlParams.searchParams.get('issueType') || ''
      );
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message || 'No se pudieron consultar los Test Cases de QA_Library.' });
    }
    return true;
  }

  const qaLibraryIssueMatch = urlParams.pathname.match(/^\/api\/qa-library\/test-cases\/([^/]+)$/);
  if (qaLibraryIssueMatch && req.method === 'GET') {
    try {
      const issueKey = decodeURIComponent(qaLibraryIssueMatch[1]);
      const testCase = await fetchQaLibraryTestCase(issueKey);
      sendJson(res, 200, { ok: true, testCase });
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message || 'No se pudo leer el Test Case de QA_Library.' });
    }
    return true;
  }

  if (urlParams.pathname === '/api/jira-explorer/defaults' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      baseUrl: DEFAULT_JIRA_CONFIG.baseUrl,
      userEmail: DEFAULT_JIRA_CONFIG.userEmail,
      apiToken: '',
      defaultProjects: DEFAULT_JIRA_CONFIG.defaultProjects
    });
    return true;
  }

  if (urlParams.pathname === '/api/jira-explorer/ping' && (req.method === 'GET' || req.method === 'POST')) {
    try {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const result = await testJiraConnection(body, { log: true });
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message || 'No se pudo conectar con Jira' });
    }
    return true;
  }

  if (urlParams.pathname === '/api/jira-explorer/metadata' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const meta = await fetchJiraMetadata(body);
      sendJson(res, 200, { ok: true, ...meta });
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'No se pudieron cargar los combos desde Jira' });
    }
    return true;
  }

  if (urlParams.pathname === '/api/jira-explorer/list' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await queryJiraIssues(body);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'Error consultando el listado de Jira' });
    }
    return true;
  }

  if (urlParams.pathname === '/api/jira-explorer/qas-generation-options' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const options = await fetchQasGenerationOptions(body);
      sendJson(res, 200, { ok: true, ...options });
    } catch (err) {
      sendJson(res, err.statusCode || 500, {
        ok: false,
        error: err.message || 'No se pudieron cargar las opciones de generación de QAS.'
      });
    }
    return true;
  }

  if (urlParams.pathname === '/api/jira-explorer/qas-generation-issues' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await fetchQasGenerationIssues(body);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, err.statusCode || 500, {
        ok: false,
        error: err.message || 'No se pudieron cargar las incidencias QAS.'
      });
    }
    return true;
  }

  if (urlParams.pathname === '/api/jira-explorer/qas-generation-related-issues' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await fetchQasRelatedIssues(body);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, err.statusCode || 500, {
        ok: false,
        error: err.message || 'No se pudieron cargar las tareas relacionadas con la solicitud QAS.'
      });
    }
    return true;
  }

  if (urlParams.pathname.startsWith('/api/jira-explorer/issue/') && req.method === 'GET') {
    try {
      const issueKey = urlParams.pathname.replace('/api/jira-explorer/issue/', '').replace(/\/raw$/, '');
      const rawData = await fetchIssueRawFields(issueKey);
      sendJson(res, 200, { ok: true, ...rawData });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message || 'No se pudo leer el detalle del TC' });
    }
    return true;
  }

  return false;
}

module.exports = {
  handleJiraExplorerRoutes,
  testJiraConnection,
  queryJiraIssues,
  fetchJiraMetadata,
  fetchQasGenerationOptions,
  fetchQasGenerationIssues,
  buildQasGenerationJql,
  fetchQasRelatedIssues,
  buildQasRelatedIssuesJql,
  fetchIssueRawFields,
  searchQaLibraryTestCases,
  fetchQaLibraryTestCase
};