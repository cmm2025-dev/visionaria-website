import { readFileSync } from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { accesoEvidencias, requireEvidenciasTech } from '@/lib/evidenciasAuth';
import { emailInAllowlists } from '@/lib/session';
import { evidenciasBase, getProject, hasProjectRole, type Project } from '@/lib/projects';
import {
  evidenciasAlias, evidenciasLevantamientoQueue, evidenciasParteQueue, evidenciasPilotMode, evidenciasRoot, mintDropboxToken,
} from '@/lib/dropboxServer';
import { getPanelSnapshot } from '@/lib/panelStore';
import { guardarLatido, leerLatido } from '@/lib/latidos';

/**
 * The Evidencias app's server side, shared by every project. DPR's routes at /api/evidencias/* and each project's at
 * /api/evidencias/p/<slug>/* only say which project they serve; everything else is here.
 */

const ASSETS_DIR = path.join(process.cwd(), 'src', 'evidencias-assets');

const JS = 'application/javascript; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';

/** The app's code, the same for every project. Explicit list: a request never resolves a path on disk by itself. */
const CODIGO: Record<string, string> = {
  'app.mjs': JS,
  'core.mjs': JS,
  'media.mjs': JS,
  'levantamiento.mjs': JS,
  'storage.mjs': JS,
  'dropbox-client.mjs': JS,
  'fibra.mjs': JS,
  'fibra-reglas.mjs': JS,
  'styles.css': 'text/css; charset=utf-8',
  'icon.svg': 'image/svg+xml',
};

type ConEvidencias = Project & { evidencias: NonNullable<Project['evidencias']> };

/**
 * The project behind a request, or null when it does not exist, has no Evidencias app, or is asked for at an address
 * that is not its own (DPR only at /api/evidencias/*, the rest only at /api/evidencias/p/<slug>/*), so a project never
 * answers at two addresses with two sets of storage on the phone.
 */
function proyectoEvidencias(req: NextRequest, slug: string): ConEvidencias | null {
  const project = getProject(slug);
  if (!project?.evidencias) return null;
  const base = evidenciasBase(project);
  const enPropia = req.nextUrl.pathname.startsWith(`${base}/`) && (!project.evidencias.legado || !req.nextUrl.pathname.startsWith('/api/evidencias/p/'));
  return enPropia ? (project as ConEvidencias) : null;
}

/** Data files from the project's own folder: its catalogue, survey forms and fiber planillas. */
function archivosDatos(project: ConEvidencias): string[] {
  const e = project.evidencias;
  return ['catalogue.json', ...(e.levantamiento ? ['levantamiento.json'] : []), ...e.fibraComunas.map(c => `fibra_${c}.json`)];
}

/** Every file the service worker keeps for working without signal. */
function archivosApp(project: ConEvidencias): string[] {
  const base = evidenciasBase(project);
  const assets = [...Object.keys(CODIGO), 'proyecto.mjs', 'manifest.webmanifest', ...archivosDatos(project)];
  return [`${base}/app`, ...assets.map(f => `${base}/assets/${f}`)];
}

