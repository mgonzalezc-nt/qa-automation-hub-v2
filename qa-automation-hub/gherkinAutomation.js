const STEP_KEYWORDS = [
  [/^(?:Dado|Given)\s+/i, 'Dado'],
  [/^(?:Cuando|When)\s+/i, 'Cuando'],
  [/^(?:Entonces|Then)\s+/i, 'Entonces'],
  [/^(?:Y|And)\s+/i, 'Y'],
  [/^(?:Pero|But)\s+/i, 'Pero']
];

// Normaliza un valor para que ocupe una sola línea en Gherkin.
function singleLine(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Separa una palabra clave Gherkin reconocida del texto del paso.
function splitKeyword(value, fallbackKeyword) {
  const text = singleLine(value);
  for (const [pattern, keyword] of STEP_KEYWORDS) {
    if (pattern.test(text)) {
      return { keyword, text: text.replace(pattern, '').trim() };
    }
  }
  return { keyword: fallbackKeyword, text };
}

// Escapa barras y comillas para insertar datos dentro de una cadena Gherkin.
function escapeGherkinString(value) {
  return singleLine(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// Genera un borrador en español a partir de los pasos de un Test Case de Jira.
function createGherkinDraft({ issueKey, summary, steps }) {
  const key = singleLine(issueKey).toUpperCase();
  const title = singleLine(summary) || key;
  if (!/^QAL-\d+$/i.test(key)) throw new Error('El Test Case debe pertenecer al proyecto QAL.');
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('El Test Case no contiene pasos para generar el Gherkin.');
  }

  const lines = [
    '# language: es',
    '',
    `Característica: ${title}`,
    '',
    `  Escenario: ${key} - ${title}`
  ];

  for (const step of steps) {
    const action = splitKeyword(step.action, 'Cuando');
    const data = singleLine(step.data);
    if (action.text) {
      const dataSuffix = data ? ` con los datos "${escapeGherkinString(data)}"` : '';
      lines.push(`    ${action.keyword} ${action.text}${dataSuffix}`);
    }

    const expected = splitKeyword(step.expected, 'Entonces');
    if (expected.text) lines.push(`    ${expected.keyword} ${expected.text}`);
  }

  if (lines.length === 5) {
    throw new Error('El Test Case no contiene acciones ni resultados esperados.');
  }

  return `${lines.join('\n')}\n`;
}

// Valida el Gherkin aprobado y extrae sus pasos para generar la automatización.
function parseApprovedGherkin(content) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('El Gherkin aprobado está vacío.');
  }
  if (content.length > 50000) throw new Error('El Gherkin no puede superar los 50.000 caracteres.');

  const normalized = content.replace(/\r\n?/g, '\n').trim();
  if (!/^\s*#\s*language:\s*es\s*$/im.test(normalized)) {
    throw new Error('Conserva la declaración «# language: es» en el Gherkin.');
  }
  if (!/^\s*Característica\s*:/im.test(normalized)) {
    throw new Error('El Gherkin debe contener una línea «Característica:».');
  }
  if (!/^\s*(?:Escenario|Esquema del escenario)\s*:/im.test(normalized)) {
    throw new Error('El Gherkin debe contener al menos un «Escenario:».');
  }

  const steps = [];
  for (const line of normalized.split('\n')) {
    const match = line.match(/^\s*(Dado|Cuando|Entonces|Y|Pero)\s+(.+?)\s*$/i);
    if (!match) continue;

    const keyword = splitKeyword(match[0], 'Cuando').keyword;
    const stepText = match[2].trim();
    if (!stepText) throw new Error('Hay un paso Gherkin sin descripción.');

    const dataMatch = stepText.match(/\s+con los datos "((?:\\.|[^"\\])*)"\s*$/i);
    const data = dataMatch
      ? dataMatch[1].replace(/\\(["\\])/g, '$1')
      : '';

    steps.push({ keyword, text: stepText, data });
  }

  if (steps.length === 0) {
    throw new Error('Añade al menos un paso en español: Dado, Cuando, Entonces, Y o Pero.');
  }

  return { featureContent: `${normalized}\n`, steps };
}

module.exports = { createGherkinDraft, parseApprovedGherkin };
