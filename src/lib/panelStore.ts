import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'crypto';
import { put, get } from '@vercel/blob';
import { PROJECTS, type Project } from '@/lib/projects';

/**
 * The executive panel's data: a summary the parte diario service (on the office server) pushes here
 * every cycle. The office database is never exposed; only this summary leaves it. It holds emails, GPS
 * positions and field notes, so besides living in a private Blob store it is AES-256-GCM encrypted under
 * a key derived from the project's ingest token (PANEL_INGEST_TOKEN for DPR), at a path derived from it too. Each
 * project has its own token, so one project's service can neither read nor overwrite another's panel.
 */

export interface PanelComuna {
  comuna: string;
  prefijo: string;
  planilla: string | null;
  generada_en: string | null;
  ultimo_aviso: string | null;
}

export interface PanelRegistro {
  id: string;
  comuna: string;
  fecha: string;
  punto: string;
  hecho: string;
  tipo: string | null;
  ejecuto: string | null;
  detalle: string | null;
  foto: boolean;
  foto_ruta: string | null;
  control: string | null;
  anulado: boolean;
  registrado_por: string | null;
  lat: number | null;
  lon: number | null;
  origen: string;
  recibido_en: string | null;
  guardado_en: string | null;
}

/** One levantamiento point as the office has it: how it is going, never its values or photos. */
export interface PanelLevantamiento {
  codigo: string;
  formulario: string | null;
  comuna: string;
  control: string | null;
  tramite: string | null;
  anulado: boolean;
  levanto: string | null;
  registrado_por: string | null;
  guardado_en: string | null;
}

/** One fiber survey record as the office has it: the code it ended with and what the planilla computed. */
export interface PanelFibra {
  comuna: string;
  hoja: string;
  codigo: string;
  registro_id: string;
  calculado: Record<string, string> | null;
  tramo: string | null;
  guardado_en: string | null;
}

export interface PanelSnapshot {
  generado: string;
  comunas: PanelComuna[];
  registros: PanelRegistro[];
  levantamientos?: PanelLevantamiento[];
  fibra?: PanelFibra[];
}

/** The project's ingest token: it authenticates the office service and derives the key and the blob names. */
function secret(project: Project): string {
  const name = project.panel?.tokenEnv;
  const token = name ? process.env[name] : undefined;
  if (!token || token.length < 32) throw new Error(`${name ?? 'El token del panel'} no está configurado (mínimo 32 caracteres).`);
  return token;
}

const key = (project: Project) => createHash('sha256').update(`${secret(project)}:panel-key`).digest();

/** Where a project's panel blobs live. DPR keeps intranet/panel/, where its summary already was. */
export function panelFolder(project: Project): string {
  return project.panel?.legado ? 'intranet/panel/' : `intranet/proyectos/${project.slug}/panel/`;
}

const blobPath = (project: Project) => `${panelFolder(project)}${panelName(project, 'panel-path')}.bin`;

export function isPanelSnapshot(value: unknown): value is PanelSnapshot {
  const v = value as PanelSnapshot;
  return !!v && typeof v.generado === 'string' && Array.isArray(v.comunas) && Array.isArray(v.registros);
}

/** AES-256-GCM under the project's panel key: iv (12) | tag (16) | ciphertext. Also used for the phones' heartbeats. */
export function sealJson(project: Project, value: unknown): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(project), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function openJson<T>(project: Project, raw: Buffer): T {
  const decipher = createDecipheriv('aes-256-gcm', key(project), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')) as T;
}

/** A blob name that reveals nothing without the project's ingest token. */
export const panelName = (project: Project, label: string) => createHash('sha256').update(`${secret(project)}:${label}`).digest('hex').slice(0, 32);

export async function savePanelSnapshot(project: Project, snapshot: PanelSnapshot): Promise<void> {
  await put(blobPath(project), sealJson(project, snapshot), {
    access: 'private',
    contentType: 'application/octet-stream',
    allowOverwrite: true,
    cacheControlMaxAge: 60,
  });
}

/** null until the service has pushed its first summary. */
export async function getPanelSnapshot(project: Project): Promise<PanelSnapshot | null> {
  // useCache: false reads from origin, so a new summary shows up on the next poll.
  const res = await get(blobPath(project), { access: 'private', useCache: false }).catch(() => null);
  if (res?.statusCode !== 200) return null;
  return openJson<PanelSnapshot>(project, Buffer.from(await new Response(res.stream).arrayBuffer()));
}

/** Compares hashes so neither the length nor the content of the token leaks through timing. */
function sameToken(given: string, expected: string): boolean {
  return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(expected).digest());
}

/**
 * The project whose ingest token the office service sent, or null. Every project with a panel is checked, so the time
 * taken does not tell which one matched.
 */
export function projectForPanelToken(given: string): Project | null {
  let found: Project | null = null;
  for (const project of PROJECTS) {
    const name = project.panel?.tokenEnv;
    const expected = name ? process.env[name] : undefined;
    if (expected && expected.length >= 32 && sameToken(given, expected) && !found) found = project;
  }
  return found;
}
