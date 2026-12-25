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

export function evidenciasRoot(project: Project): string {
  return env(project, 'raiz') ?? project.evidencias?.raizPorDefecto ?? '/';
}

export function evidenciasPilotMode(project: Project): boolean {
  const v = env(project, 'piloto');
  return v === undefined ? true : v === '1' || v.toLowerCase() === 'true';
}

function carpeta(v: string | undefined): string | null {
  const limpio = v?.trim().replace(/\/+$/, '');
  return limpio && limpio.startsWith('/') && !limpio.includes('..') ? limpio : null;
}

/**
 * Dropbox folder where each saved record is queued for the parte diario writer (tools/parte-diario),
 * which runs on the office PC. Unset means the app does not queue anything.
 */
export function evidenciasParteQueue(project: Project): string | null {
  return carpeta(env(project, 'colaParte'));
}

/**
 * Dropbox folder where each levantamiento (survey form) is queued for the office service, which writes it into the
 * form's sheet. Unset means the app saves surveys on the device but does not send them.
 */
export function evidenciasLevantamientoQueue(project: Project): string | null {
  return carpeta(env(project, 'colaLevantamiento'));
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
