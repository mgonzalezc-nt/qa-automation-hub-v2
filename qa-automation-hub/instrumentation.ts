// Carga el backend heredado al iniciar el servidor Node.js de Next.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./server.js');
  }
}
