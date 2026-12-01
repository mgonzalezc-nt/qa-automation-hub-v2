'use client';

import { StagewiseToolbar } from '@stagewise/toolbar-react';

// Muestra la barra de herramientas Stagewise solo durante el desarrollo.
export function StagewiseDevToolbar() {
  if (process.env.NODE_ENV !== 'development') {
    return null;
  }

  return <StagewiseToolbar config={{ plugins: [] }} />;
}
