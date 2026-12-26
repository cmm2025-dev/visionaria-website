/**
 * What the office service publishes in the project's core folder (Nucleo/Estado, from what the team publishes in
 * Entrada; tools/parte-diario/parte/entrada.py), turned into what the Evidencias app uses: its catalogue of locations,
 * the stages of each kind of location with their guided shots (from the «Tomas» sheet, never guessed from the text of
 * «Protocolo»), the activities and the «Ejecutó» list. Pure functions,
 * no imports with side effects, so the client-safe project list can use them on the copy bundled with the app.
 */

export interface PuntoEstado {
  codigo: string;
  zona: string;
  frente: string;
  tipo: string;
  numero_eett: string | null;
  sector: string | null;
  lat: number | null;
  lon: number | null;
  comuna: string | null;
  km: string | null;
  camaras: string | null;
  observaciones: string | null;
}

/** One guided shot, as the «Tomas» sheet of the lists has it (published since version 2 of the lists, CAR-04-PL-004, formerly CAR-04-LS-001). */
export interface TomaEstado {
  numero: number;
  toma: string;
  clase: 'foto' | 'video' | 'documento' | 'dato';
  /** A value of the «Archivo» sheet; null for a «dato». */
  archivo?: string | null;
  obligatoria: boolean;
  condicion: string | null;
  /** The condition as the app can check it against the location («Con cámara térmica»: camaras contains «1 térmica»). */
  regla?: ReglaToma | null;
  repeticion: string | null;
  /** «Una por equipo / vía / lector»: several captures in the same shot. */
  varias?: boolean;
  unidad?: string | null;
  nota?: string | null;
}
export interface ReglaToma { campo: 'camaras'; contiene: string }
export interface HechoEstado { tipo: string; zona: string; etapa: string; nombre: string; protocolo: string | null; orden: number; tomas?: TomaEstado[] }
export interface EjecutoEstado { valor: string; requiere_nombre: boolean }
export interface ListasEstado { hecho: HechoEstado[]; ejecuto: EjecutoEstado[]; archivo: string[] }

/** A location as the app's catalogue.json has it. */
export interface UbicacionApp {
  code: string;
  commune: string;
  type: string;
  address: string;
  situation: string;
  grupo: string;
  lat?: number;
  lon?: number;
  comuna?: string | null;
  km?: string | null;
  camaras?: string | null;
  observaciones?: string | null;
}

/**
 * A guided shot in the app: a «foto» is taken in the app; a «video» or «documento» is handed in apart and only listed;
 * a «dato» is a value written in the form (for example a reading or a number of meters).
 */
export interface TomaApp {
  codigo: string;
  label: string;
  tipo?: 'foto' | 'video' | 'documento' | 'dato';
  archivo?: string;
  obligatoria?: boolean;
  condicion?: string;
  regla?: ReglaToma;
  repeticion?: string;
  varias?: boolean;
  unidad?: string;
  nota?: string;
}
export interface EtapaApp { codigo: string; label: string; tomas: TomaApp[] }

/** The key that ties a location to its stages: its type and its zone, as «Hecho» lists them. */
export const grupoDe = (tipo: string, zona: string) => `${tipo}|${zona}`;

/** When a version of the lists has no shots for a stage, one generic shot (nothing is guessed from «Protocolo»). */
export const TOMA_GENERICA: TomaApp = { codigo: '1', label: 'Fotos de la etapa', tipo: 'foto' };

/** The guided shots of a stage, exactly as the «Tomas» sheet lists them. */
export function tomasApp(h: HechoEstado): TomaApp[] {
  if (!h.tomas?.length) return [TOMA_GENERICA];
  return [...h.tomas].sort((a, b) => a.numero - b.numero).map(t => ({
    codigo: String(t.numero),
    label: t.toma,
    tipo: t.clase,
    ...(t.archivo ? { archivo: t.archivo } : {}),
    ...(t.obligatoria ? { obligatoria: true } : {}),
    ...(t.condicion ? { condicion: t.condicion } : {}),
    ...(t.regla ? { regla: t.regla } : {}),
    ...(t.repeticion ? { repeticion: t.repeticion } : {}),
    ...(t.varias ? { varias: true } : {}),
    ...(t.unidad ? { unidad: t.unidad } : {}),
    ...(t.nota ? { nota: t.nota } : {}),
  }));
}

