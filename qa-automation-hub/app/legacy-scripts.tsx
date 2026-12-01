'use client';

import { useEffect } from 'react';

declare global {
  interface Window {
    __qaLegacyScriptsLoaded?: boolean;
    __qaDashboardUserId?: string;
  }
}

// Carga un script externo y rechaza la promesa si el navegador no puede abrirlo.
function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
    document.body.appendChild(script);
  });
}

// Inyecta el script principal y carga una sola vez los módulos del dashboard.
export function LegacyScripts({ inlineScript, userId }: { inlineScript: string; userId: string }) {
  useEffect(() => {
    window.__qaDashboardUserId = userId;
    if (window.__qaLegacyScriptsLoaded) return;
    window.__qaLegacyScriptsLoaded = true;

    const script = document.createElement('script');
    script.textContent = inlineScript;
    document.body.appendChild(script);
    script.remove();

    void (async () => {
      try {
        await loadScript('/jira-explorer.js');
        await loadScript(`/test-plan-hub.js?v=${Date.now()}`);
      } catch (error) {
        window.__qaLegacyScriptsLoaded = false;
        console.error('Error inicializando el dashboard:', error);
      }
    })();
  }, [inlineScript, userId]);

  return null;
}
