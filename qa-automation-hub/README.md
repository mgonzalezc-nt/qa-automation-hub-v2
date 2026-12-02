# QA Forge

Panel de control local y orquestador para pruebas automatizadas (Playwright / Cucumber).

## ¿Dónde añado mis automatizaciones?
Cualquier proyecto o carpeta de automatización que tengas debe colocarse dentro de la carpeta **`automations/`**. 

Ejemplo:
```text
qa-forge/
└── automations/
    └── itp_ajd/          <-- ¡Aquí guardas tu carpeta de pruebas!
        ├── features/
        └── package.json
```
El sistema detectará automáticamente cada carpeta que añadas allí y la mostrará en el panel web.

## Crear automatizaciones desde Jira

En **Automatizaciones**, abre la creación desde Jira, busca un Test Case del
proyecto `QAL` (QA_Library) y selecciónalo para consultar sus pasos Xray.
Revisa y edita el Gherkin generado antes de aprobarlo. Solo al aprobar se
generan `features/signo.feature`, `features/signo_steps.js` y la configuración
del proyecto dentro de `automations/`. El proyecto queda registrado en el Hub
con un enlace al Test Case de origen. Se requieren las credenciales de Jira
configuradas en el entorno del servidor.

## Instrucciones de uso
1. Abre esta carpeta en **Visual Studio Code**.
2. Abre la terminal e instala las dependencias:
   ```bash
   npm install
   ```
3. Configura PostgreSQL local y `.env.local` siguiendo la sección
   **PostgreSQL local y cuentas de usuario**. En la primera instalación,
   ejecuta `npm run db:setup`.
4. Arranca el servidor:
   ```bash
   npm start
   ```
5. Abre tu navegador en **`http://localhost:3000`**.

## Desarrollo con Next.js App Router

La aplicación se ejecuta en Node.js mediante Next.js. Desde esta carpeta:

```bash
npm install
npm run dev
```

Para producción, ejecuta `npm run build` y después `npm start`.
El dashboard conserva sus flujos y sus scripts actuales, con una interfaz clara;
las rutas API existentes y `/evidences/...` se atienden mediante Route Handlers Node.js.
Ejecuta `npm test` para verificar las pruebas automatizadas del proyecto.

### Mapa de módulos

- `app/`: shell de Next.js, sesión de usuario y Route Handlers.
- `app/lib/legacy-adapter.ts`: puente temporal que mantiene los contratos HTTP
  existentes mientras las rutas se migran de forma incremental.
- `server.js`: operaciones de automatizaciones, archivos, evidencias y ejecución.
- `automationState.js`: recupera ejecuciones `RUNNING` con más de 6 horas como
  `FAILED`, conservando el historial y anotando el motivo.
- `jiraExplorerBackend.js` y `testPlanHubBackend.js`: integraciones Jira y flujo
  de Test Plans, respectivamente.
- `auth.js`, `database.js` y `appPaths.js`: autenticación, PostgreSQL y rutas
  comunes de `public/`, `automations/` y `data/`.
- `public/index.html` y `public/*.js`: dashboard legado; se mantienen separados
  para conservar su presentación y comportamiento durante la migración.

### Persistencia y configuración

`data/` y `automations/` deben permanecer en el filesystem persistente del host;
no se copian a `public/` ni se reemplazan por almacenamiento temporal. Por
defecto, las rutas se resuelven desde la carpeta desde la que se inicia Next.js.
Se puede definir `QA_HUB_ROOT` para indicar explícitamente esa raíz.

El formulario de generación permite incluir los enlaces del PBI y del QAS de
origen y añadir enlaces o documentos al Test Plan. En borradores, el editor
permite regenerar el plan y sus casos con Copilot usando el contenido anterior,
los adjuntos y las referencias; “Deshacer regeneración” restaura el contenido
anterior sin eliminar los nuevos documentos. Los planes ya enviados a Jira no
se pueden regenerar desde el editor. Las referencias se conservan en PostgreSQL
y, al sincronizar el plan, se añaden a la descripción de Jira. Los documentos
adjuntos se guardan en `data/test-plan-attachments/` y su metadata en el Test
Plan. Se admiten archivos PDF, Office, ODT, CSV, TXT y Markdown de hasta 10 MB
cada uno; el texto de los enlaces no se descarga. DOC, XLS y PPT antiguos deben
convertirse a DOCX, XLSX, PPTX o PDF para extraer su contenido. Los adjuntos se
descargan desde QA Forge y no se copian automáticamente a Jira.

