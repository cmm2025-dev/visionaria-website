import type { Project } from '@/lib/projects';

/**
 * Server-side Dropbox connection for the Evidencias de Terreno tool. One central, company-owned
 * Dropbox app (refresh token never expires unless revoked) replaces the old per-technician OAuth
 * flow -- technicians never see the app secret or refresh token, only a short-lived access token
 * minted on demand for an authenticated, allowlisted session. The actual photo upload still goes
 * directly from the browser to Dropbox (not through our server) so it is never bound by Vercel's
 * serverless request-body size limit.
 *
 * Everything here is per project: each one names, in src/lib/projects.ts, the env vars that hold its Dropbox root,
 * queues, pilot mode and folder aliases, and may name its own Dropbox app.
 */

function env(project: Project, key: keyof Omit<NonNullable<Project['evidencias']>['env'], 'dropbox'>): string | undefined {
  const name = project.evidencias?.env[key];
  return name ? process.env[name] : undefined;
}

/**
 * Folder aliases («/Proyectos/2026-DPR-ANF_OPERACIONES=id:Wx3r…», several separated by «;»).
 * The app sends any path under the left folder relative to that folder's fixed Dropbox id, so renaming the folder in
 * Dropbox needs no change to the other variables (the root, the queues) and pending records still land.
 */
export function evidenciasAlias(project: Project): { desde: string; hacia: string }[] {
  const alias = (env(project, 'alias') ?? '')
    .split(';')
    .map(par => {
      const [desde, hacia] = par.split('=').map(x => x?.trim() ?? '');
      return { desde: desde.replace(/\/+$/, ''), hacia };
    })
    .filter(a => a.desde.startsWith('/') && a.hacia.startsWith('id:') && !a.desde.includes('..'));
  // A root by id: its label stands for the folder's id in every path (see EvidenciasConfig.env.raizId).
  const id = idRaiz(project);
  if (id && project.evidencias) alias.push({ desde: project.evidencias.raizPorDefecto.replace(/\/+$/, ''), hacia: id });
  return alias;
}

/** The root's fixed Dropbox id, for a project whose root goes by id; null when unset or malformed. */
function idRaiz(project: Project): string | null {
  const name = project.evidencias?.env.raizId;
  const v = name ? process.env[name]?.trim() : undefined;
  return v && /^id:[A-Za-z0-9_-]{8,}$/.test(v) ? v : null;
}

/** Whether a path is in a folder the project never touches (for Costa Arauco, the Sala). Case-insensitive, as Dropbox. */
export function rutaProhibida(project: Project, ruta: string): boolean {
  const r = ruta.toLowerCase().replace(/\/+$/, '');
  return (project.evidencias?.rutasProhibidas ?? []).some(p => {
    const prohibida = p.toLowerCase().replace(/\/+$/, '');
    return r === prohibida || r.startsWith(`${prohibida}/`);
  });
}

/**
 * The project's Dropbox root, or null when nothing should be sent: a root by id that is not configured (sending to the
 * bare label would create a stray folder), or a root in a forbidden folder.
 */
export function evidenciasRoot(project: Project): string | null {
  if (project.evidencias?.env.raizId) {
    if (idRaiz(project)) return project.evidencias.raizPorDefecto.replace(/\/+$/, '');
    console.error(`${project.slug}: falta ${project.evidencias.env.raizId} (el id de la carpeta raíz en Dropbox); la app no enviará nada.`);
    return null;
  }
  const raiz = env(project, 'raiz') ?? project.evidencias?.raizPorDefecto ?? '/';
  if (rutaProhibida(project, raiz)) {
    console.error(`${project.slug}: la raíz de Dropbox está en una carpeta prohibida; la app no enviará nada.`);
    return null;
  }
  return raiz;
}

export function evidenciasPilotMode(project: Project): boolean {
  const v = env(project, 'piloto');
  return v === undefined ? true : v === '1' || v.toLowerCase() === 'true';
}

/** A folder from the configuration: absolute («/…»), or relative to the project's root (so it follows a root by id). */
function carpeta(project: Project, v: string | undefined): string | null {
  let limpio = v?.trim().replace(/\/+$/, '');
  if (limpio && !limpio.startsWith('/')) {
    const raiz = evidenciasRoot(project);
    limpio = raiz ? `${raiz}/${limpio.replace(/^\.\//, '')}` : undefined;
  }
  return limpio && limpio.startsWith('/') && !limpio.includes('..') && !rutaProhibida(project, limpio) ? limpio : null;
}

/**
 * Dropbox folder where each saved record is queued for the parte diario writer (tools/parte-diario),
 * which runs on the office PC. Unset means the app does not queue anything.
 */
export function evidenciasParteQueue(project: Project): string | null {
  return carpeta(project, env(project, 'colaParte'));
}

/**
 * Dropbox folder where each levantamiento (survey form) is queued for the office service, which writes it into the
 * form's sheet. Unset means the app saves surveys on the device but does not send them.
 */
