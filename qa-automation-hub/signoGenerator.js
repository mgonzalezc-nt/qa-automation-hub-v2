const fs = require('fs');
const path = require('path');
const { parseApprovedGherkin } = require('./gherkinAutomation');

// Extrae una URL del Gherkin o usa la dirección predeterminada.
function extractTargetUrl(content, fallbackUrl = 'https://pre.notariado.org/') {
  const match = String(content || '').match(/https?:\/\/[^\s"'<>|,;]+/i);
  if (!match) return fallbackUrl;
  return match[0].replace(/[.)\]}]+$/, '');
}

// Construye una clave normalizada para detectar pasos duplicados.
function buildStepSignature(prefijo, cleanPaso) {
  return `${prefijo}::${cleanPaso.toLowerCase()}`;
}

// Traduce un paso Gherkin a una definición Playwright reproducible.
function generarPasoDeterminista(step, index, targetUrl, seenSignatures) {
  const pasoText = `${step.keyword} ${step.text}`;
  const datosCol = step.data || '';

  let prefijo = 'Cuando';
  const lower = pasoText.toLowerCase();
  if (lower.startsWith('dado') || lower.includes('accedo') || lower.includes('acceder') || lower.includes('portal') || lower.includes('url')) {
    prefijo = 'Dado';
  } else if (
    lower.startsWith('entonces') ||
    lower.includes('se accede') ||
    lower.includes('se despliega') ||
    lower.includes('se muestra') ||
    lower.includes('se completa') ||
    lower.includes('aparece') ||
    lower.includes('el sistema')
  ) {
    prefijo = 'Entonces';
  }
  if (step.keyword) {
    const keyword = String(step.keyword).toLowerCase();
    if (keyword === 'dado') prefijo = 'Dado';
    else if (keyword === 'cuando') prefijo = 'Cuando';
    else if (keyword === 'entonces') prefijo = 'Entonces';
  }

  const finalStepText = String(step.text || '').trim() || `Paso automatizado ${index + 1}`;
  const stepNum = String(index + 1).padStart(2, '0');
  const safeName = finalStepText.slice(0, 30).replace(/[^a-zA-Z0-9]/g, '_');

  const snippetCaptura = `
  await page.waitForTimeout(600);
  const screenshotDir = path.join(process.cwd(), 'screenshots');
  if (!fs.existsSync(screenshotDir)) {
    fs.mkdirSync(screenshotDir, { recursive: true });
  }
  await page.screenshot({ path: path.join(screenshotDir, \`Paso_${stepNum}_${safeName}.png\`), fullPage: false }).catch(() => {});`;

  let accionPlaywright = `  await page.waitForTimeout(800);`;

  if (lower.includes('acceder') || lower.includes('portal') || lower.includes('url') || lower.includes('plataforma')) {
    accionPlaywright = `
  const urlToOpen = process.env.TARGET_URL || process.env.APP_URL || process.env.SIGNO_URL || ${JSON.stringify(targetUrl)};
  await page.goto(urlToOpen, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(1500);
  const cookieBtn = page.locator('button:has-text("Aceptar"), button:has-text("Aceptar todas"), button:has-text("Accept")').first();
  if (await cookieBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await cookieBtn.click({ force: true }).catch(() => {});
  }
  const userInput = page.locator('input[name="username"], input[id*="user"], input[name="j_username"], input[type="email"]').first();
  if (await userInput.isVisible({ timeout: 2000 }).catch(() => false) && process.env.APP_USER) {
    await userInput.fill(process.env.APP_USER);
    const passInput = page.locator('input[type="password"], input[name="j_password"]').first();
    if (await passInput.isVisible()) await passInput.fill(process.env.APP_PASS || '');
    const loginBtn = page.locator('button[type="submit"], button:has-text("Entrar"), button:has-text("Acceder")').first();
    if (await loginBtn.isVisible()) await loginBtn.click({ force: true });
  }
  await page.waitForTimeout(1500);`;
  } else if (lower.includes('clic') || lower.includes('botón') || lower.includes('pulsar') || lower.includes('marcar') || lower.includes('check')) {
    const quotedMatch = pasoText.match(/["*_]([^"*_]+)["*_]/);
    const labelTarget = quotedMatch ? quotedMatch[1].trim() : '';
    accionPlaywright = labelTarget
      ? `
  await page.waitForTimeout(600);
  const targetEl = page.locator('button, a, label, input[type="checkbox"], [role="button"]').filter({ hasText: ${JSON.stringify(labelTarget)} }).first();
  if (await targetEl.isVisible({ timeout: 3000 }).catch(() => false)) {
    await targetEl.click({ force: true });
  }
  await page.waitForTimeout(1000);`
      : `
  await page.waitForTimeout(600);
  const genericBtn = page.locator('button, a, input[type="checkbox"]').first();
  if (await genericBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
    await genericBtn.click({ force: true }).catch(() => {});
  }
  await page.waitForTimeout(1000);`;
  } else if (lower.includes('informar') || lower.includes('introducir') || lower.includes('escribir') || lower.includes('seleccionar')) {
    const sampleValue = datosCol || 'valor_prueba';
    accionPlaywright = `
  await page.waitForTimeout(600);
  const field = page.locator('input:visible:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea:visible, select:visible').first();
  if (await field.isVisible({ timeout: 3000 }).catch(() => false)) {
    await field.click({ force: true });
    await field.fill(${JSON.stringify(sampleValue)}).catch(() => {});
    await page.keyboard.press('Tab').catch(() => {});
  }
  await page.waitForTimeout(1000);`;
  } else if (lower.includes('adjuntar') || lower.includes('fichero') || lower.includes('pdf')) {
    accionPlaywright = `
  await page.waitForTimeout(600);
  const filePath = path.join(process.cwd(), 'documento_prueba.pdf');
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '%PDF-1.4\\n1 0 obj\\n<< /Type /Catalog >>\\nendobj\\nxref\\n0 1\\ntrailer\\n<< /Root 1 0 R >>\\nstartxref\\n9\\n%%EOF');
  }
  const fileInput = page.locator('input[type="file"]').first();
  if (await fileInput.count() > 0) {
    await fileInput.setInputFiles(filePath).catch(() => {});
  }
  await page.waitForTimeout(1000);`;
  }

  accionPlaywright += snippetCaptura;

  const keywordFunc = prefijo === 'Dado' ? 'Given' : prefijo === 'Entonces' ? 'Then' : 'When';
  const signature = buildStepSignature(prefijo, finalStepText);
  const isDuplicate = seenSignatures.has(signature);
  seenSignatures.add(signature);

  return {
    stepContent: isDuplicate
      ? null
      : `// Paso ${index + 1}: ${finalStepText}\n${keywordFunc}(${JSON.stringify(finalStepText)}, async function () {\n${accionPlaywright}\n});`
  };
}

// Monta el archivo de pasos con los hooks de inicio y cierre de Playwright.
function buildStepFile(stepBlocks) {
  return (
    `const { Given, When, Then, Before, After, setDefaultTimeout } = require('@cucumber/cucumber');\n` +
    `const { chromium } = require('playwright');\n` +
    `const fs = require('fs');\n` +
    `const path = require('path');\n\n` +
    `setDefaultTimeout(60 * 1000);\n\n` +
    `let browser, context, page;\n\n` +
    `Before(async function () {\n` +
    `  fs.mkdirSync(path.join(process.cwd(), 'screenshots'), { recursive: true });\n` +
    `  fs.mkdirSync(path.join(process.cwd(), 'reports'), { recursive: true });\n\n` +
    `  browser = await chromium.launch({\n` +
    `    headless: process.env.HEADLESS !== 'false',\n` +
    `    slowMo: Number(process.env.SLOW_MO) || 250,\n` +
    `    channel: 'chrome',\n` +
    `    args: ['--start-maximized', '--window-size=1440,900']\n` +
    `  });\n\n` +
    `  context = await browser.newContext({\n` +
    `    ignoreHTTPSErrors: true,\n` +
    `    viewport: { width: 1440, height: 900 },\n` +
    `    deviceScaleFactor: 1\n` +
    `  });\n\n` +
    `  page = await context.newPage();\n` +
    `});\n\n` +
    `After(async function () {\n` +
    `  if (browser) await browser.close().catch(() => {});\n` +
    `});\n\n` +
    stepBlocks.join('\n\n') + '\n'
  );
}

// Valida el Gherkin y devuelve los archivos feature y step generados.
function generateSignoAutomationsFromGherkin({ gherkinContent, moduleName }) {
  const parsed = parseApprovedGherkin(gherkinContent);
  const targetUrl = extractTargetUrl(gherkinContent);
  const seenSignatures = new Set();
  const stepBlocks = parsed.steps
    .map((step, index) => generarPasoDeterminista(step, index, targetUrl, seenSignatures).stepContent)
    .filter(Boolean);

  return {
    featureContent: parsed.featureContent,
    stepContent: buildStepFile(stepBlocks),
    moduleName: moduleName || 'Automatización Web'
  };
}

module.exports = { generateSignoAutomationsFromGherkin };