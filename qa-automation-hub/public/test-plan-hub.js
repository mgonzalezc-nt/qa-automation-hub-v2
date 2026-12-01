// Aísla el estado y las funciones del Hub para no contaminar el ámbito global.
(function () {
  const tpState = {
    activeView: 'home',
    plans: [],
    stats: { totalPlans: 0, draftPlans: 0, confirmedPlans: 0, totalCases: 0, learningCount: 0 },
    editingPlan: null,
    selectedTcIndex: 0,
    activeTcDetailsCollapsed: false,
    expandedModalTcSteps: [],
    tcSidebarCollapsed: false,
    jiraCreds: null,
    pickerIssues: [],
    generationMetadata: null,
    testPlanFilters: { search: '', status: '', project: '' },
    testPlanFilters: { search: '', status: '', project: '' }
  };

  // Escapa texto antes de insertarlo en el HTML generado.
  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[m]));
  }

  // Devuelve una URL externa segura para mostrar como enlace.
  function safeExternalUrl(value) {
    try {
      const url = new URL(String(value || '').trim());
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch {
      return '';
    }
  }

  // Muestra una notificación mediante el dashboard o el mecanismo local.
  function notify(msg, type = 'info') {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type);
    } else {
      console.log(`[TP-HUB:${type}]`, msg);
    }
  }

  // Oculta el token y deja visibles solo algunos caracteres de referencia.
  function maskToken(tok) {
    const s = String(tok || '').trim();
    if (!s) return '(vacío)';
    if (s.length <= 10) return `${s.slice(0, 2)}***`;
    return `${s.slice(0, 6)}...${s.slice(-4)} (len=${s.length})`;
  }

  // Indica si el plan ya se ha enviado o vinculado con Jira.
  function isPlanSent(plan) {
    if (!plan) return false;
    const st = String(plan.status || '').trim().toLowerCase();
    return st === 'enviada' || st === 'confirmed' || Boolean(plan.jiraTestPlanKey || plan.jiraIssueKey);
  }

  // Obtiene la clave Jira asociada a un Test Plan.
  function getPlanJiraKey(plan) {
    return plan?.jiraTestPlanKey || plan?.jiraIssueKey || '';
  }

  // Obtiene la clave Jira de un caso de prueba.
  function getCaseJiraKey(tc) {
    return tc?.jiraKey || tc?.jiraIssueKey || '';
  }

  // Ajusta la altura de un textarea a su contenido.
  function autoResizeTextarea(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 36)}px`;
  }

  // Ajusta los campos de texto de los pasos dentro de una cuadrícula.
  function resizeStepTextareas(fieldsGrid) {
    const textareas = Array.from(fieldsGrid?.querySelectorAll('textarea.tp-auto-ta') || []);
    if (!textareas.length) return;

    textareas.forEach((textarea) => {
      textarea.style.height = 'auto';
    });
    const maxHeight = Math.max(36, ...textareas.map((textarea) => textarea.scrollHeight));
    textareas.forEach((textarea) => {
      textarea.style.height = `${maxHeight}px`;
    });
  }

  // Recalcula la altura de todos los textareas del modal activo.
  function resizeAllModalTextareas() {
    const body = document.getElementById('modalBody');
    if (!body) return;
    body.querySelectorAll('textarea.tp-auto-ta').forEach(autoResizeTextarea);
    body.querySelectorAll('.tp-step-fields-grid').forEach(resizeStepTextareas);
  }

  // Expone el autoajuste para los campos generados dinámicamente.
  window.tpAutoResize = function (el) {
    autoResizeTextarea(el);
  };

  // Resuelve y cachea las credenciales Jira usadas por las operaciones del Hub.
  async function resolveJiraCreds(forceRefresh = false) {
    const domUrl = document.getElementById('jexBaseUrl')?.value?.trim();
    const domEmail = document.getElementById('jexUserEmail')?.value?.trim();
    const domToken = document.getElementById('jexApiToken')?.value?.trim();

    if (!forceRefresh && domUrl && domEmail && domToken) {
      tpState.jiraCreds = { baseUrl: domUrl, userEmail: domEmail, apiToken: domToken };
      return tpState.jiraCreds;
    }

    const res = await fetch('/api/jira-explorer/defaults');
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'No se pudo obtener la configuración de Jira');
    }

    tpState.jiraCreds = {
      baseUrl: (domUrl || data.baseUrl || '').trim(),
      userEmail: (domEmail || data.userEmail || '').trim(),
      apiToken: (domToken || data.apiToken || '').trim()
    };
    return tpState.jiraCreds;
  }

  // Devuelve referencias a los elementos compartidos del modal.
  function getModalEls() {
    return {
      modal: document.getElementById('modal'),
      title: document.getElementById('modalTitle'),
      body: document.getElementById('modalBody')
    };
  }

  // Activa o desactiva el formato ancho del modal genérico.
  function setWideModalMode(isWide) {
    const modal = document.getElementById('modal');
    if (!modal) return;
    modal.classList.toggle('tp-modal-wide', Boolean(isWide));
  }

  // Configura y abre el modal genérico con título, contenido y ancho opcional.
  function openGenericModal(titleText, bodyHtml, { wide = false } = {}) {
    const { modal, title, body } = getModalEls();
    if (!modal || !title || !body) {
      notify('No se encontró #modal en index.html', 'error');
      return false;
    }
    setWideModalMode(wide);
    title.innerText = titleText;
    body.innerHTML = bodyHtml;
    modal.classList.add('open');
    return true;
  }

  // Cierra el modal genérico y restaura el comportamiento del dashboard.
  function closeGenericModal() {
    setWideModalMode(false);
    if (typeof window.closeModal === 'function') {
      window.closeModal();
      return;
    }
    const modal = document.getElementById('modal');
    if (modal) modal.classList.remove('open');
  }

  // Añade una sola vez los estilos propios del Hub de Test Plans.
  function injectStyles() {
    if (document.getElementById('tpHubStyles')) return;
    const style = document.createElement('style');
    style.id = 'tpHubStyles';
    style.textContent = `
      .view-switcher {
        display: inline-flex;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 3px;
        gap: 4px;
      }
      .view-tab-btn {
        background: transparent;
        color: var(--muted);
        padding: 6px 12px;
        border-radius: 7px;
        font-size: 0.82rem;
        font-weight: 700;
      }
      .view-tab-btn.active {
        background: var(--primary);
        color: #fff;
      }
      #homeDashboardView {
        max-width: 1680px;
        margin: 0 auto;
      }
      .home-dashboard {
        display: flex;
        flex-direction: column;
        gap: 22px;
      }
      .home-dashboard-section {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .home-section-heading {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }
      .home-section-heading h2 {
        margin: 0;
        font-size: 1.05rem;
        letter-spacing: -0.02em;
      }
      .home-section-heading p {
        margin: 4px 0 0;
        color: var(--muted);
        font-size: 0.78rem;
      }
      .home-kpi-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(215px, 1fr));
        gap: 14px;
      }
      .home-kpi-grid .kpi-card {
        min-height: 164px;
        margin: 0;
      }
      .home-kpi-card {
        --home-kpi-accent: var(--primary);
        position: relative;
        gap: 9px;
        padding: 17px 19px 15px;
        border-radius: 17px;
        background:
          radial-gradient(ellipse at 100% 0%, color-mix(in srgb, var(--home-kpi-accent) 15%, transparent), transparent 58%),
          linear-gradient(145deg, color-mix(in srgb, var(--surface) 97%, var(--home-kpi-accent)), var(--surface));
      }
      .home-kpi-card::after {
        left: 19px;
        width: 48px;
        background: var(--home-kpi-accent);
      }
      .home-kpi-card.tone-run { --home-kpi-accent: var(--run); }
      .home-kpi-card.tone-pass { --home-kpi-accent: var(--pass); }
      .home-kpi-card.tone-fail { --home-kpi-accent: var(--fail); }
      .home-kpi-card.tone-plans { --home-kpi-accent: var(--primary); }
      .home-kpi-card.tone-draft { --home-kpi-accent: var(--warn); }
      .home-kpi-card.tone-sent { --home-kpi-accent: var(--pass); }
      .home-kpi-head,
      .home-kpi-details {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .home-kpi-head {
        min-height: 34px;
      }
      .home-kpi-icon {
        display: grid;
        width: 34px;
        height: 34px;
        place-items: center;
        border: 1px solid color-mix(in srgb, var(--home-kpi-accent) 35%, var(--border));
        border-radius: 11px;
        background: color-mix(in srgb, var(--home-kpi-accent) 14%, var(--surface));
        color: var(--home-kpi-accent);
        font-size: 1rem;
        font-weight: 850;
      }
      .home-kpi-context {
        color: var(--muted);
        font-size: 0.7rem;
        font-weight: 650;
        text-align: right;
      }
      .home-kpi-value {
        color: var(--home-kpi-accent);
        font-size: clamp(1.7rem, 2.3vw, 2.15rem);
        font-weight: 850;
        letter-spacing: -0.045em;
        line-height: 1;
      }
      .home-kpi-details {
        justify-content: flex-start;
        flex-wrap: wrap;
        min-height: 22px;
      }
      .home-kpi-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 7px;
        border: 1px solid var(--border);
        border-radius: 999px;
        color: var(--muted);
        font-size: 0.67rem;
        line-height: 1.2;
        white-space: nowrap;
      }
      .home-kpi-chip strong {
        color: var(--text);
        font-weight: 750;
      }
      .home-kpi-progress {
        display: flex;
        width: 100%;
        height: 7px;
        margin-top: auto;
        overflow: hidden;
        border-radius: 999px;
        background: var(--surface-hover);
      }
      .home-kpi-progress-segment {
        display: block;
        height: 100%;
        min-width: 0;
        transition: width 0.25s ease;
      }
      .home-kpi-progress-segment.PASS,
      .home-kpi-progress-segment.sent { background: var(--pass); }
      .home-kpi-progress-segment.RUNNING { background: var(--run); }
      .home-kpi-progress-segment.FAILED { background: var(--fail); }
      .home-kpi-progress-segment.IDLE { background: color-mix(in srgb, var(--muted) 55%, var(--surface)); }
      .home-kpi-progress-segment.draft { background: var(--warn); }
      .grid.home-projects-grid {
        display: flex;
        flex-wrap: wrap;
        align-items: stretch;
        justify-content: center;
        width: 100%;
        max-width: 1680px;
        margin: 0 auto;
        box-sizing: border-box;
        gap: 20px;
      }
      .home-projects-grid > .card {
        flex: 0 1 390px;
        width: min(390px, 100%);
      }
      .home-dashboard-empty,
      .home-dashboard-error {
        padding: 22px;
        border: 1px solid var(--border);
        border-radius: 14px;
        background: var(--surface);
        color: var(--muted);
      }
      .tp-generation-progress {
        height: 8px;
        overflow: hidden;
        border-radius: 999px;
        background: var(--surface-hover);
      }
      .tp-generation-progress-bar {
        width: 0%;
        height: 100%;
        border-radius: inherit;
        background: linear-gradient(90deg, var(--primary), var(--purple));
        transition: width 0.35s ease;
      }
      .tp-generation-progress-meta {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        color: var(--muted);
        font-size: 0.76rem;
      }
      .tp-panel {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 14px;
        padding: 20px;
        margin-bottom: 20px;
      }
      .tp-list-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.86rem;
      }
      .tp-list-table th {
        text-align: left;
        padding: 11px 14px;
        background: var(--surface-hover);
        color: var(--muted);
        border-bottom: 1px solid var(--border);
      }
      .tp-list-table td {
        padding: 12px 14px;
        border-bottom: 1px solid var(--border);
      }
      .tp-list-filters {
        display: grid;
        grid-template-columns: minmax(220px, 2fr) minmax(150px, 1fr) minmax(160px, 1fr) auto;
        align-items: end;
        gap: 12px;
        padding: 16px;
        margin-bottom: 14px;
        border: 1px solid var(--border);
        border-radius: 16px;
        background: linear-gradient(120deg, color-mix(in srgb, var(--surface) 96%, var(--primary)), var(--surface));
      }
      .tp-filter-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .tp-filter-field label {
        color: var(--muted); font-size: 0.67rem; font-weight: 750;
        letter-spacing: 0.055em; text-transform: uppercase;
      }
      .tp-filter-control {
        width: 100%; min-height: 42px; padding: 9px 12px;
        border: 1px solid var(--border); border-radius: 10px;
        background: var(--bg); color: var(--text); font: inherit; font-size: 0.8rem;
        outline: none; transition: border-color 0.18s, box-shadow 0.18s;
      }
      .tp-filter-control:focus {
        border-color: var(--primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 13%, transparent);
      }
      .tp-filter-search-wrap { position: relative; }
      .tp-filter-search-wrap::before {
        content: '⌕'; position: absolute; left: 12px; top: 50%; transform: translateY(-52%);
        color: var(--muted); font-size: 1.15rem; pointer-events: none;
      }
      .tp-filter-search { padding-left: 36px; }
      .tp-filter-result {
        display: flex; align-items: center; justify-content: flex-end; gap: 8px;
        min-height: 42px; color: var(--muted); font-size: 0.75rem; white-space: nowrap;
      }
      .tp-filter-result strong { color: var(--text); }
      .tp-clear-filters {
        padding: 5px 8px; border: 0; background: transparent; color: var(--primary);
        font: inherit; font-size: 0.72rem; cursor: pointer;
      }
      .tp-clear-filters:disabled { opacity: 0.45; cursor: default; }
      .tp-filter-empty { padding: 32px 18px !important; color: var(--muted); text-align: center; }
      .tp-list-row {
        cursor: pointer;
        transition: background 0.15s;
      }
      .tp-list-row:hover {
        background: rgba(59, 130, 246, 0.08);
      }
      .tp-select, .tp-field-input, .tp-field-textarea {
        width: 100%;
        box-sizing: border-box;
        background: var(--bg);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 0.84rem;
        font-family: inherit;
        line-height: 1.45;
        outline: none;
      }
      .tp-field-textarea {
        resize: vertical;
        overflow-y: hidden;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .tp-active-tc-details {
        overflow: hidden;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 10px;
      }
      .tp-active-tc-summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        padding: 12px 14px;
        cursor: pointer;
        list-style: none;
      }
      .tp-active-tc-summary::-webkit-details-marker { display: none; }
      .tp-active-tc-summary:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: -2px;
      }
      .tp-active-tc-summary-copy {
        display: flex;
        flex-direction: column;
        gap: 5px;
        min-width: 0;
      }
      .tp-active-tc-summary-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .tp-active-tc-summary-name {
        overflow: hidden;
        color: var(--muted);
        font-size: 0.82rem;
        line-height: 1.4;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
      }
      .tp-active-tc-summary-hint {
        flex: 0 0 auto;
        color: var(--muted);
        font-size: 0.76rem;
        white-space: nowrap;
      }
      .tp-active-tc-summary-hint::after {
        content: '⌄';
        display: inline-block;
        margin-left: 6px;
        transition: transform 0.18s ease;
      }
      .tp-active-tc-details[open] .tp-active-tc-summary-hint::after {
        transform: rotate(180deg);
      }
      .tp-active-tc-content {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px 14px 14px;
        border-top: 1px solid var(--border);
      }
      .tp-active-tc-actions {
        display: flex;
        justify-content: flex-end;
      }
      .tp-select:focus, .tp-field-input:focus, .tp-field-textarea:focus {
        border-color: var(--primary);
      }

      /* Modal ampliada para revisión y edición cómoda de TP y TCs */
      #modal.tp-modal-wide {
        align-items: stretch;
        justify-content: stretch;
        overflow: hidden;
        padding: 0;
      }
      #modal.tp-modal-wide .modal-content,
      #modal.tp-modal-wide .modal-box,
      #modal.tp-modal-wide > div {
        box-sizing: border-box;
        width: 100vw !important;
        max-width: 100vw !important;
        height: 100vh !important;
        min-height: 100vh !important;
        max-height: 100vh !important;
        margin: 0;
        border-radius: 0 !important;
        display: flex;
        flex-direction: column;
      }
      #modal.tp-modal-wide #modalBody {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        max-height: none;
        padding-right: 6px;
      }
      @supports (height: 100dvh) {
        #modal.tp-modal-wide .modal-content,
        #modal.tp-modal-wide .modal-box,
        #modal.tp-modal-wide > div {
          height: 100dvh !important;
          min-height: 100dvh !important;
          max-height: 100dvh !important;
        }
      }

      .tp-top-header-grid {
        display: grid;
        grid-template-columns: 1fr auto;
        gap: 14px;
        align-items: start;
      }
      .tp-modal-grid {
        display: grid;
        grid-template-columns: 310px 1fr;
        gap: 18px;
        align-items: start;
      }
      .tp-modal-grid.tp-tc-sidebar-collapsed {
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 12px;
      }
      @media (max-width: 960px) {
        .tp-top-header-grid { grid-template-columns: 1fr; }
        .tp-modal-grid { grid-template-columns: 1fr; }
        .tp-modal-grid.tp-tc-sidebar-collapsed {
          grid-template-columns: max-content minmax(0, 1fr);
        }
      }
      @media (max-width: 760px) {
        .tp-modal-grid.tp-tc-sidebar-collapsed { grid-template-columns: 1fr; }
      }
      .tp-tc-sidebar {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      .tp-tc-sidebar-heading {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .tp-tc-sidebar-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .tp-tc-sidebar-toggle {
        min-height: 32px !important;
        padding: 4px 9px;
        font-size: 0.9rem;
      }
      .tp-modal-grid.tp-tc-sidebar-collapsed .tp-tc-sidebar-toggle,
      .tp-modal-grid.tp-tc-sidebar-collapsed .tp-tc-sidebar-add {
        min-width: 30px;
        padding: 4px 7px;
      }
      .tp-modal-grid.tp-tc-sidebar-collapsed .tp-tc-sidebar {
        width: max-content;
        max-width: 100%;
      }
      .tp-modal-grid.tp-tc-sidebar-collapsed .tp-tc-card {
        width: fit-content;
        max-width: 100%;
        gap: 3px;
        padding: 7px 9px;
        border-radius: 9px;
      }
      .tp-modal-grid.tp-tc-sidebar-collapsed .tp-tc-card-compact-key {
        display: block;
        overflow: hidden;
        font-size: 0.76rem !important;
        font-weight: 700;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tp-tc-list-scroll {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 58vh;
        overflow-y: auto;
        padding-right: 4px;
      }
      .tp-tc-card {
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 9px;
        padding: 10px 12px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 5px;
        transition: border-color 0.15s, background 0.15s;
      }
      .tp-tc-card:hover {
        border-color: rgba(59, 130, 246, 0.5);
      }
      .tp-tc-card.active {
        border-color: var(--primary);
        background: rgba(59, 130, 246, 0.14);
      }
      .tp-steps-scroll {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding-right: 4px;
      }
      .tp-step-box {
        display: grid;
        grid-template-columns: 25px minmax(0, 1fr) 30px;
        align-items: start;
        gap: 6px;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 9px;
        padding: 3px 7px;
      }
      .tp-step-number {
        grid-column: 1;
        grid-row: 1;
        place-self: center;
        color: var(--primary);
        font-size: 0.7rem;
        font-weight: 750;
        line-height: 1;
      }
      .tp-step-details {
        grid-column: 2;
        min-width: 0;
      }
      .tp-step-summary {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        min-height: 30px;
        cursor: pointer;
        list-style: none;
      }
      .tp-step-summary::-webkit-details-marker { display: none; }
      .tp-step-summary:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: 2px;
      }
      .tp-step-summary-preview {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        color: var(--muted);
        font-size: 0.78rem;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tp-step-details[open] .tp-step-summary {
        display: none;
      }
      .tp-step-details[open] .tp-step-fields-grid {
        padding-top: 2px;
        border-top: 0;
      }
      .tp-step-actions {
        grid-column: 3;
        grid-row: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        align-self: stretch;
        gap: 4px;
      }
      .tp-step-icon-btn {
        display: grid;
        place-items: center;
        width: 26px;
        height: 26px;
        min-height: 26px !important;
        padding: 0;
        border-radius: 8px;
      }
      .tp-step-toggle {
        border: 1px solid var(--border);
        background: transparent;
        color: var(--muted);
      }
      .tp-step-toggle:hover {
        border-color: var(--primary);
        color: var(--primary);
      }
      .tp-step-chevron {
        width: 7px;
        height: 7px;
        border-right: 1.7px solid currentColor;
        border-bottom: 1.7px solid currentColor;
        transform: rotate(45deg);
        transition: transform 0.18s ease;
      }
      .tp-step-details[open] + .tp-step-actions .tp-step-chevron {
        transform: rotate(225deg);
      }
      .tp-step-details:not([open]) + .tp-step-actions .tp-step-delete {
        display: none;
      }
      .tp-step-delete svg {
        width: 14px;
        height: 14px;
      }
      .tp-step-fields-grid {
        padding: 5px 0 3px;
        border-top: 1px solid var(--border);
      }
      .tp-step-fields-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 7px;
        align-items: start;
      }
      .tp-step-fields-grid > div { min-width: 0; }
      .tp-step-fields-grid .tp-field-label {
        margin-bottom: 2px;
      }
      .tp-step-fields-grid .tp-field-textarea {
        padding: 5px 7px;
        font-size: 0.79rem;
        line-height: 1.35;
      }
      @media (max-width: 760px) {
        .tp-step-fields-grid { grid-template-columns: 1fr; }
      }
      .tp-field-label {
        font-size: 0.72rem;
        color: var(--muted);
        display: block;
        margin-bottom: 4px;
        font-weight: 600;
      }
      .tp-modal-footer {
        display: flex;
        justify-content: flex-end;
        align-items: center;
        gap: 10px;
        margin-top: 14px;
        padding-top: 12px;
        border-top: 1px solid var(--border);
        position: sticky;
        bottom: 0;
        background: var(--surface);
        z-index: 2;
      }
      #testPlansDashboardView {
        max-width: 1680px;
        margin: 0 auto;
      }
      .tp-panel {
        border-color: var(--border);
        border-radius: 18px;
        background: linear-gradient(155deg, var(--surface), color-mix(in srgb, var(--surface) 96%, var(--primary)));
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.065), inset 0 1px 0 rgba(255,255,255,0.04);
      }
      .tp-list-table {
        font-size: 0.84rem;
      }
      .tp-list-table th {
        padding: 14px 16px;
        background: color-mix(in srgb, var(--surface-hover) 84%, var(--surface));
        color: var(--muted);
        font-size: 0.69rem;
        letter-spacing: 0.075em;
        text-transform: uppercase;
      }
      .tp-list-table td {
        padding: 15px 16px;
        border-bottom-color: color-mix(in srgb, var(--border) 84%, transparent);
      }
      .tp-list-row {
        transition: background 0.18s ease;
      }
      .tp-list-row:hover {
        background: color-mix(in srgb, var(--primary) 6%, var(--surface));
      }
      .tp-select, .tp-field-input, .tp-field-textarea {
        border-radius: 10px;
        transition: border-color 0.18s ease, box-shadow 0.18s ease;
      }
      .tp-select:focus, .tp-field-input:focus, .tp-field-textarea:focus {
        border-color: var(--primary);
        box-shadow: 0 0 0 4px color-mix(in srgb, var(--primary) 13%, transparent);
      }
      .tp-tc-card, .tp-step-box {
        border-color: var(--border);
        border-radius: 13px;
        background: color-mix(in srgb, var(--surface) 94%, var(--primary));
      }
      .tp-tc-card {
        padding: 13px 15px;
        transition: transform 0.18s ease, border-color 0.18s ease, background 0.18s ease;
      }
      .tp-tc-card:hover { transform: translateY(-1px); }
      .tp-tc-card.active {
        border-color: color-mix(in srgb, var(--primary) 62%, var(--border));
        background: color-mix(in srgb, var(--primary) 12%, var(--surface));
        box-shadow: inset 3px 0 0 var(--primary);
      }
      .tp-step-box {
        padding: 3px 7px;
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.035);
      }
      .tp-modal-footer {
        border-top-color: var(--border);
        background: color-mix(in srgb, var(--surface) 94%, transparent);
        backdrop-filter: blur(12px);
      }
      #testPlansDashboardView > .kpi-container .kpi-card:nth-child(1)::after { background: linear-gradient(90deg, #67a8ff, #78c8ff); }
      #testPlansDashboardView > .kpi-container .kpi-card:nth-child(2)::after { background: linear-gradient(90deg, #f7bd65, #fa8b6c); }
      #testPlansDashboardView > .kpi-container .kpi-card:nth-child(3)::after { background: linear-gradient(90deg, #35d4ad, #74e0bd); }
      #testPlansDashboardView > .kpi-container .kpi-card:nth-child(4)::after { background: linear-gradient(90deg, #a78bfa, #d18bfa); }
      #testPlansDashboardView .tp-list-table td:first-child strong {
        display: inline-block;
        margin-bottom: 3px;
        color: var(--text);
        font-size: 0.88rem;
        letter-spacing: -0.015em;
        line-height: 1.45;
      }
      #testPlansDashboardView .tp-list-table td:first-child .group-badge {
        display: inline-flex;
        margin-top: 2px;
      }
      #testPlansDashboardView .tp-list-table tbody tr:last-child td { border-bottom: 0; }
      #testPlansDashboardView .tp-list-table td:last-child { white-space: nowrap; }
      #testPlansDashboardView .controls-bar {
        border-color: var(--border);
        background: linear-gradient(115deg, color-mix(in srgb, var(--surface) 96%, var(--primary)), var(--surface));
      }
      #testPlansDashboardView .controls-bar > div:first-child strong {
        display: inline-block;
        margin-bottom: 5px;
        font-size: 1.05rem !important;
        letter-spacing: -0.025em;
      }
      #testPlansDashboardView .tp-panel[style*="padding:0"] {
        overflow-x: auto !important;
      }
      #modal.tp-modal-wide .modal-content {
        border-radius: 0;
        box-shadow: none;
      }
      :root[data-theme="light"] #modal,
      :root[data-theme="light"] .confirm-modal-overlay,
      :root[data-theme="light"] .lightbox {
        background: rgba(15, 23, 42, 0.38);
        backdrop-filter: blur(8px);
      }
      :root[data-theme="light"] #modal .modal-content,
      :root[data-theme="light"] .confirm-modal-card,
      :root[data-theme="light"] .tp-panel,
      :root[data-theme="light"] .tp-tc-card,
      :root[data-theme="light"] .tp-step-box {
        background: #ffffff;
        border-color: #e8edf5;
        box-shadow: 0 4px 20px rgba(15, 23, 42, 0.03);
      }
      :root[data-theme="light"] #modal .modal-header,
      :root[data-theme="light"] .tp-modal-footer {
        background: #ffffff;
        border-color: #eef2f6;
      }
      :root[data-theme="light"] .tp-tc-card {
        border-radius: 14px;
      }
      :root[data-theme="light"] .tp-tc-card.active {
        border-color: #93c5fd;
        background: #eff6ff;
        box-shadow: inset 3px 0 0 #2563eb;
      }
      :root[data-theme="light"] .tp-step-box {
        border-radius: 14px;
        background: #f8fafc;
        box-shadow: none;
      }
      :root[data-theme="light"] .tp-field-label,
      :root[data-theme="light"] .tp-tc-card-meta,
      :root[data-theme="light"] .tp-filter-field label {
        color: #64748b;
      }
      :root[data-theme="light"] .tp-field-input,
      :root[data-theme="light"] .tp-field-textarea,
      :root[data-theme="light"] .tp-select,
      :root[data-theme="light"] .tp-filter-control {
        background: #ffffff;
        border-color: #e8edf5;
        color: #1e293b;
        border-radius: 10px;
      }
      :root[data-theme="light"] .tp-field-textarea,
      :root[data-theme="light"] .tp-field-input {
        line-height: 1.5;
      }
      :root[data-theme="light"] .tp-field-textarea:focus,
      :root[data-theme="light"] .tp-field-input:focus,
      :root[data-theme="light"] .tp-select:focus,
      :root[data-theme="light"] .tp-filter-control:focus {
        border-color: #93c5fd;
        box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.08);
      }
      :root[data-theme="light"] .tp-step-fields-grid {
        gap: 12px;
      }
      :root[data-theme="light"] .tp-step-fields-grid .tp-field-textarea {
        min-height: 64px;
        padding: 8px 10px;
        font-size: 0.82rem;
        line-height: 1.5;
        overflow-y: hidden;
      }
      :root[data-theme="light"] .tp-step-toggle,
      :root[data-theme="light"] .tp-tc-sidebar-toggle,
      :root[data-theme="light"] .tp-tc-sidebar-add {
        background: #ffffff;
        border-color: #e8edf5;
        color: #475569;
      }
      :root[data-theme="light"] .tp-step-summary-preview {
        color: #64748b;
      }
      :root[data-theme="light"] .tp-list-table th {
        background: #f8fafc;
        border-bottom-color: #e8edf5;
        color: #64748b;
      }
      :root[data-theme="light"] .tp-list-table td {
        border-bottom-color: #eef2f6;
        color: #334155;
      }
      :root[data-theme="light"] .tp-list-table tbody tr:hover td {
        background: #f8fafc;
      }
      :root[data-theme="light"] .tp-filter-control {
        background: #ffffff;
        border-color: #e8edf5;
      }
      .tp-origin-section {
        padding: 14px;
        border: 1px solid var(--border);
        border-radius: 12px;
        background: color-mix(in srgb, var(--surface) 92%, var(--primary));
      }
      .tp-origin-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
      }
      .tp-origin-link-row {
        display: grid;
        grid-template-columns: minmax(120px, 0.8fr) minmax(180px, 1.5fr) auto;
        align-items: start;
        gap: 8px;
        margin-top: 8px;
      }
      .tp-origin-attachment-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 8px 0;
        border-top: 1px solid var(--border);
      }
      .tp-origin-attachment-name {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .tp-origin-attachment-meta {
        color: var(--muted);
        font-size: 0.76rem;
        white-space: nowrap;
      }
      .tp-origin-link-preview {
        display: inline-block;
        margin-top: 5px;
        color: var(--primary);
        font-size: 0.76rem;
        overflow-wrap: anywhere;
      }
      .tp-origin-option {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        color: var(--text);
        font-size: 0.8rem;
        font-weight: 600;
      }
      .tp-origin-option input {
        margin: 2px 0 0;
        accent-color: var(--primary);
      }
      .tp-generation-reference-row {
        display: grid;
        grid-template-columns: minmax(120px, 0.8fr) minmax(180px, 1.5fr) auto;
        align-items: start;
        gap: 8px;
        margin-top: 8px;
      }
      @media (max-width: 760px) {
        .tp-origin-grid { grid-template-columns: 1fr; }
        .tp-origin-link-row { grid-template-columns: 1fr; }
        .tp-generation-reference-row { grid-template-columns: 1fr; }
        .tp-origin-attachment-row { align-items: flex-start; }
      }
      @media (max-width: 760px) {
        #testPlansDashboardView .tp-panel[style*="padding:0"] { border-radius: 14px; }
        #testPlansDashboardView .tp-list-table { min-width: 680px; }
        #testPlansDashboardView .controls-bar { align-items: flex-start !important; }
        #testPlansDashboardView .tp-list-filters { grid-template-columns: 1fr 1fr; }
        #testPlansDashboardView .tp-filter-search-field { grid-column: 1 / -1; }
        #testPlansDashboardView .tp-filter-result { justify-content: space-between; }
        .home-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 480px) {
        #testPlansDashboardView .tp-list-filters { grid-template-columns: 1fr; }
        #testPlansDashboardView .tp-filter-search-field { grid-column: auto; }
        .home-kpi-grid { grid-template-columns: 1fr; }
        .home-section-heading { align-items: flex-start; flex-direction: column; }
      }
    `;
    document.head.appendChild(style);
  }

  // Crea o recupera los contenedores del panel de Test Plans.
  function ensureContainerDom() {
    let container = document.getElementById('testPlansDashboardView');
    if (!container) {
      container = document.createElement('div');
      container.id = 'testPlansDashboardView';
      container.style.display = 'none';
      const appGrid = document.getElementById('app');
      if (appGrid && appGrid.parentNode) {
        appGrid.parentNode.insertBefore(container, appGrid.nextSibling);
      } else {
        document.body.appendChild(container);
      }
    }
    return container;
  }

  // Prepara los elementos del dashboard de inicio.
  function ensureHomeContainerDom() {
    let container = document.getElementById('homeDashboardView');
    if (!container) {
      container = document.createElement('div');
      container.id = 'homeDashboardView';
      container.style.display = 'none';
      const header = document.querySelector('header');
      if (header?.parentNode) {
        header.parentNode.insertBefore(container, header.nextSibling);
      } else {
        document.body.appendChild(container);
      }
    }
    return container;
  }

  // Lee los eventos SSE de generación y comunica los avances recibidos.
  async function readGenerationEventStream(response, onProgress) {
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !response.body || !contentType.includes('text/event-stream')) {
      const rawText = await response.text();
      let payload = {};
      try {
        payload = rawText ? JSON.parse(rawText) : {};
      } catch (_) {
        throw new Error(`Respuesta no válida (${response.status}): ${rawText.slice(0, 200)}`);
      }
      throw new Error(payload.error || `Error ${response.status} generando Test Plan`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result = null;

    // Interpreta y despacha un bloque completo del flujo SSE de generación.
    const dispatchFrame = frame => {
      const data = frame
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .join('\n');
      if (!data) return;

      const event = JSON.parse(data);
      if (event.type === 'progress') onProgress(event);
      if (event.type === 'error') throw new Error(event.error || 'Error generando Test Plan');
      if (event.type === 'complete') result = event;
    };

    while (true) {
      const { done, value } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: !done });
      if (done) buffer += decoder.decode();

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      frames.forEach(dispatchFrame);
      if (done) break;
    }

    if (buffer.trim()) dispatchFrame(buffer);
    if (!result?.plan) throw new Error('El flujo terminó antes de recibir el Test Plan generado.');
    return result;
  }

  // Inserta controles para alternar entre las vistas principales.
  function injectHeaderSwitcher() {
    const headerBtns = document.querySelector('header .header-btns');
    if (!headerBtns || document.getElementById('viewModeSwitcher')) return;

    const wrap = document.createElement('div');
    wrap.id = 'viewModeSwitcher';
    wrap.className = 'view-switcher';
    wrap.innerHTML = `
      <button type="button" class="view-tab-btn active" id="tabHomeBtn" onclick="window.switchMainDashboardView('home')">🏠 Inicio</button>
      <button type="button" class="view-tab-btn" id="tabAutomationsBtn" onclick="window.switchMainDashboardView('automations')">🤖 Automatizaciones</button>
      <button type="button" class="view-tab-btn" id="tabTestPlansBtn" onclick="window.switchMainDashboardView('test-plans')">📋 Test Plans</button>
    `;
    headerBtns.insertBefore(wrap, headerBtns.firstChild);
  }

  // Cambia la vista principal y carga los datos necesarios para ella.
  window.switchMainDashboardView = async function (mode) {
    tpState.activeView = ['home', 'automations', 'test-plans'].includes(mode) ? mode : 'home';
    const isHome = tpState.activeView === 'home';
    const isAutomations = tpState.activeView === 'automations';
    const isTp = tpState.activeView === 'test-plans';

    document.getElementById('tabHomeBtn')?.classList.toggle('active', isHome);
    document.getElementById('tabAutomationsBtn')?.classList.toggle('active', isAutomations);
    document.getElementById('tabTestPlansBtn')?.classList.toggle('active', isTp);

    const kpiEl = document.getElementById('kpiDashboard');
    const controlsEl = document.querySelector('.controls-bar');
    const appGrid = document.getElementById('app');
    const importWorkspace = document.getElementById('importWorkspace');
    const homeView = ensureHomeContainerDom();
    const tpView = ensureContainerDom();

    if (importWorkspace) importWorkspace.style.display = isAutomations ? '' : 'none';
    if (kpiEl) kpiEl.style.display = 'none';
    if (controlsEl) controlsEl.style.display = isAutomations ? '' : 'none';
    if (appGrid) appGrid.style.display = isAutomations ? '' : 'none';
    homeView.style.display = isHome ? 'block' : 'none';
    tpView.style.display = isTp ? 'block' : 'none';

    if (isHome) {
      await loadHomeDashboard();
    } else if (isTp) {
      await loadTestPlansDashboard();
    } else if (typeof window.loadData === 'function') {
      await window.loadData();
    }
  };

  // Solicita los datos y actualiza la vista resumida de inicio.
  async function loadHomeDashboard() {
    const container = ensureHomeContainerDom();
    container.innerHTML = '<div class="home-dashboard-empty">Cargando resumen del proyecto...</div>';

    try {
      const [automationsResponse, testPlansResponse] = await Promise.all([
        fetch('/api/automations'),
        fetch('/api/test-plans')
      ]);
      if (!automationsResponse.ok) throw new Error(`Error HTTP ${automationsResponse.status} cargando automatizaciones`);
      if (!testPlansResponse.ok) throw new Error(`Error HTTP ${testPlansResponse.status} cargando Test Plans`);

      const [automationsData, testPlansData] = await Promise.all([
        automationsResponse.json(),
        testPlansResponse.json()
      ]);
      if (testPlansData.ok === false) throw new Error(testPlansData.error || 'No se pudieron cargar los Test Plans');

      tpState.plans = Array.isArray(testPlansData.plans) ? testPlansData.plans : [];
      tpState.stats = testPlansData.stats || tpState.stats;
      if (tpState.activeView === 'home') renderHomeDashboard(automationsData, testPlansData);
    } catch (err) {
      if (tpState.activeView === 'home') {
        container.innerHTML = `
          <div class="home-dashboard-error" role="alert">
            No se pudo cargar el dashboard: ${esc(err.message)}
            <button type="button" class="btn-sec" onclick="window.loadHomeDashboard()">Reintentar</button>
          </div>
        `;
      }
    }
  }

  window.loadHomeDashboard = loadHomeDashboard;

  // Dibuja los indicadores y resúmenes de automatizaciones y Test Plans.
  function renderHomeDashboard(automationsData, testPlansData) {
    const container = ensureHomeContainerDom();
    const projects = Array.isArray(automationsData.projects) ? automationsData.projects : [];
    const automationKpis = automationsData.kpis || {};
    const plans = Array.isArray(testPlansData.plans) ? testPlansData.plans : [];
    const planStats = testPlansData.stats || {};
    const passRate = automationKpis.passRate ?? (
      Number(automationKpis.passed || 0) + Number(automationKpis.failed || 0)
        ? (Number(automationKpis.passed || 0) / (Number(automationKpis.passed || 0) + Number(automationKpis.failed || 0)) * 100).toFixed(1)
        : '0'
    );
    const totalProjects = Number(automationKpis.total ?? projects.length);
    const runningProjects = projects.filter(project => project.status === 'RUNNING').length;
    const passedProjects = projects.filter(project => project.status === 'PASS').length;
    const failedProjects = projects.filter(project => project.status === 'FAILED').length;
    const idleProjects = projects.filter(project => project.status === 'IDLE').length;
    const completedProjects = passedProjects + failedProjects;
    const projectEvidenceCount = projects.reduce((total, project) => total + (Array.isArray(project.evidences) ? project.evidences.length : 0), 0);
    const projectsWithEvidence = projects.filter(project => Array.isArray(project.evidences) && project.evidences.length > 0).length;
    const totalPlans = Number(planStats.totalPlans ?? plans.length);
    const draftPlans = Number(planStats.draftPlans ?? plans.filter(plan => !isPlanSent(plan)).length);
    const confirmedPlans = Number(planStats.confirmedPlans ?? plans.filter(isPlanSent).length);
    const totalCases = Number(planStats.totalCases ?? plans.reduce((count, plan) => count + (plan.testCases?.length || 0), 0));
    const learningCount = Number(planStats.learningCount || 0);
    const draftCases = plans.filter(plan => !isPlanSent(plan)).reduce((count, plan) => count + (plan.testCases?.length || 0), 0);
    const confirmedCases = plans.filter(isPlanSent).reduce((count, plan) => count + (plan.testCases?.length || 0), 0);
    const passRateValue = Math.max(0, Math.min(100, Number(passRate) || 0));
    const totalPlanShare = totalPlans ? draftPlans / totalPlans * 100 : 0;
    const sentPlanShare = totalPlans ? confirmedPlans / totalPlans * 100 : 0;
    // Construye una tarjeta KPI con su valor, contexto y segmentos visuales.
    const renderKpiCard = ({ tone, icon, label, value, context, details, segments }) => {
      const detailsHtml = details.map(item => `
        <span class="home-kpi-chip"><strong>${esc(item.value)}</strong>${esc(item.label)}</span>
      `).join('');
      const segmentsHtml = segments
        .filter(segment => segment.width > 0)
        .map(segment => {
          const width = Math.max(0, Math.min(100, Number(segment.width) || 0));
          return `<span class="home-kpi-progress-segment ${segment.tone}" style="width:${width.toFixed(2)}%;" title="${esc(segment.label)}: ${esc(segment.count)}"></span>`;
        }).join('');
      return `
        <article class="kpi-card home-kpi-card tone-${tone}">
          <div class="home-kpi-head">
            <span class="home-kpi-icon" aria-hidden="true">${icon}</span>
            <span class="home-kpi-context">${esc(context)}</span>
          </div>
          <span class="kpi-title">${esc(label)}</span>
          <strong class="home-kpi-value">${esc(value)}</strong>
          <div class="home-kpi-details">${detailsHtml}</div>
          <div class="home-kpi-progress" role="img" aria-label="${esc(label)}: ${esc(context)}">${segmentsHtml}</div>
        </article>
      `;
    };
    // Calcula un porcentaje limitado al intervalo de cero a cien.
    const percentOf = (count, total) => total > 0 ? Math.max(0, Math.min(100, count / total * 100)) : 0;
    const automationStatusSegments = [
      { tone: 'RUNNING', label: 'En ejecución', count: runningProjects, width: percentOf(runningProjects, totalProjects) },
      { tone: 'PASS', label: 'PASS', count: passedProjects, width: percentOf(passedProjects, totalProjects) },
      { tone: 'FAILED', label: 'Fallidos', count: failedProjects, width: percentOf(failedProjects, totalProjects) },
      { tone: 'IDLE', label: 'Sin ejecutar', count: idleProjects, width: percentOf(idleProjects, totalProjects) }
    ];
    const planStatusSegments = [
      { tone: 'sent', label: 'Enviadas a Jira', count: confirmedPlans, width: percentOf(confirmedPlans, totalPlans) },
      { tone: 'draft', label: 'Borradores', count: draftPlans, width: percentOf(draftPlans, totalPlans) }
    ];
    const automationKpisHtml = [
      renderKpiCard({
        tone: 'plans',
        icon: '▦',
        label: 'Proyectos automatizados',
        value: totalProjects,
        context: `${Object.keys(automationKpis.groupStats || {}).length} grupos`,
        details: [
          { label: 'PASS', value: passedProjects },
          { label: 'Ejecutando', value: runningProjects },
          { label: 'Fallidos', value: failedProjects }
        ],
        segments: automationStatusSegments
      }),
      renderKpiCard({
        tone: 'run',
        icon: '▶',
        label: 'En ejecución',
        value: runningProjects,
        context: 'procesos activos ahora',
        details: [
          { label: 'PASS', value: passedProjects },
          { label: 'Fallidos', value: failedProjects },
          { label: 'Sin ejecutar', value: idleProjects }
        ],
        segments: [{ tone: 'RUNNING', label: 'En ejecución', count: runningProjects, width: percentOf(runningProjects, totalProjects) }]
      }),
      renderKpiCard({
        tone: 'pass',
        icon: '✓',
        label: 'Pass rate',
        value: `${passRateValue.toFixed(1)}%`,
        context: `${completedProjects} proyectos con resultado`,
        details: [
          { label: 'PASS', value: passedProjects },
          { label: 'Fallidos', value: failedProjects }
        ],
        segments: completedProjects
          ? [
              { tone: 'PASS', label: 'PASS', count: passedProjects, width: percentOf(passedProjects, completedProjects) },
              { tone: 'FAILED', label: 'Fallidos', count: failedProjects, width: percentOf(failedProjects, completedProjects) }
            ]
          : []
      }),
      renderKpiCard({
        tone: 'fail',
        icon: '▧',
        label: 'Evidencias',
        value: projectEvidenceCount,
        context: `en ${projectsWithEvidence} proyectos`,
        details: [
          { label: 'Proyectos con evidencia', value: projectsWithEvidence },
          { label: 'Total proyectos', value: totalProjects }
        ],
        segments: [{ tone: 'PASS', label: 'Proyectos con evidencia', count: projectsWithEvidence, width: percentOf(projectsWithEvidence, totalProjects) }]
      })
    ].join('');
    const testPlanKpisHtml = [
      renderKpiCard({
        tone: 'plans',
        icon: '▤',
        label: 'Test Plans',
        value: totalPlans,
        context: `${totalCases} Test Cases · ${learningCount} ejemplos Copilot`,
        details: [
          { label: 'Enviadas', value: confirmedPlans },
          { label: 'Borradores', value: draftPlans }
        ],
        segments: planStatusSegments
      }),
      renderKpiCard({
        tone: 'draft',
        icon: '◷',
        label: 'Borradores',
        value: draftPlans,
        context: `${totalPlanShare.toFixed(0)}% de los planes`,
        details: [{ label: 'Pendientes de enviar', value: draftPlans }],
        segments: [{ tone: 'draft', label: 'Borradores', count: draftPlans, width: totalPlanShare }]
      }),
      renderKpiCard({
        tone: 'sent',
        icon: '✓',
        label: 'Enviadas a Jira',
        value: confirmedPlans,
        context: `${sentPlanShare.toFixed(0)}% de los planes`,
        details: [{ label: 'Creadas en Jira', value: confirmedPlans }],
        segments: [{ tone: 'sent', label: 'Enviadas a Jira', count: confirmedPlans, width: sentPlanShare }]
      }),
      renderKpiCard({
        tone: 'pass',
        icon: '▧',
        label: 'Test Cases',
        value: totalCases,
        context: `${totalPlans ? (totalCases / totalPlans).toFixed(1) : '0.0'} casos por plan`,
        details: [
          { label: 'Enviadas', value: confirmedCases },
          { label: 'En borrador', value: draftCases }
        ],
        segments: [
          { tone: 'sent', label: 'Casos en planes enviados', count: confirmedCases, width: percentOf(confirmedCases, totalCases) },
          { tone: 'draft', label: 'Casos en borradores', count: draftCases, width: percentOf(draftCases, totalCases) }
        ]
      })
    ].join('');
    const statusPriority = { RUNNING: 0, PASS: 1, FAILED: 2, IDLE: 3 };
    const featuredProjects = [...projects]
      .sort((a, b) => {
        const priorityDifference = (statusPriority[a.status] ?? 4) - (statusPriority[b.status] ?? 4);
        if (priorityDifference) return priorityDifference;
        const aLastRun = Date.parse(a.lastRun || '') || 0;
        const bLastRun = Date.parse(b.lastRun || '') || 0;
        return bLastRun - aLastRun || String(a.name).localeCompare(String(b.name));
      })
      .slice(0, 3);

    container.innerHTML = `
      <div class="home-dashboard">
        <section class="home-dashboard-section" aria-labelledby="homeAutomationsHeading">
          <div class="home-section-heading">
            <div>
              <h2 id="homeAutomationsHeading">Proyectos automatizados</h2>
              <p>Resumen de ejecución y salud de las automatizaciones.</p>
            </div>
            <button type="button" class="btn-sec" onclick="window.switchMainDashboardView('automations')">Ver automatizaciones</button>
          </div>
          <div class="home-kpi-grid">
            ${automationKpisHtml}
          </div>
        </section>

        <section class="home-dashboard-section" aria-labelledby="homeTestPlansHeading">
          <div class="home-section-heading">
            <div>
              <h2 id="homeTestPlansHeading">Test Plans</h2>
              <p>Progreso de los planes y casos gestionados.</p>
            </div>
            <button type="button" class="btn-sec" onclick="window.switchMainDashboardView('test-plans')">Ver Test Plans</button>
          </div>
          <div class="home-kpi-grid">
            ${testPlanKpisHtml}
          </div>
        </section>

        <section class="home-dashboard-section" aria-labelledby="homeRecentProjectsHeading">
          <div class="home-section-heading">
            <div>
              <h2 id="homeRecentProjectsHeading">Proyectos de automatización</h2>
              <p>Se priorizan los proyectos en ejecución y los que terminaron en PASS.</p>
            </div>
          </div>
          <div id="homeAutomationCards" class="grid home-projects-grid"></div>
        </section>
      </div>
    `;

    const projectCardsContainer = container.querySelector('#homeAutomationCards');
    if (typeof window.renderAutomationProjects === 'function' && projectCardsContainer) {
      window.renderAutomationProjects(featuredProjects, projectCardsContainer, 'home', automationsData);
    } else if (projectCardsContainer) {
      projectCardsContainer.innerHTML = '<div class="home-dashboard-error">No se pudieron cargar las tarjetas de automatización.</div>';
    }
  }

  // Descarga Test Plans y los prepara para la vista dedicada.
  async function loadTestPlansDashboard() {
    const container = ensureContainerDom();
    container.innerHTML = `<div class="tp-panel" style="color:var(--muted);">Cargando Test Plans...</div>`;

    try {
      const res = await fetch('/api/test-plans');
      const data = await res.json();
      tpState.plans = data.plans || [];
      tpState.stats = data.stats || { totalPlans: 0, draftPlans: 0, confirmedPlans: 0, totalCases: 0, learningCount: 0 };
      renderTestPlansDashboard();
    } catch (err) {
      container.innerHTML = `<div class="tp-panel" style="color:var(--fail);">Error cargando Test Plans: ${esc(err.message)}</div>`;
    }
  }

  window.loadTestPlansDashboard = loadTestPlansDashboard;

  // Determina el proyecto Jira de origen de un plan.
  function getPlanSourceProject(plan) {
    const project = plan.sourceProjectKey ||
      plan.pbi?.projectKey ||
      String(plan.pbi?.key || '').split('-')[0] ||
      plan.projectKey ||
      '';
    return String(project).trim().toUpperCase();
  }

  // Filtra los planes por texto, estado y proyecto seleccionado.
  window.applyTestPlanFilters = function () {
    tpState.testPlanFilters = {
      search: document.getElementById('tpFilterSearch')?.value || '',
      status: document.getElementById('tpFilterStatus')?.value || '',
      project: document.getElementById('tpFilterProject')?.value || ''
    };

    const query = tpState.testPlanFilters.search.trim().toLocaleLowerCase();
    const rows = [...document.querySelectorAll('#tpPlansTableBody tr.tp-list-row')];
    let visibleCount = 0;

    rows.forEach(row => {
      const matchesSearch = !query || row.dataset.search.includes(query);
      const matchesStatus = !tpState.testPlanFilters.status ||
        row.dataset.status === tpState.testPlanFilters.status;
      const matchesProject = !tpState.testPlanFilters.project ||
        row.dataset.project === tpState.testPlanFilters.project;
      row.hidden = !(matchesSearch && matchesStatus && matchesProject);
      if (!row.hidden) visibleCount++;
    });

    const noResults = document.getElementById('tpFilterNoResults');
    if (noResults) noResults.hidden = visibleCount > 0 || tpState.plans.length === 0;

    const resultText = document.getElementById('tpFilterResultText');
    if (resultText) {
      resultText.innerHTML = `Mostrando <strong>${visibleCount}</strong> de <strong>${tpState.plans.length}</strong> Test Plans`;
    }

    const clearButton = document.getElementById('tpClearFilters');
    if (clearButton) {
      clearButton.disabled = !(
        tpState.testPlanFilters.search ||
        tpState.testPlanFilters.status ||
        tpState.testPlanFilters.project
      );
    }
  };

  // Restablece los filtros y vuelve a mostrar todos los planes.
  window.clearTestPlanFilters = function () {
    const searchInput = document.getElementById('tpFilterSearch');
    const statusSelect = document.getElementById('tpFilterStatus');
    const projectSelect = document.getElementById('tpFilterProject');
    if (searchInput) searchInput.value = '';
    if (statusSelect) statusSelect.value = '';
    if (projectSelect) projectSelect.value = '';
    window.applyTestPlanFilters();
    searchInput?.focus();
  };

  // Renderiza la lista de Test Plans según los filtros actuales.
  function renderTestPlansDashboard() {
    const container = ensureContainerDom();
    const projectOptions = [...new Set(tpState.plans.map(getPlanSourceProject).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
      .map(project => `<option value="${esc(project)}" ${tpState.testPlanFilters.project === project ? 'selected' : ''}>${esc(project)}</option>`)
      .join('');

    const rowsHtml = tpState.plans.length
      ? tpState.plans.map(plan => {
          const sent = isPlanSent(plan);
          const jiraKey = getPlanJiraKey(plan);
          const statusBadgeClass = sent ? 'PASS' : 'RUNNING';
          const statusLabel = sent
            ? `Enviada${jiraKey ? ` (${jiraKey})` : ''}`
            : 'Borrador';
          const tcCount = (plan.testCases || []).length;
          const testCaseSearch = (plan.testCases || [])
            .flatMap(testCase => [testCase.tcKey, testCase.tcName])
            .filter(Boolean)
            .join(' ');
          const searchableText = [
            plan.testPlanTitle,
            plan.pbi?.key,
            plan.pbi?.summary,
            plan.appCode,
            getPlanSourceProject(plan),
            jiraKey,
            plan.confluenceProject?.title,
            testCaseSearch
          ].filter(Boolean).join(' ').toLocaleLowerCase();

          return `
            <tr class="tp-list-row" data-search="${esc(searchableText)}" data-status="${sent ? 'sent' : 'draft'}" data-project="${esc(getPlanSourceProject(plan))}" onclick="window.openTestPlanModal('${esc(plan.id)}')">
              <td>
                <strong>${esc(plan.testPlanTitle)}</strong>
                ${jiraKey ? `<div style="font-size:0.74rem; color:var(--pass); margin-top:2px;">Jira: ${esc(jiraKey)}</div>` : ''}
              </td>
              <td>
                <span class="group-badge">Jira: ${esc(plan.pbi?.key || plan.projectKey || 'QAS')}</span>
                ${plan.confluenceProject?.title ? `<div style="font-size:0.74rem; color:var(--muted); margin-top:3px;">Contexto: ${esc(plan.confluenceProject.title)}</div>` : ''}
              </td>
              <td>${tcCount} Test Cases</td>
              <td><span class="badge ${statusBadgeClass}">${esc(statusLabel)}</span></td>
              <td style="text-align:right;" onclick="event.stopPropagation()">
                <button type="button" class="btn-sec" onclick="window.openTestPlanModal('${esc(plan.id)}')">${sent ? 'Editar' : 'Abrir'}</button>
                <button type="button" class="btn-ghost-danger" onclick="window.deleteTestPlanItem('${esc(plan.id)}')" title="Eliminar">✕</button>
              </td>
            </tr>
          `;
        }).join('')
      : `<tr><td colspan="5" style="text-align:center; padding:26px; color:var(--muted);">No hay Test Plans en el listado. Pulsa <strong>"Generar Test Plan desde PBI de Jira"</strong> para elegir una PBI y, si lo necesitas, contexto de aplicación de Confluence.</td></tr>`;

    container.innerHTML = `
      <div class="controls-bar" style="justify-content:space-between;">
        <div>
          <strong style="font-size:1rem;">📋 Listado de Test Plans</strong>
          <div style="font-size:0.8rem; color:var(--muted);">Haz clic en cualquier Test Plan para abrir la modal y editar su descripción y Test Cases.</div>
        </div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button type="button" class="btn-primary-action" id="btnOpenGenTpFromPbi" onclick="window.openQasSelectionModal()">✨ Generar Test Plan desde PBI de Jira</button>
        </div>
      </div>

      <div class="tp-list-filters" role="search" aria-label="Filtros de Test Plans">
        <div class="tp-filter-field tp-filter-search-field">
          <label for="tpFilterSearch">Buscar Test Plan</label>
          <div class="tp-filter-search-wrap">
            <input id="tpFilterSearch" class="tp-filter-control tp-filter-search" type="search" value="${esc(tpState.testPlanFilters.search)}" placeholder="Nombre, PBI, Jira o Test Case..." oninput="window.applyTestPlanFilters()">
          </div>
        </div>
        <div class="tp-filter-field">
          <label for="tpFilterStatus">Estado</label>
          <select id="tpFilterStatus" class="tp-filter-control" onchange="window.applyTestPlanFilters()">
            <option value="" ${tpState.testPlanFilters.status === '' ? 'selected' : ''}>Todos los estados</option>
            <option value="draft" ${tpState.testPlanFilters.status === 'draft' ? 'selected' : ''}>Borradores</option>
            <option value="sent" ${tpState.testPlanFilters.status === 'sent' ? 'selected' : ''}>Enviadas a Jira</option>
          </select>
        </div>
        <div class="tp-filter-field">
          <label for="tpFilterProject">Proyecto de origen</label>
          <select id="tpFilterProject" class="tp-filter-control" onchange="window.applyTestPlanFilters()">
            <option value="">Todos los proyectos</option>
            ${projectOptions}
          </select>
        </div>
        <div class="tp-filter-result">
          <span id="tpFilterResultText" aria-live="polite"></span>
          <button type="button" class="tp-clear-filters" id="tpClearFilters" onclick="window.clearTestPlanFilters()">Limpiar</button>
        </div>
      </div>

      <div class="tp-panel" style="padding:0; overflow:hidden;">
        <table class="tp-list-table">
          <thead>
            <tr>
              <th>Nombre del Test Plan</th>
              <th>Origen</th>
              <th>Test Cases</th>
              <th>Estado</th>
              <th style="text-align:right;">Acciones</th>
            </tr>
          </thead>
          <tbody id="tpPlansTableBody">
            ${rowsHtml}
            <tr id="tpFilterNoResults" hidden>
              <td class="tp-filter-empty" colspan="5">Ningún Test Plan coincide con estos filtros. <button type="button" class="tp-clear-filters" onclick="window.clearTestPlanFilters()">Limpiar filtros</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    `;
    window.applyTestPlanFilters();
  }

  // Abre el selector para crear un Test Plan a partir de Jira y Confluence.
  window.openQasSelectionModal = async function () {
    tpState.pickerIssues = [];
    tpState.generationMetadata = {
      includeSourcePbi: true,
      includeSourceQas: false,
      sourcePbiUrl: '',
      sourceQasUrl: '',
      sourcePbiUrlEdited: false,
      referenceLinks: []
    };

    openGenericModal('Generar Test Plan desde PBI de Jira', `
      <div style="display:flex; flex-direction:column; gap:14px;">
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
          <div>
            <label style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Proyecto Jira</label>
            <select id="tpComboProject" class="tp-select" onchange="window.onTpProjectOrTypeChange()">
              <option value="ALL">QAT + QAS (Por defecto)</option>
            </select>
          </div>
          <div>
            <label style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Tipo de tarea</label>
            <select id="tpComboIssueType" class="tp-select" onchange="window.onTpProjectOrTypeChange()">
              <option value="ALL">Todos los tipos</option>
            </select>
          </div>
        </div>

        <div>
          <div>
            <label style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Tarea / PBI (fuente del TP y los TC)</label>
            <select id="tpComboIssue" class="tp-select" onchange="window.onTpIssueComboChange()">
              <option value="">Cargando tareas desde Jira...</option>
            </select>
          </div>
        </div>

        <div style="padding:12px; border:1px solid var(--border); border-radius:10px; background:var(--surface-2, rgba(255,255,255,0.03));">
          <label for="tpConfluenceProject" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Contexto adicional de aplicación (Confluence)</label>
          <select id="tpConfluenceProject" class="tp-select">
            <option value="">Cargando proyectos de Confluence...</option>
          </select>
          <div id="tpConfluenceProjectStatus" style="font-size:0.74rem; color:var(--muted); margin-top:6px;">
            La PBI de Jira sigue siendo la fuente de requisitos; Confluence solo aporta información de la aplicación.
          </div>
        </div>

        <section class="tp-origin-section" aria-labelledby="tpGenerationOriginHeading">
          <div style="margin-bottom:10px;">
            <strong id="tpGenerationOriginHeading" style="font-size:0.84rem;">Incluir origen y documentación en el Test Plan</strong>
            <div style="margin-top:3px; color:var(--muted); font-size:0.74rem;">La PBI seleccionada siempre se usa para generar el contenido; esta opción añade su enlace al Test Plan.</div>
          </div>
          <div class="tp-origin-grid">
            <div>
              <label class="tp-origin-option">
                <input id="tpIncludeSourcePbi" type="checkbox" checked onchange="window.toggleGenerationOriginOption('includeSourcePbi', this.checked)">
                <span>Incluir PBI de origen</span>
              </label>
              <input id="tpSourcePbiUrl" type="url" class="tp-field-input" style="margin-top:7px;" placeholder="Enlace Jira del PBI seleccionado" aria-label="Enlace del PBI de origen" oninput="window.updateGenerationSourceUrl('sourcePbiUrl', this.value)">
            </div>
            <div>
              <label class="tp-origin-option">
                <input id="tpIncludeSourceQas" type="checkbox" onchange="window.toggleGenerationOriginOption('includeSourceQas', this.checked)">
                <span>Incluir QAS de origen</span>
              </label>
              <div id="tpSourceQasFields" hidden>
                <input id="tpSourceQasUrl" type="url" class="tp-field-input" style="margin-top:7px;" placeholder="https://jira.ejemplo.com/browse/QAS-123" aria-label="Enlace del QAS de origen" oninput="window.updateGenerationSourceUrl('sourceQasUrl', this.value)">
              </div>
            </div>
          </div>
          <details style="margin-top:12px; border-top:1px solid var(--border); padding-top:10px;">
            <summary style="cursor:pointer; font-size:0.8rem; font-weight:600;">Adjuntar documentos o enlaces</summary>
            <div style="margin-top:10px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
                <strong style="font-size:0.78rem;">Enlaces de documentación</strong>
                <button type="button" class="btn-sec" onclick="window.addGenerationReferenceLink()">+ Añadir enlace</button>
              </div>
              <div id="tpGenerationReferenceRows"></div>
              <div id="tpGenerationReferenceEmpty" style="margin-top:6px; color:var(--muted); font-size:0.74rem;">Aún no hay enlaces adicionales.</div>
              <div style="margin-top:12px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                <button type="button" class="btn-sec" onclick="document.getElementById('tpGenerationFiles').click()">+ Adjuntar documentos</button>
                <input id="tpGenerationFiles" type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.csv,.txt,.md" style="display:none;" onchange="window.updateGenerationFileList(this.files)">
                <span id="tpGenerationFilesList" style="color:var(--muted); font-size:0.74rem;">PDF, Office, ODT, CSV, TXT o Markdown; máximo 10 MB por archivo.</span>
              </div>
              <div style="margin-top:5px; color:var(--muted); font-size:0.72rem;">Los documentos se guardan en QA Force; no se suben automáticamente a Jira.</div>
            </div>
          </details>
        </section>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:6px;">
          <button type="button" class="btn-sec" onclick="closeGenericModal()">Cancelar</button>
          <button type="button" class="btn-primary-action" id="btnConfirmGenerateTpCombo" onclick="window.submitGenerateTpFromCombos()" disabled>
            Generar TP
          </button>
        </div>

        <div id="tpComboSpinner" class="spinner-box">
          <div class="spinner-row">
            <div class="spinner"></div>
            <div id="tpComboProgressMessage">Leyendo la PBI de Jira y el contexto seleccionado...</div>
          </div>
          <div style="width:100%; display:flex; flex-direction:column; gap:8px;">
            <div id="tpComboProgressTrack" class="tp-generation-progress" role="progressbar" aria-label="Progreso de generación del Test Plan" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
              <div id="tpComboProgressBar" class="tp-generation-progress-bar"></div>
            </div>
            <div class="tp-generation-progress-meta">
              <span id="tpComboProgressMeta">Preparando generación...</span>
              <span id="tpComboProgressPercent">0%</span>
            </div>
          </div>
        </div>

        <div id="tpComboErrorBox" style="display:none; padding:10px 12px; border-radius:8px; background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.45); color:#fca5a5; font-size:0.82rem; word-break:break-word;"></div>
      </div>
    `, { wide: false });

    renderGenerationReferenceLinks();
    await Promise.all([initPickerFromJiraExplorer(), loadConfluenceProjects()]);
  };

  // Inicializa el selector de proyecto reutilizando los datos del explorador Jira.
  async function initPickerFromJiraExplorer() {
    const projSel = document.getElementById('tpComboProject');
    const typeSel = document.getElementById('tpComboIssueType');
    const issueSel = document.getElementById('tpComboIssue');
    if (!projSel || !typeSel || !issueSel) return;

    try {
      const creds = await resolveJiraCreds(true);
      const metaRes = await fetch('/api/jira-explorer/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(creds)
      });
      const meta = await metaRes.json();
      if (!metaRes.ok) {
        throw new Error(meta.error || 'Error cargando metadatos de Jira');
      }

      const projects = Array.isArray(meta.projects) ? meta.projects : [];
      projSel.innerHTML =
        `<option value="ALL">QAT + QAS (Por defecto)</option>` +
        projects.map(p => `<option value="${esc(p.key)}">${esc(p.key)} — ${esc(p.name)}</option>`).join('');

      const jexProj = document.getElementById('jexProjectCombo')?.value;
      if (jexProj && [...projSel.options].some(o => o.value === jexProj)) {
        projSel.value = jexProj;
      }

      const issueTypes = Array.isArray(meta.issueTypes) ? meta.issueTypes : [];
      typeSel.innerHTML =
        `<option value="ALL">Todos los tipos</option>` +
        issueTypes.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');

      await window.onTpProjectOrTypeChange();
    } catch (err) {
      issueSel.innerHTML = `<option value="">Error: ${esc(err.message)}</option>`;
      notify(`Error cargando datos de Jira: ${err.message}`, 'error');
    }
  }

  // Carga desde el backend los proyectos disponibles en Confluence.
  async function loadConfluenceProjects() {
    const projectSel = document.getElementById('tpConfluenceProject');
    const status = document.getElementById('tpConfluenceProjectStatus');
    if (!projectSel) return;

    try {
      const res = await fetch('/api/test-plans/confluence-projects');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error cargando proyectos de Confluence');

      const projects = Array.isArray(data.projects) ? data.projects : [];
      projectSel.innerHTML =
        `<option value="">Sin contexto adicional</option>` +
        projects.map(project => `<option value="${esc(project.id)}">${esc(project.title)}</option>`).join('');
      if (status) {
        status.textContent = projects.length
          ? 'El contenido de la página del proyecto y sus subpáginas se añadirá al prompt como contexto de aplicación.'
          : 'No hay proyectos hijos disponibles en la página Proyectos QAS.';
      }
    } catch (err) {
      projectSel.innerHTML = '<option value="">Contexto Confluence no disponible</option>';
      if (status) {
        status.textContent = `No se pudieron cargar los proyectos de Confluence: ${err.message}`;
        status.style.color = 'var(--danger, #f87171)';
      }
    }
  }

  // Renderiza los enlaces adicionales capturados antes de generar el Test Plan.
  function renderGenerationReferenceLinks() {
    const metadata = tpState.generationMetadata;
    const rows = document.getElementById('tpGenerationReferenceRows');
    const empty = document.getElementById('tpGenerationReferenceEmpty');
    if (!metadata || !rows) return;

    rows.innerHTML = metadata.referenceLinks.map((link, index) => `
      <div class="tp-generation-reference-row">
        <input type="text" class="tp-field-input" aria-label="Título del enlace ${index + 1}" placeholder="Nombre del enlace" value="${esc(link.label)}" oninput="window.updateGenerationReferenceLink(${index}, 'label', this.value)">
        <input type="url" class="tp-field-input" aria-label="URL del enlace ${index + 1}" placeholder="https://..." value="${esc(link.url)}" oninput="window.updateGenerationReferenceLink(${index}, 'url', this.value)">
        <button type="button" class="btn-ghost-danger" aria-label="Eliminar enlace ${index + 1}" onclick="window.removeGenerationReferenceLink(${index})">Eliminar</button>
      </div>
    `).join('');
    if (empty) empty.style.display = metadata.referenceLinks.length ? 'none' : '';
  }

  // Cambia si los enlaces de origen se incluirán en el Test Plan generado.
  window.toggleGenerationOriginOption = function (field, included) {
    const metadata = tpState.generationMetadata;
    if (!metadata || !['includeSourcePbi', 'includeSourceQas'].includes(field)) return;
    metadata[field] = Boolean(included);

    const pbiUrl = document.getElementById('tpSourcePbiUrl');
    if (pbiUrl) pbiUrl.disabled = !metadata.includeSourcePbi;
    const qasFields = document.getElementById('tpSourceQasFields');
    if (qasFields) qasFields.hidden = !metadata.includeSourceQas;
  };

  // Actualiza la URL de origen introducida en el formulario de generación.
  window.updateGenerationSourceUrl = function (field, value) {
    const metadata = tpState.generationMetadata;
    if (!metadata || !['sourcePbiUrl', 'sourceQasUrl'].includes(field)) return;
    metadata[field] = value;
    if (field === 'sourcePbiUrl') metadata.sourcePbiUrlEdited = true;
  };

  // Añade una fila para enlazar documentación al Test Plan que se va a generar.
  window.addGenerationReferenceLink = function () {
    if (!tpState.generationMetadata) return;
    tpState.generationMetadata.referenceLinks.push({ label: '', url: '' });
    renderGenerationReferenceLinks();
  };

  // Actualiza un título o URL de la documentación del formulario de generación.
  window.updateGenerationReferenceLink = function (index, field, value) {
    const links = tpState.generationMetadata?.referenceLinks;
    if (!Array.isArray(links) || !links[index] || !['label', 'url'].includes(field)) return;
    links[index][field] = value;
  };

  // Elimina un enlace del formulario antes de iniciar la generación.
  window.removeGenerationReferenceLink = function (index) {
    const links = tpState.generationMetadata?.referenceLinks;
    if (!Array.isArray(links) || index < 0 || index >= links.length) return;
    links.splice(index, 1);
    renderGenerationReferenceLinks();
  };

  // Actualiza el resumen de archivos seleccionados para la generación.
  window.updateGenerationFileList = function (fileList) {
    const files = Array.from(fileList || []);
    const summary = document.getElementById('tpGenerationFilesList');
    if (!summary) return;
    summary.textContent = files.length
      ? files.map(file => `${file.name} (${(file.size / 1024).toFixed(0)} KB)`).join(', ')
      : 'PDF, Office, ODT, CSV, TXT o Markdown; máximo 10 MB por archivo.';
  };

  // Actualiza las opciones de Test Case al cambiar proyecto o tipo.
  window.onTpProjectOrTypeChange = async function () {
    const projVal = document.getElementById('tpComboProject')?.value || 'ALL';
    const typeVal = document.getElementById('tpComboIssueType')?.value || 'ALL';
    const issueSel = document.getElementById('tpComboIssue');
    const btnGen = document.getElementById('btnConfirmGenerateTpCombo');

    if (btnGen) btnGen.disabled = true;
    if (!issueSel) return;
    issueSel.innerHTML = `<option value="">Cargando tareas...</option>`;

    try {
      const creds = await resolveJiraCreds();
      const res = await fetch('/api/jira-explorer/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...creds,
          projectKey: projVal,
          listType: 'all',
          customJql: '',
          issueType: typeVal,
          status: 'ALL',
          searchText: '',
          maxResults: 80
        })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Error obteniendo tareas desde Jira');
      }

      tpState.pickerIssues = Array.isArray(data.issues) ? data.issues : [];
      if (!tpState.pickerIssues.length) {
        issueSel.innerHTML = `<option value="">No hay tareas para esa selección</option>`;
        return;
      }

      issueSel.innerHTML =
        `<option value="">-- Selecciona una tarea --</option>` +
        tpState.pickerIssues
          .map(it => `<option value="${esc(it.key)}" data-project="${esc(it.project || 'QAS')}">${esc(it.key)} — ${esc(it.summary)}</option>`)
          .join('');
    } catch (err) {
      issueSel.innerHTML = `<option value="">Error: ${esc(err.message)}</option>`;
      notify(`Error cargando tareas: ${err.message}`, 'error');
    }
  };

  // Guarda la selección actual del Test Case en el estado del formulario.
  window.onTpIssueComboChange = function () {
    const btnGen = document.getElementById('btnConfirmGenerateTpCombo');
    const issueKey = (document.getElementById('tpComboIssue')?.value || '').trim().toUpperCase();
    if (btnGen) btnGen.disabled = !issueKey;

    const metadata = tpState.generationMetadata;
    const pbiUrlInput = document.getElementById('tpSourcePbiUrl');
    if (metadata && pbiUrlInput && !metadata.sourcePbiUrlEdited) {
      const selectedIssue = tpState.pickerIssues.find(issue => String(issue.key).toUpperCase() === issueKey);
      metadata.sourcePbiUrl = selectedIssue?.url || '';
      pbiUrlInput.value = metadata.sourcePbiUrl;
    }
  };

  // Envía la selección y genera un Test Plan desde los combos de Jira.
  window.submitGenerateTpFromCombos = async function () {
    const issueSel = document.getElementById('tpComboIssue');
    const pbiKey = (issueSel?.value || '').trim().toUpperCase();
    const selectedOpt = issueSel?.options?.[issueSel.selectedIndex];
    const jiraProjectKey = (
      selectedOpt?.getAttribute('data-project') ||
      document.getElementById('tpComboProject')?.value ||
      pbiKey.split('-')[0] ||
      'QAS'
    ).trim().toUpperCase();
    const confluenceProjectPageId = document.getElementById('tpConfluenceProject')?.value || '';
    const metadata = tpState.generationMetadata || {};
    const includeSourcePbi = metadata.includeSourcePbi !== false;
    const includeSourceQas = metadata.includeSourceQas === true;
    const selectedIssue = tpState.pickerIssues.find(issue => String(issue.key).toUpperCase() === pbiKey);
    const sourcePbiUrl = includeSourcePbi
      ? String(document.getElementById('tpSourcePbiUrl')?.value || selectedIssue?.url || '').trim()
      : '';
    const sourceQasUrl = includeSourceQas
      ? String(document.getElementById('tpSourceQasUrl')?.value || '').trim()
      : '';
    const referenceLinks = (metadata.referenceLinks || [])
      .map(link => ({ label: String(link.label || '').trim(), url: String(link.url || '').trim() }))
      .filter(link => link.label || link.url);
    const files = Array.from(document.getElementById('tpGenerationFiles')?.files || []);

    if (!pbiKey) return;
    if (includeSourcePbi && sourcePbiUrl && !safeExternalUrl(sourcePbiUrl)) {
      notify('El enlace del PBI debe ser una URL HTTP o HTTPS válida.', 'error');
      return;
    }
    if (includeSourceQas && !safeExternalUrl(sourceQasUrl)) {
      notify('Añade una URL Jira válida para el QAS de origen.', 'error');
      return;
    }
    if (referenceLinks.length > 30) {
      notify('No se permiten más de 30 enlaces de documentación.', 'error');
      return;
    }
    const invalidReference = referenceLinks.find(link =>
      !link.label || !safeExternalUrl(link.url)
    );
    if (invalidReference) {
      notify('Cada enlace de documentación necesita un título y una URL HTTP o HTTPS válida.', 'error');
      return;
    }
    const invalidFile = files.find(file =>
      file.size > 10 * 1024 * 1024 || !/\.(csv|doc|docx|md|odp|ods|odt|pdf|ppt|pptx|txt|xls|xlsx)$/i.test(file.name)
    );
    if (invalidFile) {
      notify(`${invalidFile.name}: formato no permitido o supera 10 MB.`, 'error');
      return;
    }

    const btnGen = document.getElementById('btnConfirmGenerateTpCombo');
    const spinner = document.getElementById('tpComboSpinner');
    const errBox = document.getElementById('tpComboErrorBox');
    const progressMessage = document.getElementById('tpComboProgressMessage');
    const progressTrack = document.getElementById('tpComboProgressTrack');
    const progressBar = document.getElementById('tpComboProgressBar');
    const progressMeta = document.getElementById('tpComboProgressMeta');
    const progressPercent = document.getElementById('tpComboProgressPercent');
    const progressState = { casePhaseStartedAt: 0 };

    // Actualiza el progreso visible a partir de un evento SSE del servidor.
    const updateGenerationProgress = event => {
      let percentage = 0;
      if (event.stage === 'reading') {
        percentage = 3;
      } else if (event.stage === 'outline') {
        percentage = 8;
      } else if (event.stage === 'cases') {
        const total = Number(event.total) || 0;
        const completed = Math.min(Number(event.completed) || 0, total);
        if (!progressState.casePhaseStartedAt && event.status === 'started' && completed === 0) {
          progressState.casePhaseStartedAt = Date.now();
        }
        percentage = total ? 10 + Math.round(80 * completed / total) : 10;

        if (progressMeta) {
          let meta = `${completed}/${total} Test Cases completados`;
          if (completed > 0 && completed < total && progressState.casePhaseStartedAt) {
            const elapsedSeconds = (Date.now() - progressState.casePhaseStartedAt) / 1000;
            const remainingSeconds = Math.ceil((elapsedSeconds / completed) * (total - completed));
            const remaining = remainingSeconds < 60
              ? `~${remainingSeconds} s restantes`
              : `~${Math.ceil(remainingSeconds / 60)} min restantes`;
            meta += ` · ${remaining}`;
          } else if (completed === total && total > 0) {
            meta = 'Todos los Test Cases completados';
          }
          progressMeta.textContent = meta;
        }
      } else if (event.stage === 'saving') {
        percentage = 96;
      }

      if (progressMessage) progressMessage.textContent = event.message || 'Generando Test Plan...';
      if (progressTrack) progressTrack.setAttribute('aria-valuenow', String(percentage));
      if (progressBar) progressBar.style.width = `${percentage}%`;
      if (progressPercent) progressPercent.textContent = `${percentage}%`;
    };

    if (errBox) {
      errBox.style.display = 'none';
      errBox.textContent = '';
    }
    if (progressBar) progressBar.style.width = '0%';
    if (progressTrack) progressTrack.setAttribute('aria-valuenow', '0');
    if (progressMeta) progressMeta.textContent = 'Preparando generación...';
    if (progressPercent) progressPercent.textContent = '0%';
    if (btnGen) btnGen.disabled = true;
    if (spinner) spinner.style.display = 'flex';

    try {
      const res = await fetch('/api/test-plans/generate-from-pbi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          pbiKey,
          projectKey: jiraProjectKey,
          issueFallback: tpState.pickerIssues.find(x => String(x.key).toUpperCase() === pbiKey) || null,
          confluenceProjectPageId,
          includeSourcePbi,
          includeSourceQas,
          sourcePbiUrl,
          sourceQasUrl,
          referenceLinks,
          model: 'auto',
          jiraCreds: await resolveJiraCreds(true)
        })
      });

      const data = await readGenerationEventStream(res, updateGenerationProgress);

      if (btnGen) btnGen.disabled = false;
      if (spinner) spinner.style.display = 'none';

      if (!res.ok || !data.plan) {
        const msg = data.error || `Error ${res.status} generando Test Plan`;
        if (errBox) {
          errBox.textContent = `❌ ${msg}`;
          errBox.style.display = 'block';
        }
        notify(msg, 'error');
        return;
      }

      const attachmentFailures = [];
      if (files.length) {
        if (btnGen) btnGen.disabled = true;
        if (spinner) spinner.style.display = 'flex';
        if (progressMessage) progressMessage.textContent = 'Adjuntando documentos al Test Plan...';
        if (progressMeta) progressMeta.textContent = `0/${files.length} documentos adjuntados`;
        if (progressTrack) progressTrack.setAttribute('aria-valuenow', '100');
        if (progressBar) progressBar.style.width = '100%';
        if (progressPercent) progressPercent.textContent = '100%';

        for (let index = 0; index < files.length; index++) {
          if (progressMessage) progressMessage.textContent = `Adjuntando ${files[index].name}...`;
          if (progressMeta) progressMeta.textContent = `${index}/${files.length} documentos adjuntados`;
          try {
            await uploadSingleTestPlanAttachment(data.plan.id, files[index]);
          } catch (error) {
            attachmentFailures.push(`${files[index].name}: ${error.message}`);
          }
          if (progressMeta) progressMeta.textContent = `${index + 1}/${files.length} documentos procesados`;
        }
        if (spinner) spinner.style.display = 'none';
      }

      closeGenericModal();
      if (attachmentFailures.length) {
        console.error('[TP-HUB] Test Plan generado, pero algunos documentos no se adjuntaron:', attachmentFailures);
        notify(
          `Test Plan generado. No se pudieron adjuntar ${attachmentFailures.length} archivo(s); puedes reintentarlo desde el editor. ${attachmentFailures[0]}`,
          'error'
        );
      } else {
        notify(
          `Test Plan "${data.plan.testPlanTitle}" generado con Copilot en estado Borrador` +
          (files.length ? ` con ${files.length} documento(s) adjunto(s)` : '')
        );
      }
      await loadTestPlansDashboard();
    } catch (err) {
      const msg = err.message || 'Error de red';
      if (btnGen) btnGen.disabled = false;
      if (spinner) spinner.style.display = 'none';
      if (errBox) {
        errBox.textContent = `❌ ${msg}`;
        errBox.style.display = 'block';
      }
      notify(msg, 'error');
    }
  };

  // Abre el editor del plan y carga sus casos para revisión.
  window.openTestPlanModal = async function (planId) {
    try {
      const res = await fetch(`/api/test-plans/${encodeURIComponent(planId)}`);
      const data = await res.json();
      if (!res.ok || !data.plan) {
        notify('No se pudo abrir el Test Plan', 'error');
        return;
      }

      tpState.editingPlan = structuredClone(data.plan);
      tpState.selectedTcIndex = 0;
      tpState.activeTcDetailsCollapsed = false;
      tpState.expandedModalTcSteps = (tpState.editingPlan.testCases?.[0]?.steps || [])
        .map((_, index) => index);
      tpState.tcSidebarCollapsed = false;
      setWideModalMode(true);
      renderTestPlanEditorModal();
      const modal = document.getElementById('modal');
      if (modal) modal.classList.add('open');
      requestAnimationFrame(resizeAllModalTextareas);
    } catch (err) {
      notify(err.message || 'Error cargando Test Plan', 'error');
    }
  };

  // Actualiza en memoria un campo del caso de prueba activo.
  window.editActiveTcField = function (field, val, el = null) {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc) return;
    tc[field] = val;
    if (el) autoResizeTextarea(el);
    if (field === 'tcName') {
      const activeCard = document.querySelectorAll('.tp-tc-card')[tpState.selectedTcIndex];
      const nameDiv = activeCard?.querySelector('.tp-tc-card-name');
      if (nameDiv) nameDiv.textContent = val;
      const summaryName = document.querySelector('.tp-active-tc-summary-name');
      if (summaryName) summaryName.textContent = val || 'Sin nombre';
    }
    if (field === 'tcKey') {
      const summaryKey = document.querySelector('.tp-active-tc-summary-meta strong');
      if (summaryKey) summaryKey.textContent = `Test Case (${val})`;
    }
  };

  // Renderiza el editor con casos, pasos y controles de edición.
  function renderTestPlanEditorModal() {
    const plan = tpState.editingPlan;
    if (!plan) return;

    if (typeof plan.sourcePbiUrl !== 'string') plan.sourcePbiUrl = plan.pbi?.url || '';
    if (typeof plan.sourceQasUrl !== 'string') plan.sourceQasUrl = '';
    if (typeof plan.includeSourcePbi !== 'boolean') plan.includeSourcePbi = true;
    if (typeof plan.includeSourceQas !== 'boolean') plan.includeSourceQas = Boolean(plan.sourceQasUrl);
    if (!Array.isArray(plan.referenceLinks)) plan.referenceLinks = [];
    if (!Array.isArray(plan.attachments)) plan.attachments = [];
    const cases = plan.testCases || [];
    if (tpState.selectedTcIndex >= cases.length) tpState.selectedTcIndex = Math.max(0, cases.length - 1);
    const activeTc = cases[tpState.selectedTcIndex] || null;
    const sent = isPlanSent(plan);
    const planJiraKey = getPlanJiraKey(plan);
    const attachments = plan.attachments;
    const attachmentDownloadUrl = attachmentId =>
      `/api/test-plans/${encodeURIComponent(plan.id)}/attachments/${encodeURIComponent(attachmentId)}`;

    const { title, body } = getModalEls();
    if (!title || !body) return;

    setWideModalMode(true);
    title.innerText = `${plan.testPlanTitle} (${sent ? `Enviada${planJiraKey ? ` · ${planJiraKey}` : ''}` : 'Borrador'})`;

    const tcItemsHtml = cases.map((tc, idx) => {
      const tcJira = getCaseJiraKey(tc);
      const tcName = String(tc.tcName || tc.tcKey || `TC-${idx + 1}`).trim();
      const tcCompactKey = tcJira || tc.tcKey || `TC-${idx + 1}`;
      return `
        <div class="tp-tc-card ${idx === tpState.selectedTcIndex ? 'active' : ''}" onclick="window.selectModalTc(${idx})">
          ${tpState.tcSidebarCollapsed
            ? `<div class="tp-tc-card-compact-key">${esc(tcCompactKey)}</div>`
            : `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <strong style="font-size:0.8rem;">${esc(tcJira || tc.tcKey || `TC-${idx + 1}`)}</strong>
              <span class="stack-pill">${(tc.steps || []).length} pasos</span>
            </div>
            <div class="tp-tc-card-name" style="font-size:0.8rem; line-height:1.35; word-break:break-word;">${esc(tcName)}</div>
          `}
        </div>
      `;
    }).join('');

    const stepsHtml = activeTc
      ? (activeTc.steps || []).map((st, sIdx) => {
        const stepExpanded = tpState.expandedModalTcSteps.includes(sIdx);
        const toggleLabel = `${stepExpanded ? 'Plegar' : 'Desplegar'} paso ${sIdx + 1}`;
        return `
          <div class="tp-step-box">
            <strong class="tp-step-number" aria-label="Paso ${sIdx + 1}" title="Paso ${sIdx + 1}">${String(sIdx + 1).padStart(2, '0')}</strong>
            <details class="tp-step-details" data-step-index="${sIdx}" ${stepExpanded ? 'open' : ''} ontoggle="window.setModalTcStepExpanded(${sIdx}, this.open)">
              <summary class="tp-step-summary" aria-label="Plegar o desplegar paso ${sIdx + 1}">
                <span class="tp-step-summary-preview">${esc(st.action || 'Sin acción descrita')}</span>
              </summary>
              <div class="tp-step-fields-grid">
                <div>
                  <label class="tp-field-label">Acción</label>
                  <textarea rows="2" class="tp-field-textarea tp-auto-ta" oninput="window.editModalTcStep(${sIdx}, 'action', this.value, this)">${esc(st.action)}</textarea>
                </div>
                <div>
                  <label class="tp-field-label">Datos</label>
                  <textarea rows="2" class="tp-field-textarea tp-auto-ta" oninput="window.editModalTcStep(${sIdx}, 'data', this.value, this)">${esc(st.data)}</textarea>
                </div>
                <div>
                  <label class="tp-field-label">Resultado esperado</label>
                  <textarea rows="2" class="tp-field-textarea tp-auto-ta" oninput="window.editModalTcStep(${sIdx}, 'expectedResult', this.value, this)">${esc(st.expectedResult)}</textarea>
                </div>
              </div>
            </details>
            <div class="tp-step-actions">
              <button type="button" class="btn-sec tp-step-icon-btn tp-step-toggle" onclick="window.toggleModalTcStep(${sIdx})" title="${toggleLabel}" aria-label="${toggleLabel}">
                <span class="tp-step-chevron" aria-hidden="true"></span>
              </button>
              <button type="button" class="btn-ghost-danger tp-step-icon-btn tp-step-delete" onclick="window.deleteModalTcStep(${sIdx})" title="Eliminar paso" aria-label="Eliminar paso ${sIdx + 1}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 6h18"></path>
                  <path d="M8 6V4h8v2"></path>
                  <path d="m19 6-1 14H6L5 6"></path>
                  <path d="M10 11v5M14 11v5"></path>
                </svg>
              </button>
            </div>
          </div>
        `;
      }).join('')
      : '';

    const activeTcJira = activeTc ? getCaseJiraKey(activeTc) : '';

    body.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:14px;">
        <div class="tp-top-header-grid">
          <div>
            <label class="tp-field-label">Nombre del Test Plan</label>
            <textarea id="modalTpTitleInput" rows="1" class="tp-field-textarea tp-auto-ta" oninput="tpState.editingPlan.testPlanTitle = this.value; window.tpAutoResize(this)">${esc(plan.testPlanTitle)}</textarea>
          </div>
          <div>
            <label class="tp-field-label">Estado actual</label>
            <div style="padding-top:6px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span class="badge ${sent ? 'PASS' : 'RUNNING'}">${sent ? `Enviada${planJiraKey ? ` (${esc(planJiraKey)})` : ''}` : 'Borrador'}</span>
              ${planJiraKey ? `<span class="stack-pill">Jira TP: ${esc(planJiraKey)}</span>` : ''}
            </div>
          </div>
        </div>

        <div>
          <label class="tp-field-label">Descripción del Test Plan</label>
          <textarea id="modalTpDescInput" rows="2" class="tp-field-textarea tp-auto-ta" oninput="tpState.editingPlan.description = this.value; window.tpAutoResize(this)">${esc(plan.description || '')}</textarea>
        </div>

        <section class="tp-origin-section" aria-labelledby="tpOriginHeading">
          <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:12px;">
            <div>
              <strong id="tpOriginHeading" style="font-size:0.9rem;">Origen y documentación</strong>
              <div style="margin-top:3px; color:var(--muted); font-size:0.76rem;">Enlaces de origen se incluirán en Jira. Los archivos adjuntos se guardan en QA Force.</div>
            </div>
          </div>
          <div class="tp-origin-grid">
            <div>
              <label class="tp-origin-option" style="margin-bottom:6px;">
                <input type="checkbox" ${plan.includeSourcePbi ? 'checked' : ''} onchange="window.updateTestPlanOriginIncluded('includeSourcePbi', this.checked)">
                <span>Incluir PBI de origen en Jira</span>
              </label>
              <label class="tp-field-label" for="modalTpPbiUrl">PBI de origen (Jira)</label>
              <input id="modalTpPbiUrl" type="url" class="tp-field-input" placeholder="https://jira.ejemplo.com/browse/PBI-123" value="${esc(plan.sourcePbiUrl)}" oninput="window.updateTestPlanSourceField('sourcePbiUrl', this.value)">
              <a id="modalTpPbiPreview" class="tp-origin-link-preview" href="${esc(safeExternalUrl(plan.sourcePbiUrl))}" target="_blank" rel="noopener noreferrer" ${safeExternalUrl(plan.sourcePbiUrl) ? '' : 'hidden'}>Abrir PBI en Jira ↗</a>
            </div>
            <div>
              <label class="tp-origin-option" style="margin-bottom:6px;">
                <input type="checkbox" ${plan.includeSourceQas ? 'checked' : ''} onchange="window.updateTestPlanOriginIncluded('includeSourceQas', this.checked)">
                <span>Incluir QAS de origen en Jira</span>
              </label>
              <div id="modalTpQasFields" ${plan.includeSourceQas ? '' : 'hidden'}>
              <label class="tp-field-label" for="modalTpQasUrl">QAS de origen (Jira)</label>
              <input id="modalTpQasUrl" type="url" class="tp-field-input" placeholder="https://jira.ejemplo.com/browse/QAS-123" value="${esc(plan.sourceQasUrl)}" oninput="window.updateTestPlanSourceField('sourceQasUrl', this.value)">
              <a id="modalTpQasPreview" class="tp-origin-link-preview" href="${esc(safeExternalUrl(plan.sourceQasUrl))}" target="_blank" rel="noopener noreferrer" ${safeExternalUrl(plan.sourceQasUrl) ? '' : 'hidden'}>Abrir QAS en Jira ↗</a>
              </div>
            </div>
          </div>
          <div style="margin-top:14px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px;">
              <strong style="font-size:0.82rem;">Enlaces y documentación</strong>
              <button type="button" class="btn-sec" onclick="window.addTestPlanReferenceLink()">+ Añadir enlace</button>
            </div>
            ${(plan.referenceLinks || []).map((link, index) => {
              const href = safeExternalUrl(link?.url);
              return `
                <div class="tp-origin-link-row" data-reference-index="${index}">
                  <input type="text" class="tp-field-input" aria-label="Título del enlace ${index + 1}" placeholder="Nombre del enlace" value="${esc(link?.label)}" oninput="window.updateTestPlanReferenceLink(${index}, 'label', this.value)">
                  <div>
                    <input type="url" class="tp-field-input" aria-label="URL del enlace ${index + 1}" placeholder="https://..." value="${esc(link?.url)}" oninput="window.updateTestPlanReferenceLink(${index}, 'url', this.value)">
                    <a class="tp-origin-link-preview" data-reference-preview href="${esc(href)}" target="_blank" rel="noopener noreferrer" ${href ? '' : 'hidden'}>Abrir enlace ↗</a>
                  </div>
                  <button type="button" class="btn-ghost-danger" aria-label="Eliminar enlace ${index + 1}" onclick="window.removeTestPlanReferenceLink(${index})">Eliminar</button>
                </div>
              `;
            }).join('')}
            ${plan.referenceLinks.length ? '' : '<div style="margin-top:7px; color:var(--muted); font-size:0.77rem;">Aún no hay enlaces adicionales.</div>'}
          </div>
          <div style="margin-top:14px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
              <strong style="font-size:0.82rem;">Documentos adjuntos</strong>
              <button type="button" class="btn-sec" onclick="document.getElementById('modalTpAttachmentsInput').click()">+ Adjuntar archivos</button>
              <input id="modalTpAttachmentsInput" type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.csv,.txt,.md" style="display:none;" onchange="window.uploadTestPlanAttachments(this.files)">
            </div>
            <div style="margin-top:4px; color:var(--muted); font-size:0.74rem;">PDF, Office, ODT, CSV, TXT o Markdown. Máximo 10 MB por archivo.</div>
            <div id="tpAttachmentStatus" role="status" style="margin-top:6px; color:var(--muted); font-size:0.76rem;"></div>
            <div style="margin-top:8px;">
              ${attachments.map(attachment => `
                <div class="tp-origin-attachment-row">
                  <div class="tp-origin-attachment-name">
                    <a href="${esc(attachmentDownloadUrl(attachment.id))}" style="color:var(--primary);">${esc(attachment.name)}</a>
                    <span class="tp-origin-attachment-meta"> · ${(Number(attachment.size || 0) / 1024).toFixed(0)} KB</span>
                  </div>
                  <button type="button" class="btn-ghost-danger" onclick="window.deleteTestPlanAttachment('${esc(attachment.id)}')">Eliminar</button>
                </div>
              `).join('')}
              ${attachments.length ? '' : '<div style="color:var(--muted); font-size:0.77rem;">No hay documentos adjuntos.</div>'}
            </div>
          </div>
        </section>

        <div class="tp-modal-grid ${tpState.tcSidebarCollapsed ? 'tp-tc-sidebar-collapsed' : ''}">
          <div class="tp-tc-sidebar">
            <div class="tp-tc-sidebar-heading">
              <strong style="font-size:${tpState.tcSidebarCollapsed ? '0.78rem' : '0.88rem'};">${tpState.tcSidebarCollapsed ? 'TCs' : `Test Cases (${cases.length})`}</strong>
              <div class="tp-tc-sidebar-actions">
                <button type="button" class="btn-sec tp-tc-sidebar-add" onclick="window.addModalTestCase()" aria-label="Añadir Test Case" title="Añadir Test Case">${tpState.tcSidebarCollapsed ? '+' : '+ Test Case'}</button>
                <button type="button" class="btn-sec tp-tc-sidebar-toggle" onclick="window.toggleModalTcSidebar()" aria-pressed="${tpState.tcSidebarCollapsed ? 'true' : 'false'}" aria-label="${tpState.tcSidebarCollapsed ? 'Ampliar panel de Test Cases' : 'Compactar panel de Test Cases'}" title="${tpState.tcSidebarCollapsed ? 'Ampliar panel de Test Cases' : 'Compactar panel de Test Cases'}">${tpState.tcSidebarCollapsed ? '›' : '‹'}</button>
              </div>
            </div>
            <div class="tp-tc-list-scroll">${tcItemsHtml}</div>
          </div>

          <div style="display:flex; flex-direction:column; gap:12px;">
            ${activeTc ? `
              <details class="tp-active-tc-details" ${tpState.activeTcDetailsCollapsed ? '' : 'open'} ontoggle="window.setActiveTcDetailsExpanded(this.open)">
                <summary class="tp-active-tc-summary">
                  <span class="tp-active-tc-summary-copy">
                    <span class="tp-active-tc-summary-meta">
                      <strong style="font-size:0.9rem;">Test Case (${esc(activeTc.tcKey)})</strong>
                      ${activeTcJira ? `<span class="badge PASS">Jira: ${esc(activeTcJira)}</span>` : ''}
                    </span>
                    <span class="tp-active-tc-summary-name">${esc(activeTc.tcName || 'Sin nombre')}</span>
                  </span>
                  <span class="tp-active-tc-summary-hint">Detalles</span>
                </summary>
                <div class="tp-active-tc-content">
                  <div class="tp-active-tc-actions">
                    <button type="button" class="btn-ghost-danger" onclick="window.deleteModalTestCase()">Eliminar TC</button>
                  </div>
                  <div style="display:grid; grid-template-columns:130px 1fr; gap:10px; align-items:start;">
                    <div>
                      <label class="tp-field-label">Clave</label>
                      <input type="text" class="tp-field-input" value="${esc(activeTc.tcKey)}" oninput="window.editActiveTcField('tcKey', this.value)">
                    </div>
                    <div>
                      <label class="tp-field-label">Nombre del Test Case</label>
                      <textarea rows="1" class="tp-field-textarea tp-auto-ta" oninput="window.editActiveTcField('tcName', this.value, this)">${esc(activeTc.tcName)}</textarea>
                    </div>
                  </div>
                  <div>
                    <label class="tp-field-label">Descripción del Test Case (Cobertura y Precondiciones)</label>
                    <textarea rows="3" class="tp-field-textarea tp-auto-ta" oninput="window.editActiveTcField('description', this.value, this)">${esc(activeTc.description || '')}</textarea>
                  </div>
                </div>
              </details>

              <div style="display:flex; justify-content:space-between; align-items:center;">
                <strong style="font-size:0.88rem;">Pasos del Test Case (${(activeTc.steps || []).length})</strong>
                <button type="button" class="btn-sec" onclick="window.addModalTcStep()">+ Añadir paso</button>
              </div>
              <div class="tp-steps-scroll">${stepsHtml}</div>
            ` : `<div style="color:var(--muted); font-size:0.84rem;">Añade un Test Case para empezar.</div>`}
          </div>
        </div>

        <div id="confirmTpSpinner" class="spinner-box">
          <div class="spinner-row">
            <div class="spinner"></div>
            <div>${sent ? 'Actualizando Test Plan y Test Cases en Jira...' : 'Creando Test Plan y Test Cases en Jira y guardando aprendizaje...'}</div>
          </div>
        </div>

        <div class="tp-modal-footer">
          ${sent ? `<span style="margin-right:auto; font-size:0.78rem; color:var(--muted);">Ya enviado a Jira${planJiraKey ? ` (${esc(planJiraKey)})` : ''}: solo se permite editar y guardar cambios.</span>` : ''}
          <button type="button" class="btn-sec" id="btnSaveTpModal" onclick="window.saveTestPlanModalChanges()">${sent ? 'Guardar cambios' : 'Guardar'}</button>
          ${sent ? '' : `<button type="button" class="btn-save" id="btnConfirmTpModal" onclick="window.confirmTestPlanModalChanges()">Confirmar</button>`}
        </div>
      </div>
    `;

    requestAnimationFrame(resizeAllModalTextareas);
  }

  window.renderTestPlanEditorModal = renderTestPlanEditorModal;

  // Actualiza uno de los enlaces de origen del Test Plan en memoria.
  window.updateTestPlanSourceField = function (field, value) {
    const plan = tpState.editingPlan;
    if (!plan || !['sourcePbiUrl', 'sourceQasUrl'].includes(field)) return;
    plan[field] = value;

    const previewId = field === 'sourcePbiUrl' ? 'modalTpPbiPreview' : 'modalTpQasPreview';
    const preview = document.getElementById(previewId);
    if (preview) {
      const href = safeExternalUrl(value);
      preview.href = href;
      preview.hidden = !href;
    }
  };

  // Activa o desactiva la publicación de los enlaces de origen del Test Plan.
  window.updateTestPlanOriginIncluded = function (field, included) {
    const plan = tpState.editingPlan;
    if (!plan || !['includeSourcePbi', 'includeSourceQas'].includes(field)) return;
    plan[field] = Boolean(included);
    if (field === 'includeSourceQas') {
      const qasFields = document.getElementById('modalTpQasFields');
      if (qasFields) qasFields.hidden = !plan.includeSourceQas;
    }
  };

  // Actualiza una fila de enlaces de documentación del Test Plan.
  window.updateTestPlanReferenceLink = function (index, field, value) {
    const links = tpState.editingPlan?.referenceLinks;
    if (!Array.isArray(links) || !links[index] || !['label', 'url'].includes(field)) return;
    links[index][field] = value;
    if (field === 'url') {
      const row = document.querySelector(`.tp-origin-link-row[data-reference-index="${index}"]`);
      const preview = row?.querySelector('[data-reference-preview]');
      if (preview) {
        const href = safeExternalUrl(value);
        preview.href = href;
        preview.hidden = !href;
      }
    }
  };

  // Añade una fila vacía para capturar un enlace de documentación.
  window.addTestPlanReferenceLink = function () {
    if (!tpState.editingPlan) return;
    tpState.editingPlan.referenceLinks.push({ label: '', url: '' });
    renderTestPlanEditorModal();
  };

  // Elimina una fila de documentación seleccionada.
  window.removeTestPlanReferenceLink = function (index) {
    const links = tpState.editingPlan?.referenceLinks;
    if (!Array.isArray(links) || index < 0 || index >= links.length) return;
    links.splice(index, 1);
    renderTestPlanEditorModal();
  };

  // Convierte el contenido local de un archivo a Base64 para la API de adjuntos.
  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const separator = dataUrl.indexOf(',');
        if (separator < 0) {
          reject(new Error(`No se pudo leer el archivo ${file.name}.`));
          return;
        }
        resolve(dataUrl.slice(separator + 1));
      };
      reader.onerror = () => reject(reader.error || new Error(`No se pudo leer el archivo ${file.name}.`));
      reader.readAsDataURL(file);
    });
  }

  // Sube un documento individual y devuelve la metadata persistida por el backend.
  async function uploadSingleTestPlanAttachment(planId, file) {
    if (file.size > 10 * 1024 * 1024) {
      throw new Error('El archivo supera 10 MB.');
    }
    if (!/\.(csv|doc|docx|md|odp|ods|odt|pdf|ppt|pptx|txt|xls|xlsx)$/i.test(file.name)) {
      throw new Error('El formato del archivo no está permitido.');
    }

    const contentBase64 = await readFileAsBase64(file);
    const response = await fetch(`/api/test-plans/${encodeURIComponent(planId)}/attachments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name, contentBase64 })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Error subiendo el archivo.');
    return result.attachment;
  }

  // Sube documentos al almacenamiento persistente del Test Plan.
  window.uploadTestPlanAttachments = async function (fileList) {
    const plan = tpState.editingPlan;
    if (!plan) return;
    const files = Array.from(fileList || []);
    const status = document.getElementById('tpAttachmentStatus');
    let uploaded = 0;
    const failures = [];

    for (const file of files) {
      if (file.size > 10 * 1024 * 1024) {
        failures.push(`${file.name}: supera 10 MB.`);
        continue;
      }
      try {
        if (status) status.textContent = `Subiendo ${file.name}...`;
        const attachment = await uploadSingleTestPlanAttachment(plan.id, file);
        plan.attachments.push(attachment);
        uploaded += 1;
      } catch (error) {
        failures.push(`${file.name}: ${error.message}`);
      }
    }

    renderTestPlanEditorModal();
    const nextStatus = document.getElementById('tpAttachmentStatus');
    if (nextStatus) {
      nextStatus.textContent = failures.length
        ? `Subidos: ${uploaded}. No se pudieron subir ${failures.length} archivo(s).`
        : `Subidos correctamente: ${uploaded} archivo(s).`;
    }
    if (failures.length) {
      console.error('[TP-HUB] Error subiendo adjuntos:', failures);
      notify(`Subidos ${uploaded}; fallaron ${failures.length}. ${failures[0]}`, 'error');
    } else if (uploaded) {
      notify(`Se adjuntaron ${uploaded} documento(s) al Test Plan.`);
    }
  };

  // Elimina un adjunto persistido y actualiza la lista del editor.
  window.deleteTestPlanAttachment = async function (attachmentId) {
    const plan = tpState.editingPlan;
    if (!plan) return;
    try {
      const response = await fetch(
        `/api/test-plans/${encodeURIComponent(plan.id)}/attachments/${encodeURIComponent(attachmentId)}`,
        { method: 'DELETE' }
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Error eliminando el adjunto.');
      plan.attachments = result.attachments || [];
      renderTestPlanEditorModal();
      notify('Adjunto eliminado del Test Plan.');
    } catch (error) {
      notify(error.message, 'error');
    }
  };

  // Selecciona el caso visible en el editor del Test Plan.
  window.selectModalTc = function (idx) {
    tpState.selectedTcIndex = idx;
    tpState.activeTcDetailsCollapsed = false;
    const selectedTc = tpState.editingPlan?.testCases?.[idx];
    tpState.expandedModalTcSteps = (selectedTc?.steps || []).map((_, index) => index);
    renderTestPlanEditorModal();
  };

  // Muestra u oculta la barra lateral de casos del editor.
  window.toggleModalTcSidebar = function () {
    tpState.tcSidebarCollapsed = !tpState.tcSidebarCollapsed;
    renderTestPlanEditorModal();
  };

  // Expande o contrae los detalles del caso activo.
  window.setActiveTcDetailsExpanded = function (isExpanded) {
    tpState.activeTcDetailsCollapsed = !isExpanded;
  };

  // Añade un caso de prueba vacío al plan que se está editando.
  window.addModalTestCase = function () {
    if (!tpState.editingPlan) return;
    const list = tpState.editingPlan.testCases || [];
    const n = list.length + 1;
    const proj = tpState.editingPlan.projectKey || 'QAS';
    list.push({
      id: `tc-${Date.now()}-${n}`,
      tcKey: `${proj}-TC-${String(n).padStart(2, '0')}`,
      tcName: `Nuevo Test Case ${n}`,
      description: '',
      jiraKey: null,
      jiraIssueKey: null,
      steps: [{ stepNumber: 1, action: '', data: '-', expectedResult: '' }]
    });
    tpState.editingPlan.testCases = list;
    tpState.selectedTcIndex = list.length - 1;
    tpState.activeTcDetailsCollapsed = false;
    tpState.expandedModalTcSteps = [0];
    renderTestPlanEditorModal();
  };

  // Elimina el caso activo si el plan conserva al menos uno.
  window.deleteModalTestCase = function () {
    const list = tpState.editingPlan?.testCases;
    if (!Array.isArray(list) || !list.length) return;
    list.splice(tpState.selectedTcIndex, 1);
    tpState.selectedTcIndex = Math.max(0, tpState.selectedTcIndex - 1);
    tpState.activeTcDetailsCollapsed = false;
    const selectedTc = list[tpState.selectedTcIndex];
    tpState.expandedModalTcSteps = (selectedTc?.steps || []).map((_, index) => index);
    renderTestPlanEditorModal();
  };

  // Añade un paso vacío al caso activo.
  window.addModalTcStep = function () {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc) return;
    tc.steps = tc.steps || [];
    tc.steps.push({ stepNumber: tc.steps.length + 1, action: '', data: '-', expectedResult: '' });
    tpState.expandedModalTcSteps = Array.from(new Set([
      ...(tpState.expandedModalTcSteps || []),
      tc.steps.length - 1
    ]));
    renderTestPlanEditorModal();
  };

  // Elimina del caso activo el paso indicado.
  window.deleteModalTcStep = function (stepIdx) {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc || !Array.isArray(tc.steps)) return;
    tc.steps.splice(stepIdx, 1);
    tpState.expandedModalTcSteps = (tpState.expandedModalTcSteps || [])
      .filter(index => index !== stepIdx)
      .map(index => index > stepIdx ? index - 1 : index);
    renderTestPlanEditorModal();
  };

  // Expande o contrae un paso concreto del caso activo.
  window.setModalTcStepExpanded = function (stepIdx, isExpanded) {
    const expandedSteps = new Set(tpState.expandedModalTcSteps || []);
    if (isExpanded) expandedSteps.add(stepIdx);
    else expandedSteps.delete(stepIdx);
    tpState.expandedModalTcSteps = Array.from(expandedSteps);

    const details = document.querySelector(`.tp-step-details[data-step-index="${stepIdx}"]`);
    const toggleButton = details?.parentElement?.querySelector('.tp-step-toggle');
    if (toggleButton) {
      const label = `${isExpanded ? 'Plegar' : 'Desplegar'} paso ${stepIdx + 1}`;
      toggleButton.setAttribute('aria-label', label);
      toggleButton.title = label;
    }
  };

  // Alterna el estado expandido de un paso.
  window.toggleModalTcStep = function (stepIdx) {
    const details = document.querySelector(`.tp-step-details[data-step-index="${stepIdx}"]`);
    if (!details) return;
    details.open = !details.open;
    window.setModalTcStepExpanded(stepIdx, details.open);
  };

  // Actualiza una acción, dato o resultado esperado del paso seleccionado.
  window.editModalTcStep = function (stepIdx, field, val, el = null) {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc || !tc.steps || !tc.steps[stepIdx]) return;
    tc.steps[stepIdx][field] = val;
    if (el) {
      const fieldsGrid = el.closest('.tp-step-fields-grid');
      if (fieldsGrid) resizeStepTextareas(fieldsGrid);
      else autoResizeTextarea(el);
    }
    if (field === 'action') {
      const stepDetails = document.querySelector(`.tp-step-details[data-step-index="${stepIdx}"]`);
      const preview = stepDetails?.querySelector('.tp-step-summary-preview');
      if (preview) preview.textContent = val || 'Sin acción descrita';
    }
  };

  // Persiste los cambios locales del Test Plan en el backend.
  window.saveTestPlanModalChanges = async function () {
    const plan = tpState.editingPlan;
    if (!plan) return;

    const alreadySent = isPlanSent(plan);
    const btnSave = document.getElementById('btnSaveTpModal');
    const spinner = document.getElementById('confirmTpSpinner');
    if (btnSave) btnSave.disabled = true;
    if (alreadySent && spinner) spinner.style.display = 'flex';

    try {
      const titleInput = document.getElementById('modalTpTitleInput');
      const descInput = document.getElementById('modalTpDescInput');
      if (titleInput) plan.testPlanTitle = titleInput.value;
      if (descInput) plan.description = descInput.value;

      const payloadPlan = structuredClone(plan);
      const creds = alreadySent ? await resolveJiraCreds(true) : (tpState.jiraCreds || {});

      if (alreadySent) {
        console.group('[TP-HUB][SAVE-UI] Guardando cambios de TP ya enviado');
        console.log('TP:', {
          id: payloadPlan.id,
          jiraKey: getPlanJiraKey(payloadPlan),
          title: payloadPlan.testPlanTitle,
          description: payloadPlan.description,
          cases: (payloadPlan.testCases || []).map(tc => ({
            jiraKey: getCaseJiraKey(tc),
            tcName: tc.tcName,
            description: tc.description,
            steps: tc.steps
          }))
        });
        console.groupEnd();
      }

      const res = await fetch(`/api/test-plans/${encodeURIComponent(payloadPlan.id)}/save-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payloadPlan, planData: payloadPlan, jiraCreds: creds })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error guardando Test Plan');

      tpState.editingPlan = data.plan || payloadPlan;
      if (spinner) spinner.style.display = 'none';
      closeGenericModal();
      const jiraKey = getPlanJiraKey(tpState.editingPlan);
      notify(
        alreadySent
          ? `Cambios guardados y sincronizados en Jira${jiraKey ? ` (${jiraKey})` : ''}`
          : `Test Plan guardado en estado ${tpState.editingPlan.status || 'Borrador'}`
      );
      await loadTestPlansDashboard();
    } catch (err) {
      if (spinner) spinner.style.display = 'none';
      if (btnSave) btnSave.disabled = false;
      notify(err.message, 'error');
    }
  };

  // Confirma la revisión del plan y ejecuta la sincronización correspondiente.
  window.confirmTestPlanModalChanges = async function () {
    const plan = tpState.editingPlan;
    if (!plan) {
      console.warn('[TP-HUB][CONFIRM-UI] No hay plan en tpState.editingPlan');
      return;
    }

    if (isPlanSent(plan)) {
      notify('Este Test Plan ya fue enviado a Jira; usa Guardar cambios para editarlo.', 'info');
      renderTestPlanEditorModal();
      return;
    }

    console.group('[TP-HUB][CONFIRM-UI] Clic en Confirmar');
    console.log('Plan actual:', {
      id: plan?.id,
      projectKey: plan?.projectKey,
      title: plan?.testPlanTitle,
      testCasesCount: Array.isArray(plan?.testCases) ? plan.testCases.length : 0
    });

    const btnSave = document.getElementById('btnSaveTpModal');
    const btnConfirm = document.getElementById('btnConfirmTpModal');
    const spinner = document.getElementById('confirmTpSpinner');
    if (btnSave) btnSave.disabled = true;
    if (btnConfirm) btnConfirm.disabled = true;
    if (spinner) spinner.style.display = 'flex';

    try {
      const creds = await resolveJiraCreds(true);
      console.log('[TP-HUB][CONFIRM-UI] Credenciales resueltas:', {
        baseUrl: creds.baseUrl,
        userEmail: creds.userEmail,
        apiToken: maskToken(creds.apiToken)
      });

      const url = `/api/test-plans/${encodeURIComponent(plan.id)}/confirm`;
      const payload = { planData: plan, jiraCreds: creds };
      console.log('[TP-HUB][CONFIRM-UI] Enviando POST a:', url);

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const rawText = await res.text();
      console.log('[TP-HUB][CONFIRM-UI] Respuesta HTTP:', res.status, rawText);

      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch (parseErr) {
        console.error('[TP-HUB][CONFIRM-UI] Error parseando JSON de respuesta:', parseErr);
        throw new Error(`Respuesta no JSON (${res.status}): ${rawText.slice(0, 250)}`);
      }

      if (btnSave) btnSave.disabled = false;
      if (btnConfirm) btnConfirm.disabled = false;
      if (spinner) spinner.style.display = 'none';

      if (!res.ok || data.ok === false) {
        console.error('[TP-HUB][CONFIRM-UI] Fallo devuelto por backend:', data);
        throw new Error(data.error || `Error HTTP ${res.status} confirmando en Jira`);
      }

      const updatedPlan = data.plan || plan;
      const jiraKey = getPlanJiraKey(updatedPlan) || data.jiraTestPlanKey || data.jiraIssueKey || '';
      tpState.editingPlan = updatedPlan;

      console.log('[TP-HUB][CONFIRM-UI] Confirmación correcta:', {
        jiraKey,
        status: updatedPlan.status,
        cases: (updatedPlan.testCases || []).map(c => ({ tcKey: c.tcKey, jiraKey: getCaseJiraKey(c) }))
      });
      console.groupEnd();

      closeGenericModal();
      notify(`Enviada a Jira (${jiraKey || 'creada'}) y guardada en registro`);
      await loadTestPlansDashboard();
    } catch (err) {
      console.error('[TP-HUB][CONFIRM-UI] Excepción al confirmar:', err);
      console.groupEnd();
      if (btnSave) btnSave.disabled = false;
      if (btnConfirm) btnConfirm.disabled = false;
      if (spinner) spinner.style.display = 'none';
      notify(err.message, 'error');
    }
  };

  // Elimina el Test Plan seleccionado tras confirmar la acción.
  window.deleteTestPlanItem = async function (planId) {
    await fetch(`/api/test-plans/${encodeURIComponent(planId)}/delete`, { method: 'POST' });
    notify('Test Plan eliminado');
    loadTestPlansDashboard();
  };

  // Inicializa estilos, contenedores y eventos del Hub al cargar el script.
  function initTpHub() {
    injectStyles();
    injectHeaderSwitcher();
    ensureHomeContainerDom();
    ensureContainerDom();

    // Si el usuario cierra la modal pulsando la "X" de index.html o fuera, quitamos la clase ancha
    const modalEl = document.getElementById('modal');
    if (modalEl && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => {
        if (!modalEl.classList.contains('open')) {
          setWideModalMode(false);
        }
      });
      obs.observe(modalEl, { attributes: true, attributeFilter: ['class'] });
    }

    void window.switchMainDashboardView('home');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTpHub);
  } else {
    initTpHub();
  }
})();