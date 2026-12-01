const MAX_AUTOMATION_RUNTIME_MS = 6 * 60 * 60 * 1000;

// Marca como fallidas las ejecuciones RUNNING vencidas y registra su recuperación.
function recoverStaleAutomationRuns(state, now = Date.now()) {
  let recovered = false;

  Object.values(state).forEach(auto => {
    if (!auto || auto.status !== 'RUNNING') return;

    const lastRun = Date.parse(auto.lastRun);
    if (Number.isFinite(lastRun) && now - lastRun < MAX_AUTOMATION_RUNTIME_MS) return;

    const message = 'Ejecución interrumpida: el estado permaneció RUNNING más de 6 horas. Se marcó como FAILED al recuperar el estado.';
    auto.status = 'FAILED';
    auto.duration = 'Interrumpida';
    auto.logs = [auto.logs, message].filter(Boolean).join('\n');
    auto.history = Array.isArray(auto.history) ? auto.history : [];
    auto.history.unshift({
      date: new Date(now).toLocaleString(),
      status: 'FAILED',
      duration: 'Interrumpida'
    });
    if (auto.history.length > 10) auto.history.pop();
    delete auto.runId;
    recovered = true;
  });

  return recovered;
}

module.exports = { MAX_AUTOMATION_RUNTIME_MS, recoverStaleAutomationRuns };