export function evidenciasLevantamientoQueue(project: Project): string | null {
  return carpeta(project, env(project, 'colaLevantamiento'));
}

interface Credenciales { appKey: string; appSecret: string; refreshToken: string }

// Per Dropbox app (two projects may share one): the access token and the team root namespace.
const cachedToken = new Map<string, { token: string; expiresAt: number }>();
const cachedPathRoot = new Map<string, string>();

function requireDropboxEnv(project: Project): Credenciales {
  const propias = project.evidencias?.env.dropbox;
  // A project with its own Dropbox identity never falls back to the company's shared app, which reaches everything.
  const appKey = propias ? process.env[propias.appKey] : process.env.DROPBOX_APP_KEY;
  const appSecret = propias ? process.env[propias.appSecret] : process.env.DROPBOX_APP_SECRET;
  const refreshToken = propias ? process.env[propias.refreshToken] : process.env.DROPBOX_REFRESH_TOKEN;
  if (!appKey || !appSecret || !refreshToken) {
    const faltan = propias ? `${propias.appKey}/${propias.appSecret}/${propias.refreshToken}` : 'DROPBOX_APP_KEY/APP_SECRET/REFRESH_TOKEN';
    throw new Error(`Dropbox no está configurado todavía (faltan ${faltan}).`);
  }
  return { appKey, appSecret, refreshToken };
}

async function freshAccessToken({ appKey, appSecret, refreshToken }: Credenciales): Promise<{ token: string; expiresAt: number }> {
  const cached = cachedToken.get(appKey);
  if (cached && cached.expiresAt > Date.now() + 5 * 60_000) return cached;
  const response = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: appKey, client_secret: appSecret }),
  });
  if (!response.ok) throw new Error('No se pudo renovar el acceso a Dropbox. Revisa las credenciales de la app.');
  const data = await response.json();
  const fresh = { token: data.access_token as string, expiresAt: Date.now() + data.expires_in * 1000 };
  cachedToken.set(appKey, fresh);
  return fresh;
}

/** Full Dropbox team accounts need the root namespace header; cached once per server process and Dropbox app. */
async function pathRootFor(appKey: string, token: string): Promise<string | null> {
  const cached = cachedPathRoot.get(appKey);
  if (cached !== undefined) return cached || null;
  let root = '';
  try {
    const res = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    root = res.ok ? ((await res.json())?.root_info?.root_namespace_id ?? '') : '';
  } catch {
    root = '';
  }
  cachedPathRoot.set(appKey, root);
  return root || null;
}

/** Mints a short-lived Dropbox access token for an already-authorized technician's browser session. */
export async function mintDropboxToken(project: Project): Promise<{ token: string; expiresAt: number; pathRoot: string | null }> {
  const credenciales = requireDropboxEnv(project);
  const { token, expiresAt } = await freshAccessToken(credenciales);
  const pathRoot = await pathRootFor(credenciales.appKey, token);
  return { token, expiresAt, pathRoot };
}

export class DropboxServerError extends Error {
  constructor(message: string, readonly status: number, readonly summary: string) { super(message); }
}

/** A path with the project's folder aliases applied, as the app does on the phone. */
function conAlias(project: Project, ruta: string): string {
  const b = ruta.toLowerCase();
  for (const a of evidenciasAlias(project).sort((x, y) => y.desde.length - x.desde.length)) {
    const desde = a.desde.toLowerCase();
    if (b === desde) return a.hacia;
    if (b.startsWith(`${desde}/`)) return a.hacia + ruta.slice(a.desde.length);
  }
  return ruta;
}

