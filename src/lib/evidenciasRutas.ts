import { readFileSync } from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { accesoEvidencias, requireEvidenciasTech } from '@/lib/evidenciasAuth';
import { emailInAllowlists } from '@/lib/session';
import { evidenciasBase, getProject, hasProjectRole, senalizacionDe, type Project } from '@/lib/projects';
import {
  evidenciasAlias, evidenciasLevantamientoQueue, evidenciasParteQueue, evidenciasPilotMode, evidenciasRoot, mintDropboxToken,
  prepararSubida, raizSegura, rutaProhibida, subirArchivoNuevo, DropboxServerError,
} from '@/lib/dropboxServer';
import { constanciaFirmada } from '@/lib/libroSolicitudes';
import type { AccesoEvidencias } from '@/lib/evidenciasAuth';
import { getPanelSnapshot } from '@/lib/panelStore';
import { guardarLatido, leerLatido } from '@/lib/latidos';
import { estadoEvidencias } from '@/lib/estadoNucleo';
import { empresaCarpeta, listaHabilitados, listaPara } from '@/lib/personalHabilitado';
import { faenasPara, faenasPublicadas } from '@/lib/faenas';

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
  'hechos.mjs': JS,
  'personal.mjs': JS,
  'sso.mjs': JS,
  'senalizacion.mjs': JS,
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
/**
 * Catalogue, stages, activities and «Ejecutó» list: what the office service publishes for a project with
 * `estadoNucleo` (Costa Arauco), otherwise what src/lib/projects.ts and the data folder say.
 */
async function datosCaptura(project: ConEvidencias) {
  const e = project.evidencias;
  if (!e.estadoNucleo) {
    return {
      // Only capture by stages checks upload paths against the catalogue.
      catalogo: e.capturaPorEtapas ? JSON.parse(readFileSync(path.join(ASSETS_DIR, e.datos, 'catalogue.json'), 'utf8')) as { code: string; commune: string; grupo?: string }[] : null,
      actividades: e.actividades, ejecutores: e.ejecutores, ejecutoresConNombre: e.ejecutoresConNombre ?? [],
      capturaPorEtapas: e.capturaPorEtapas ?? null, origen: null, leido: null,
    };
  }
  const estado = await estadoEvidencias(project);
  return {
    catalogo: estado.catalogo, actividades: estado.actividades, ejecutores: estado.ejecutores, ejecutoresConNombre: estado.ejecutoresConNombre,
    capturaPorEtapas: e.capturaPorEtapas ? { ...e.capturaPorEtapas, etapas: estado.etapas } : null, origen: estado.origen, leido: estado.leido,
  };
}