### PostgreSQL local y cuentas de usuario

La aplicación requiere PostgreSQL local para iniciar sesión. Los planes,
automatizaciones y ejemplos de aprendizaje se guardan en PostgreSQL como JSONB.
La visibilidad y el orden de las tarjetas del dashboard también se guardan por
usuario en PostgreSQL y se sincronizan entre sesiones y dispositivos;
los proyectos, archivos generados y evidencias continúan en `automations/` y
`data/`. La preparación importa los JSON existentes sin sobrescribir documentos
que ya estén en la base.

1. Instala PostgreSQL y crea un usuario y una base desde `psql`:

   ```sql
   CREATE ROLE qa_forge LOGIN;
   \password qa_forge
   CREATE DATABASE qa_forge OWNER qa_forge;
   ```

2. Copia `.env.example` a `.env.local`. Configura `DATABASE_URL` con la
   contraseña local (codifica caracteres reservados en la URL) y define
   `INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD` y, opcionalmente,
   `INITIAL_ADMIN_NAME`. La contraseña inicial debe tener al menos 12 caracteres.
3. Desde la carpeta del proyecto, ejecuta:

   ```bash
   npm run db:setup
   npm run dev
   ```

   En producción, ejecuta `npm run db:setup` una vez antes de `npm run build`
   y `npm start`. Al terminar el bootstrap, elimina
   `INITIAL_ADMIN_PASSWORD` de `.env.local`; conserva `DATABASE_URL`.
   Si ya tenías una instalación y actualizas el esquema, vuelve a ejecutar
   `npm run db:setup` una vez para crear las nuevas tablas.
4. Inicia sesión en `http://localhost:3000`. Un administrador puede crear,
   desactivar y cambiar el rol de las cuentas desde el control de usuario.

Los roles disponibles son `admin` (gestiona cuentas), `operator` (usa y modifica
la aplicación) y `viewer` (solo lectura). Las rutas API y las evidencias
requieren sesión; las contraseñas se almacenan con scrypt y las sesiones usan
cookies `HttpOnly`. En el acceso se puede activar “Recordarme” para mantener la
sesión hasta 30 días; sin esa opción, vence a las 8 horas. QA Forge no almacena
contraseñas en el navegador; el autocompletado depende del gestor de contraseñas
del navegador.

Copia `.env.example` a `.env.local` y configura allí las credenciales de Jira y
el proxy corporativo si son necesarios. No guardes tokens en el código ni los
devuelvas al navegador. El binario `copilot` debe estar instalado, autenticado
y accesible en el `PATH` del proceso Node.js. `COPILOT_MODEL` permite elegir el
modelo (por defecto `auto`).

El formulario de generación de Test Plans carga desde Jira los componentes,
versiones, épicas e incidencias del proyecto `QAS`, además de los usuarios
asignables. La cuenta configurada debe poder consultar el proyecto y sus
incidencias; los usuarios se limitan a los asignables que Jira devuelve. Las
fuentes complementarias admiten URL o archivos adjuntos de hasta 10 MB.

Confluence aporta contexto de aplicación; la PBI de Jira sigue siendo siempre la
fuente de requisitos para generar el TP y los TC. Para cargar los proyectos hijos
de `Proyectos QAS` (página `86323996`), configura `CONFLUENCE_USER_EMAIL` y un
`CONFLUENCE_API_TOKEN` vigente en `.env.local`. El sitio predeterminado es
`https://ctnotariado.atlassian.net/wiki`; `CONFLUENCE_BASE_URL` y
`CONFLUENCE_PROJECTS_PARENT_PAGE_ID` permiten sobrescribir el sitio y la página.
La API usa por defecto el sitio Confluence directamente y autenticación Basic
(email + API token); `CONFLUENCE_API_BASE_URL` y `CONFLUENCE_AUTH_SCHEME`
permiten sobrescribir esos valores. La autenticación de Confluence es
independiente de `JIRA_BASE_URL` y `JIRA_AUTH_SCHEME`.
Se incluye el texto de la página del proyecto seleccionado y sus subpáginas en
el prompt. `CONFLUENCE_STRICT_TLS` puede sobrescribir la validación TLS; si no se
define, se hereda `JIRA_STRICT_TLS` (por defecto `true`). Desactivar TLS acepta
certificados no verificados; la opción segura para un proxy corporativo es
confiar en su certificado raíz mediante la configuración de CA de Node.js.
