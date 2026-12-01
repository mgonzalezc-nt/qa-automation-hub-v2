'use client';

import { FormEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

type UserRole = 'admin' | 'operator' | 'viewer';

type User = {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
};

const roleLabels: Record<UserRole, string> = {
  admin: 'Administrador',
  operator: 'Operador',
  viewer: 'Consulta'
};

// Presenta el formulario de acceso y envía las credenciales al endpoint de login.
export function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Valida las credenciales y redirige al dashboard cuando el acceso es correcto.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, rememberMe })
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'No se pudo iniciar sesión.');
      window.location.replace('/');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Error iniciando sesión.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="qa-auth-page">
      <section className="qa-auth-card" aria-labelledby="qaLoginTitle">
        <img src="/qa-forge-icon.svg" width="56" height="56" alt="" />
        <div>
          <p className="qa-auth-eyebrow">QA Forge</p>
          <h1 id="qaLoginTitle">Inicia sesión</h1>
          <p className="qa-auth-description">Accede al centro de control de automatizaciones y Test Plans.</p>
        </div>
        <form className="qa-auth-form" onSubmit={submit}>
          <label>
            Email
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={event => setEmail(event.target.value)}
            />
          </label>
          <label>
            Contraseña
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={event => setPassword(event.target.value)}
            />
          </label>
          <label className="qa-auth-remember">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={event => setRememberMe(event.target.checked)}
            />
            Recordarme en este dispositivo durante 30 días
          </label>
          <p className="qa-auth-remember-note">QA Forge no guarda tu contraseña; puedes usar el gestor de contraseñas del navegador.</p>
          {error && <p className="qa-auth-error" role="alert">{error}</p>}
          <button type="submit" disabled={submitting}>
            {submitting ? 'Validando…' : 'Entrar'}
          </button>
        </form>
        <p className="qa-auth-footnote">Si aún no hay usuarios, prepara la base local y crea el administrador inicial.</p>
      </section>
    </main>
  );
}

// Administra usuarios, roles, activación y contraseñas desde el panel de administración.
function UserManager({ currentUser, onClose }: { currentUser: User; onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('operator');
  const [saving, setSaving] = useState(false);

  // Consulta al servidor la lista actual de usuarios.
  async function requestUsers() {
    const response = await fetch('/api/users');
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'No se pudieron cargar los usuarios.');
    setUsers(result.users);
  }

  useEffect(() => {
    void requestUsers()
      .catch(reason => setError(reason instanceof Error ? reason.message : 'Error cargando usuarios.'))
      .finally(() => setLoading(false));
  }, []);

  // Crea una cuenta y refresca la lista si el servidor confirma la operación.
  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, displayName, password, role })
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'No se pudo crear el usuario.');
      setEmail('');
      setDisplayName('');
      setPassword('');
      await requestUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Error creando usuario.');
    } finally {
      setSaving(false);
    }
  }

  // Actualiza el usuario indicado y vuelve a cargar la lista.
  async function updateUser(user: User, patch: Partial<User> & { password?: string }) {
    setError('');
    try {
      const response = await fetch(`/api/users/${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'No se pudo actualizar el usuario.');
      await requestUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Error actualizando usuario.');
    }
  }

  return (
    <div className="qa-auth-overlay" role="presentation" onMouseDown={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="qa-user-manager" role="dialog" aria-modal="true" aria-labelledby="qaUsersTitle">
        <header className="qa-user-manager-header">
          <div>
            <p className="qa-auth-eyebrow">Administración</p>
            <h2 id="qaUsersTitle">Usuarios y permisos</h2>
          </div>
          <button type="button" className="qa-icon-button" onClick={onClose} aria-label="Cerrar">×</button>
        </header>
        <p className="qa-auth-description">Las cuentas pueden administrar, operar o consultar QA Forge.</p>
        {error && <p className="qa-auth-error" role="alert">{error}</p>}
        <div className="qa-user-list">
          {loading ? <p>Cargando usuarios…</p> : users.map(user => (
            <UserRow
              key={user.id}
              user={user}
              isCurrentUser={user.id === currentUser.id}
              onUpdate={patch => updateUser(user, patch)}
            />
          ))}
        </div>
        <form className="qa-user-create" onSubmit={createUser}>
          <h3>Añadir usuario</h3>
          <div className="qa-user-form-grid">
            <label>Nombre
              <input required maxLength={120} value={displayName} onChange={event => setDisplayName(event.target.value)} />
            </label>
            <label>Email
              <input required type="email" autoComplete="off" value={email} onChange={event => setEmail(event.target.value)} />
            </label>
            <label>Contraseña inicial
              <input required type="password" minLength={12} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} />
            </label>
            <label>Rol
              <select value={role} onChange={event => setRole(event.target.value as UserRole)}>
                {Object.entries(roleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          <button type="submit" disabled={saving}>{saving ? 'Guardando…' : 'Crear usuario'}</button>
        </form>
      </section>
    </div>
  );
}

// Renderiza una fila de usuario y permite modificar sus permisos y estado.
function UserRow({
  user,
  isCurrentUser,
  onUpdate
}: {
  user: User;
  isCurrentUser: boolean;
  onUpdate: (patch: Partial<User> & { password?: string }) => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  // Envía el cambio de esta fila y restablece el formulario de contraseña.
  async function save(patch: Partial<User> & { password?: string }) {
    setBusy(true);
    try {
      await onUpdate(patch);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className={`qa-user-row${user.isActive ? '' : ' is-disabled'}`}>
      <div className="qa-user-row-main">
        <strong>{user.displayName}</strong>
        <span>{user.email}{isCurrentUser ? ' · Tú' : ''}</span>
      </div>
      <div className="qa-user-row-actions">
        <select
          aria-label={`Rol de ${user.email}`}
          value={user.role}
          disabled={busy}
          onChange={event => void save({ role: event.target.value as UserRole })}
        >
          {Object.entries(roleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button type="button" disabled={busy || isCurrentUser} onClick={() => void save({ isActive: !user.isActive })}>
          {user.isActive ? 'Desactivar' : 'Activar'}
        </button>
        <input
          className="qa-user-password-reset"
          type="password"
          autoComplete="new-password"
          minLength={12}
          aria-label={`Nueva contraseña para ${user.email}`}
          placeholder="Nueva contraseña"
          value={password}
          onChange={event => setPassword(event.target.value)}
        />
        <button type="button" disabled={busy || password.length < 12} onClick={() => void save({ password })}>
          Restablecer
        </button>
      </div>
    </article>
  );
}

// Inserta los controles de cuenta, administración y cierre de sesión en el dashboard.
export function AccountControls({ user }: { user: User }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [managerOpen, setManagerOpen] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setSlot(document.getElementById('accountControlsSlot'));
  }, []);

  // Cierra la sesión en el servidor y vuelve a la pantalla de acceso.
  async function logout() {
    setError('');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error('No se pudo cerrar la sesión.');
      window.location.replace('/');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Error cerrando sesión.');
    }
  }

  if (!slot) return null;
  return createPortal(
    <>
      {user.role === 'admin' && (
        <button className="theme-toggle" type="button" onClick={() => setManagerOpen(true)}>Usuarios</button>
      )}
      <span className="qa-account-name" title={user.email}>{user.displayName}</span>
      <button className="theme-toggle" type="button" onClick={logout}>Salir</button>
      {error && <span className="qa-account-error" role="alert">{error}</span>}
      {managerOpen && user.role === 'admin' && (
        <UserManager currentUser={user} onClose={() => setManagerOpen(false)} />
      )}
    </>,
    slot
  );
}
