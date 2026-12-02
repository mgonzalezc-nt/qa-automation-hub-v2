// Aísla el estado y las funciones del Hub para no contaminar el ámbito global.
(function () {
  const tpState = {
    activeView: 'home',
    plans: [],
    stats: { totalPlans: 0, draftPlans: 0, confirmedPlans: 0, totalCases: 0, learningCount: 0 },
    editingPlan: null,
    selectedTcIndex: 0,
    activeTcDetailsCollapsed: false,
    originDetailsCollapsed: false,
    originLinksEditing: false,
    expandedModalTcSteps: [],
    tcSidebarCollapsed: false,
    regenerationBusy: false,
    jiraCreds: null,
    pickerIssues: [],
    generationMetadata: null,
    testPlanFilters: { search: '', status: '', project: '', casePresence: '' }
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

  function hasTestPlanRegenerationContext(plan) {
    const hasReferenceLink = (plan?.referenceLinks || []).some(link =>
      String(link?.label || '').trim() && String(link?.url || '').trim()
    );
    return hasReferenceLink || (plan?.attachments || []).length > 0;
  }

  function refreshTestPlanRegenerationControls() {
    const plan = tpState.editingPlan;
    const actions = document.getElementById('tpRegenerationActions');
    if (!plan || !actions) return;

    const sent = isPlanSent(plan);
    const hasContext = hasTestPlanRegenerationContext(plan);
    const showActions = !sent && (hasContext || Boolean(plan.regenerationUndo));
    actions.style.display = showActions ? 'flex' : 'none';

    const regenerateButton = document.getElementById('btnRegenerateTpModal');
    const undoButton = document.getElementById('btnUndoTpRegeneration');
    if (regenerateButton) {
      regenerateButton.style.display = !sent && hasContext ? 'inline-flex' : 'none';
      regenerateButton.disabled = tpState.regenerationBusy;
    }
    if (undoButton) {
      undoButton.style.display = !sent && Boolean(plan.regenerationUndo) ? 'inline-flex' : 'none';
      undoButton.disabled = tpState.regenerationBusy;
    }
    const saveButton = document.getElementById('btnSaveTpModal');
    const confirmButton = document.getElementById('btnConfirmTpModal');
    if (saveButton) saveButton.disabled = tpState.regenerationBusy;
    if (confirmButton) confirmButton.disabled = tpState.regenerationBusy;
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

  let stepTextareaResizeObserver;
  function observeStepTextareaSizes(fieldsGrid) {
    if (typeof ResizeObserver === 'undefined') return;
    if (!stepTextareaResizeObserver) {
      stepTextareaResizeObserver = new ResizeObserver((entries) => {
        entries.forEach(({ target }) => {
          const grid = target.closest('.tp-step-fields-grid');
          if (!grid) return;

          const textareas = Array.from(grid.querySelectorAll('textarea.tp-auto-ta'));
          const height = target.getBoundingClientRect().height;
          if (textareas.every((textarea) => Math.abs(textarea.getBoundingClientRect().height - height) < 1)) return;

          textareas.forEach((textarea) => {
            if (textarea !== target) textarea.style.height = `${height}px`;
          });
        });
      });
    }

    fieldsGrid.querySelectorAll('textarea.tp-auto-ta').forEach((textarea) => {
      stepTextareaResizeObserver.observe(textarea);
    });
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
    observeStepTextareaSizes(fieldsGrid);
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
      generationLogIfOpen('credentials:resolved', { source: 'jira-explorer-form' });
      return tpState.jiraCreds;
    }

    const res = await fetchGenerationRequest('/api/jira-explorer/defaults');
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'No se pudo obtener la configuración de Jira');
    }

    tpState.jiraCreds = {
      baseUrl: (domUrl || data.baseUrl || '').trim(),
      userEmail: (domEmail || data.userEmail || '').trim(),
      apiToken: (domToken || data.apiToken || '').trim()
    };
    generationLogIfOpen('credentials:resolved', {
      source: 'server-defaults',
      baseUrlAvailable: Boolean(tpState.jiraCreds.baseUrl),
      userEmailAvailable: Boolean(tpState.jiraCreds.userEmail),
      apiTokenAvailable: Boolean(tpState.jiraCreds.apiToken)
    });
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

  const generationLogQueue = [];
  let generationLogFlushTimer = null;
  let previousGenerationBodyOverflow = null;

  function setGenerationBodyScrollLock(locked) {
    if (locked) {
      if (previousGenerationBodyOverflow === null && document.body) {
        previousGenerationBodyOverflow = document.body.style.overflow;
      }
      if (document.body) document.body.style.overflow = 'hidden';
      return;
    }
    if (previousGenerationBodyOverflow !== null && document.body) {
      document.body.style.overflow = previousGenerationBodyOverflow;
      previousGenerationBodyOverflow = null;
    }
  }

  function flushGenerationLogs() {
    if (generationLogFlushTimer) {
      clearTimeout(generationLogFlushTimer);
      generationLogFlushTimer = null;
    }
    if (!generationLogQueue.length) return;

    const entries = generationLogQueue.splice(0, 40);
    const body = JSON.stringify({ entries });
    void fetch('/api/diagnostics/test-plan-generation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body,
      keepalive: true
    }).then(response => {
      if (!response.ok) {
        console.warn('[TP-GENERATION] La terminal rechazó los diagnósticos:', response.status);
      }
    }).catch(error => {
        console.warn(
          '[TP-GENERATION] No se pudieron enviar los diagnósticos a la terminal:',
          error instanceof Error ? error.message : String(error)
        );
      });
    if (generationLogQueue.length) {
      generationLogFlushTimer = setTimeout(flushGenerationLogs, 100);
    }
  }

  function generationLog(event, details = {}) {
    const entry = { timestamp: new Date().toISOString(), event, details };
    console.info(`[TP-GENERATION] ${event}`, details);
    generationLogQueue.push(entry);

    if (event === 'open:start' || event === 'modal:close-complete') {
      flushGenerationLogs();
    } else if (!generationLogFlushTimer) {
      generationLogFlushTimer = setTimeout(flushGenerationLogs, 100);
    }
  }

  function isGenerationModalOpen() {
    return Boolean(document.getElementById('modal')?.classList.contains('tp-generation-modal'));
  }

  function generationLogIfOpen(event, details) {
    if (isGenerationModalOpen()) generationLog(event, details);
  }

  function generationElementSnapshot(element) {
    if (!element) return null;
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id || '',
      className: element.getAttribute('class') || '',
      display: style.display,
      visibility: style.visibility,
      pointerEvents: style.pointerEvents,
      zIndex: style.zIndex,
      rect: {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      },
      scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight
    };
  }

  function logGenerationModalSnapshot(event) {
    const modal = document.getElementById('modal');
    if (!modal) {
      generationLog(event, { modalFound: false });
      return;
    }

    const closeButton = modal.querySelector('.modal-header button');
    const cancelButton = modal.querySelector('[onclick*="closeGenericModal"]');
    const hitTest = element => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return generationElementSnapshot(document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2
      ));
    };

    generationLog(event, {
      readyState: document.readyState,
      windowScrollY: window.scrollY,
      documentScrollTop: document.documentElement.scrollTop,
      modal: generationElementSnapshot(modal),
      modalContent: generationElementSnapshot(modal.querySelector('.modal-content')),
      modalBody: generationElementSnapshot(document.getElementById('modalBody')),
      closeButton: generationElementSnapshot(closeButton),
      closeButtonHitTest: hitTest(closeButton),
      cancelButton: generationElementSnapshot(cancelButton),
      cancelButtonHitTest: hitTest(cancelButton)
    });
  }

  async function fetchGenerationRequest(url, options) {
    if (!isGenerationModalOpen()) return fetch(url, options);

    const startedAt = performance.now();
    const method = options?.method || 'GET';
    generationLog('request:start', { method, url });
    try {
      const response = await fetch(url, options);
      generationLog('request:complete', {
        method,
        url,
        status: response.status,
        ok: response.ok,
        durationMs: Math.round(performance.now() - startedAt)
      });
      return response;
    } catch (error) {
      generationLog('request:error', {
        method,
        url,
        durationMs: Math.round(performance.now() - startedAt),
        message: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  let generationInteractionDiagnosticsInstalled = false;
  let lastGenerationScrollLogAt = 0;
  function installGenerationInteractionDiagnostics() {
    if (generationInteractionDiagnosticsInstalled) return;
    generationInteractionDiagnosticsInstalled = true;

    const logInteraction = event => {
      const modal = document.getElementById('modal');
      const target = event.target instanceof Element ? event.target : null;
      const isOpenTrigger = Boolean(target?.closest('#btnOpenGenTpFromPbi'));
      const isModalOpen = Boolean(modal?.classList.contains('tp-generation-modal'));
      if (!isModalOpen && !isOpenTrigger) return;
      const hitTarget = document.elementFromPoint(event.clientX, event.clientY);
      generationLog(`interaction:${event.type}`, {
        trusted: event.isTrusted,
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        isOpenTrigger,
        isModalOpen,
        insideModal: Boolean(target && modal?.contains(target)),
        target: generationElementSnapshot(target),
        hitTest: generationElementSnapshot(hitTarget)
      });
    };
    document.addEventListener('pointerdown', logInteraction, true);
    document.addEventListener('click', logInteraction, true);
    window.addEventListener('scroll', () => {
      const modal = document.getElementById('modal');
      if (!modal?.classList.contains('tp-generation-modal')) return;
      const now = performance.now();
      if (now - lastGenerationScrollLogAt < 250) return;
      lastGenerationScrollLogAt = now;
      generationLog('scroll', {
        windowScrollY: window.scrollY,
        documentScrollTop: document.documentElement.scrollTop,
        modalScrollTop: modal.scrollTop,
        modalBodyScrollTop: document.getElementById('modalBody')?.scrollTop || 0
      });
    }, true);
  }

  // Activa o desactiva el formato ancho del modal genérico.
  function setWideModalMode(isWide) {
    const modal = document.getElementById('modal');
    if (!modal) return;
    modal.classList.toggle('tp-modal-wide', Boolean(isWide));
  }

  // Configura y abre el modal genérico con título, contenido y ancho opcional.
  function openGenericModal(titleText, bodyHtml, { wide = false, generation = false } = {}) {
    const { modal, title, body } = getModalEls();
    if (!modal || !title || !body) {
      notify('No se encontró #modal en index.html', 'error');
      return false;
    }
    const handleClose = event => {
      event.preventDefault();
      event.stopPropagation();
      closeGenericModal();
    };
    const closeButton = modal.querySelector('.modal-header button');
    if (closeButton) closeButton.onclick = handleClose;
    modal.onclick = event => {
      if (event.target === modal) handleClose(event);
    };
    setGenerationBodyScrollLock(generation);
    setWideModalMode(wide);
    modal.classList.toggle('tp-generation-modal', Boolean(generation));
    title.innerText = titleText;
    body.innerHTML = bodyHtml;
    body.querySelector('[data-tp-close-modal]')?.addEventListener('click', handleClose);
    modal.classList.add('open');
    if (generation) {
      generationLog('modal:dom-mounted', { htmlCharacters: bodyHtml.length });
      requestAnimationFrame(() => requestAnimationFrame(() => {
        logGenerationModalSnapshot('modal:layout-ready');
      }));
    }
    return true;
  }

  // Cierra el modal genérico y restaura el comportamiento del dashboard.
  function closeGenericModal() {
    const modal = document.getElementById('modal');
    const wasGenerationModalOpen = isGenerationModalOpen();
    if (wasGenerationModalOpen) {
      generationLog('modal:close-requested', {
        wasOpen: Boolean(document.getElementById('modal')?.classList.contains('open'))
      });
    }
    modal?.classList.remove('open', 'tp-modal-wide', 'tp-generation-modal');
    if (wasGenerationModalOpen) setGenerationBodyScrollLock(false);
    if (!wasGenerationModalOpen && typeof window.closeModal === 'function') {
      window.closeModal();
    }
    if (wasGenerationModalOpen) {
      generationLog('modal:close-complete', { isOpen: Boolean(modal?.classList.contains('open')) });
    }
  }
  window.closeGenericModal = closeGenericModal;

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
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .home-dashboard-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
      }
      .home-dashboard-title h2 {
        margin: 0;
        font-size: clamp(1.25rem, 1.8vw, 1.55rem);
        letter-spacing: -0.035em;
      }
      .home-dashboard-title p {
        margin: 3px 0 0;
        color: var(--muted);
        font-size: 0.82rem;
      }
      .home-dashboard-actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 8px;
      }
      .home-dashboard-actions button {
        min-height: 40px;
        padding: 9px 14px;
        font-size: 0.82rem;
      }
      .home-dashboard-actions .home-customize-button {
        display: grid;
        width: 40px;
        height: 40px;
        flex: 0 0 40px;
        place-items: center;
        padding: 0;
      }
      .home-customize-button svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-linecap: round;
        stroke-linejoin: round;
        stroke-width: 1.8;
      }
      .home-card-picker {
        position: absolute;
        z-index: 20;
        top: 52px;
        right: 0;
        display: flex;
        width: min(440px, calc(100vw - 32px));
        max-height: min(70vh, 520px);
        flex-direction: column;
        gap: 12px;
        padding: 16px;
        overflow: hidden;
        border: 1px solid var(--border);
        border-radius: 14px;
        background: var(--surface);
        box-shadow: 0 18px 48px rgba(8, 15, 32, 0.2);
      }
      .home-card-picker[hidden] { display: none; }
      .home-card-picker-heading,
      .home-card-picker-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .home-card-picker-heading strong {
        display: block;
        font-size: 0.92rem;
      }
      .home-card-picker-heading p,
      .home-card-picker-footer span {
        margin: 3px 0 0;
        color: var(--muted);
        font-size: 0.72rem;
      }
      .home-card-picker-heading p { line-height: 1.4; }
      .home-card-picker-close {
        width: 34px;
        min-height: 34px !important;
        padding: 0 !important;
        border: 1px solid var(--border) !important;
        border-radius: 9px;
        background: var(--surface) !important;
        color: var(--muted) !important;
        font-size: 1.15rem !important;
      }
      .home-card-picker-options {
        display: grid;
        min-height: 0;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 7px;
        overflow-y: auto;
        padding: 1px 3px 1px 1px;
      }
      .home-card-picker-group {
        min-width: 0;
        padding: 10px;
        border: 1px solid var(--border);
        border-radius: 12px;
        background: color-mix(in srgb, var(--primary) 5%, var(--surface));
      }
      .home-card-picker-group[data-home-card-group="test-plans"] {
        border-color: color-mix(in srgb, var(--pass) 24%, var(--border));
        background: color-mix(in srgb, var(--pass) 5%, var(--surface));
      }
      .home-card-picker-group h3 {
        margin: 0 0 8px;
        color: var(--primary);
        font-size: 0.72rem;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      .home-card-picker-group[data-home-card-group="test-plans"] h3 {
        color: var(--pass);
      }
      .home-card-picker-group-options {
        display: grid;
        grid-template-columns: 1fr;
        gap: 7px;
      }
      .home-card-picker-option {
        display: flex;
        min-width: 0;
        align-items: flex-start;
        gap: 8px;
        padding: 9px;
        border: 1px solid var(--border);
        border-radius: 10px;
        background: color-mix(in srgb, var(--surface) 85%, var(--surface-hover));
        cursor: pointer;
      }
      .home-card-picker-option:hover {
        border-color: color-mix(in srgb, var(--primary) 45%, var(--border));
      }
      .home-card-picker-option:focus-within {
        outline: 2px solid color-mix(in srgb, var(--primary) 55%, transparent);
        outline-offset: 1px;
      }
      .home-card-picker-option input {
        flex: 0 0 auto;
        margin: 2px 0 0;
        accent-color: var(--primary);
      }
      .home-card-picker-option span {
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 3px;
      }
      .home-card-picker-option strong {
        font-size: 0.74rem;
        line-height: 1.25;
      }
      .home-card-picker-option small {
        color: var(--muted);
        font-size: 0.66rem;
        line-height: 1.3;
      }
      .home-card-picker-footer {
        padding-top: 10px;
        border-top: 1px solid var(--border);
      }
      .home-card-picker-footer button {
        min-height: 34px;
        padding: 7px 10px;
        font-size: 0.74rem;
      }
      .home-dashboard-grid {
        display: grid;
        align-content: start;
        grid-auto-rows: auto;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
      }
      .home-dashboard-groups {
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .home-card-group {
        min-width: 0;
        padding: 12px;
        border: 1px solid color-mix(in srgb, var(--primary) 24%, var(--border));
        border-radius: 16px;
        background: color-mix(in srgb, var(--primary) 5%, var(--surface));
      }
      .home-card-group[data-home-card-group="test-plans"] {
        border-color: color-mix(in srgb, var(--pass) 27%, var(--border));
        background: color-mix(in srgb, var(--pass) 5%, var(--surface));
      }
      .home-card-group[hidden] { display: none; }
      .home-card-group-heading {
        margin: 0 2px 9px;
      }
      .home-card-group-heading h3 {
        margin: 0;
        color: var(--primary);
        font-size: 0.72rem;
        font-weight: 700;
        letter-spacing: 0.055em;
        text-transform: uppercase;
      }
      .home-card-group[data-home-card-group="test-plans"] .home-card-group-heading h3 {
        color: var(--pass);
      }
      .home-metric-card {
        --metric-accent: var(--primary);
        display: flex;
        min-width: 0;
        min-height: 165px;
        flex-direction: column;
        gap: 12px;
        padding: 17px 18px;
        border: 1px solid var(--border);
        border-radius: 16px;
        background: var(--surface);
        box-shadow: 0 8px 22px rgba(8, 15, 32, 0.055);
      }
      .home-metric-card[hidden] { display: none; }
      .home-metric-card.is-navigable {
        cursor: pointer;
        transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
      }
      .home-metric-card.is-navigable:hover {
        transform: translateY(-2px);
        border-color: color-mix(in srgb, var(--metric-accent) 42%, var(--border));
        box-shadow: 0 12px 26px rgba(8, 15, 32, 0.11);
      }
      .home-metric-card.is-navigable:focus-visible {
        outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
        outline-offset: 3px;
      }
      .home-metric-automation {
        grid-column: span 2;
        --metric-accent: var(--primary);
        background:
          radial-gradient(ellipse at 100% 0%, color-mix(in srgb, var(--primary) 13%, transparent), transparent 65%),
          var(--surface);
      }
      .home-metric-pass {
        --metric-accent: var(--pass);
        border-top: 3px solid var(--pass);
        background: linear-gradient(155deg, color-mix(in srgb, var(--pass) 6%, var(--surface)), var(--surface) 72%);
      }
      .home-metric-plans {
        --metric-accent: var(--primary);
        border-top: 3px solid var(--primary);
      }
      .home-metric-cases {
        --metric-accent: var(--purple);
        border-top: 3px solid var(--purple);
        background: linear-gradient(155deg, color-mix(in srgb, var(--purple) 6%, var(--surface)), var(--surface) 72%);
      }
      .home-metric-evidence {
        --metric-accent: var(--run);
        border-top: 3px solid var(--run);
        background: linear-gradient(155deg, color-mix(in srgb, var(--run) 6%, var(--surface)), var(--surface) 72%);
      }
      .home-metric-activity {
        --metric-accent: var(--purple);
        border-color: color-mix(in srgb, var(--purple) 23%, var(--border));
        background:
          radial-gradient(ellipse at 100% 0%, color-mix(in srgb, var(--purple) 14%, transparent), transparent 68%),
          var(--surface);
      }
      .home-metric-learning {
        --metric-accent: var(--purple);
        border-top: 3px solid var(--purple);
        background: linear-gradient(155deg, color-mix(in srgb, var(--purple) 7%, var(--surface)), var(--surface) 72%);
      }
      .home-metric-extra-running {
        --metric-accent: var(--run);
        border-top: 3px solid var(--run);
      }
      .home-metric-extra-failed {
        --metric-accent: var(--fail);
        border-top: 3px solid var(--fail);
      }
      .home-metric-extra-idle {
        --metric-accent: var(--muted);
        border-top: 3px solid var(--muted);
      }
      .home-metric-extra-drafts {
        --metric-accent: var(--warn);
        border-top: 3px solid var(--warn);
      }
      .home-metric-extra-groups {
        --metric-accent: var(--primary);
        border-top: 3px solid var(--primary);
      }
      .home-extra-detail {
        margin: 0;
        color: var(--muted);
        font-size: 0.75rem;
        line-height: 1.45;
      }
      .home-metric-heading {
        display: flex;
        align-items: center;
        gap: 9px;
      }
      .home-metric-heading > div { min-width: 0; }
      .home-card-drag-handle {
        display: grid;
        width: 30px;
        height: 30px;
        flex: 0 0 30px;
        place-items: center;
        margin-left: auto;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--muted);
        cursor: grab;
        opacity: 0.55;
        touch-action: none;
        transition: opacity 0.15s ease, background 0.15s ease, border-color 0.15s ease;
      }
      .home-card-drag-handle:hover,
      .home-card-drag-handle:focus-visible {
        border-color: var(--border);
        background: var(--surface-hover);
        opacity: 1;
      }
      .home-card-drag-handle:active { cursor: grabbing; }
      .home-card-drag-handle svg {
        width: 16px;
        height: 16px;
        fill: currentColor;
      }
      .home-metric-card.is-dragging { opacity: 0.48; }
      .home-metric-card.is-drop-target {
        outline: 2px dashed color-mix(in srgb, var(--primary) 75%, transparent);
        outline-offset: 2px;
      }
      .home-dashboard-sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }
      .home-metric-icon {
        display: grid;
        width: 36px;
        height: 36px;
        flex: 0 0 36px;
        place-items: center;
        border: 1px solid color-mix(in srgb, var(--metric-accent) 28%, var(--border));
        border-radius: 10px;
        background: color-mix(in srgb, var(--metric-accent) 11%, var(--surface));
        color: var(--metric-accent);
        font-size: 0.76rem;
        font-weight: 850;
      }
      .home-metric-heading h3 {
        margin: 0;
        font-size: 0.9rem;
        font-weight: 750;
        line-height: 1.25;
      }
      .home-metric-heading p {
        margin: 2px 0 0;
        color: var(--muted);
        font-size: 0.74rem;
      }
      .home-metric-value {
        color: var(--metric-accent);
        font-size: clamp(1.9rem, 2.5vw, 2.35rem);
        font-weight: 850;
        letter-spacing: -0.045em;
        line-height: 1;
      }
      .home-metric-caption {
        color: var(--muted);
        font-size: 0.76rem;
      }
      .home-automation-main {
        display: flex;
        align-items: center;
        gap: 9px;
      }
      .home-automation-main .home-metric-value {
        font-size: 2.3rem;
      }
      .home-status-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 7px;
      }
      .home-status-stat {
        display: flex;
        min-width: 0;
        align-items: center;
        justify-content: space-between;
        gap: 5px;
        padding: 8px 10px;
        border: 1px solid var(--border);
        border-radius: 9px;
        background: color-mix(in srgb, var(--surface) 82%, transparent);
        color: var(--muted);
        font-size: 0.74rem;
      }
      .home-status-stat strong {
        color: var(--text);
        font-size: 0.84rem;
      }
      .home-status-stat.is-running strong { color: var(--run); }
      .home-status-stat.is-pass strong { color: var(--pass); }
      .home-status-stat.is-failed strong { color: var(--fail); }
      .home-stackbar {
        display: flex;
        width: 100%;
        height: 8px;
        overflow: hidden;
        border-radius: 999px;
        background: var(--surface-hover);
      }
      .home-stackbar-segment {
        display: block;
        height: 100%;
        min-width: 0;
      }
      .home-stackbar-segment.RUNNING { background: var(--run); }
      .home-stackbar-segment.PASS,
      .home-stackbar-segment.sent { background: var(--pass); }
      .home-stackbar-segment.FAILED { background: var(--fail); }
      .home-stackbar-segment.IDLE { background: color-mix(in srgb, var(--muted) 55%, var(--surface)); }
      .home-stackbar-segment.draft { background: var(--warn); }
      .home-card-stats {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 12px;
        color: var(--muted);
        font-size: 0.74rem;
      }
      .home-card-stats span {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .home-card-stats strong {
        color: var(--text);
        font-size: 0.78rem;
      }
      .home-card-stats small {
        color: var(--muted);
        font-size: 0.66rem;
      }
      .home-card-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--primary);
      }
      .home-card-dot.is-pass { background: var(--pass); }
      .home-card-dot.is-fail { background: var(--fail); }
      .home-card-dot.is-draft { background: var(--warn); }
      .home-rate-content {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 14px;
      }
      .home-rate-ring {
        display: grid;
        width: 88px;
        height: 88px;
        flex: 0 0 88px;
        place-items: center;
        border-radius: 50%;
        background: conic-gradient(var(--pass) var(--rate), var(--surface-hover) 0);
      }
      .home-rate-ring span {
        display: grid;
        width: 70px;
        height: 70px;
        place-items: center;
        border-radius: 50%;
        background: var(--surface);
        color: var(--text);
        font-size: 0.98rem;
        font-weight: 850;
      }
      .home-rate-caption {
        display: flex;
        flex-direction: column;
        gap: 5px;
        color: var(--muted);
        font-size: 0.75rem;
      }
      .home-rate-caption strong {
        color: var(--text);
        font-size: 0.84rem;
      }
      .home-rate-footer {
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .home-project-list {
        display: flex;
        flex-direction: column;
        min-width: 0;
        gap: 6px;
      }
      .home-project-list-heading {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 4px;
        color: var(--text);
        font-size: 0.74rem;
        font-weight: 750;
      }
      .home-project-list-heading span {
        color: var(--muted);
        font-size: 0.68rem;
        font-weight: 600;
      }
      .home-project-list-heading span:first-child {
        color: var(--text);
        font-size: 0.74rem;
        font-weight: 750;
      }
      .home-evidence-meta {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        padding-top: 4px;
        border-top: 1px solid var(--border);
        color: var(--muted);
        font-size: 0.74rem;
      }
      .home-evidence-meta strong {
        color: var(--text);
        font-size: 0.8rem;
      }
      .home-project-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: 6px;
        min-width: 0;
        padding: 5px 0;
        border-top: 1px solid var(--border);
      }
      .home-project-info {
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 2px;
      }
      .home-project-name {
        overflow: hidden;
        color: var(--text);
        font-size: 0.76rem;
        font-weight: 700;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .home-project-last-run {
        color: var(--muted);
        font-size: 0.66rem;
      }
      .home-project-status {
        padding: 4px 6px;
        border: 1px solid var(--border);
        border-radius: 999px;
        color: var(--muted);
        font-size: 0.66rem;
        font-weight: 750;
        white-space: nowrap;
      }
      .home-project-status.RUNNING { color: var(--run); }
      .home-project-status.PASS { color: var(--pass); }
      .home-project-status.FAILED { color: var(--fail); }
      .home-project-status.IDLE { color: var(--muted); }
      .home-project-status.OTHER { color: var(--muted); }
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
        grid-template-columns: minmax(220px, 2fr) minmax(135px, 1fr) minmax(150px, 1fr) minmax(145px, 1fr) auto;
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
      .tp-learning-view { display: flex; flex-direction: column; gap: 14px; }
      .tp-learning-heading {
        display: flex; align-items: center; justify-content: space-between;
        gap: 14px; flex-wrap: wrap;
      }
      .tp-learning-heading h2 { margin: 0; font-size: 1.15rem; }
      .tp-learning-heading p { margin: 4px 0 0; color: var(--muted); font-size: 0.8rem; }
      .tp-learning-grid {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 12px;
      }
      .tp-learning-card {
        min-width: 0; padding: 16px; border: 1px solid var(--border); border-radius: 14px;
        background: var(--surface); box-shadow: 0 6px 18px rgba(8, 15, 32, 0.05);
      }
      .tp-learning-card header {
        display: flex; align-items: flex-start; justify-content: space-between;
        gap: 10px; padding-bottom: 10px; border-bottom: 1px solid var(--border);
      }
      .tp-learning-card h3 { margin: 0; font-size: 0.9rem; }
      .tp-learning-card p { margin: 8px 0 0; color: var(--muted); font-size: 0.77rem; line-height: 1.5; }
      .tp-learning-card-meta { color: var(--muted); font-size: 0.7rem; text-align: right; }
      .tp-learning-cases { margin: 10px 0 0; padding-left: 18px; color: var(--text); font-size: 0.75rem; }
      .tp-learning-cases li + li { margin-top: 4px; }
      .tp-learning-empty,
      .tp-learning-error { padding: 22px; border: 1px dashed var(--border); border-radius: 14px; color: var(--muted); }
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
        display: grid;
        width: 26px;
        height: 26px;
        flex: 0 0 auto;
        place-items: center;
        color: var(--muted);
      }
      .tp-active-tc-details[open] .tp-active-tc-summary-hint .tp-step-chevron {
        transform: rotate(225deg);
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

      #modal.tp-generation-modal {
        position: fixed;
        z-index: 10000;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        overscroll-behavior: contain;
        pointer-events: auto;
        padding: 16px;
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
      }
      #modal.tp-generation-modal .modal-content {
        box-sizing: border-box;
        width: min(1120px, calc(100vw - 32px));
        max-width: 1120px;
        max-height: calc(100vh - 32px);
        margin: 0;
        padding: 16px 18px;
        gap: 10px;
        overflow: hidden;
        overscroll-behavior: contain;
        pointer-events: auto;
        border-radius: 18px;
      }
      #modal.tp-generation-modal .modal-header {
        flex: 0 0 auto;
        padding-bottom: 8px;
      }
      #modal.tp-generation-modal .modal-header h2 {
        font-size: 1.05rem !important;
      }
      #modal.tp-generation-modal #modalBody {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        max-height: none;
      }
      .tp-generation-form {
        display: grid !important;
        grid-template-columns: minmax(0, 1fr);
        gap: 8px !important;
      }
      .tp-generation-qas-grid > div,
      .tp-generation-context-grid > div {
        min-width: 0;
      }
      .tp-generation-qas-section,
      .tp-generation-context-section {
        margin: 0;
        padding: 8px 10px !important;
      }
      .tp-generation-qas-grid {
        display: grid;
        grid-template-columns: repeat(6, minmax(0, 1fr));
        gap: 8px;
        margin-top: 8px;
      }
      .tp-generation-qas-grid > div {
        grid-column: span 2;
      }
      .tp-generation-qas-grid .tp-generation-qas-full-field,
      .tp-generation-user-context {
        grid-column: 1 / -1;
      }
      .tp-generation-qas-grid #tpQasGenerationStatus {
        grid-column: 1 / -1;
        margin: 0 !important;
      }
      .tp-generation-context-grid {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 10px;
        align-items: start;
      }
      .tp-generation-context-section .tp-generation-additional-sources {
        margin-top: 8px !important;
        padding-top: 7px !important;
      }
      @supports (height: 100dvh) {
        #modal.tp-generation-modal .modal-content {
          max-height: calc(100dvh - 32px);
        }
      }
      @media (max-width: 760px) {
        #modal.tp-generation-modal {
          padding: 8px;
        }
        #modal.tp-generation-modal .modal-content {
          width: calc(100vw - 16px);
          max-height: calc(100vh - 16px);
          padding: 12px;
        }
        .tp-generation-qas-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .tp-generation-qas-grid > div {
          grid-column: span 1;
        }
        .tp-generation-qas-grid .tp-generation-qas-full-field {
          grid-column: 1 / -1;
        }
      }
      @media (max-height: 700px) {
        #modal.tp-generation-modal {
          padding-top: 8px;
          padding-bottom: 8px;
        }
        #modal.tp-generation-modal .modal-content {
          max-height: calc(100vh - 16px);
          padding: 10px 14px;
          gap: 7px;
        }
        .tp-generation-form {
          gap: 6px !important;
        }
        .tp-generation-qas-section,
        .tp-generation-context-section {
          padding: 6px 8px !important;
        }
        .tp-generation-qas-grid,
        .tp-generation-context-grid {
          gap: 6px;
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
      .tp-step-box-expanded {
        grid-template-columns: 25px minmax(0, 1fr);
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
        width: 24px;
        height: 24px;
        min-height: 24px !important;
        padding: 0;
        border-radius: 8px;
      }
      .tp-step-box-expanded .tp-step-actions {
        grid-column: 2;
        grid-row: 2;
        flex-direction: row;
        align-self: center;
        justify-content: flex-end;
        flex-wrap: wrap;
        gap: 3px;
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
      .tp-step-details:not([open]) + .tp-step-actions .tp-step-insert,
      .tp-step-details:not([open]) + .tp-step-actions .tp-step-duplicate,
      .tp-step-details:not([open]) + .tp-step-actions .tp-step-move {
        display: none;
      }
      .tp-step-icon-btn svg {
        width: 14px;
        height: 14px;
      }
      .tp-step-move:disabled {
        opacity: 0.35;
        cursor: not-allowed;
      }
      .tp-step-insert {
        color: var(--primary);
        font-size: 1.1rem;
        font-weight: 700;
        line-height: 1;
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
      .tp-origin-summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        cursor: pointer;
        list-style: none;
        user-select: none;
      }
      .tp-origin-summary::-webkit-details-marker { display: none; }
      .tp-origin-summary:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: 3px;
        border-radius: 4px;
      }
      .tp-origin-summary-copy {
        display: flex;
        flex-direction: column;
      }
      .tp-origin-summary-chevron {
        width: 9px;
        height: 9px;
        flex: 0 0 auto;
        border-right: 2px solid var(--muted);
        border-bottom: 2px solid var(--muted);
        transform: rotate(45deg);
        transition: transform 160ms ease;
      }
      .tp-origin-section[open] > .tp-origin-summary {
        margin-bottom: 12px;
      }
      .tp-origin-section[open] > .tp-origin-summary .tp-origin-summary-chevron {
        transform: rotate(225deg);
      }
      .tp-origin-links-bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        width: fit-content;
        max-width: 100%;
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: 12px;
        background: rgba(148, 163, 184, 0.06);
      }
      .tp-origin-links-bar .tp-origin-link-card {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-height: 34px;
        padding: 4px 10px 4px 5px;
        margin-top: 0;
        font-size: 0.75rem;
        border: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 9px;
        background: var(--surface, rgba(15, 23, 42, 0.55));
        color: var(--text) !important;
        text-decoration: none;
        transition: border-color 140ms ease, transform 140ms ease, box-shadow 140ms ease;
      }
      .tp-origin-links-bar .tp-origin-link-card:hover {
        border-color: var(--primary);
        transform: translateY(-1px);
        box-shadow: 0 3px 10px rgba(15, 23, 42, 0.12);
      }
      .tp-origin-link-badge {
        display: inline-grid;
        width: 25px;
        height: 25px;
        place-items: center;
        border-radius: 7px;
        background: rgba(59, 130, 246, 0.12);
        color: var(--primary);
        font-size: 0.64rem;
        font-weight: 600;
        letter-spacing: 0.02em;
      }
      .tp-origin-links-bar .tp-origin-link-card-qas .tp-origin-link-badge {
        background: rgba(16, 185, 129, 0.12);
        color: #10b981;
      }
      .tp-origin-link-key {
        color: var(--text);
        font-size: 0.75rem;
        font-weight: 650;
      }
      .tp-origin-link-external {
        width: 12px;
        height: 12px;
        color: var(--muted);
      }
      .tp-origin-link-edit-toggle {
        display: inline-grid;
        width: 34px;
        height: 34px;
        flex: 0 0 34px;
        place-items: center;
        padding: 0;
        border-radius: 9px;
      }
      .tp-origin-link-edit-toggle svg {
        width: 15px;
        height: 15px;
      }
      .tp-origin-link-edit-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
        margin-top: 8px;
      }
      .tp-origin-link-edit-grid[hidden] {
        display: none;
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
      .tp-origin-link-preview[hidden] {
        display: none;
      }
      .tp-generation-reference-row {
        display: grid;
        grid-template-columns: minmax(120px, 0.8fr) minmax(180px, 1.5fr) auto;
        align-items: start;
        gap: 8px;
        margin-top: 8px;
      }
      @media (max-width: 760px) {
        .tp-origin-link-edit-grid { grid-template-columns: 1fr; }
        .tp-origin-link-row { grid-template-columns: 1fr; }
        .tp-generation-reference-row { grid-template-columns: 1fr; }
        .tp-origin-attachment-row { align-items: flex-start; }
      }
      @media (max-width: 760px) {
        .home-dashboard-top { align-items: flex-start; flex-direction: column; }
        .home-dashboard-actions { justify-content: flex-start; }
        .home-dashboard-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .home-metric-automation { grid-column: span 2; }
        .home-metric-learning,
        .home-metric-activity { grid-column: span 1; }
        #testPlansDashboardView .tp-panel[style*="padding:0"] { border-radius: 14px; }
        #testPlansDashboardView .tp-list-table { min-width: 680px; }
        #testPlansDashboardView .controls-bar { align-items: flex-start !important; }
        #testPlansDashboardView .tp-list-filters { grid-template-columns: 1fr 1fr; }
        #testPlansDashboardView .tp-filter-search-field { grid-column: 1 / -1; }
        #testPlansDashboardView .tp-filter-result { justify-content: space-between; }
      }
      @media (min-width: 761px) and (max-width: 1100px) {
        #testPlansDashboardView .tp-list-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        #testPlansDashboardView .tp-filter-search-field { grid-column: 1 / -1; }
        #testPlansDashboardView .tp-filter-result { justify-content: flex-end; }
      }
      @media (max-width: 480px) {
        .home-dashboard-grid {
          grid-template-columns: 1fr;
        }
        .home-metric-automation,
        .home-metric-activity,
        .home-metric-learning { grid-column: auto; }
        .home-status-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .home-dashboard-actions { width: 100%; }
        .home-dashboard-actions button { flex: 1 1 auto; }
        .home-card-picker-options { grid-template-columns: 1fr; }
        #testPlansDashboardView .tp-list-filters { grid-template-columns: 1fr; }
        #testPlansDashboardView .tp-filter-search-field { grid-column: auto; }
      }
      @media (max-width: 480px) {
        .tp-learning-heading { align-items: flex-start; flex-direction: column; }
        .tp-learning-heading button { width: 100%; }
      }
      @media (min-width: 761px) and (max-width: 1100px) {
        .home-dashboard-grid {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
      }
      @media (min-width: 1101px) and (max-height: 1200px) {
        .home-dashboard { gap: 4px; }
        .home-dashboard-title h2 { font-size: 1.15rem; }
        .home-dashboard-title p { display: none; }
        .home-dashboard-groups { gap: 6px; }
        .home-card-group { padding: 6px 8px; border-radius: 12px; }
        .home-card-group-heading { margin-bottom: 4px; }
        .home-dashboard-grid { gap: 6px; }
        .home-metric-card {
          min-height: 112px;
          gap: 6px;
          padding: 8px 10px;
          border-radius: 12px;
        }
        .home-metric-icon { width: 30px; height: 30px; flex-basis: 30px; border-radius: 8px; }
        .home-metric-heading { gap: 6px; }
        .home-metric-heading h3 { font-size: 0.8rem; }
        .home-metric-heading p { font-size: 0.64rem; }
        .home-metric-value { font-size: clamp(1.55rem, 2vw, 1.9rem); }
        .home-automation-main .home-metric-value { font-size: 1.9rem; }
        .home-status-grid { gap: 4px; }
        .home-status-stat { gap: 3px; padding: 4px 6px; font-size: 0.66rem; }
        .home-status-stat strong { font-size: 0.74rem; }
        .home-card-stats { gap: 4px 8px; font-size: 0.68rem; }
        .home-rate-ring { width: 68px; height: 68px; flex-basis: 68px; }
        .home-rate-ring span { width: 54px; height: 54px; font-size: 0.82rem; }
        .home-rate-content { gap: 8px; }
        .home-rate-caption { gap: 3px; font-size: 0.68rem; }
        .home-rate-footer { gap: 5px; }
        .home-project-list { gap: 2px; }
        .home-project-row { gap: 4px; padding: 2px 0; }
        .home-project-name { font-size: 0.7rem; }
        .home-project-last-run { font-size: 0.6rem; }
        .home-project-status { padding: 1px 4px; font-size: 0.6rem; }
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
      const dashboardPreferencesPromise = fetch('/api/dashboard-preferences')
        .then(async response => {
          if (!response.ok) throw new Error(`Error HTTP ${response.status} cargando preferencias`);
          const data = await response.json();
          if (data.ok !== true) throw new Error(data.error || 'No se pudieron cargar las preferencias');
          return data.preferences;
        })
        .catch(error => {
          console.error('[QA-FORGE] No se pudieron cargar las preferencias del dashboard:', error);
          notify('No se pudieron cargar las preferencias guardadas. Se mostrará la configuración disponible localmente.', 'error');
          return undefined;
        });
      const [automationsResponse, testPlansResponse, dashboardPreferences] = await Promise.all([
        fetch('/api/automations'),
        fetch('/api/test-plans'),
        dashboardPreferencesPromise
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
      if (tpState.activeView === 'home') renderHomeDashboard(automationsData, testPlansData, dashboardPreferences);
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
  function renderHomeDashboard(automationsData, testPlansData, dashboardPreferences) {
    const container = ensureHomeContainerDom();
    const homeCardOptions = [
      { id: 'automation', group: 'automations', label: 'Automatizaciones', detail: 'Estado general y distribución.' },
      { id: 'passRate', group: 'automations', label: 'Tasa de éxito', detail: 'Resultados correctos y fallidos.' },
      { id: 'plans', group: 'test-plans', label: 'Test Plans', detail: 'Planes enviados y borradores.' },
      { id: 'cases', group: 'test-plans', label: 'Test Cases', detail: 'Casos enviados y en borrador.' },
      { id: 'evidence', group: 'automations', label: 'Evidencias', detail: 'Archivos y cobertura de proyectos.' },
      { id: 'learning', group: 'test-plans', label: 'Aprendizaje Copilot', detail: 'Ejemplos reutilizables guardados.' },
      { id: 'activity', group: 'automations', label: 'Actividad reciente', detail: 'Automatizaciones prioritarias.' },
      { id: 'running', group: 'automations', label: 'En ejecución', detail: 'Proyectos que están ejecutándose.' },
      { id: 'failed', group: 'automations', label: 'Automatizaciones fallidas', detail: 'Proyectos con resultado fallido.' },
      { id: 'idle', group: 'automations', label: 'Pendientes', detail: 'Proyectos que aún no se han ejecutado.' },
      { id: 'drafts', group: 'test-plans', label: 'Borradores', detail: 'Test Plans y casos sin enviar.' },
      { id: 'groups', group: 'automations', label: 'Grupos', detail: 'Grupos de automatizaciones disponibles.' }
    ];
    const homeCardGroups = [
      {
        id: 'automations',
        label: 'Automatizaciones'
      },
      {
        id: 'test-plans',
        label: 'Test Plans'
      }
    ];
    const defaultHomeCardIds = ['automation', 'passRate', 'plans', 'cases', 'evidence', 'learning', 'activity'];
    const homeCardIdSet = new Set(homeCardOptions.map(option => option.id));
    let legacyHomeCardStorageKey = '';
    let migrateLegacyPreferences = false;
    let selectedHomeCardIds = [...defaultHomeCardIds];
    let selectedHomeCardOrder = homeCardOptions.map(option => option.id);
    if (dashboardPreferences && Array.isArray(dashboardPreferences.visibleCardIds) && Array.isArray(dashboardPreferences.cardOrder)) {
      const storedSelection = [...new Set(dashboardPreferences.visibleCardIds.filter(id => homeCardIdSet.has(id)))];
      if (storedSelection.length) selectedHomeCardIds = storedSelection;
      const storedOrder = [...new Set(dashboardPreferences.cardOrder.filter(id => homeCardIdSet.has(id)))];
      selectedHomeCardOrder = [
        ...storedOrder,
        ...homeCardOptions.map(option => option.id).filter(id => !storedOrder.includes(id))
      ];
    } else {
      try {
        const userIdentity = window.__qaDashboardUserId ||
          document.getElementById('legacy-dashboard')?.getAttribute('data-dashboard-user-id') ||
          document.querySelector('.qa-account-name')?.getAttribute('title');
        if (userIdentity) {
          let identityHash = 2166136261;
          for (const character of String(userIdentity).trim().toLowerCase()) {
            identityHash = Math.imul(identityHash ^ character.charCodeAt(0), 16777619);
          }
          legacyHomeCardStorageKey = `qa-forge:home-dashboard:${(identityHash >>> 0).toString(36)}`;
          const storedSelection = localStorage.getItem(legacyHomeCardStorageKey);
          const storedOrder = localStorage.getItem(`${legacyHomeCardStorageKey}:order`);
          if (storedSelection !== null) {
            const parsedSelection = JSON.parse(storedSelection);
            if (!Array.isArray(parsedSelection)) throw new Error('El formato guardado de tarjetas no es válido.');
            const validSelection = [...new Set(parsedSelection.filter(id => typeof id === 'string' && homeCardIdSet.has(id)))];
            if (!validSelection.length) throw new Error('La selección guardada no contiene tarjetas disponibles.');
            selectedHomeCardIds = validSelection;
          }
          if (storedOrder !== null) {
            const parsedOrder = JSON.parse(storedOrder);
            if (!Array.isArray(parsedOrder)) throw new Error('El formato guardado del orden no es válido.');
            const validOrder = [...new Set(parsedOrder.filter(id => typeof id === 'string' && homeCardIdSet.has(id)))];
            selectedHomeCardOrder = [
              ...validOrder,
              ...homeCardOptions.map(option => option.id).filter(id => !validOrder.includes(id))
            ];
          }
          migrateLegacyPreferences = dashboardPreferences === null &&
            (storedSelection !== null || storedOrder !== null);
        }
      } catch (error) {
        console.error('[QA-FORGE] No se pudieron leer las preferencias locales antiguas:', error);
        notify('No se pudieron leer las preferencias locales anteriores.', 'error');
      }
    }
    const homeCardPickerOptionsHtml = homeCardGroups.map(group => `
      <section class="home-card-picker-group" data-home-card-group="${group.id}" aria-labelledby="homeCardPickerGroup-${group.id}">
        <h3 id="homeCardPickerGroup-${group.id}">${group.label}</h3>
        <div class="home-card-picker-group-options">
          ${homeCardOptions.filter(option => option.group === group.id).map(option => `
            <label class="home-card-picker-option">
              <input type="checkbox" value="${option.id}">
              <span><strong>${option.label}</strong><small>${option.detail}</small></span>
            </label>
          `).join('')}
        </div>
      </section>
    `).join('');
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
    const percentOf = (count, total) => total > 0 ? Math.max(0, Math.min(100, count / total * 100)) : 0;
    const sentPlanPercent = percentOf(confirmedPlans, totalPlans);
    const draftPlanPercent = percentOf(draftPlans, totalPlans);
    const sentCasePercent = percentOf(confirmedCases, totalCases);
    const draftCasePercent = percentOf(draftCases, totalCases);
    const evidenceCoveragePercent = percentOf(projectsWithEvidence, totalProjects);
    const evidencePerProject = projectsWithEvidence ? (projectEvidenceCount / projectsWithEvidence).toFixed(1) : '0.0';
    const passedResultPercent = percentOf(passedProjects, completedProjects);
    const failedResultPercent = percentOf(failedProjects, completedProjects);
    const totalGroups = Object.keys(automationKpis.groupStats || {}).length;
    const automationStatuses = [
      { key: 'RUNNING', label: 'En curso', count: runningProjects },
      { key: 'PASS', label: 'Correctos', count: passedProjects },
      { key: 'FAILED', label: 'Fallidos', count: failedProjects },
      { key: 'IDLE', label: 'Pendientes', count: idleProjects }
    ];
    const automationStatusHtml = automationStatuses.map(status => `
      <div class="home-status-stat is-${status.key.toLowerCase()}">
        <span>${status.label}</span><strong>${esc(status.count)}</strong>
      </div>
    `).join('');
    const automationBarHtml = automationStatuses
      .filter(status => status.count > 0)
      .map(status => `<span class="home-stackbar-segment ${status.key}" style="width:${percentOf(status.count, totalProjects).toFixed(2)}%" title="${status.label}: ${status.count}"></span>`)
      .join('');
    const planBarHtml = [
      { key: 'sent', count: confirmedPlans },
      { key: 'draft', count: draftPlans }
    ].filter(status => status.count > 0)
      .map(status => `<span class="home-stackbar-segment ${status.key}" style="width:${percentOf(status.count, totalPlans).toFixed(2)}%"></span>`)
      .join('');
    const caseBarHtml = [
      { key: 'sent', count: confirmedCases },
      { key: 'draft', count: draftCases }
    ].filter(status => status.count > 0)
      .map(status => `<span class="home-stackbar-segment ${status.key}" style="width:${percentOf(status.count, totalCases).toFixed(2)}%"></span>`)
      .join('');
    const resultBarHtml = [
      { key: 'PASS', count: passedProjects },
      { key: 'FAILED', count: failedProjects }
    ].filter(status => status.count > 0)
      .map(status => `<span class="home-stackbar-segment ${status.key}" style="width:${percentOf(status.count, completedProjects).toFixed(2)}%"></span>`)
      .join('');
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
    if (typeof window.setHomePriorityProjectNames === 'function') {
      window.setHomePriorityProjectNames(featuredProjects.map(project => project.name));
    }
    const projectStatusLabels = { RUNNING: 'En curso', PASS: 'Correcto', FAILED: 'Fallido', IDLE: 'Pendiente' };
    const featuredProjectsHtml = featuredProjects.length
      ? featuredProjects.map(project => {
          const status = Object.prototype.hasOwnProperty.call(projectStatusLabels, project.status) ? project.status : 'OTHER';
          const statusLabel = projectStatusLabels[status] || 'Sin estado';
          const lastRun = project.lastRun ? new Date(project.lastRun) : null;
          const lastRunLabel = lastRun && Number.isFinite(lastRun.getTime())
            ? `Última ejecución · ${lastRun.toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`
            : 'Sin ejecuciones registradas';
          return `
            <div class="home-project-row">
              <div class="home-project-info">
                <span class="home-project-name" title="${esc(project.name)}">${esc(project.name || 'Proyecto sin nombre')}</span>
                <span class="home-project-last-run">${esc(lastRunLabel)}</span>
              </div>
              <span class="home-project-status ${status}">${statusLabel}</span>
            </div>
          `;
        }).join('')
      : '<p class="home-metric-caption">Aún no hay proyectos de automatización.</p>';
    const homeDashboardGroupsHtml = homeCardGroups.map(group => `
      <section class="home-card-group" data-home-card-group="${group.id}" aria-labelledby="homeDashboardGroup-${group.id}">
        <div class="home-card-group-heading">
          <h3 id="homeDashboardGroup-${group.id}">${group.label}</h3>
        </div>
        <div class="home-dashboard-grid" data-home-card-grid="${group.id}"></div>
      </section>
    `).join('');

    container.innerHTML = `
      <div class="home-dashboard">
        <div class="home-dashboard-top">
          <div class="home-dashboard-title">
            <h2>Resumen de QA</h2>
            <p>Indicadores organizados por área de automatización y Test Plans.</p>
          </div>
          <div class="home-dashboard-actions" aria-label="Accesos rápidos">
            <button type="button" class="btn-sec home-customize-button" id="homeCustomizeCardsButton" aria-label="Personalizar tarjetas del inicio" title="Personalizar inicio" aria-expanded="false" aria-controls="homeCardPicker">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 6h16M4 12h16M4 18h16"></path>
                <circle cx="9" cy="6" r="2"></circle>
                <circle cx="15" cy="12" r="2"></circle>
                <circle cx="7" cy="18" r="2"></circle>
              </svg>
            </button>
          </div>
        </div>

        <div class="home-card-picker" id="homeCardPicker" role="dialog" aria-label="Personalizar tarjetas del inicio" hidden>
          <div class="home-card-picker-heading">
            <div><strong>Tarjetas del inicio</strong><p>Elige qué mostrar. Ordena las tarjetas dentro de su grupo desde el dashboard.</p></div>
            <button type="button" class="home-card-picker-close" id="homeCardPickerClose" aria-label="Cerrar personalización">×</button>
          </div>
          <div class="home-card-picker-options">${homeCardPickerOptionsHtml}</div>
          <div class="home-card-picker-footer">
            <button type="button" class="btn-sec" id="homeCardPickerReset">Restablecer</button>
            <span>Preferencias guardadas para tu cuenta</span>
          </div>
        </div>

        <div class="home-dashboard-sr-only" id="homeDashboardDragStatus" aria-live="polite" aria-atomic="true"></div>

        <div class="home-dashboard-groups">${homeDashboardGroupsHtml}</div>
        <div class="home-dashboard-card-source" hidden>
          <article class="home-metric-card home-metric-automation" data-home-card="automation" aria-labelledby="homeAutomationKpiTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">A</span>
              <div><h3 id="homeAutomationKpiTitle">Automatizaciones</h3><p>${esc(totalGroups)} grupos</p></div>
            </div>
            <div class="home-automation-main">
              <strong class="home-metric-value">${esc(totalProjects)}</strong>
              <span class="home-metric-caption">proyectos monitorizados</span>
            </div>
            <div class="home-status-grid" aria-label="Estado de las automatizaciones">${automationStatusHtml}</div>
            <div class="home-stackbar" role="img" aria-label="Distribución de estados">${automationBarHtml}</div>
          </article>

          <article class="home-metric-card home-metric-pass" data-home-card="passRate" aria-labelledby="homePassRateTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">%</span>
              <div><h3 id="homePassRateTitle">Tasa de éxito</h3><p>Proyectos finalizados</p></div>
            </div>
            <div class="home-rate-content">
              <div class="home-rate-ring" style="--rate:${passRateValue.toFixed(2)}%" role="img" aria-label="Tasa de éxito ${passRateValue.toFixed(1)}%">
                <span aria-hidden="true">${passRateValue.toFixed(1)}%</span>
              </div>
              <div class="home-rate-caption">
                <strong>${esc(completedProjects)} resultados</strong>
                <span>de proyectos finalizados</span>
              </div>
            </div>
            <div class="home-rate-footer">
              <div class="home-card-stats">
                <span><i class="home-card-dot is-pass"></i><strong>${esc(passedProjects)}</strong> Correctos <small>${passedResultPercent.toFixed(0)}%</small></span>
                <span><i class="home-card-dot is-fail"></i><strong>${esc(failedProjects)}</strong> Fallidos <small>${failedResultPercent.toFixed(0)}%</small></span>
              </div>
              <div class="home-stackbar" role="img" aria-label="Distribución de resultados">${resultBarHtml}</div>
            </div>
          </article>

          <article class="home-metric-card home-metric-plans" data-home-card="plans" aria-labelledby="homePlansKpiTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">TP</span>
              <div><h3 id="homePlansKpiTitle">Test Plans</h3><p>Gestión de planes</p></div>
            </div>
            <div><strong class="home-metric-value">${esc(totalPlans)}</strong><span class="home-metric-caption"> planes</span></div>
            <div class="home-card-stats">
              <span><i class="home-card-dot is-pass"></i><strong>${esc(confirmedPlans)}</strong> Enviados <small>${sentPlanPercent.toFixed(0)}%</small></span>
              <span><i class="home-card-dot is-draft"></i><strong>${esc(draftPlans)}</strong> Borradores <small>${draftPlanPercent.toFixed(0)}%</small></span>
            </div>
            <div class="home-stackbar" role="img" aria-label="Distribución de Test Plans">${planBarHtml}</div>
          </article>

          <article class="home-metric-card home-metric-cases" data-home-card="cases" aria-labelledby="homeCasesKpiTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">TC</span>
              <div><h3 id="homeCasesKpiTitle">Test Cases</h3><p>${totalPlans ? (totalCases / totalPlans).toFixed(1) : '0.0'} por plan</p></div>
            </div>
            <strong class="home-metric-value">${esc(totalCases)}</strong>
            <div class="home-card-stats">
              <span><i class="home-card-dot is-pass"></i><strong>${esc(confirmedCases)}</strong> Enviados <small>${sentCasePercent.toFixed(0)}%</small></span>
              <span><i class="home-card-dot is-draft"></i><strong>${esc(draftCases)}</strong> En borrador <small>${draftCasePercent.toFixed(0)}%</small></span>
            </div>
            <div class="home-stackbar" role="img" aria-label="Distribución de Test Cases">${caseBarHtml}</div>
          </article>

          <article class="home-metric-card home-metric-evidence" data-home-card="evidence" aria-labelledby="homeEvidenceTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">E</span>
              <div><h3 id="homeEvidenceTitle">Evidencias</h3><p>Archivos recopilados</p></div>
            </div>
            <strong class="home-metric-value">${esc(projectEvidenceCount)}</strong>
            <div class="home-evidence-meta">
              <span><strong>${evidenceCoveragePercent.toFixed(0)}%</strong> proyectos cubiertos</span>
              <span><strong>${evidencePerProject}</strong> archivos/proyecto</span>
            </div>
            <div class="home-stackbar" role="img" aria-label="Proyectos con evidencias">
              <span class="home-stackbar-segment PASS" style="width:${evidenceCoveragePercent.toFixed(2)}%"></span>
            </div>
          </article>

          <article class="home-metric-card home-metric-learning" data-home-card="learning" aria-labelledby="homeLearningTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">AI</span>
              <div><h3 id="homeLearningTitle">Aprendizaje Copilot</h3><p>Ejemplos reutilizables</p></div>
            </div>
            <strong class="home-metric-value">${esc(learningCount)}</strong>
            <p class="home-extra-detail">Referencias guardadas para orientar futuras generaciones de Test Plans.</p>
          </article>

          <article class="home-metric-card home-metric-activity" data-home-card="activity" aria-labelledby="homeActivityTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">↗</span>
              <div><h3 id="homeActivityTitle">Actividad reciente</h3><p>Automatizaciones prioritarias</p></div>
            </div>
            <div class="home-project-list">
              <div class="home-project-list-heading">
                <span>Proyectos destacados</span>
                <span>${featuredProjects.length} proyectos</span>
              </div>
              ${featuredProjectsHtml}
            </div>
          </article>

          <article class="home-metric-card home-metric-extra-running" data-home-card="running" aria-labelledby="homeRunningTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">▶</span>
              <div><h3 id="homeRunningTitle">En ejecución</h3><p>Automatizaciones activas</p></div>
            </div>
            <strong class="home-metric-value">${esc(runningProjects)}</strong>
            <p class="home-extra-detail">${percentOf(runningProjects, totalProjects).toFixed(0)}% de los proyectos monitorizados.</p>
            <div class="home-stackbar" role="img" aria-label="Proyectos en ejecución">
              <span class="home-stackbar-segment RUNNING" style="width:${percentOf(runningProjects, totalProjects).toFixed(2)}%"></span>
            </div>
          </article>

          <article class="home-metric-card home-metric-extra-failed" data-home-card="failed" aria-labelledby="homeFailedTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">!</span>
              <div><h3 id="homeFailedTitle">Automatizaciones fallidas</h3><p>Requieren revisión</p></div>
            </div>
            <strong class="home-metric-value">${esc(failedProjects)}</strong>
            <p class="home-extra-detail">${percentOf(failedProjects, totalProjects).toFixed(0)}% de los proyectos monitorizados.</p>
            <div class="home-stackbar" role="img" aria-label="Proyectos fallidos">
              <span class="home-stackbar-segment FAILED" style="width:${percentOf(failedProjects, totalProjects).toFixed(2)}%"></span>
            </div>
          </article>

          <article class="home-metric-card home-metric-extra-idle" data-home-card="idle" aria-labelledby="homeIdleTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">…</span>
              <div><h3 id="homeIdleTitle">Pendientes</h3><p>Aún no ejecutadas</p></div>
            </div>
            <strong class="home-metric-value">${esc(idleProjects)}</strong>
            <p class="home-extra-detail">${percentOf(idleProjects, totalProjects).toFixed(0)}% de los proyectos monitorizados.</p>
            <div class="home-stackbar" role="img" aria-label="Proyectos pendientes">
              <span class="home-stackbar-segment IDLE" style="width:${percentOf(idleProjects, totalProjects).toFixed(2)}%"></span>
            </div>
          </article>

          <article class="home-metric-card home-metric-extra-drafts" data-home-card="drafts" aria-labelledby="homeDraftsTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">B</span>
              <div><h3 id="homeDraftsTitle">Borradores</h3><p>Contenido sin enviar</p></div>
            </div>
            <strong class="home-metric-value">${esc(draftPlans)}</strong>
            <p class="home-extra-detail">${esc(draftCases)} Test Cases también están en borrador.</p>
            <div class="home-stackbar" role="img" aria-label="Test Plans en borrador">
              <span class="home-stackbar-segment draft" style="width:${draftPlanPercent.toFixed(2)}%"></span>
            </div>
          </article>

          <article class="home-metric-card home-metric-extra-groups" data-home-card="groups" aria-labelledby="homeGroupsTitle">
            <div class="home-metric-heading">
              <span class="home-metric-icon" aria-hidden="true">G</span>
              <div><h3 id="homeGroupsTitle">Grupos</h3><p>Organización de automatizaciones</p></div>
            </div>
            <strong class="home-metric-value">${esc(totalGroups)}</strong>
            <p class="home-extra-detail">Grupos con un total de ${esc(totalProjects)} proyectos monitorizados.</p>
          </article>
        </div>
      </div>
    `;

    const cardSource = container.querySelector('.home-dashboard-card-source');
    const cardGrids = [...container.querySelectorAll('[data-home-card-grid]')];
    const cardGridByGroup = new Map(cardGrids.map(grid => [grid.getAttribute('data-home-card-grid'), grid]));
    const cardOptionById = new Map(homeCardOptions.map(option => [option.id, option]));
    [...cardSource.querySelectorAll('[data-home-card]')].forEach(card => {
      const option = cardOptionById.get(card.getAttribute('data-home-card'));
      const targetGrid = option ? cardGridByGroup.get(option.group) : null;
      if (targetGrid) targetGrid.appendChild(card);
    });
    cardSource.remove();

    const applyHomeCardSelection = cardIds => {
      const selectedIds = new Set(cardIds);
      container.querySelectorAll('[data-home-card]').forEach(card => {
        card.hidden = !selectedIds.has(card.getAttribute('data-home-card'));
      });
      container.querySelectorAll('.home-card-group').forEach(group => {
        group.hidden = !group.querySelector('[data-home-card]:not([hidden])');
      });
      container.querySelectorAll('.home-card-picker-option input').forEach(input => {
        input.checked = selectedIds.has(input.value);
      });
    };
    const dragStatus = container.querySelector('#homeDashboardDragStatus');
    const applyHomeCardOrder = order => {
      const cardsById = new Map(
        [...container.querySelectorAll('[data-home-card]')].map(card => [card.getAttribute('data-home-card'), card])
      );
      cardGrids.forEach(grid => {
        order.forEach(id => {
          const card = cardsById.get(id);
          if (card && card.parentElement === grid) grid.appendChild(card);
        });
      });
    };
    let preferenceSaveQueue = Promise.resolve(true);
    const saveHomeCardPreferences = () => {
      const preferences = {
        visibleCardIds: [...selectedHomeCardIds],
        cardOrder: [...selectedHomeCardOrder]
      };
      preferenceSaveQueue = preferenceSaveQueue.then(async () => {
        const response = await fetch('/api/dashboard-preferences', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(preferences)
        });
        const result = await response.json();
        if (!response.ok || result.ok !== true) {
          throw new Error(result.error || `Error HTTP ${response.status} guardando preferencias`);
        }
        return true;
      }).catch(error => {
        console.error('[QA-FORGE] No se pudieron guardar las preferencias del dashboard:', error);
        notify('No se pudieron guardar tus cambios del dashboard en la base de datos.', 'error');
        return false;
      });
      return preferenceSaveQueue;
    };
    const persistHomeCardOrder = () => {
      selectedHomeCardOrder = cardGrids.flatMap(grid =>
        [...grid.querySelectorAll('[data-home-card]')].map(card => card.getAttribute('data-home-card'))
      );
      return saveHomeCardPreferences();
    };
    const announceCardPosition = card => {
      const grid = card.closest('.home-dashboard-grid');
      const visibleCards = [...grid.querySelectorAll('[data-home-card]:not([hidden])')];
      const position = visibleCards.indexOf(card) + 1;
      const title = card.querySelector('.home-metric-heading h3')?.textContent?.trim() || 'Tarjeta';
      const group = card.closest('.home-card-group')?.querySelector('.home-card-group-heading h3')?.textContent?.trim();
      dragStatus.textContent = `${title}: posición ${position} de ${visibleCards.length}${group ? ` en ${group}` : ''}.`;
    };
    const moveHomeCardByKeyboard = (card, direction) => {
      const grid = card.closest('.home-dashboard-grid');
      if (!grid) return;
      const visibleCards = [...grid.querySelectorAll('[data-home-card]:not([hidden])')];
      const neighbor = visibleCards[visibleCards.indexOf(card) + direction];
      if (!neighbor) {
        dragStatus.textContent = direction < 0 ? 'La tarjeta ya está al principio.' : 'La tarjeta ya está al final.';
        return;
      }
      if (direction < 0) grid.insertBefore(card, neighbor);
      else grid.insertBefore(neighbor, card);
      persistHomeCardOrder();
      announceCardPosition(card);
    };
    const picker = container.querySelector('#homeCardPicker');
    const customizeButton = container.querySelector('#homeCustomizeCardsButton');
    const closePickerButton = container.querySelector('#homeCardPickerClose');
    const resetPickerButton = container.querySelector('#homeCardPickerReset');
    const closePicker = () => {
      picker.hidden = true;
      customizeButton.setAttribute('aria-expanded', 'false');
      customizeButton.focus();
    };

    if (migrateLegacyPreferences) {
      void saveHomeCardPreferences();
    }

    applyHomeCardOrder(selectedHomeCardOrder);
    applyHomeCardSelection(selectedHomeCardIds);
    let draggedHomeCard = null;
    let suppressCardNavigationUntil = 0;
    [...container.querySelectorAll('[data-home-card]')].forEach(card => {
      const handle = document.createElement('button');
      const title = card.querySelector('.home-metric-heading h3')?.textContent?.trim() || 'tarjeta';
      handle.type = 'button';
      handle.className = 'home-card-drag-handle';
      handle.draggable = true;
      handle.setAttribute('aria-label', `Mover ${title}. Usa Alt y las flechas para cambiar su posición.`);
      handle.title = 'Arrastra para reordenar; usa Alt + flechas para mover';
      handle.innerHTML = `
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="5" cy="4" r="1.2"></circle><circle cx="11" cy="4" r="1.2"></circle>
          <circle cx="5" cy="8" r="1.2"></circle><circle cx="11" cy="8" r="1.2"></circle>
          <circle cx="5" cy="12" r="1.2"></circle><circle cx="11" cy="12" r="1.2"></circle>
        </svg>
      `;
      card.querySelector('.home-metric-heading')?.appendChild(handle);
      handle.addEventListener('keydown', event => {
        if (!event.altKey) return;
        const direction = ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1
          : ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1
            : 0;
        if (!direction) return;
        event.preventDefault();
        moveHomeCardByKeyboard(card, direction);
      });
      handle.addEventListener('dragstart', event => {
        draggedHomeCard = card;
        suppressCardNavigationUntil = Date.now() + 700;
        card.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', card.getAttribute('data-home-card'));
        }
      });
      handle.addEventListener('dragend', () => {
        card.classList.remove('is-dragging');
        container.querySelectorAll('.is-drop-target').forEach(target => target.classList.remove('is-drop-target'));
        draggedHomeCard = null;
      });
      card.addEventListener('dragover', event => {
        if (!draggedHomeCard || draggedHomeCard === card) return;
        if (draggedHomeCard.closest('.home-dashboard-grid') !== card.closest('.home-dashboard-grid')) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        card.classList.add('is-drop-target');
      });
      card.addEventListener('dragleave', event => {
        if (!event.relatedTarget || !card.contains(event.relatedTarget)) {
          card.classList.remove('is-drop-target');
        }
      });
      card.addEventListener('drop', event => {
        if (!draggedHomeCard || draggedHomeCard === card) return;
        const grid = card.closest('.home-dashboard-grid');
        if (!grid || draggedHomeCard.closest('.home-dashboard-grid') !== grid) return;
        event.preventDefault();
        const rect = card.getBoundingClientRect();
        const offsetX = event.clientX - rect.left;
        const offsetY = event.clientY - rect.top;
        const horizontalDrop = Math.abs(offsetX - rect.width / 2) > Math.abs(offsetY - rect.height / 2);
        const insertBefore = horizontalDrop ? offsetX < rect.width / 2 : offsetY < rect.height / 2;
        const draggedCard = draggedHomeCard;
        if (insertBefore) grid.insertBefore(draggedCard, card);
        else grid.insertBefore(draggedCard, card.nextElementSibling);
        card.classList.remove('is-drop-target');
        persistHomeCardOrder();
        announceCardPosition(draggedCard);
      });
    });
    const navigateHomeCard = async cardId => {
      try {
        const automationFilters = {
          automation: { quickFilter: 'all' },
          passRate: { quickFilter: 'results' },
          evidence: { quickFilter: 'evidences' },
          activity: { quickFilter: 'priority' },
          running: { status: 'RUNNING', quickFilter: 'all' },
          failed: { status: 'FAILED', quickFilter: 'all' },
          idle: { status: 'IDLE', quickFilter: 'all' },
          groups: { quickFilter: 'all', focusGroup: true }
        };
        if (automationFilters[cardId]) {
          if (typeof window.switchMainDashboardView !== 'function') {
            throw new Error('No está disponible la pestaña de Automatizaciones.');
          }
          await window.switchMainDashboardView('automations');
          const searchInput = document.getElementById('searchInput');
          const statusFilter = document.getElementById('statusFilter');
          const groupFilter = document.getElementById('groupFilter');
          if (!searchInput || !statusFilter || !groupFilter || typeof window.setQuickFilter !== 'function') {
            throw new Error('No se pudieron preparar los filtros de Automatizaciones.');
          }
          searchInput.value = '';
          statusFilter.value = automationFilters[cardId].status || '';
          groupFilter.value = '';
          if (cardId === 'activity' && typeof window.setHomePriorityProjectNames === 'function') {
            window.setHomePriorityProjectNames(featuredProjects.map(project => project.name));
          }
          window.setQuickFilter(automationFilters[cardId].quickFilter);
          if (automationFilters[cardId].focusGroup) groupFilter.focus();
          return;
        }

        if (typeof window.switchMainDashboardView !== 'function') {
          throw new Error('No está disponible la pestaña de Test Plans.');
        }
        await window.switchMainDashboardView('test-plans');
        if (cardId === 'learning') {
          if (typeof window.loadTestPlanLearningDashboard !== 'function') {
            throw new Error('No está disponible el historial de aprendizaje de Copilot.');
          }
          await window.loadTestPlanLearningDashboard();
          return;
        }
        const searchInput = document.getElementById('tpFilterSearch');
        const statusFilter = document.getElementById('tpFilterStatus');
        const projectFilter = document.getElementById('tpFilterProject');
        const casesFilter = document.getElementById('tpFilterCases');
        if (!searchInput || !statusFilter || !projectFilter || !casesFilter ||
          typeof window.applyTestPlanFilters !== 'function') {
          throw new Error('No se pudieron preparar los filtros de Test Plans.');
        }
        searchInput.value = '';
        statusFilter.value = cardId === 'drafts' ? 'draft' : '';
        projectFilter.value = '';
        casesFilter.value = cardId === 'cases' ? 'with-cases' : '';
        window.applyTestPlanFilters();
      } catch (error) {
        console.error(`[QA-FORGE] No se pudo abrir la tarjeta ${cardId}:`, error);
        notify(`No se pudieron abrir los datos de esta tarjeta: ${error.message}`, 'error');
      }
    };
    [...container.querySelectorAll('[data-home-card]')].forEach(card => {
      const cardId = card.getAttribute('data-home-card');
      const title = card.querySelector('.home-metric-heading h3')?.textContent?.trim() || 'tarjeta';
      card.classList.add('is-navigable');
      card.setAttribute('role', 'link');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-label', `Ver ${title} en su pestaña con los datos filtrados.`);
      card.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('button')) return;
        if (draggedHomeCard || Date.now() < suppressCardNavigationUntil) return;
        void navigateHomeCard(cardId);
      });
      card.addEventListener('keydown', event => {
        if (event.target !== card || !['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        void navigateHomeCard(cardId);
      });
    });
    customizeButton.addEventListener('click', () => {
      picker.hidden = !picker.hidden;
      customizeButton.setAttribute('aria-expanded', String(!picker.hidden));
      if (!picker.hidden) picker.querySelector('input')?.focus();
    });
    closePickerButton.addEventListener('click', closePicker);
    picker.addEventListener('keydown', event => {
      if (event.key === 'Escape') closePicker();
    });
    picker.querySelectorAll('.home-card-picker-option input').forEach(input => {
      input.addEventListener('change', () => {
        const nextSelection = [...picker.querySelectorAll('.home-card-picker-option input:checked')].map(option => option.value);
        if (!nextSelection.length) {
          input.checked = true;
          notify('Debe quedar al menos una tarjeta visible en el inicio.', 'error');
          return;
        }
        selectedHomeCardIds = nextSelection;
        applyHomeCardSelection(selectedHomeCardIds);
        void saveHomeCardPreferences();
      });
    });
    resetPickerButton.addEventListener('click', () => {
      selectedHomeCardIds = [...defaultHomeCardIds];
      selectedHomeCardOrder = homeCardOptions.map(option => option.id);
      applyHomeCardOrder(selectedHomeCardOrder);
      applyHomeCardSelection(selectedHomeCardIds);
      void saveHomeCardPreferences().then(saved => {
        if (saved) notify('Se han restablecido las tarjetas del inicio.');
      });
    });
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

  // Muestra los ejemplos aprobados que alimentan el aprendizaje de Copilot.
  window.loadTestPlanLearningDashboard = async function () {
    const container = ensureContainerDom();
    container.innerHTML = '<div class="tp-panel" style="color:var(--muted);">Cargando ejemplos de aprendizaje...</div>';

    try {
      const response = await fetch('/api/test-plans/learning');
      const data = await response.json();
      if (!response.ok || data.ok === false) {
        throw new Error(data.error || `Error HTTP ${response.status} cargando ejemplos de aprendizaje`);
      }
      const examples = Array.isArray(data.examples) ? data.examples : [];
      const examplesHtml = examples.map(example => {
        const approved = example.approvedFinal || {};
        const cases = Array.isArray(approved.testCases) ? approved.testCases : [];
        const createdAt = example.createdAt ? new Date(example.createdAt) : null;
        const createdAtLabel = createdAt && Number.isFinite(createdAt.getTime())
          ? createdAt.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' })
          : 'Fecha no disponible';
        const project = example.sourceProjectKey || example.projectKey || 'Proyecto sin identificar';
        const title = approved.testPlanTitle || `Ejemplo ${example.pbiKey || ''}`.trim();
        return `
          <article class="tp-learning-card">
            <header>
              <h3>${esc(title)}</h3>
              <div class="tp-learning-card-meta">${esc(project)}<br>${esc(createdAtLabel)}</div>
            </header>
            <p>${esc(approved.description || 'Sin descripción disponible.')}</p>
            ${cases.length
              ? `<ul class="tp-learning-cases">${cases.slice(0, 4).map(testCase => `<li>${esc(testCase.tcName || 'Test Case sin título')}</li>`).join('')}</ul>`
              : '<p>Este ejemplo no contiene Test Cases.</p>'}
          </article>
        `;
      }).join('');

      container.innerHTML = `
        <div class="tp-learning-view">
          <header class="tp-learning-heading">
            <div>
              <h2>Aprendizaje Copilot</h2>
              <p>${examples.length} ejemplos aprobados que pueden orientar futuras generaciones.</p>
            </div>
            <button type="button" class="btn-sec" onclick="window.loadTestPlansDashboard()">Volver a Test Plans</button>
          </header>
          ${examples.length
            ? `<div class="tp-learning-grid">${examplesHtml}</div>`
            : '<div class="tp-learning-empty">Aún no hay ejemplos de aprendizaje guardados.</div>'}
        </div>
      `;
    } catch (error) {
      console.error('[QA-FORGE] No se pudieron cargar los ejemplos de aprendizaje:', error);
      container.innerHTML = `
        <div class="tp-learning-error" role="alert">
          <p>No se pudieron cargar los ejemplos de aprendizaje: ${esc(error.message)}</p>
          <button type="button" class="btn-sec" onclick="window.loadTestPlanLearningDashboard()">Reintentar</button>
          <button type="button" class="btn-sec" onclick="window.loadTestPlansDashboard()">Volver a Test Plans</button>
        </div>
      `;
    }
  };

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
      project: document.getElementById('tpFilterProject')?.value || '',
      casePresence: document.getElementById('tpFilterCases')?.value || ''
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
      const matchesCases = !tpState.testPlanFilters.casePresence ||
        (tpState.testPlanFilters.casePresence === 'with-cases'
          ? Number(row.dataset.caseCount) > 0
          : Number(row.dataset.caseCount) === 0);
      row.hidden = !(matchesSearch && matchesStatus && matchesProject && matchesCases);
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
        tpState.testPlanFilters.project ||
        tpState.testPlanFilters.casePresence
      );
    }
  };

  // Restablece los filtros y vuelve a mostrar todos los planes.
  window.clearTestPlanFilters = function () {
    const searchInput = document.getElementById('tpFilterSearch');
    const statusSelect = document.getElementById('tpFilterStatus');
    const projectSelect = document.getElementById('tpFilterProject');
    const casesSelect = document.getElementById('tpFilterCases');
    if (searchInput) searchInput.value = '';
    if (statusSelect) statusSelect.value = '';
    if (projectSelect) projectSelect.value = '';
    if (casesSelect) casesSelect.value = '';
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
            <tr class="tp-list-row" data-search="${esc(searchableText)}" data-status="${sent ? 'sent' : 'draft'}" data-project="${esc(getPlanSourceProject(plan))}" data-case-count="${tcCount}" onclick="window.openTestPlanModal('${esc(plan.id)}')">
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
        <div class="tp-filter-field">
          <label for="tpFilterCases">Test Cases</label>
          <select id="tpFilterCases" class="tp-filter-control" onchange="window.applyTestPlanFilters()">
            <option value="" ${tpState.testPlanFilters.casePresence === '' ? 'selected' : ''}>Todos</option>
            <option value="with-cases" ${tpState.testPlanFilters.casePresence === 'with-cases' ? 'selected' : ''}>Con casos</option>
            <option value="without-cases" ${tpState.testPlanFilters.casePresence === 'without-cases' ? 'selected' : ''}>Sin casos</option>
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
    const openedAt = performance.now();
    generationLog('open:start', { path: window.location.pathname });
    tpState.pickerIssues = [];
    tpState.generationMetadata = {
      qasOptions: { components: [], epics: [], users: [] },
      qasIssues: [],
      qasIssueRequestId: 0,
      relatedPbiRequestId: 0,
      additionalSources: []
    };

    const modalOpened = openGenericModal('Generar Test Plan desde PBI de Jira', `
      <div class="tp-generation-form">
        <section class="tp-generation-qas-section tp-origin-section">
          <strong style="font-size:0.84rem;">Datos de la solicitud</strong>
          <div class="tp-generation-qas-grid">
            <div>
              <label for="tpQasProduct" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Producto (componente de QAS)</label>
              <select id="tpQasProduct" class="tp-select" onchange="window.onQasProductOrEpicChange()">
                <option value="">Cargando componentes de QAS...</option>
              </select>
            </div>
            <div>
              <label for="tpQasEpic" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Épica</label>
              <select id="tpQasEpic" class="tp-select" onchange="window.onQasProductOrEpicChange()">
                <option value="">Cargando épicas...</option>
              </select>
            </div>
            <div>
              <label for="tpResponsible" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Responsable</label>
              <select id="tpResponsible" class="tp-select">
                <option value="">Cargando usuarios de Jira...</option>
              </select>
            </div>
            <div class="tp-generation-qas-full-field">
              <label for="tpQasIssue" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">QAS</label>
              <select id="tpQasIssue" class="tp-select" onchange="window.onQasIssueChange()" disabled>
                <option value="">Selecciona producto y épica</option>
              </select>
            </div>
            <div class="tp-generation-qas-full-field">
              <label for="tpComboIssue" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">PBI de origen</label>
              <select id="tpComboIssue" class="tp-select" onchange="window.onTpIssueComboChange()" disabled>
                <option value="">Selecciona una QAS para cargar sus tareas relacionadas</option>
              </select>
              <div id="tpRelatedPbiStatus" role="status" style="font-size:0.74rem; color:var(--muted); margin-top:4px;">
                Las tareas relacionadas aparecerán al seleccionar una QAS.
              </div>
            </div>
            <div id="tpQasGenerationStatus" class="tp-generation-qas-full-field" role="status" style="font-size:0.74rem; color:var(--muted);">
              Las solicitudes QAS se cargarán según el producto y la épica seleccionados.
            </div>
          </div>
        </section>

        <section class="tp-generation-context-section tp-origin-section" aria-label="Contexto adicional">
          <div class="tp-generation-context-grid">
            <div>
              <label for="tpConfluenceProject" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Contexto de aplicación (Confluence)</label>
              <select id="tpConfluenceProject" class="tp-select">
                <option value="">Cargando proyectos de Confluence...</option>
              </select>
              <div id="tpConfluenceProjectStatus" style="font-size:0.7rem; color:var(--muted); margin-top:3px;">
                La PBI de Jira sigue siendo la fuente de requisitos; Confluence aporta contexto.
              </div>
            </div>
            <div class="tp-generation-user-context">
              <label for="tpGenerationAdditionalContext" style="font-size:0.78rem; color:var(--muted); display:block; margin-bottom:4px;">Contexto adicional para la IA</label>
              <textarea id="tpGenerationAdditionalContext" class="tp-field-input" rows="3" maxlength="5000" placeholder="Añade información funcional que ayude a completar los requisitos de la PBI."></textarea>
              <div style="font-size:0.7rem; color:var(--muted); margin-top:3px;">Este contexto se usará para generar el Test Plan y los pasos de sus Test Cases.</div>
            </div>
          </div>
          <details class="tp-generation-additional-sources" style="border-top:1px solid var(--border);">
            <summary style="cursor:pointer; font-size:0.8rem; font-weight:600;">Fuentes complementarias de información</summary>
            <div style="margin-top:10px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
                <strong style="font-size:0.78rem;">Añade una fuente como archivo o URL</strong>
                <button type="button" class="btn-sec" onclick="window.addGenerationSource()">+ Añadir fuente</button>
              </div>
              <div id="tpGenerationSourceRows"></div>
              <div id="tpGenerationSourceEmpty" style="margin-top:6px; color:var(--muted); font-size:0.74rem;">Aún no hay fuentes complementarias.</div>
              <div style="margin-top:5px; color:var(--muted); font-size:0.72rem;">Los documentos se guardan en QA Forge; no se suben automáticamente a Jira.</div>
            </div>
          </details>
        </section>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:6px;">
          <button type="button" class="btn-sec" data-tp-close-modal>Cancelar</button>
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
    `, { generation: true });
    if (!modalOpened) {
      generationLog('open:aborted', { reason: 'modal-elements-not-found' });
      return;
    }

    renderGenerationSources();
    generationLog('sources:initialized', {
      sourceCount: tpState.generationMetadata.additionalSources.length
    });

    const initializers = [
      ['confluence-projects', loadConfluenceProjects],
      ['qas-options', initQasGenerationOptions]
    ];
    await Promise.all(initializers.map(async ([name, initialize]) => {
      const startedAt = performance.now();
      generationLog('initializer:start', { name });
      try {
        await initialize();
        generationLog('initializer:complete', {
          name,
          durationMs: Math.round(performance.now() - startedAt)
        });
      } catch (error) {
        generationLog('initializer:error', {
          name,
          durationMs: Math.round(performance.now() - startedAt),
          message: error instanceof Error ? error.message : String(error)
        });
        throw error;
      }
    }));
    generationLog('open:complete', { durationMs: Math.round(performance.now() - openedAt) });
  };

  async function initQasGenerationOptions() {
    const productSel = document.getElementById('tpQasProduct');
    const epicSel = document.getElementById('tpQasEpic');
    const responsibleSel = document.getElementById('tpResponsible');
    const status = document.getElementById('tpQasGenerationStatus');
    if (!productSel || !epicSel || !responsibleSel) return;

    try {
      const res = await fetchGenerationRequest('/api/jira-explorer/qas-generation-options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await resolveJiraCreds(true))
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error cargando opciones de QAS');

      const options = {
        components: Array.isArray(data.components) ? data.components : [],
        epics: Array.isArray(data.epics) ? data.epics : [],
        users: Array.isArray(data.users) ? data.users : []
      };
      generationLog('jira:qas-options-summary', {
        componentCount: options.components.length,
        epicCount: options.epics.length,
        userCount: options.users.length
      });
      tpState.generationMetadata.qasOptions = options;
      productSel.innerHTML =
        '<option value="">-- Selecciona producto --</option>' +
        options.components.map(component =>
          `<option value="${esc(component.id)}">${esc(component.name)}</option>`
        ).join('');
      epicSel.innerHTML =
        '<option value="">-- Selecciona épica --</option>' +
        options.epics.map(epic =>
          `<option value="${esc(epic.key)}">${esc(epic.key)} — ${esc(epic.summary)}</option>`
        ).join('');
      responsibleSel.innerHTML =
        '<option value="">-- Selecciona responsable --</option>' +
        options.users.map(user =>
          `<option value="${esc(user.id)}">${esc(user.displayName)}</option>`
        ).join('');

      if (status) {
        const missing = [];
        if (!options.components.length) missing.push('componentes');
        if (!options.epics.length) missing.push('épicas');
        if (!options.users.length) missing.push('usuarios asignables');
        status.textContent = missing.length
          ? `Jira no devolvió ${missing.join(', ')} para QAS.`
          : 'Selecciona el producto y la épica para cargar las solicitudes QAS.';
        status.style.color = missing.length ? 'var(--danger, #f87171)' : 'var(--muted)';
      }
    } catch (err) {
      generationLog('jira:qas-options-error', {
        message: err instanceof Error ? err.message : String(err)
      });
      productSel.innerHTML = `<option value="">Error: ${esc(err.message)}</option>`;
      epicSel.innerHTML = `<option value="">Error: ${esc(err.message)}</option>`;
      responsibleSel.innerHTML = `<option value="">Error: ${esc(err.message)}</option>`;
      if (status) {
        status.textContent = `No se pudieron cargar las opciones de QAS: ${err.message}`;
        status.style.color = 'var(--danger, #f87171)';
      }
      notify(`Error cargando catálogos de QAS: ${err.message}`, 'error');
    }
  }

  function resetRelatedPbiPicker(message = 'Las tareas relacionadas aparecerán al seleccionar una QAS.') {
    const issueSel = document.getElementById('tpComboIssue');
    const status = document.getElementById('tpRelatedPbiStatus');
    const btnGen = document.getElementById('btnConfirmGenerateTpCombo');
    tpState.pickerIssues = [];
    if (issueSel) {
      issueSel.disabled = true;
      issueSel.innerHTML = `<option value="">${esc(message)}</option>`;
    }
    if (status) {
      status.textContent = message;
      status.style.color = 'var(--muted)';
    }
    if (btnGen) btnGen.disabled = true;
  }

  window.onQasProductOrEpicChange = async function () {
    const metadata = tpState.generationMetadata;
    const productSel = document.getElementById('tpQasProduct');
    const epicSel = document.getElementById('tpQasEpic');
    const issueSel = document.getElementById('tpQasIssue');
    const status = document.getElementById('tpQasGenerationStatus');
    if (!metadata || !productSel || !epicSel || !issueSel) return;

    const requestId = ++metadata.qasIssueRequestId;
    metadata.relatedPbiRequestId += 1;
    const componentId = productSel.value;
    const epicKey = epicSel.value;
    metadata.qasIssues = [];
    issueSel.disabled = true;
    issueSel.innerHTML = '<option value="">Selecciona producto y épica</option>';
    resetRelatedPbiPicker('Selecciona una QAS para cargar sus tareas relacionadas.');

    if (!componentId || !epicKey) {
      if (status) {
        status.textContent = 'Selecciona el producto y la épica para cargar las solicitudes QAS.';
        status.style.color = 'var(--muted)';
      }
      return;
    }

    issueSel.innerHTML = '<option value="">Cargando solicitudes QAS...</option>';
    if (status) {
      status.textContent = 'Consultando solicitudes QAS en Jira...';
      status.style.color = 'var(--muted)';
    }
    try {
      const creds = await resolveJiraCreds();
      const res = await fetchGenerationRequest('/api/jira-explorer/qas-generation-issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...creds, componentId, epicKey })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error cargando incidencias QAS');
      if (requestId !== metadata.qasIssueRequestId) return;

      metadata.qasIssues = Array.isArray(data.issues) ? data.issues : [];
      generationLog('jira:qas-issues-summary', {
        issueCount: metadata.qasIssues.length,
        total: Number(data.total) || metadata.qasIssues.length
      });
      issueSel.innerHTML = metadata.qasIssues.length
        ? '<option value="">-- Selecciona una QAS --</option>' +
          metadata.qasIssues.map(issue =>
            `<option value="${esc(issue.key)}">${esc(issue.key)} — ${esc(issue.summary)}</option>`
          ).join('')
        : '<option value="">No hay QAS para estos filtros</option>';
      issueSel.disabled = !metadata.qasIssues.length;
      if (status) {
        const total = Number(data.total) || metadata.qasIssues.length;
        if (!metadata.qasIssues.length) {
          status.textContent = 'No se encontraron solicitudes QAS para el producto y la épica seleccionados.';
        } else if (total > metadata.qasIssues.length) {
          status.textContent = `Mostrando ${metadata.qasIssues.length} de ${total} solicitudes QAS.`;
        } else {
          status.textContent = `${total} solicitudes QAS encontradas.`;
        }
        status.style.color = 'var(--muted)';
      }
    } catch (err) {
      if (requestId !== metadata.qasIssueRequestId) {
        generationLog('jira:qas-issues-stale-error', { requestId });
        return;
      }
      generationLog('jira:qas-issues-error', {
        message: err instanceof Error ? err.message : String(err)
      });
      issueSel.innerHTML = `<option value="">Error: ${esc(err.message)}</option>`;
      issueSel.disabled = true;
      if (status) {
        status.textContent = `No se pudieron cargar las incidencias QAS: ${err.message}`;
        status.style.color = 'var(--danger, #f87171)';
      }
      notify(`Error cargando incidencias QAS: ${err.message}`, 'error');
    }
  };

  window.onQasIssueChange = async function () {
    const metadata = tpState.generationMetadata;
    const qasIssueKey = document.getElementById('tpQasIssue')?.value || '';
    const status = document.getElementById('tpRelatedPbiStatus');
    if (!metadata) return;

    const requestId = ++metadata.relatedPbiRequestId;
    resetRelatedPbiPicker(qasIssueKey
      ? 'Cargando tareas relacionadas con la QAS...'
      : 'Selecciona una QAS para cargar sus tareas relacionadas.');
    if (!qasIssueKey) return;

    try {
      const creds = await resolveJiraCreds();
      const res = await fetchGenerationRequest('/api/jira-explorer/qas-generation-related-issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...creds, qasIssueKey })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error cargando tareas relacionadas con la QAS');
      if (requestId !== metadata.relatedPbiRequestId) return;

      tpState.pickerIssues = Array.isArray(data.issues) ? data.issues : [];
      const issueSel = document.getElementById('tpComboIssue');
      if (!issueSel) return;
      issueSel.innerHTML = tpState.pickerIssues.length
        ? '<option value="">-- Selecciona el PBI de origen --</option>' +
          tpState.pickerIssues.map(issue =>
            `<option value="${esc(issue.key)}">${esc(issue.key)} — ${esc(issue.summary)}</option>`
          ).join('')
        : '<option value="">No hay tareas relacionadas con esta QAS</option>';
      issueSel.disabled = !tpState.pickerIssues.length;
      if (status) {
        const total = Number(data.total) || tpState.pickerIssues.length;
        status.textContent = tpState.pickerIssues.length
          ? `${tpState.pickerIssues.length} tareas relacionadas encontradas${total > tpState.pickerIssues.length ? ` (de ${total})` : ''}.`
          : 'No se encontraron tareas relacionadas con esta QAS en el proyecto QAS.';
        status.style.color = 'var(--muted)';
      }
    } catch (err) {
      if (requestId !== metadata.relatedPbiRequestId) return;
      generationLog('jira:related-pbi-error', {
        message: err instanceof Error ? err.message : String(err)
      });
      resetRelatedPbiPicker(`No se pudieron cargar las tareas relacionadas: ${err.message}`);
      if (status) status.style.color = 'var(--danger, #f87171)';
      notify(`Error cargando tareas relacionadas con la QAS: ${err.message}`, 'error');
    }
  };

  // Carga desde el backend los proyectos disponibles en Confluence.
  async function loadConfluenceProjects() {
    const projectSel = document.getElementById('tpConfluenceProject');
    const status = document.getElementById('tpConfluenceProjectStatus');
    if (!projectSel) return;

    try {
      const res = await fetchGenerationRequest('/api/test-plans/confluence-projects');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error cargando proyectos de Confluence');

      const projects = Array.isArray(data.projects) ? data.projects : [];
      generationLog('confluence:projects-summary', { projectCount: projects.length });
      projectSel.innerHTML =
        `<option value="">Sin contexto adicional</option>` +
        projects.map(project => `<option value="${esc(project.id)}">${esc(project.title)}</option>`).join('');
      if (status) {
        status.textContent = projects.length
          ? 'El contenido de la página del proyecto y sus subpáginas se añadirá al prompt como contexto de aplicación.'
          : 'No hay proyectos hijos disponibles en la página Proyectos QAS.';
      }
    } catch (err) {
      generationLog('confluence:projects-error', {
        message: err instanceof Error ? err.message : String(err)
      });
      projectSel.innerHTML = '<option value="">Contexto Confluence no disponible</option>';
      if (status) {
        status.textContent = `No se pudieron cargar los proyectos de Confluence: ${err.message}`;
        status.style.color = 'var(--danger, #f87171)';
      }
    }
  }

  function renderGenerationSources() {
    const metadata = tpState.generationMetadata;
    const rows = document.getElementById('tpGenerationSourceRows');
    const empty = document.getElementById('tpGenerationSourceEmpty');
    if (!metadata || !rows) return;

    rows.innerHTML = metadata.additionalSources.map((source, index) => `
      <div style="display:grid; grid-template-columns:minmax(100px,0.6fr) minmax(0,1.4fr) auto; gap:8px; align-items:center; margin-top:8px;">
        <select class="tp-select" aria-label="Tipo de fuente ${index + 1}" onchange="window.updateGenerationSourceType(${index}, this.value)">
          <option value="url" ${source.type === 'url' ? 'selected' : ''}>URL</option>
          <option value="file" ${source.type === 'file' ? 'selected' : ''}>Archivo</option>
        </select>
        ${source.type === 'file'
          ? `<div style="display:flex; align-items:center; gap:8px; min-width:0;">
              <input id="tpGenerationSourceFile${index}" type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.csv,.txt,.md" style="display:none;" onchange="window.updateGenerationSourceFile(${index}, this.files[0])">
              <button type="button" class="btn-sec" onclick="document.getElementById('tpGenerationSourceFile${index}').click()">Adjuntar archivo</button>
              <span style="color:var(--muted); font-size:0.74rem; overflow-wrap:anywhere;">${esc(source.file?.name || 'Ningún archivo seleccionado')}</span>
            </div>`
          : `<input type="url" class="tp-field-input" aria-label="URL de la fuente ${index + 1}" placeholder="https://..." value="${esc(source.url || '')}" oninput="window.updateGenerationAdditionalSourceUrl(${index}, this.value)">`
        }
        <button type="button" class="btn-ghost-danger" aria-label="Eliminar fuente ${index + 1}" onclick="window.removeGenerationSource(${index})">Eliminar</button>
      </div>
    `).join('');
    if (empty) empty.style.display = metadata.additionalSources.length ? 'none' : '';
  }

  window.addGenerationSource = function () {
    const sources = tpState.generationMetadata?.additionalSources;
    if (!Array.isArray(sources)) return;
    if (sources.length >= 30) {
      notify('No se permiten más de 30 fuentes complementarias.', 'error');
      return;
    }
    sources.push({ type: 'url', url: '', file: null });
    renderGenerationSources();
  };

  window.updateGenerationSourceType = function (index, type) {
    const sources = tpState.generationMetadata?.additionalSources;
    if (!Array.isArray(sources) || !sources[index] || !['file', 'url'].includes(type)) return;
    sources[index] = { type, url: '', file: null };
    renderGenerationSources();
  };

  window.updateGenerationAdditionalSourceUrl = function (index, value) {
    const sources = tpState.generationMetadata?.additionalSources;
    if (!Array.isArray(sources) || !sources[index] || sources[index].type !== 'url') return;
    sources[index].url = value;
  };

  window.updateGenerationSourceFile = function (index, file) {
    const sources = tpState.generationMetadata?.additionalSources;
    if (!Array.isArray(sources) || !sources[index] || sources[index].type !== 'file') return;
    sources[index].file = file || null;
    renderGenerationSources();
  };

  window.removeGenerationSource = function (index) {
    const sources = tpState.generationMetadata?.additionalSources;
    if (!Array.isArray(sources) || index < 0 || index >= sources.length) return;
    sources.splice(index, 1);
    renderGenerationSources();
  };

  // Guarda la selección actual del Test Case en el estado del formulario.
  window.onTpIssueComboChange = function () {
    const btnGen = document.getElementById('btnConfirmGenerateTpCombo');
    const issueKey = (document.getElementById('tpComboIssue')?.value || '').trim().toUpperCase();
    if (btnGen) btnGen.disabled = !issueKey;
  };

  // Envía la selección y genera un Test Plan desde los combos de Jira.
  window.submitGenerateTpFromCombos = async function () {
    const issueSel = document.getElementById('tpComboIssue');
    const pbiKey = (issueSel?.value || '').trim().toUpperCase();
    const jiraProjectKey = 'QAS';
    const confluenceProjectPageId = document.getElementById('tpConfluenceProject')?.value || '';
    const metadata = tpState.generationMetadata || {};
    const includeSourcePbi = true;
    const includeSourceQas = true;
    const selectedIssue = tpState.pickerIssues.find(issue => String(issue.key).toUpperCase() === pbiKey);
    const qasOptions = metadata.qasOptions || {};
    const qasProductId = document.getElementById('tpQasProduct')?.value || '';
    const qasEpicKey = document.getElementById('tpQasEpic')?.value || '';
    const qasProductOption = qasOptions.components?.find(item => String(item.id) === qasProductId);
    const qasEpicOption = qasOptions.epics?.find(item => String(item.key) === qasEpicKey);
    const qasIssueKey = document.getElementById('tpQasIssue')?.value || '';
    const qasIssueOption = metadata.qasIssues?.find(item => item.key === qasIssueKey);
    const sourcePbiUrl = String(selectedIssue?.url || '').trim();
    const sourceQasUrl = String(qasIssueOption?.url || '').trim();
    const additionalContext = String(document.getElementById('tpGenerationAdditionalContext')?.value || '').trim();
    const responsibleId = document.getElementById('tpResponsible')?.value || '';
    const responsibleOption = qasOptions.users?.find(item => item.id === responsibleId);
    const qasProduct = qasProductOption
      ? { id: qasProductOption.id, name: qasProductOption.name }
      : null;
    const qasScope = qasEpicOption
      ? {
          type: 'epic',
          id: qasEpicOption.key,
          name: `${qasEpicOption.key} — ${qasEpicOption.summary}`
        }
      : null;
    const qasIssue = qasIssueOption
      ? { key: qasIssueOption.key, summary: qasIssueOption.summary }
      : null;
    const responsible = responsibleOption
      ? { id: responsibleOption.id, displayName: responsibleOption.displayName }
      : null;
    const additionalSources = Array.isArray(metadata.additionalSources) ? metadata.additionalSources : [];
    const referenceLinks = additionalSources
      .map((source, index) => source.type === 'url'
        ? { label: `Fuente complementaria ${index + 1}`, url: String(source.url || '').trim() }
        : null)
      .filter(Boolean);
    const files = additionalSources
      .filter(source => source.type === 'file' && source.file)
      .map(source => source.file);

    if (!pbiKey) return;
    if (!qasIssueOption) {
      notify('Selecciona una QAS antes de elegir el PBI de origen.', 'error');
      return;
    }
    if (!safeExternalUrl(sourcePbiUrl)) {
      notify('No se pudo obtener el enlace del PBI desde Jira.', 'error');
      return;
    }
    if (!safeExternalUrl(sourceQasUrl)) {
      notify('No se pudo obtener el enlace de la QAS desde Jira.', 'error');
      return;
    }
    if (additionalSources.length > 30) {
      notify('No se permiten más de 30 fuentes complementarias.', 'error');
      return;
    }
    const incompleteSource = additionalSources.find(source =>
      source.type === 'url'
        ? !safeExternalUrl(String(source.url || '').trim())
        : source.type !== 'file' || !source.file
    );
    if (incompleteSource) {
      notify('Completa cada fuente complementaria con una URL HTTP/HTTPS o adjunta un archivo.', 'error');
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
          qasProduct,
          qasScope,
          qasIssue,
          additionalContext,
          responsible,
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
      tpState.originDetailsCollapsed = false;
      tpState.originLinksEditing = false;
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
    plan.includeSourcePbi = true;
    plan.includeSourceQas = true;
    if (!Array.isArray(plan.referenceLinks)) plan.referenceLinks = [];
    if (!Array.isArray(plan.attachments)) plan.attachments = [];
    const cases = plan.testCases || [];
    if (tpState.selectedTcIndex >= cases.length) tpState.selectedTcIndex = Math.max(0, cases.length - 1);
    const activeTc = cases[tpState.selectedTcIndex] || null;
    const sent = isPlanSent(plan);
    const planJiraKey = getPlanJiraKey(plan);
    const attachments = plan.attachments;
    const hasRegenerationContext = hasTestPlanRegenerationContext(plan);
    const qasGeneration = plan.qasGeneration || {};
    const qasGenerationDetails = [
      qasGeneration.product?.name ? `Producto: ${qasGeneration.product.name}` : '',
      qasGeneration.scope?.name
        ? `${qasGeneration.scope.type === 'epic' ? 'Épica' : 'Versión'}: ${qasGeneration.scope.name}`
        : '',
      qasGeneration.issue?.key
        ? `QAS: ${qasGeneration.issue.key}${qasGeneration.issue.summary ? ` — ${qasGeneration.issue.summary}` : ''}`
        : '',
      qasGeneration.originPbiKey ? `PBI de origen: ${qasGeneration.originPbiKey}` : '',
      qasGeneration.responsible?.displayName ? `Responsable: ${qasGeneration.responsible.displayName}` : ''
    ].filter(Boolean);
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
          <div class="tp-step-box ${stepExpanded ? 'tp-step-box-expanded' : ''}">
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
              <button type="button" class="btn-sec tp-step-icon-btn tp-step-move" onclick="window.moveModalTcStep(${sIdx}, -1)" title="Mover paso arriba" aria-label="Mover paso ${sIdx + 1} arriba" ${sIdx === 0 ? 'disabled' : ''}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m6 15 6-6 6 6"></path>
                </svg>
              </button>
              <button type="button" class="btn-sec tp-step-icon-btn tp-step-move" onclick="window.moveModalTcStep(${sIdx}, 1)" title="Mover paso abajo" aria-label="Mover paso ${sIdx + 1} abajo" ${sIdx === (activeTc.steps.length - 1) ? 'disabled' : ''}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6"></path>
                </svg>
              </button>
              <button type="button" class="btn-sec tp-step-icon-btn tp-step-duplicate" onclick="window.duplicateModalTcStep(${sIdx})" title="Clonar paso" aria-label="Clonar paso ${sIdx + 1}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="8" y="8" width="13" height="13" rx="2"></rect>
                  <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path>
                </svg>
              </button>
              <button type="button" class="btn-ghost-danger tp-step-icon-btn tp-step-delete" onclick="window.deleteModalTcStep(${sIdx})" title="Eliminar paso" aria-label="Eliminar paso ${sIdx + 1}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 6h18"></path>
                  <path d="M8 6V4h8v2"></path>
                  <path d="m19 6-1 14H6L5 6"></path>
                  <path d="M10 11v5M14 11v5"></path>
                </svg>
              </button>
              <button type="button" class="btn-sec tp-step-icon-btn tp-step-insert" onclick="window.insertModalTcStepAfter(${sIdx})" title="Añadir paso debajo" aria-label="Añadir un paso debajo del paso ${sIdx + 1}">
                <span aria-hidden="true">+</span>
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

        ${qasGenerationDetails.length
          ? `<section class="tp-origin-section" aria-label="Datos de QAS">
              <strong style="font-size:0.84rem;">Datos de QAS</strong>
              <div style="display:flex; flex-wrap:wrap; gap:7px; margin-top:8px;">
                ${qasGenerationDetails.map(detail => `<span class="stack-pill">${esc(detail)}</span>`).join('')}
              </div>
            </section>`
          : ''}

        <details class="tp-origin-section" aria-labelledby="tpOriginHeading" ${tpState.originDetailsCollapsed ? '' : 'open'} ontoggle="window.setOriginDetailsExpanded(this.open)">
          <summary class="tp-origin-summary" id="tpOriginHeading">
            <span class="tp-origin-summary-copy">
              <strong style="font-size:0.9rem;">Origen y documentación</strong>
              <span style="margin-top:3px; color:var(--muted); font-size:0.76rem;">Enlaces de origen se incluirán en Jira. Los archivos adjuntos se guardan en QA Forge.</span>
            </span>
            <span class="tp-origin-summary-chevron" aria-hidden="true"></span>
          </summary>
          <div class="tp-origin-content">
          <div class="tp-origin-links-bar">
            <a id="modalTpPbiPreview" class="tp-origin-link-preview tp-origin-link-card" aria-label="Abrir PBI ${esc(plan.pbi?.key || '')} en Jira" title="Abrir PBI ${esc(plan.pbi?.key || '')} en Jira" href="${esc(safeExternalUrl(plan.sourcePbiUrl))}" target="_blank" rel="noopener noreferrer" ${safeExternalUrl(plan.sourcePbiUrl) ? '' : 'hidden'}>
              <span class="tp-origin-link-badge">PBI</span>
              <span class="tp-origin-link-key">${esc(plan.pbi?.key || 'Abrir Jira')}</span>
              <svg class="tp-origin-link-external" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h4v4"></path><path d="M13 3 7 9"></path><path d="M12 9v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"></path></svg>
            </a>
            <a id="modalTpQasPreview" class="tp-origin-link-preview tp-origin-link-card tp-origin-link-card-qas" aria-label="Abrir QAS ${esc(qasGeneration.issue?.key || '')} en Jira" title="Abrir QAS ${esc(qasGeneration.issue?.key || '')} en Jira" href="${esc(safeExternalUrl(plan.sourceQasUrl))}" target="_blank" rel="noopener noreferrer" ${safeExternalUrl(plan.sourceQasUrl) ? '' : 'hidden'}>
              <span class="tp-origin-link-badge">QAS</span>
              <span class="tp-origin-link-key">${esc(qasGeneration.issue?.key || 'Abrir Jira')}</span>
              <svg class="tp-origin-link-external" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h4v4"></path><path d="M13 3 7 9"></path><path d="M12 9v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"></path></svg>
            </a>
            <button type="button" class="btn-sec tp-origin-link-edit-toggle" id="btnToggleOriginLinksEdit" onclick="window.toggleOriginLinksEditing()" aria-label="${tpState.originLinksEditing ? 'Cerrar edición de enlaces' : 'Editar enlaces de origen'}" title="${tpState.originLinksEditing ? 'Cerrar edición' : 'Editar enlaces'}" aria-pressed="${tpState.originLinksEditing}">
              <svg class="tp-origin-edit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${tpState.originLinksEditing ? 'hidden' : ''}><path d="m15 5 4 4"></path><path d="M4 20h4l11-11a2.1 2.1 0 0 0-4-4L4 16v4Z"></path></svg>
              <svg class="tp-origin-done-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${tpState.originLinksEditing ? '' : 'hidden'}><path d="m5 12 4 4L19 6"></path></svg>
            </button>
          </div>
          <div id="tpOriginLinkEditFields" class="tp-origin-link-edit-grid" ${tpState.originLinksEditing ? '' : 'hidden'}>
            <div>
              <label class="tp-field-label" for="modalTpPbiUrl">PBI de origen (Jira)</label>
              <input id="modalTpPbiUrl" type="url" class="tp-field-input" placeholder="https://jira.ejemplo.com/browse/PBI-123" value="${esc(plan.sourcePbiUrl)}" oninput="window.updateTestPlanSourceField('sourcePbiUrl', this.value)">
            </div>
            <div>
              <label class="tp-field-label" for="modalTpQasUrl">QAS de origen (Jira)</label>
              <input id="modalTpQasUrl" type="url" class="tp-field-input" placeholder="https://jira.ejemplo.com/browse/QAS-123" value="${esc(plan.sourceQasUrl)}" oninput="window.updateTestPlanSourceField('sourceQasUrl', this.value)">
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
            <div style="margin-top:4px; color:var(--muted); font-size:0.74rem;">PDF, Office, ODT, CSV, TXT o Markdown. Máximo 10 MB por archivo. Para regenerar, convierte DOC/XLS/PPT antiguos a su versión moderna o PDF.</div>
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
          <div id="tpRegenerationActions" style="display:${!sent && (hasRegenerationContext || plan.regenerationUndo) ? 'flex' : 'none'}; align-items:center; gap:8px; flex-wrap:wrap; margin-top:14px;">
            <button type="button" class="btn-save" id="btnRegenerateTpModal" style="display:${!sent && hasRegenerationContext ? 'inline-flex' : 'none'};" onclick="window.regenerateTestPlanFromContext()">
              Regenerar con Copilot
            </button>
            <button type="button" class="btn-sec" id="btnUndoTpRegeneration" style="display:${!sent && plan.regenerationUndo ? 'inline-flex' : 'none'};" onclick="window.undoTestPlanRegeneration()">
              Deshacer regeneración
            </button>
            <span style="color:var(--muted); font-size:0.76rem;">Copilot tendrá en cuenta el plan anterior y el texto de los adjuntos; los enlaces se pasan como referencias.</span>
            <span id="tpRegenerationStatus" role="status" aria-live="polite" style="color:var(--muted); font-size:0.76rem;"></span>
          </div>
          ${sent && hasRegenerationContext
            ? '<div style="margin-top:12px; color:var(--muted); font-size:0.76rem;">La regeneración con documentación nueva solo está disponible en Test Plans en borrador.</div>'
            : ''}
          </div>
        </details>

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
                  <span class="tp-active-tc-summary-hint" aria-hidden="true">
                    <span class="tp-step-chevron"></span>
                  </span>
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

    refreshTestPlanRegenerationControls();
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

  window.toggleOriginLinksEditing = function () {
    tpState.originLinksEditing = !tpState.originLinksEditing;
    const fields = document.getElementById('tpOriginLinkEditFields');
    if (fields) fields.hidden = !tpState.originLinksEditing;
    const button = document.getElementById('btnToggleOriginLinksEdit');
    if (button) {
      button.title = tpState.originLinksEditing ? 'Cerrar edición' : 'Editar enlaces';
      button.setAttribute('aria-label', tpState.originLinksEditing ? 'Cerrar edición de enlaces' : 'Editar enlaces de origen');
      button.setAttribute('aria-pressed', String(tpState.originLinksEditing));
      const editIcon = button.querySelector('.tp-origin-edit-icon');
      const doneIcon = button.querySelector('.tp-origin-done-icon');
      if (editIcon) editIcon.hidden = tpState.originLinksEditing;
      if (doneIcon) doneIcon.hidden = !tpState.originLinksEditing;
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
    refreshTestPlanRegenerationControls();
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

  window.regenerateTestPlanFromContext = async function () {
    const plan = tpState.editingPlan;
    if (!plan || tpState.regenerationBusy) return;
    if (isPlanSent(plan)) {
      notify('La regeneración solo está disponible para Test Plans en borrador.', 'info');
      return;
    }
    if (!hasTestPlanRegenerationContext(plan)) {
      notify('Añade un enlace o adjunto antes de regenerar el Test Plan.', 'info');
      return;
    }

    const titleInput = document.getElementById('modalTpTitleInput');
    const descriptionInput = document.getElementById('modalTpDescInput');
    if (titleInput) plan.testPlanTitle = titleInput.value;
    if (descriptionInput) plan.description = descriptionInput.value;

    tpState.regenerationBusy = true;
    const status = document.getElementById('tpRegenerationStatus');
    if (status) status.textContent = 'Preparando el contexto para Copilot...';
    refreshTestPlanRegenerationControls();

    try {
      const response = await fetch(`/api/test-plans/${encodeURIComponent(plan.id)}/regenerate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          currentContent: {
            testPlanTitle: plan.testPlanTitle,
            description: plan.description,
            testCases: plan.testCases
          },
          referenceLinks: plan.referenceLinks || [],
          sourcePbiUrl: plan.sourcePbiUrl || '',
          sourceQasUrl: plan.sourceQasUrl || '',
          jiraCreds: await resolveJiraCreds(true)
        })
      });

      const result = await readGenerationEventStream(response, progress => {
        const progressStatus = document.getElementById('tpRegenerationStatus');
        if (progressStatus) progressStatus.textContent = progress.message || 'Regenerando el Test Plan...';
      });
      tpState.editingPlan = result.plan;
      tpState.selectedTcIndex = 0;
      tpState.activeTcDetailsCollapsed = false;
      tpState.expandedModalTcSteps = (result.plan.testCases?.[0]?.steps || []).map((_, index) => index);
      renderTestPlanEditorModal();
      const completedStatus = document.getElementById('tpRegenerationStatus');
      if (completedStatus) completedStatus.textContent = 'Regeneración completada. Puedes deshacerla.';
      notify('Test Plan y Test Cases regenerados con Copilot.');
      try {
        await loadTestPlansDashboard();
      } catch (error) {
        console.error('[TP-HUB] No se pudo actualizar el dashboard después de regenerar:', error);
        notify('La regeneración se completó, pero no se pudo actualizar el dashboard.', 'error');
      }
    } catch (error) {
      const errorStatus = document.getElementById('tpRegenerationStatus');
      if (errorStatus) errorStatus.textContent = error.message;
      notify(error.message, 'error');
    } finally {
      tpState.regenerationBusy = false;
      refreshTestPlanRegenerationControls();
    }
  };

  window.undoTestPlanRegeneration = async function () {
    const plan = tpState.editingPlan;
    if (!plan || tpState.regenerationBusy || !plan.regenerationUndo) return;
    if (isPlanSent(plan)) {
      notify('Deshacer solo está disponible para Test Plans en borrador.', 'info');
      return;
    }

    tpState.regenerationBusy = true;
    const status = document.getElementById('tpRegenerationStatus');
    if (status) status.textContent = 'Restaurando el Test Plan anterior...';
    refreshTestPlanRegenerationControls();

    try {
      const response = await fetch(
        `/api/test-plans/${encodeURIComponent(plan.id)}/undo-regeneration`,
        { method: 'POST' }
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Error deshaciendo la regeneración.');

      tpState.editingPlan = result.plan;
      tpState.selectedTcIndex = 0;
      tpState.activeTcDetailsCollapsed = false;
      tpState.expandedModalTcSteps = (result.plan.testCases?.[0]?.steps || []).map((_, index) => index);
      renderTestPlanEditorModal();
      const completedStatus = document.getElementById('tpRegenerationStatus');
      if (completedStatus) completedStatus.textContent = 'Se restauraron el Test Plan y sus Test Cases anteriores.';
      notify('Se deshizo la regeneración del Test Plan.');
      try {
        await loadTestPlansDashboard();
      } catch (error) {
        console.error('[TP-HUB] No se pudo actualizar el dashboard después de deshacer:', error);
        notify('Se deshizo la regeneración, pero no se pudo actualizar el dashboard.', 'error');
      }
    } catch (error) {
      const errorStatus = document.getElementById('tpRegenerationStatus');
      if (errorStatus) errorStatus.textContent = error.message;
      notify(error.message, 'error');
    } finally {
      tpState.regenerationBusy = false;
      refreshTestPlanRegenerationControls();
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

  window.setOriginDetailsExpanded = function (isExpanded) {
    tpState.originDetailsCollapsed = !isExpanded;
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
    renumberModalTcSteps(tc.steps);
    tpState.expandedModalTcSteps = Array.from(new Set([
      ...(tpState.expandedModalTcSteps || []),
      tc.steps.length - 1
    ]));
    renderTestPlanEditorModal();
  };

  function renumberModalTcSteps(steps) {
    steps.forEach((step, index) => {
      step.stepNumber = index + 1;
    });
  }

  // Duplica un paso inmediatamente después del indicado.
  window.duplicateModalTcStep = function (stepIdx) {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc || !Array.isArray(tc.steps) || !Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= tc.steps.length) return;

    tc.steps.splice(stepIdx + 1, 0, { ...tc.steps[stepIdx] });
    renumberModalTcSteps(tc.steps);
    tpState.expandedModalTcSteps = Array.from(new Set([
      ...(tpState.expandedModalTcSteps || []).map(index => index > stepIdx ? index + 1 : index),
      stepIdx + 1
    ]));
    renderTestPlanEditorModal();
  };

  // Mueve un paso una posición arriba o abajo.
  window.moveModalTcStep = function (stepIdx, direction) {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc || !Array.isArray(tc.steps) || !Number.isInteger(stepIdx) || ![-1, 1].includes(direction)) return;

    const targetIdx = stepIdx + direction;
    if (stepIdx < 0 || stepIdx >= tc.steps.length || targetIdx < 0 || targetIdx >= tc.steps.length) return;

    [tc.steps[stepIdx], tc.steps[targetIdx]] = [tc.steps[targetIdx], tc.steps[stepIdx]];
    renumberModalTcSteps(tc.steps);
    tpState.expandedModalTcSteps = (tpState.expandedModalTcSteps || []).map((index) => {
      if (index === stepIdx) return targetIdx;
      if (stepIdx < targetIdx && index > stepIdx && index <= targetIdx) return index - 1;
      if (stepIdx > targetIdx && index >= targetIdx && index < stepIdx) return index + 1;
      return index;
    });
    renderTestPlanEditorModal();
  };

  // Inserta un paso vacío inmediatamente después del indicado.
  window.insertModalTcStepAfter = function (stepIdx) {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc || !Array.isArray(tc.steps) || !Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= tc.steps.length) return;

    const insertedIndex = stepIdx + 1;
    tc.steps.splice(insertedIndex, 0, {
      stepNumber: insertedIndex + 1,
      action: '',
      data: '-',
      expectedResult: ''
    });
    renumberModalTcSteps(tc.steps);
    tpState.expandedModalTcSteps = Array.from(new Set([
      ...(tpState.expandedModalTcSteps || []).map(index => index > stepIdx ? index + 1 : index),
      insertedIndex
    ]));
    renderTestPlanEditorModal();
  };

  // Elimina del caso activo el paso indicado.
  window.deleteModalTcStep = function (stepIdx) {
    const tc = tpState.editingPlan?.testCases?.[tpState.selectedTcIndex];
    if (!tc || !Array.isArray(tc.steps)) return;
    tc.steps.splice(stepIdx, 1);
    renumberModalTcSteps(tc.steps);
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
    installGenerationInteractionDiagnostics();

    // Si el usuario cierra la modal pulsando la "X" de index.html o fuera, quitamos la clase ancha
    const modalEl = document.getElementById('modal');
    if (modalEl && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => {
        if (modalEl.classList.contains('open')) return;

        const wasGenerationModal = modalEl.classList.contains('tp-generation-modal');
        const wasWideModal = modalEl.classList.contains('tp-modal-wide');
        if (!wasGenerationModal && !wasWideModal) return;

        if (wasGenerationModal) {
          generationLog('modal:closed-by-external-handler');
          setGenerationBodyScrollLock(false);
        }
        modalEl.classList.remove('tp-modal-wide', 'tp-generation-modal');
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