/** A Dropbox API call made by the server itself (never by a phone), in the project's team space. */
async function dropboxApi<T>(project: Project, route: string, body: unknown): Promise<T> {
  const credenciales = requireDropboxEnv(project);
  const { token } = await freshAccessToken(credenciales);
  const root = await pathRootFor(credenciales.appKey, token);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (root) headers['Dropbox-API-Path-Root'] = JSON.stringify({ '.tag': 'root', root });
  const res = await fetch(`https://api.dropboxapi.com/2/${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(text); } catch { /* Dropbox sends some errors as plain text */ }
  if (!res.ok) throw new DropboxServerError(`Dropbox respondió ${res.status}`, res.status, String(data.error_summary ?? text.slice(0, 200)));
  return data as T;
}

/**
 * A small JSON file the office service publishes for the app (Nucleo/Estado), read by the server with the project's
 * own Dropbox identity. Null when it is not there; throws when Dropbox cannot be asked.
 */
export async function leerJsonDropbox(project: Project, ruta: string): Promise<unknown | null> {
  if (rutaProhibida(project, ruta)) throw new Error('Ruta prohibida.');
  const credenciales = requireDropboxEnv(project);
  const { token } = await freshAccessToken(credenciales);
  const root = await pathRootFor(credenciales.appKey, token);
  // Dropbox-API-Arg is an HTTP header: non-ASCII characters go escaped, as Dropbox asks.
  const arg = JSON.stringify({ path: conAlias(project, ruta) }).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Dropbox-API-Arg': arg };
  if (root) headers['Dropbox-API-Path-Root'] = JSON.stringify({ '.tag': 'root', root });
  const res = await fetch('https://content.dropboxapi.com/2/files/download', { method: 'POST', headers });
  if (res.status === 409) return null;
  if (!res.ok) throw new DropboxServerError(`Dropbox respondió ${res.status}`, res.status, (await res.text()).slice(0, 200));
  const largo = Number(res.headers.get('content-length') ?? 0);
  if (largo > 2_000_000) throw new Error('El archivo de estado es demasiado grande.');
  return JSON.parse(await res.text());
}

/**
 * Leaves one new small file (a request in a queue) with the project's own Dropbox identity. Never overwrites: a file
 * already there is an error.
 */
export async function subirArchivoNuevo(project: Project, ruta: string, contenido: string): Promise<void> {
  if (rutaProhibida(project, ruta)) throw new Error('Ruta prohibida.');
  const credenciales = requireDropboxEnv(project);
  const { token } = await freshAccessToken(credenciales);
  const root = await pathRootFor(credenciales.appKey, token);
  const arg = JSON.stringify({ path: conAlias(project, ruta), mode: 'add', autorename: false, mute: true, strict_conflict: true })
    .replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Dropbox-API-Arg': arg, 'Content-Type': 'application/octet-stream' };
  if (root) headers['Dropbox-API-Path-Root'] = JSON.stringify({ '.tag': 'root', root });
  const res = await fetch('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers, body: Buffer.from(contenido, 'utf8') });
  if (!res.ok) throw new DropboxServerError(`Dropbox respondió ${res.status}`, res.status, (await res.text()).slice(0, 200));
}

export type EstadoSubida =
  | { estado: 'ya'; id: string; path_display: string }
  | { estado: 'conflicto' }
  | { estado: 'enlace'; url: string };

/**
 * One file an external account may upload, at an exact path the caller already checked: «ya» when the file is there
 * with the same content (an earlier attempt landed), «conflicto» when another file has that name, otherwise a Dropbox
 * link valid for that one path and one hour. The phone never gets a token.
 */
export async function prepararSubida(project: Project, ruta: string, hash: string): Promise<EstadoSubida> {
  if (rutaProhibida(project, ruta)) throw new Error('Ruta prohibida.');
  const path = conAlias(project, ruta);
  try {
    const m = await dropboxApi<{ '.tag': string; id: string; path_display: string; content_hash?: string }>(project, 'files/get_metadata', { path });
    if (m['.tag'] !== 'file') return { estado: 'conflicto' };
    return m.content_hash === hash ? { estado: 'ya', id: m.id, path_display: m.path_display } : { estado: 'conflicto' };
  } catch (error) {
    if (!(error instanceof DropboxServerError && error.status === 409 && error.summary.includes('not_found'))) throw error;
  }
  const { link } = await dropboxApi<{ link: string }>(project, 'files/get_temporary_upload_link', {
    commit_info: { path, mode: 'add', autorename: false, mute: false, strict_conflict: true },
    duration: 3600,
  });
  return { estado: 'enlace', url: link };
}

/**
 * Where a file is now, as Dropbox names it today, from the path the project stored (with its root by id). Links are
 * built from this at the moment they are opened, so moving or renaming the folder never breaks them.
 */
export async function rutaActual(project: Project, ruta: string): Promise<string | null> {
  if (rutaProhibida(project, ruta)) return null;
  try {
    const m = await dropboxApi<{ path_display: string }>(project, 'files/get_metadata', { path: conAlias(project, ruta) });
    return m.path_display;
  } catch (error) {
    if (error instanceof DropboxServerError && error.status === 409) return null;
    throw error;
  }
}

// Per process: whether a root by id really is outside the forbidden folders (an id can point anywhere).
const raicesRevisadas = new Map<string, { segura: boolean; hasta: number }>();

/**
 * For a root by id, checks once in a while where that id really is and refuses it inside a forbidden folder (the Sala).
 * When Dropbox cannot be asked (no credentials, an outage) it does not block: the names are checked again on every
 * upload link, and the office service refuses forbidden paths on its own.
 */
export async function raizSegura(project: Project): Promise<boolean> {
  const id = idRaiz(project);
  if (!id) return true;
  const previa = raicesRevisadas.get(id);
  if (previa && previa.hasta > Date.now()) return previa.segura;
  let segura = true;
  try {
    const m = await dropboxApi<{ path_display: string }>(project, 'files/get_metadata', { path: id });
    segura = !rutaProhibida(project, m.path_display);
    if (!segura) console.error(`${project.slug}: el id de la raíz apunta a una carpeta prohibida (${m.path_display}); la app no enviará nada.`);
  } catch {
    return true;
  }
  raicesRevisadas.set(id, { segura, hasta: Date.now() + 10 * 60_000 });
  return segura;
}
