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

export interface LibroEvento { clase: string; estado: string | null; por: string; registrado_en: string; detalle: Record<string, string> }
export interface LibroDocumento { nombre: string; sha256: string; ruta: string | null; bytes: number | null; registrado_en: string }

/** One folio of the libro de comunicaciones, as the office service summarises it (tools/parte-diario, resumen_libro). */
export interface LibroFolio {
  folio: string;
  sentido: 'entrante' | 'saliente' | 'interno';
  tipo: 'INT' | 'CL' | 'EXT';
  tema: string;
  asunto: string;
  remitente: string | null;
  destinatarios: string[];
  clausula: string | null;
  decision_mayor: boolean;
  responsable: string | null;
  origen: string;
  estado: string | null;
  vencida: boolean;
  limite: string | null;
  limite_hora: string | null;
  plazo: Record<string, string> | null;
  plazo_notas: string[];
  semaforo: 'verde' | 'amarillo' | 'rojo' | 'vencido' | 'cerrado' | 'sin_plazo';
  habiles_restantes: number | null;
  fecha_documento: string | null;
  registrado_por: string;
  registrado_en: string;
  corrige: string | null;
  corregido_por: string | null;
  revisar: boolean;
  fecha_efecto: string | null;
  eventos: LibroEvento[];
  documentos: LibroDocumento[];
  /** A MOP or Inspector Fiscal act that reached us through COAR (handoff v6, ES-002 §3.2). */
  origen_mop?: OrigenMop | null;
  /** The field record (hecho or instruction, E2.5) that opened the folio. */
  registro?: LibroRegistro | null;
}

export interface OrigenMop { tipo: string; numero: string | null; fecha_acto: string; fecha_comunicacion_coar: string; medio: string; copia: string; efecto: string }

export interface LibroRegistro {
  id: string;
  clase: 'hecho' | 'instruccion';
  registrado_por: string;
  zona: string | null;
  ubicaciones: string[];
  hecho?: { tipo: string; efecto: string; inicio: string; termino: string | null; dias_estimados: number | null; actividades: string | null; testigos: string | null; descripcion: string };
  instruccion?: { quien: string; forma: string; numero: string | null; nombre: string | null; pide: string; plazo: string | null; recibida: string };
}

export interface LibroSolicitud { id: string; accion: string | null; por: string | null; folio: string | null; estado: string; motivo: string | null; procesado_en: string; detalle?: { carpeta?: string; folios?: number; documentos?: number } | null }

export interface LibroMeta {
  temas: string[];
  plazos: { id: string; comunica: string | null; gatillo: string | null; base: string | null; unidad: string; antes_de?: string | null; requiere_origen_mop?: boolean; interno?: boolean }[];
  origen_mop?: { tipos: string[]; medios: string[]; copia: string[] };
  estados: Record<'entrante' | 'saliente' | 'interno', string[]>;
  direccion: string[];
  administrador: string[];
  hoy: string;
}

export interface PanelLibro { folios: LibroFolio[]; solicitudes: LibroSolicitud[]; meta: LibroMeta }

export interface PanelSnapshot {
  generado: string;
  comunas: PanelComuna[];
  registros: PanelRegistro[];
  levantamientos?: PanelLevantamiento[];
  fibra?: PanelFibra[];
  /** The libro de comunicaciones, for a project that keeps one (Costa Arauco). Management only. */
  libro?: PanelLibro;
  /** Enabled personnel (Costa Arauco, E3): counts only, by company and front, and the last F-30-1 check. */
  personal?: PanelPersonal | null;
  /** Prevention and incidents (Costa Arauco, E4): events with their measures, and the month's figures. */
  sso?: PanelSso | null;
  /** Signage per worksite (Costa Arauco, E5): plans with their versions, ATR, field records and observations. */
  senalizacion?: PanelSenalizacion | null;
}

export interface PssAtr { id: string; version: number; numero: string; desde: string; hasta: string; folio: string | null; anulada: string | null }
export interface PssRegistro {
  id: string; clase: 'instalacion' | 'inspeccion' | 'incidencia' | 'retiro'; version_plan: number; momento: string; completa: boolean; registrado_por: string;
  items: { item: string; estado: string; observacion: string | null }[]; observacion: string | null; gps: boolean; archivos: { nombre: string; ruta: string }[];
}
export interface PssPlan {
  plan: string; version: number; ubicacion: string; zona: string;
  datos: { tipologias: string[]; km: string | null; sentido: string | null; pista: string | null; elementos: string; banderilleros: number;
    vehiculo_proteccion: boolean; ventana: { desde: string; hasta: string; horario: string }; empresa: string; responsable: string;
    evaluacion: string | null; procedimiento: string | null; croquis: string | null; motivo?: string; afecta_via?: boolean };
  versiones: { version: number; por: string; registrado_en: string; motivo: string | null }[];
  atr: PssAtr[]; atr_vigente: PssAtr | null; estado: string; instalada: boolean; habilitada: boolean; cerrado: boolean;
  cierre: { motivo: string; por: string } | null; registros: PssRegistro[];
  observaciones: { registro: string | null; clase: string; momento: string | null; texto: string }[];
}
export interface PanelSenalizacion {
  hoy: string; zonas: string[]; tipologias: Record<string, string>; planes: PssPlan[]; activos: number; habilitadas: number;
  con_observaciones: number; atr_por_vencer: string[]; partes_sin_faena: { fecha: string; ubicacion: string }[];
}

export interface SsoMedida { medida: string; descripcion: string; responsable: string; plazo: string; verificada: boolean; vencida: boolean }
export interface SsoEvento {
  id: string; tipo: string; momento: string; zona: string | null; ubicacion: string | null; descripcion: string | null; testigos: string | null;
  usuarios_via: boolean | null; empresa: string | null; registrado_por: string; folio: string | null; informe_limite: string;
  archivos: { nombre: string; ruta: string }[]; medidas: SsoMedida[]; medidas_pendientes: string[]; investigado: boolean; cerrado: boolean;
  acciones: { clase: string; detalle: Record<string, string>; por: string; registrado_en: string }[];
}
export interface PanelSso {
  eventos: SsoEvento[]; dias_sin_accidentes: number | null; abiertos: number; medidas_vencidas: number;
  charlas_mes: number; verificaciones_mes: number; no_cumple_mes: number; hoy: string; tipos: string[]; permisos: string[];
}

type Cuenta = { Habilitado: number; 'Por vencer': number; Bloqueado: number };
export interface PanelPersonal {
  lista: { archivo: string; publicada: string; dias: number } | null;
  por_empresa: ({ empresa: string } & Cuenta)[];
  por_zona: ({ zona: string } & Cuenta)[];
  vehiculos: Partial<Cuenta>;
  f30: { mes: string; faltan: Record<string, number>; sin_lista: string[] } | null;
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
