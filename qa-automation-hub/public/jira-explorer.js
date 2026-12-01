// Mantiene privado el estado y las funciones del explorador de Jira.
(function () {
  const state = {
    defaults: null,
    metadata: null,
    issues: []
  };

  // Escapa texto dinámico antes de insertarlo en el HTML.
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    }[ch]));
  }

  // Añade los estilos del explorador si todavía no están en la página.
  function injectStyles() {
    if (document.getElementById('jiraExplorerStyles')) return;
    const style = document.createElement('style');
    style.id = 'jiraExplorerStyles';
    style.textContent = `
      .jex-overlay {
        display: none; position: fixed; inset: 0;
        background: rgba(5, 8, 17, 0.86); backdrop-filter: blur(5px);
        z-index: 450; padding: 24px; overflow-y: auto;
        justify-content: center; align-items: flex-start;
      }
      .jex-overlay.open { display: flex; }
      .jex-dialog {
        background: var(--surface, #131d31);
        border: 1px solid var(--border, #223354);
        color: var(--text, #f1f5f9);
        border-radius: 16px;
        max-width: 1120px; width: 100%;
        padding: 24px;
        display: flex; flex-direction: column; gap: 16px;
        box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.55);
      }
      .jex-header {
        display: flex; justify-content: space-between; align-items: center;
        border-bottom: 1px solid var(--border, #223354); padding-bottom: 12px; gap: 12px;
      }
      .jex-creds-box {
        background: var(--bg, #090d16);
        border: 1px solid var(--border, #223354);
        border-radius: 10px; padding: 12px;
      }
      .jex-creds-grid {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 10px; margin-top: 10px;
      }
      .jex-combos-grid {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
        gap: 12px; align-items: end;
      }
      .jex-field { display: flex; flex-direction: column; gap: 5px; }
      .jex-field label { font-size: 0.76rem; color: var(--muted, #8b9bb4); font-weight: 600; }
      .jex-field select, .jex-field input {
        background: var(--bg, #090d16);
        border: 1px solid var(--border, #223354);
        color: var(--text, #f1f5f9);
        padding: 8px 10px; border-radius: 8px; font-size: 0.84rem; outline: none;
      }
      .jex-field select:focus, .jex-field input:focus { border-color: var(--primary, #3b82f6); }
      .jex-toolbar {
        display: flex; justify-content: space-between; align-items: center;
        gap: 10px; flex-wrap: wrap;
      }
      .jex-table-wrap {
        max-height: 400px; overflow: auto;
        border: 1px solid var(--border, #223354); border-radius: 10px;
      }
      .jex-table { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
      .jex-table th, .jex-table td {
        padding: 10px 12px; border-bottom: 1px solid var(--border, #223354);
        text-align: left; vertical-align: middle;
      }
      .jex-table th {
        position: sticky; top: 0; z-index: 2;
        background: var(--surface-hover, #1b2845); font-weight: 700;
      }
      .jex-table tr:hover td { background: rgba(59, 130, 246, 0.06); }
      .jex-pill {
        display: inline-block; padding: 2px 8px; border-radius: 999px;
        font-size: 0.72rem; font-weight: 700;
        background: rgba(59, 130, 246, 0.14); color: var(--primary, #3b82f6);
        border: 1px solid rgba(59, 130, 246, 0.3);
      }
      .jex-link { color: var(--primary, #3b82f6); font-weight: 700; text-decoration: none; }
      .jex-link:hover { text-decoration: underline; }
    `;
    document.head.appendChild(style);
  }

  // Crea el modal y los controles necesarios para el explorador.
  function ensureModalDom() {
    if (document.getElementById('jiraExplorerModal')) return;
    const modal = document.createElement('div');
    modal.id = 'jiraExplorerModal';
    modal.className = 'jex-overlay';
    modal.innerHTML = `
      <div class="jex-dialog" role="dialog" aria-modal="true" aria-labelledby="jexModalTitle">
        <div class="jex-header">
          <div>
            <h2 id="jexModalTitle" style="margin:0; font-size:1.2rem; font-weight:700;">📋 Explorador de Listados de Jira</h2>
            <div style="font-size:0.8rem; color:var(--muted);">Selecciona proyecto, tipo de listado, filtro o estado en tus combos</div>
          </div>
          <button class="btn-sec" id="jexCloseBtn">✕ Cerrar</button>
        </div>

        <details class="jex-creds-box">
          <summary style="cursor:pointer; font-size:0.82rem; font-weight:600; color:var(--muted);">
            🔑 Conexión API Jira (<span id="jexConnLabel">https://int-jira.ctnotariado.com</span>)
          </summary>
          <div class="jex-creds-grid">
            <div class="jex-field">
              <label>URL Jira</label>
              <input type="text" id="jexBaseUrl">
            </div>
            <div class="jex-field">
              <label>Usuario / Service Account</label>
              <input type="text" id="jexUserEmail">
            </div>
            <div class="jex-field">
              <label>Token API</label>
              <input type="password" id="jexApiToken">
            </div>
          </div>
          <div style="margin-top:10px; display:flex; justify-content:flex-end;">
            <button class="btn-sec" id="jexReloadCombosBtn">↻ Recargar opciones de combos</button>
          </div>
        </details>

        <div class="jex-combos-grid">
          <div class="jex-field">
            <label>1. Proyecto Jira</label>
            <select id="jexProjectCombo">
              <option value="ALL">QAT + QAS (Ambos)</option>
              <option value="QAT">QAT</option>
              <option value="QAS">QAS</option>
            </select>
          </div>

          <div class="jex-field">
            <label>2. Listado / Vista</label>
            <select id="jexListCombo">
              <optgroup label="Listados rápidos">
                <option value="all">Todos los elementos</option>
                <option value="test-cases">Test Cases (Casos de prueba)</option>
                <option value="test-plans">Test Plans (Planes de prueba)</option>
                <option value="test-executions">Test Executions (Ejecuciones)</option>
                <option value="bugs">Bugs / Defectos</option>
                <option value="open-only">Pendientes / Abiertos</option>
              </optgroup>
              <optgroup label="Filtros guardados en Jira" id="jexSavedFiltersGroup"></optgroup>
            </select>
          </div>

          <div class="jex-field">
            <label>3. Tipo de incidencia</label>
            <select id="jexIssueTypeCombo">
              <option value="ALL">Todos los tipos</option>
            </select>
          </div>

          <div class="jex-field">
            <label>4. Estado</label>
            <select id="jexStatusCombo">
              <option value="ALL">Todos los estados</option>
            </select>
          </div>

          <div class="jex-field">
            <label>5. Buscar texto o clave</label>
            <input type="text" id="jexSearchInput" placeholder="Ej. QAT-12, ITP, firma...">
          </div>

          <div class="jex-field">
            <button class="btn-primary-action" id="jexLoadListBtn" style="width:100%;">🔍 Mostrar listado</button>
          </div>
        </div>

        <div class="jex-toolbar">
          <div id="jexStatusBanner" style="font-size:0.82rem; color:var(--muted);">Listo para consultar Jira.</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button class="btn-save" id="jexExportCsvBtn" disabled>📥 Exportar listado CSV</button>
          </div>
        </div>

        <div id="jexResultsContainer"></div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeExplorer();
    });
    document.getElementById('jexCloseBtn').addEventListener('click', closeExplorer);
    document.getElementById('jexReloadCombosBtn').addEventListener('click', loadCombosFromJira);
    document.getElementById('jexLoadListBtn').addEventListener('click', loadIssuesList);
    document.getElementById('jexExportCsvBtn').addEventListener('click', exportCurrentListCsv);

    ['jexProjectCombo', 'jexListCombo', 'jexIssueTypeCombo', 'jexStatusCombo'].forEach(id => {
      document.getElementById(id).addEventListener('change', loadIssuesList);
    });
    document.getElementById('jexSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loadIssuesList();
    });
  }

  // Recoge las credenciales Jira introducidas en el formulario.
  function getCredsFromInputs() {
    return {
      baseUrl: document.getElementById('jexBaseUrl').value.trim(),
      userEmail: document.getElementById('jexUserEmail').value.trim(),
      apiToken: document.getElementById('jexApiToken').value.trim()
    };
  }

  // Carga la configuración predeterminada del explorador desde el servidor.
  async function ensureDefaultsLoaded() {
    if (state.defaults) return;
    const res = await fetch('/api/jira-explorer/defaults');
    const data = await res.json();
    state.defaults = data;
    document.getElementById('jexBaseUrl').value = data.baseUrl || '';
    document.getElementById('jexUserEmail').value = data.userEmail || '';
    document.getElementById('jexApiToken').value = data.apiToken || '';
    document.getElementById('jexConnLabel').innerText = data.baseUrl || '';
  }

  // Carga proyectos y tipos de issue para los filtros del explorador.
  async function loadCombosFromJira() {
    const banner = document.getElementById('jexStatusBanner');
    banner.innerText = 'Cargando opciones de combos desde Jira...';

    try {
      const creds = getCredsFromInputs();
      document.getElementById('jexConnLabel').innerText = creds.baseUrl;

      const res = await fetch('/api/jira-explorer/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(creds)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error cargando combos');

      state.metadata = data;

      const projCombo = document.getElementById('jexProjectCombo');
      const prevProj = projCombo.value;
      projCombo.innerHTML = `<option value="ALL">QAT + QAS (Por defecto)</option>` +
        (data.projects || []).map(p => `<option value="${esc(p.key)}">${esc(p.key)} — ${esc(p.name)}</option>`).join('');
      if ([...projCombo.options].some(o => o.value === prevProj)) projCombo.value = prevProj;

      const filtersGroup = document.getElementById('jexSavedFiltersGroup');
      filtersGroup.innerHTML = (data.savedFilters || []).map(f =>
        `<option value="filter:${esc(f.id)}" data-jql="${esc(f.jql)}">⭐ ${esc(f.name)}</option>`
      ).join('');

      const typeCombo = document.getElementById('jexIssueTypeCombo');
      typeCombo.innerHTML = `<option value="ALL">Todos los tipos</option>` +
        (data.issueTypes || []).map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');

      const statusCombo = document.getElementById('jexStatusCombo');
      statusCombo.innerHTML = `<option value="ALL">Todos los estados</option>` +
        (data.statuses || []).map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');

      banner.innerText = data.connectionWarning
        ? `Aviso de conexión: ${data.connectionWarning}`
        : 'Combos sincronizados con Jira.';
    } catch (err) {
      banner.innerText = `Error: ${err.message}`;
    }
  }

  // Busca en Jira los issues que coinciden con los filtros seleccionados.
  async function loadIssuesList() {
    const banner = document.getElementById('jexStatusBanner');
    const container = document.getElementById('jexResultsContainer');
    const loadBtn = document.getElementById('jexLoadListBtn');
    const exportBtn = document.getElementById('jexExportCsvBtn');

    const listCombo = document.getElementById('jexListCombo');
    const selectedOpt = listCombo.options[listCombo.selectedIndex];
    const listVal = listCombo.value;
    const customJql = listVal.startsWith('filter:') ? (selectedOpt.getAttribute('data-jql') || '') : '';

    const payload = {
      ...getCredsFromInputs(),
      projectKey: document.getElementById('jexProjectCombo').value,
      listType: listVal.startsWith('filter:') ? 'all' : listVal,
      customJql,
      issueType: document.getElementById('jexIssueTypeCombo').value,
      status: document.getElementById('jexStatusCombo').value,
      searchText: document.getElementById('jexSearchInput').value.trim(),
      maxResults: 60
    };

    loadBtn.disabled = true;
    exportBtn.disabled = true;
    banner.innerText = 'Consultando listado en Jira...';

    try {
      const res = await fetch('/api/jira-explorer/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      loadBtn.disabled = false;

      if (!res.ok) {
        banner.innerText = data.error || 'No se pudo obtener el listado';
        container.innerHTML = '';
        return;
      }

      state.issues = data.issues || [];
      exportBtn.disabled = state.issues.length === 0;
      banner.innerText = `Mostrando ${state.issues.length} de ${data.total} elementos · JQL: ${data.jqlUsed}`;

      if (!state.issues.length) {
        container.innerHTML = `<div style="padding:24px; text-align:center; color:var(--muted); border:1px dashed var(--border); border-radius:10px;">No hay elementos en Jira para la combinación seleccionada.</div>`;
        return;
      }

      container.innerHTML = `
        <div class="jex-table-wrap">
          <table class="jex-table">
            <thead>
              <tr>
                <th>Clave</th>
                <th>Proyecto</th>
                <th>Tipo</th>
                <th>Resumen</th>
                <th>Estado</th>
                <th>Asignado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${state.issues.map((item, idx) => `
                <tr>
                  <td><a class="jex-link" href="${esc(item.url)}" target="_blank" rel="noopener">${esc(item.key)}</a></td>
                  <td><span class="jex-pill">${esc(item.project)}</span></td>
                  <td>${esc(item.issueType)}</td>
                  <td>${esc(item.summary)}</td>
                  <td><strong>${esc(item.status)}</strong></td>
                  <td style="color:var(--muted);">${esc(item.assignee)}</td>
                  <td>
                    ${item.project === 'QAL' && /^(test|test case|caso de prueba)$/i.test(item.issueType)
                      ? `<button class="btn-sec" data-jex-import="${idx}" title="Seleccionar este Test Case de QA_Library">✨ Crear automatización</button>`
                      : ''}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;

      container.querySelectorAll('[data-jex-import]').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-jex-import'));
          sendIssueToBddImporter(state.issues[idx]);
        });
      });
    } catch (err) {
      loadBtn.disabled = false;
      banner.innerText = `Error de red: ${err.message}`;
    }
  }

  // Envía el issue elegido al flujo de importación BDD del dashboard.
  function sendIssueToBddImporter(issue) {
    if (!issue || issue.project !== 'QAL' || !/^(test|test case|caso de prueba)$/i.test(issue.issueType)) return;
    closeExplorer();
    if (typeof window.openImportModal === 'function') {
      window.openImportModal(issue.key);
    }
  }

  // Descarga como CSV la lista de issues visible.
  function exportCurrentListCsv() {
    if (!state.issues.length) return;
    const header = 'Clave,Proyecto,Tipo,Estado,Resumen,Asignado,URL';
    const rows = state.issues.map(it =>
      [it.key, it.project, it.issueType, it.status, it.summary, it.assignee, it.url]
        .map(v => `"${String(v ?? '').replace(/"/g, '""')}"`)
        .join(',')
    );
    const blob = new Blob(['\uFEFF' + [header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `listado-jira-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
  }

  // Inicializa y abre el explorador cargando configuración y resultados.
  async function openExplorer() {
    injectStyles();
    ensureModalDom();
    document.getElementById('jiraExplorerModal').classList.add('open');
    await ensureDefaultsLoaded();
    if (!state.metadata) {
      await loadCombosFromJira();
    }
    await loadIssuesList();
  }

  // Cierra el modal del explorador de Jira.
  function closeExplorer() {
    const modal = document.getElementById('jiraExplorerModal');
    if (modal) modal.classList.remove('open');
  }

})();