import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cookies } from 'next/headers';
import { PUBLIC_DIR } from '../appPaths';
import { AccountControls, LoginScreen } from './components/auth-ui';
import { LegacyScripts } from './legacy-scripts';

const auth = require('./lib/auth.js') as {
  SESSION_COOKIE: string;
  getUserForSessionToken: (token: string) => Promise<{
    id: string;
    email: string;
    displayName: string;
    role: 'admin' | 'operator' | 'viewer';
    isActive: boolean;
  } | null>;
};

export const dynamic = 'force-dynamic';

// Extrae una sección del HTML y falla con un mensaje claro si no existe.
function matchOrThrow(source: string, expression: RegExp, label: string) {
  const match = source.match(expression);
  if (!match) throw new Error(`No se encontró ${label} en public/index.html`);
  return match[1];
}

// Renderiza el dashboard heredado para usuarios autenticados o la pantalla de login.
export default async function HomePage() {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(auth.SESSION_COOKIE)?.value || '';
  const user = sessionToken ? await auth.getUserForSessionToken(sessionToken) : null;
  if (!user) return <LoginScreen />;

  const html = readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const styles = matchOrThrow(html, /<style[^>]*>([\s\S]*?)<\/style>/i, 'la hoja de estilos');
  const body = matchOrThrow(html, /<body[^>]*>([\s\S]*?)<\/body>/i, 'el contenido del dashboard');
  const inlineScript = matchOrThrow(body, /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/i, 'el script principal');
  const markup = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: styles }} />
      <main id="legacy-dashboard" dangerouslySetInnerHTML={{ __html: markup }} />
      <AccountControls user={user} />
      <LegacyScripts inlineScript={inlineScript} userId={user.id} />
    </>
  );
}