/** Text that goes into the HTML page. */
function html(texto: string): string {
  return texto.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const sufijo = (project: ConEvidencias) => (project.evidencias.legado ? '' : `-${project.slug}`);

/**
 * What the app needs to know about its project before the config arrives (also without signal): comunas, activities,
 * screens, and the suffix that keeps its storage on the phone apart from other projects'.
 */
function proyectoModulo(project: ConEvidencias): string {
  const e = project.evidencias;
  const datos = {
    slug: project.slug,
    nombre: project.name,
    sufijo: sufijo(project),
    comunas: project.comunas,
    actividades: e.actividades,
    ejecutores: e.ejecutores,
    levantamiento: e.levantamiento,
    fibraComunas: e.fibraComunas,
    raizPorDefecto: e.raizPorDefecto,
  };
  return `// Generado por el servidor desde src/lib/projects.ts.\nexport default ${JSON.stringify(datos)};\n`;
}

function serviceWorker(project: ConEvidencias): string {
  return readFileSync(path.join(ASSETS_DIR, 'sw.js'), 'utf8')
    .replace("/*SUFIJO*/''", JSON.stringify(sufijo(project)))
    .replace('/*ARCHIVOS*/[]', JSON.stringify(archivosApp(project)));
}

function manifest(project: ConEvidencias): string {
  const base = evidenciasBase(project);
  return JSON.stringify({
    name: `Visionaria · Evidencias · ${project.name}`,
    short_name: 'Evidencias',
    lang: 'es-CL',
    start_url: `${base}/app`,
    scope: `${base}/`,
    display: 'standalone',
    background_color: '#f4f5f0',
    theme_color: '#154d42',
    icons: [{ src: `${base}/assets/icon.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  });
}

function pagina(project: ConEvidencias): string {
  const valores: Record<string, string> = {
    PROYECTO_HREF: html(`/es/intranet/proyectos/${project.slug}`),
    PROYECTO_NOMBRE: html(project.name),
    PROYECTO_NOMBRE_MAYUS: html(project.name.toLocaleUpperCase('es-CL')),
    PROYECTO_RESUMEN: html(project.summary),
    RAIZ: html(project.evidencias.raizPorDefecto.replace(/^\//, '')),
    COMUNA_INICIAL: html(project.comunas[0] ?? ''),
    COMUNAS_OPCIONES: project.comunas.map(c => `<option>${html(c)}</option>`).join(''),
  };
  return readFileSync(path.join(ASSETS_DIR, 'index.html'), 'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (todo, k) => valores[k] ?? todo);
}

const sinAcceso = () => NextResponse.json({ error: 'unauthorized' }, { status: 401 });
const noExiste = () => NextResponse.json({ error: 'not_found' }, { status: 404 });

/**
 * Serves the Evidencias de Terreno tool as a standalone HTML page, outside the normal [locale]
 * layout -- it has its own full-viewport sidebar/topbar chrome, so doubling it with the site's
 * Navbar/Footer would break the layout. Gated the same way as its /assets/* dependencies.
 */
export async function paginaApp(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  const acceso = await accesoEvidencias(req, project);
  if (!acceso) return NextResponse.redirect(new URL(`/es/intranet/proyectos/${project.slug}`, req.nextUrl.origin));
  return new NextResponse(pagina(project), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-cache' } });
}

export async function archivoApp(req: NextRequest, slug: string, file: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  if (!(await accesoEvidencias(req, project))) return sinAcceso();

  let body: string | Buffer;
  let tipo: string;
  if (CODIGO[file]) {
    body = readFileSync(path.join(ASSETS_DIR, file));
    tipo = CODIGO[file];
  } else if (archivosDatos(project).includes(file)) {
    body = readFileSync(path.join(ASSETS_DIR, project.evidencias.datos, file));
    tipo = JSON_TYPE;
  } else if (file === 'proyecto.mjs') {
    body = proyectoModulo(project);
    tipo = JS;
  } else if (file === 'sw.js') {
    body = serviceWorker(project);
    tipo = JS;
  } else if (file === 'manifest.webmanifest') {
    body = manifest(project);
    tipo = 'application/manifest+json';
  } else {
    return noExiste();
  }
  const headers: Record<string, string> = { 'Content-Type': tipo, 'Cache-Control': 'private, no-cache' };
  // Lets the worker control the app page at <base>/app, above the folder it is served from.
  if (file === 'sw.js') headers['Service-Worker-Allowed'] = `${evidenciasBase(project)}/`;
  return new NextResponse(new Uint8Array(typeof body === 'string' ? Buffer.from(body) : body), { headers });
}

/**
 * Who sees everything in the app, «Por ubicar» points included: whoever assigns the survey (named in the project),
 * and management (directors, Gestión y control). The project's «ver todo» env var can add more people without a deploy.
 */
function verTodo(email: string, project: ConEvidencias): boolean {
  const e = project.evidencias;
  return e.verTodo.includes(email.trim().toLowerCase())
    || hasProjectRole(email, project.slug, 'gestion')
    || emailInAllowlists(email, [e.env.verTodo]);
}

export async function configApp(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  const acceso = await accesoEvidencias(req, project);
  if (!acceso) return sinAcceso();
  const { email, completo, persona } = acceso;
  const todo = verTodo(email, project);
  // Field staff and management get the whole app; a registry-only account gets «Calidad de fibra» and nothing else
  // (no queues, no Dropbox root).
  return NextResponse.json({
    email,
    proyecto: project.slug,
    completo,
    areas: completo ? ['captura', 'registros', ...(project.evidencias.levantamiento ? ['levantamiento'] : []), ...(persona || todo ? ['calidad'] : [])] : ['calidad'],
    persona: persona ? { nombre: persona.nombre, cargo: persona.cargo, empresa: persona.empresa, roles: persona.roles, comunas: persona.comunas } : null,
    root: completo ? evidenciasRoot(project) : null,
    pilot: evidenciasPilotMode(project),
    parteQueue: completo ? evidenciasParteQueue(project) : null,
    levantamientoQueue: completo ? evidenciasLevantamientoQueue(project) : null,
    verTodo: todo,
    alias: completo ? evidenciasAlias(project) : [],
    verPorUbicar: todo,
  });
}

/**
 * Mints a short-lived Dropbox access token for the browser to call Dropbox's upload API directly.
 * Uploads never pass through our own server -- Vercel's serverless functions cap request bodies
 * around 4.5MB, well under the 25MB per-photo limit this tool allows.
 */
export async function tokenDropbox(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  if (!requireEvidenciasTech(req, project)) return sinAcceso();
  try {
    const { token, expiresAt, pathRoot } = await mintDropboxToken(project);
    return NextResponse.json({ token, expiresAt, pathRoot });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'dropbox_not_configured' }, { status: 503 });
  }
}

/** A phone reports how many records it still holds; the email comes from the session, never from the phone. */
export async function latidoApp(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  const email = requireEvidenciasTech(req, project);
  if (!email) return sinAcceso();
  if (!project.panel) return NextResponse.json({ ok: true, guardado: false });
  const latido = leerLatido(email, await req.json().catch(() => null));
  if (!latido) return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  try {
    await guardarLatido(project, latido);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'unavailable' }, { status: 503 });
  }
}

/**
 * The levantamiento status of every point, from the summary the project's office service pushes for the panel, so the
 * app can show the team's progress per comuna. Only the status leaves the panel: no values, no photos.
 */
export async function estadoLevantamiento(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  const acceso = await accesoEvidencias(req, project);
  if (!acceso) return sinAcceso();
  const snapshot = project.panel ? await getPanelSnapshot(project).catch(() => null) : null;
  return NextResponse.json(
    // Someone with only a fiber-quality account (an outside contractor) does not see the survey of the rest of the project.
    acceso.completo ? { generado: snapshot?.generado ?? null, levantamientos: snapshot?.levantamientos ?? [], fibra: snapshot?.fibra ?? [] }
      : { generado: snapshot?.generado ?? null, levantamientos: [], fibra: [] },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}