async function proyectoModulo(project: ConEvidencias): Promise<string> {
  const e = project.evidencias;
  const c = await datosCaptura(project);
  const datos = {
    slug: project.slug,
    nombre: project.name,
    sufijo: sufijo(project),
    comunas: project.comunas,
    actividades: c.actividades,
    ejecutores: c.ejecutores,
    ejecutoresConNombre: c.ejecutoresConNombre,
    levantamiento: e.levantamiento,
    fibraComunas: e.fibraComunas,
    raizPorDefecto: e.raizPorDefecto,
    etiquetaZona: e.etiquetaZona,
    hechos: e.hechos ? { tipos: e.hechos.tipos } : null,
    personal: !!e.personal,
    sso: e.sso ? { tipos: e.sso.tipos, verificaciones: e.sso.verificaciones } : null,
    senalizacion: senalizacionDe(project) ? { zonas: e.senalizacion!.zonas, tipologias: e.senalizacion!.tipologias, listas: e.senalizacion!.listas, fotosMin: e.senalizacion!.fotosMin } : null,
    capturaPorEtapas: c.capturaPorEtapas,
    // Paths are stored relative to the root's label, never as Dropbox names them (see EvidenciasConfig.env.raizId).
    raizPorId: !!e.env.raizId,
  };
  return `// Generado por el servidor desde src/lib/projects.ts${c.origen ? ` y el estado del Núcleo (${c.origen})` : ''}.\nexport default ${JSON.stringify(datos)};\n`;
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
    ETIQUETA_ZONA: html(project.evidencias.etiquetaZona),
    EJEMPLO_PUNTO: html(project.evidencias.ejemploPunto),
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
  if (Object.hasOwn(CODIGO, file)) {
    body = readFileSync(path.join(ASSETS_DIR, file));
    tipo = CODIGO[file];
  } else if (file === 'catalogue.json' && project.evidencias.estadoNucleo) {
    body = JSON.stringify((await datosCaptura(project)).catalogo);
    tipo = JSON_TYPE;
  } else if (archivosDatos(project).includes(file)) {
    body = readFileSync(path.join(ASSETS_DIR, project.evidencias.datos, file));
    tipo = JSON_TYPE;
  } else if (file === 'proyecto.mjs') {
    body = await proyectoModulo(project);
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
  const { email, completo, externo, persona } = acceso;
  const todo = !externo && verTodo(email, project);
  const calidad = !!persona && !externo;
  // Field staff and management get the whole app. An external field supervisor gets the parte diario of its zones and
  // uploads by one-file links (no Dropbox token, no aliases, no survey). A fiber-quality account gets «Calidad de
  // fibra» and nothing else (no queues, no Dropbox root).
  const zonas = externo ? project.comunas.filter(z => persona!.comunas.includes(z)) : completo ? project.comunas : [];
  // A root by id that turns out to be inside a forbidden folder: no root, so the app sends nothing.
  const raiz = (completo || externo) && (await raizSegura(project)) ? evidenciasRoot(project) : null;
  // The «Incidente» button also reaches a fiber-quality account, which gets no other folder.
  const raizSso = raiz ?? (project.evidencias.sso && (await raizSegura(project)) ? evidenciasRoot(project) : null);
  return NextResponse.json({
    email,
    proyecto: project.slug,
    completo,
    externo,
    subida: externo || (completo && project.evidencias.soloEnlaces) ? 'enlace' : completo ? 'token' : null,
    zonas,
    areas: completo ? ['captura', 'registros', ...(project.evidencias.levantamiento ? ['levantamiento'] : []), ...(calidad || todo ? ['calidad'] : [])]
      : externo ? ['captura', 'registros'] : ['calidad'],
    persona: persona ? { nombre: persona.nombre, cargo: persona.cargo, empresa: persona.empresa, roles: persona.roles, comunas: persona.comunas } : null,
    root: raiz,
    pilot: evidenciasPilotMode(project),
    parteQueue: raiz ? evidenciasParteQueue(project) : null,
    levantamientoQueue: completo && raiz ? evidenciasLevantamientoQueue(project) : null,
    verTodo: todo,
    // Aliases only matter to a phone that calls Dropbox itself (with a token); with links the server applies them.
    alias: completo && !project.evidencias.soloEnlaces ? evidenciasAlias(project) : [],
    verPorUbicar: todo,
    // Hechos e instrucciones: field staff and management of the project, never an external account (ES-003 §4).
    // The «Incidente» button and the daily talk: every account of the app (ES-003 §4).
    ...(raizSso && project.evidencias.sso ? {
      ssoQueue: `${raizSso}/${project.evidencias.sso.cola.replace(/^\/+|\/+$/g, '')}`,
      ssoFolder: `${raizSso}/${project.evidencias.sso.carpeta.replace(/^\/+|\/+$/g, '')}`,
    } : {}),
    // Attendance in the field: field staff, management and external supervisors (only their company and zones).
    ...(raiz && project.evidencias.personal && (completo || externo) ? {
      asistenciaQueue: `${raiz}/${project.evidencias.personal.colaAsistencia.replace(/^\/+|\/+$/g, '')}`,
      empresa: externo ? persona?.empresa ?? null : null,
    } : {}),
    // «Faena del día»: field staff, management and external supervisors (only their company's worksites).
    ...(raiz && senalizacionDe(project) && (completo || externo) ? {
      senalizacionQueue: `${raiz}/${project.evidencias.senalizacion!.cola.replace(/^\/+|\/+$/g, '')}`,
      senalizacionFolder: `${raiz}/${project.evidencias.senalizacion!.carpeta.replace(/^\/+|\/+$/g, '')}`,
    } : {}),
    ...(raiz && puedeHechos(project, acceso) ? {
      hechosQueue: `${raiz}/${project.evidencias.hechos!.cola.replace(/^\/+|\/+$/g, '')}`,
      hechosFolder: `${raiz}/${project.evidencias.hechos!.carpeta.replace(/^\/+|\/+$/g, '')}`,
    } : {}),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

/** Who registers hechos e instrucciones: the project's field staff and management, never an external account. */
function puedeHechos(project: ConEvidencias, acceso: AccesoEvidencias): boolean {
  return !!project.evidencias.hechos && acceso.completo && !acceso.externo
    && (hasProjectRole(acceso.email, project.slug, 'tecnico') || hasProjectRole(acceso.email, project.slug, 'gestion'));
}

/**
 * Mints a short-lived Dropbox access token for the browser to call Dropbox's upload API directly.
 * Uploads never pass through our own server -- Vercel's serverless functions cap request bodies
 * around 4.5MB, well under the 25MB per-photo limit this tool allows.
 */
export async function tokenDropbox(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  // Only staff: an external account never gets a token (it reaches the whole Dropbox app), it uploads by links. In a
  // project where no phone holds a credential (Costa Arauco), nobody gets one.
  if (project.evidencias.soloEnlaces) return NextResponse.json({ error: 'Este proyecto envía con enlaces por archivo.' }, { status: 403 });
  if (!(await requireEvidenciasTech(req, project))) return sinAcceso();
  try {
    const { token, expiresAt, pathRoot } = await mintDropboxToken(project);
    return NextResponse.json({ token, expiresAt, pathRoot }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'dropbox_not_configured' }, { status: 503 });
  }
}

/** A phone reports how many records it still holds; the email comes from the session, never from the phone. */
export async function latidoApp(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  // Staff and external field supervisors: the office wants to see every phone that keeps records unsent.
  const acceso = await accesoEvidencias(req, project);
  if (!acceso || !(acceso.completo || acceso.externo)) return sinAcceso();
  if (!project.panel) return NextResponse.json({ ok: true, guardado: false });
  const latido = leerLatido(acceso.email, await req.json().catch(() => null));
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


const ARCHIVO_FOTO = /^[A-Za-z0-9._-]{1,120}\.(jpe?g|png|webp|heic|heif)$/i;
const ARCHIVO_REGISTRO = /^[A-Za-z0-9._-]{1,150}\.json$/i;
const PILOTO_FOTOS = '_PILOTO_CAPTURA';
const ID_HECHO = /^[A-Za-z0-9-]{8,64}$/;
const ARCHIVO_HECHO = /^[A-Za-z0-9._-]{1,120}\.(jpe?g|png|webp|heic|heif|pdf)$/i;
const PILOTO_COLA = '_PILOTO';
const PLAN_PSS = /^PSS-[A-Za-z0-9-]{2,20}-\d{1,3}$/;

/** The zones a person may send to: an external supervisor its own; staff, every zone of the project. */
function zonasDeSubida(project: ConEvidencias, acceso: AccesoEvidencias): string[] {
  return acceso.externo ? project.comunas.filter(z => acceso.persona?.comunas.includes(z)) : acceso.completo ? project.comunas : [];
}

/**
 * Where a person may write through an upload link, or why not. Only:
 *  - photos, with capture by stages: <raíz>/<carpetaFotos>/[_PILOTO_CAPTURA/]<una de sus zonas>/<ubicación de esa zona>/
 *    <etapa de esa ubicación>/<foto>; without it: <raíz>/<zona>/Fotos/[_PILOTO_CAPTURA/]<foto>;
 *  - records: <cola del parte diario>/[_PILOTO/]<una de sus zonas>/<registro>.json.
 * Nothing else: never the folders the team publishes (Entrada) nor anything outside the root. The pilot folders are
 * required in pilot mode and refused outside it. 200 characters at most (rule 21 of the Sala).
 */
async function motivoRutaSubida(project: ConEvidencias, acceso: AccesoEvidencias, ruta: string): Promise<string | null> {
  if (ruta.length > 200) return 'La ruta supera los 200 caracteres.';
  if (!ruta.startsWith('/') || ruta.includes('..') || ruta.includes('//') || /[\\\u0000-\u001f]/.test(ruta)) return 'La ruta no es válida.';
  if (rutaProhibida(project, ruta)) return 'La ruta está en una carpeta prohibida.';
  const raiz = evidenciasRoot(project)?.replace(/\/+$/, '');
  const cola = evidenciasParteQueue(project);
  const piloto = evidenciasPilotMode(project);
  const zonas = zonasDeSubida(project, acceso);
  // The same catalogue and stages the app is offered (published in the Núcleo, or the bundled copy).
  const { catalogo, capturaPorEtapas: etapas } = await datosCaptura(project);
  const minus = ruta.toLowerCase();
  const sso = project.evidencias.sso;
  if (raiz && sso) {
    // Prevention: <carpeta>/[_PILOTO/]<AAAA-MM>/<id>/<archivo> and <cola>/[_PILOTO/]<id>.json, for every account of the app.
    for (const [base, archivo] of [[sso.carpeta, true], [sso.cola, false]] as const) {
      const prefijo = `${raiz}/${base.replace(/^\/+|\/+$/g, '')}/`;
      if (!minus.startsWith(prefijo.toLowerCase())) continue;
      const partes = ruta.slice(prefijo.length).split('/');
      if ((partes[0] === PILOTO_COLA) !== piloto) return piloto ? 'En modo piloto, prevención va a _PILOTO.' : 'La carpeta piloto no está activa.';
      if (piloto) partes.shift();
      if (archivo) {
        return partes.length === 3 && /^\d{4}-\d{2}$/.test(partes[0]) && ID_HECHO.test(partes[1]) && ARCHIVO_HECHO.test(partes[2])
          ? null : 'La ruta del archivo de prevención no es válida.';
      }
      return partes.length === 1 && ARCHIVO_REGISTRO.test(partes[0]) ? null : 'El nombre del registro no es válido.';
    }
  }
  const senal = senalizacionDe(project);
  if (raiz && senal) {
    // Signage: <carpeta>/[_PILOTO/]<AAAA-MM>/<plan>/<foto> and <cola>/[_PILOTO/]<plan>/<registro>.json, for an open plan in
    // the person's zones; an external account only for its company's plans.
    for (const [base, archivo] of [[senal.carpeta, true], [senal.cola, false]] as const) {
      const prefijo = `${raiz}/${base.replace(/^\/+|\/+$/g, '')}/`;
      if (!minus.startsWith(prefijo.toLowerCase())) continue;
      if (!(acceso.completo || acceso.externo)) return 'Solo el personal de terreno registra la señalización.';
      const partes = ruta.slice(prefijo.length).split('/');
      if ((partes[0] === PILOTO_COLA) !== piloto) return piloto ? 'En modo piloto, la señalización va a _PILOTO.' : 'La carpeta piloto no está activa.';
      if (piloto) partes.shift();
      const forma = archivo
        ? partes.length === 3 && /^\d{4}-\d{2}$/.test(partes[0]) && PLAN_PSS.test(partes[1]) && ARCHIVO_FOTO.test(partes[2])
        : partes.length === 2 && PLAN_PSS.test(partes[0]) && ARCHIVO_REGISTRO.test(partes[1]);
      if (!forma) return 'La ruta de la señalización no es válida.';
      const publicadas = await faenasPublicadas(project);
      const faena = publicadas ? faenasPara(publicadas, acceso, zonas).faenas.find(f => f.plan === partes[archivo ? 1 : 0]) : undefined;
      if (!faena) return acceso.externo ? 'Ese plan no es de tu empresa o no está abierto.' : 'Ese plan no está abierto.';
      return null;
    }
  }
  const personal = project.evidencias.personal;
  if (raiz && personal) {
    // Attendance: <cola>/[_PILOTO/]<zona>/<empresa>/<registro>.json; an external account only for its own company.
    const prefijo = `${raiz}/${personal.colaAsistencia.replace(/^\/+|\/+$/g, '')}/`;
    if (minus.startsWith(prefijo.toLowerCase())) {
      const partes = ruta.slice(prefijo.length).split('/');
      if ((partes[0] === PILOTO_COLA) !== piloto) return piloto ? 'En modo piloto, la asistencia va a _PILOTO.' : 'La carpeta piloto no está activa.';
      if (piloto) partes.shift();
      if (partes.length !== 3 || !ARCHIVO_REGISTRO.test(partes[2])) return 'La ruta de la asistencia no es válida.';
      if (!zonas.includes(partes[0])) return 'Solo puedes registrar asistencia en tus zonas.';
      if (acceso.externo && partes[1] !== empresaCarpeta(acceso.persona?.empresa ?? '')) return 'Solo puedes registrar la asistencia de tu empresa.';
      if (!/^[A-Za-z0-9-]{1,60}$/.test(partes[1])) return 'La empresa no es válida.';
      return null;
    }
  }
  const hechos = project.evidencias.hechos;
  if (raiz && hechos) {
    // Hechos e instrucciones: <carpeta>/[_PILOTO/]<AAAA-MM>/<id>/<archivo> and <cola>/[_PILOTO/]<id>.json.
    for (const [base, archivo] of [[hechos.carpeta, true], [hechos.cola, false]] as const) {
      const prefijo = `${raiz}/${base.replace(/^\/+|\/+$/g, '')}/`;
      if (!minus.startsWith(prefijo.toLowerCase())) continue;
      if (!puedeHechos(project, acceso)) return 'Solo el personal del proyecto registra hechos e instrucciones.';
      const partes = ruta.slice(prefijo.length).split('/');
      if ((partes[0] === PILOTO_COLA) !== piloto) return piloto ? 'En modo piloto, los hechos van a _PILOTO.' : 'La carpeta piloto no está activa.';
      if (piloto) partes.shift();
      if (archivo) {
        return partes.length === 3 && /^\d{4}-\d{2}$/.test(partes[0]) && ID_HECHO.test(partes[1]) && ARCHIVO_HECHO.test(partes[2])
          ? null : 'La ruta del archivo del hecho no es válida.';
      }
      return partes.length === 1 && ARCHIVO_REGISTRO.test(partes[0]) ? null : 'El nombre del registro no es válido.';
    }
  }
  if (raiz && etapas) {
    // Capture by stages: <carpetaFotos>/[_PILOTO_CAPTURA/]<zona>/<ubicación>/<etapa>/<foto>.
    const fotos = `${raiz}/${etapas.carpetaFotos.replace(/^\/+|\/+$/g, '')}/`;
    if (minus.startsWith(fotos.toLowerCase())) {
      const partes = ruta.slice(fotos.length).split('/');
      if ((partes[0] === PILOTO_FOTOS) !== piloto) return piloto ? 'En modo piloto, las fotos van a _PILOTO_CAPTURA.' : 'La carpeta piloto no está activa.';
      if (piloto) partes.shift();
      if (partes.length !== 4 || !ARCHIVO_FOTO.test(partes[3])) return 'La ruta de la foto no es válida.';
      if (!zonas.includes(partes[0])) return 'Solo puedes enviar a las carpetas de tus zonas.';
      const ubicacion = (catalogo ?? []).find(u => u.code === partes[1] && u.commune === partes[0]);
      if (!ubicacion) return 'La ubicación no es de esa zona.';
      if (!(etapas.etapas[ubicacion.grupo ?? ''] ?? []).some(e => e.codigo === partes[2])) return 'La etapa no corresponde a la ubicación.';
      return null;
    }
  }
  for (const zona of zonas) {
    const fotos = raiz && !etapas ? `${raiz}/${zona}/Fotos/` : null;
    if (fotos && minus.startsWith(fotos.toLowerCase())) {
      const partes = ruta.slice(fotos.length).split('/');
      if ((partes[0] === PILOTO_FOTOS) !== piloto) return piloto ? 'En modo piloto, las fotos van a _PILOTO_CAPTURA.' : 'La carpeta piloto no está activa.';
      if (piloto) partes.shift();
      return partes.length === 1 && ARCHIVO_FOTO.test(partes[0]) ? null : 'La ruta de la foto no es válida.';
    }
    for (const base of cola ? [`${cola}/${zona}/`, `${cola}/${PILOTO_COLA}/${zona}/`] : []) {
      if (!minus.startsWith(base.toLowerCase())) continue;
      if (base.includes(`/${PILOTO_COLA}/`) !== piloto) return piloto ? 'En modo piloto, los registros van a la cola _PILOTO.' : 'La cola piloto no está activa.';
      return ARCHIVO_REGISTRO.test(ruta.slice(base.length)) ? null : 'El nombre del registro no es válido.';
    }
  }
  return 'Solo puedes enviar a las carpetas de tus zonas.';
}

/**
 * An external field supervisor asks to upload one file at one exact path. The server checks the path against its
 * company's zones and the project, and answers with a Dropbox link for that file only (or says it is already there).
 */
export async function subidaApp(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  const acceso = await accesoEvidencias(req, project);
  if (!acceso) return sinAcceso();
  // Links are for external accounts and, in a project where no phone holds a credential, for staff too.
  const body = (await req.json().catch(() => null)) as { ruta?: unknown; hash?: unknown } | null;
  const ruta = typeof body?.ruta === 'string' ? body.ruta : '';
  const hash = typeof body?.hash === 'string' ? body.hash : '';
  // The «Incidente» button is for every account of the app (a fiber-quality account included): prevention paths only.
  const raizSso = evidenciasRoot(project), sso = project.evidencias.sso;
  const rutaSso = !!(raizSso && sso) && [sso!.cola, sso!.carpeta].some(b => ruta.toLowerCase().startsWith(`${raizSso}/${b.replace(/^\/+|\/+$/g, '')}/`.toLowerCase()));
  if (!acceso.externo && !(acceso.completo && project.evidencias.soloEnlaces) && !rutaSso) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (req.headers.get('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  if (!/^[0-9a-f]{64}$/.test(hash)) return NextResponse.json({ error: 'Falta la huella del archivo.' }, { status: 400 });
  const motivo = (await raizSegura(project)) ? await motivoRutaSubida(project, acceso, ruta) : 'La raíz del proyecto está en una carpeta prohibida.';
  if (motivo) {
    console.warn(`${project.slug}: subida rechazada a ${acceso.email}: ${motivo} (${ruta.slice(0, 200).replace(/[\u0000-\u001f\u007f]/g, '?')})`);
    return NextResponse.json({ error: motivo }, { status: 403 });
  }
  try {
    const estado = await prepararSubida(project, ruta, hash);
    if (estado.estado === 'enlace' && project.evidencias.constancias && ruta.toLowerCase().endsWith('.json')) await dejarConstancia(project, acceso, ruta, hash);
    return NextResponse.json(estado, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'dropbox_unavailable' }, { status: 503 });
  }
}

/**
 * Before the link of a queue record is handed out, the server leaves in Dropbox who asked for it (signed with the
 * project's panel token, which no phone has). Named by the record's content hash: the same record asked twice is the
 * same file. Without it the link is not issued.
 */
async function dejarConstancia(project: ConEvidencias, acceso: AccesoEvidencias, ruta: string, hash: string): Promise<void> {
  const clave = project.panel ? process.env[project.panel.tokenEnv] ?? '' : '';
  if (clave.length < 32) throw new Error('El proyecto no tiene su token del panel: no se puede dejar constancia de la subida.');
  const raiz = evidenciasRoot(project);
  const destino = `${raiz}/${project.evidencias.constancias!.replace(/^\/+|\/+$/g, '')}/${hash}.json`;
  const c = constanciaFirmada({ ruta, hash, por: acceso.email, empresa: acceso.externo ? acceso.persona?.empresa ?? null : null, externo: acceso.externo }, clave);
  try {
    await subirArchivoNuevo(project, destino, JSON.stringify(c, null, 1));
  } catch (error) {
    // Already there: an earlier request for the same content. The first one stands.
    if (!(error instanceof DropboxServerError && error.status === 409)) throw error;
  }
}

/**
 * The list of enabled personnel and vehicles (Costa Arauco, ES-002 §4), as the office service publishes it: staff see
 * everything with the generic reason; an external supervisor only its company and zones, without the reason.
 */
export async function personalApp(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  if (!project.evidencias.personal) return noExiste();
  const acceso = await accesoEvidencias(req, project);
  if (!acceso || !(acceso.completo || acceso.externo)) return sinAcceso();
  const lista = await listaHabilitados(project);
  if (!lista) return NextResponse.json({ lista: null }, { headers: { 'Cache-Control': 'private, no-store' } });
  return NextResponse.json({ lista: listaPara(lista, acceso, zonasDeSubida(project, acceso)) }, { headers: { 'Cache-Control': 'private, no-store' } });
}

/**
 * The worksites with a signage plan (Costa Arauco, ES-002 §6), as the office service publishes them: staff see every
 * one; an external supervisor only its company's in its zones.
 */
export async function faenasApp(req: NextRequest, slug: string) {
  const project = proyectoEvidencias(req, slug);
  if (!project) return noExiste();
  if (!senalizacionDe(project)) return noExiste();
  const acceso = await accesoEvidencias(req, project);
  if (!acceso || !(acceso.completo || acceso.externo)) return sinAcceso();
  const datos = await faenasPublicadas(project);
  return NextResponse.json({ faenas: datos ? faenasPara(datos, acceso, zonasDeSubida(project, acceso)) : null }, { headers: { 'Cache-Control': 'private, no-store' } });
}

/** A location of the project's catalogue (the one the app is offered) and its zone, or null. For the Intranet. */
export async function ubicacionDelCatalogo(project: Project, codigo: string): Promise<{ codigo: string; zona: string } | null> {
  if (!project.evidencias) return null;
  const { catalogo } = await datosCaptura(project as ConEvidencias);
  const u = (catalogo ?? []).find(x => x.code === codigo);
  return u ? { codigo: u.code, zona: u.commune } : null;
}

/** The catalogue's locations in the given zones, for the Intranet's forms. */
export async function ubicacionesDelCatalogo(project: Project, zonas: string[]): Promise<{ codigo: string; zona: string; nombre: string }[]> {
  if (!project.evidencias) return [];
  const { catalogo } = await datosCaptura(project as ConEvidencias);
  return (catalogo ?? []).filter(u => zonas.includes(u.commune)).map(u => ({ codigo: u.code, zona: u.commune, nombre: (u as { address?: string }).address || (u as { type?: string }).type || '' }));
}
