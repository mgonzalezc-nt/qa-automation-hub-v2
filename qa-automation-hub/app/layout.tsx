import type { Metadata } from 'next';
import { StagewiseDevToolbar } from './components/stagewise-dev-toolbar';
import './globals.css';

export const metadata: Metadata = {
  title: 'QA Forge',
  description: 'Panel de control y orquestación de automatizaciones QA',
  icons: { icon: '/qa-forge-icon.svg' }
};

// Define el documento HTML común, metadatos y herramientas de desarrollo.
export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" data-theme="light">
      <body>
        {children}
        <StagewiseDevToolbar />
      </body>
    </html>
  );
}