export function catalogoApp(puntos: PuntoEstado[]): UbicacionApp[] {
  return puntos.map(p => {
    const ubicado = typeof p.lat === 'number' && typeof p.lon === 'number';
    return {
      code: p.codigo,
      commune: p.zona,
      type: p.tipo,
      address: [p.sector, p.km ? `km ${p.km}` : null, p.comuna].filter(Boolean).join(' · ') || p.tipo,
      situation: ubicado ? 'Ubicado' : 'Por ubicar',
      grupo: grupoDe(p.tipo, p.zona),
      ...(ubicado ? { lat: p.lat!, lon: p.lon! } : {}),
      comuna: p.comuna,
      km: p.km,
      camaras: p.camaras,
      observaciones: p.observaciones,
    };
  });
}

export function etapasApp(hecho: HechoEstado[]): Record<string, EtapaApp[]> {
  const out: Record<string, EtapaApp[]> = {};
  for (const h of [...hecho].sort((a, b) => a.orden - b.orden || a.etapa.localeCompare(b.etapa))) {
    (out[grupoDe(h.tipo, h.zona)] ??= []).push({ codigo: h.etapa, label: h.nombre, tomas: tomasApp(h) });
  }
  return out;
}

/** The parte diario activities: every stage once, by its name, in stage order. */
export function actividadesApp(hecho: HechoEstado[]): [string, string, 'Etapa'][] {
  const vistas = new Map<string, string>();
  for (const h of [...hecho].sort((a, b) => a.etapa.localeCompare(b.etapa) || a.orden - b.orden)) {
    if (!vistas.has(h.nombre)) vistas.set(h.nombre, h.etapa.toLowerCase());
  }
  return [...vistas].map(([label, slug]) => [label, slug, 'Etapa']);
}

/** The kinds of location that have no stages in «Hecho» (their locations cannot get a parte diario). */
export function tiposSinEtapas(puntos: PuntoEstado[], hecho: HechoEstado[]): string[] {
  const conEtapas = new Set(hecho.map(h => grupoDe(h.tipo, h.zona)));
  return [...new Set(puntos.filter(p => !conEtapas.has(grupoDe(p.tipo, p.zona))).map(p => `${p.tipo} (${p.zona})`))];
}

/** Everything the app needs from the published state. */
export interface CapturaEstado {
  catalogo: UbicacionApp[];
  etapas: Record<string, EtapaApp[]>;
  actividades: [string, string, 'Etapa'][];
  ejecutores: string[];
  ejecutoresConNombre: string[];
}

export function capturaDesdeEstado(puntos: PuntoEstado[], listas: ListasEstado): CapturaEstado {
  return {
    catalogo: catalogoApp(puntos),
    etapas: etapasApp(listas.hecho),
    actividades: actividadesApp(listas.hecho),
    ejecutores: listas.ejecuto.map(e => e.valor),
    ejecutoresConNombre: listas.ejecuto.filter(e => e.requiere_nombre).map(e => e.valor),
  };
}

/** Light check of what came from Dropbox before using it: the right shape and only the project's zones. */
export function estadoValido(puntos: unknown, listas: unknown, zonas: string[]): { puntos: PuntoEstado[]; listas: ListasEstado } | null {
  const p = puntos as PuntoEstado[];
  const l = listas as ListasEstado;
  if (!Array.isArray(p) || !p.length || !l || !Array.isArray(l.hecho) || !l.hecho.length || !Array.isArray(l.ejecuto) || !l.ejecuto.length) return null;
  const codigo = /^[A-Z0-9]{2,6}(-[A-Z0-9]{2,6})+$/;
  if (!p.every(x => x && typeof x.codigo === 'string' && codigo.test(x.codigo) && zonas.includes(x.zona) && typeof x.tipo === 'string' && x.tipo)) return null;
  if (!l.hecho.every(h => h && typeof h.nombre === 'string' && h.nombre && /^E\d{2}$/.test(h.etapa) && zonas.includes(h.zona) && typeof h.tipo === 'string')) return null;
  const clases = ['foto', 'video', 'documento', 'dato'];
  if (!l.hecho.every(h => h.tomas === undefined || (Array.isArray(h.tomas) && h.tomas.every(t => t && Number.isInteger(t.numero) && typeof t.toma === 'string' && t.toma && clases.includes(t.clase))))) return null;
  if (!l.ejecuto.every(e => e && typeof e.valor === 'string' && e.valor)) return null;
  return { puntos: p, listas: { hecho: l.hecho, ejecuto: l.ejecuto, archivo: Array.isArray(l.archivo) ? l.archivo : [] } };
}
