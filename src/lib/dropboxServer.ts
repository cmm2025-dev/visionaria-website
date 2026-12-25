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
  return (env(project, 'alias') ?? '')
    .split(';')
    .map(par => {
      const [desde, hacia] = par.split('=').map(x => x?.trim() ?? '');
      return { desde: desde.replace(/\/+$/, ''), hacia };
    })
    .filter(a => a.desde.startsWith('/') && a.hacia.startsWith('id:') && !a.desde.includes('..'));
}

/** Whether a path is in a folder the project never touches (for Costa Arauco, the Sala). Case-insensitive, as Dropbox. */
export function rutaProhibida(project: Project, ruta: string): boolean {
  const r = ruta.toLowerCase().replace(/\/+$/, '');
  return (project.evidencias?.rutasProhibidas ?? []).some(p => {
    const prohibida = p.toLowerCase().replace(/\/+$/, '');
    return r === prohibida || r.startsWith(`${prohibida}/`);
  });
}

/** The project's Dropbox root, or null when it is set to a forbidden folder (nothing is sent then). */
export function evidenciasRoot(project: Project): string | null {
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

function carpeta(project: Project, v: string | undefined): string | null {
  const limpio = v?.trim().replace(/\/+$/, '');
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
  const appKey = (propias && process.env[propias.appKey]) || process.env.DROPBOX_APP_KEY;
  const appSecret = (propias && process.env[propias.appSecret]) || process.env.DROPBOX_APP_SECRET;
  const refreshToken = (propias && process.env[propias.refreshToken]) || process.env.DROPBOX_REFRESH_TOKEN;
  if (!appKey || !appSecret || !refreshToken) {
    throw new Error('Dropbox no está configurado todavía (faltan DROPBOX_APP_KEY/APP_SECRET/REFRESH_TOKEN).');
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
