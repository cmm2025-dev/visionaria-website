/**
 * What the office service publishes in the project's core folder (Nucleo/Estado, from what the team publishes in
 * Entrada; tools/parte-diario/parte/entrada.py), turned into what the Evidencias app uses: its catalogue of locations,
 * the stages of each kind of location with their guided shots, the activities and the «Ejecutó» list. Pure functions,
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

export interface HechoEstado { tipo: string; zona: string; etapa: string; nombre: string; protocolo: string | null; orden: number }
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

export interface TomaApp { codigo: string; label: string; tipo?: 'foto' | 'documento' }
export interface EtapaApp { codigo: string; label: string; tomas: TomaApp[] }

/** The key that ties a location to its stages: its type and its zone, as «Hecho» lists them. */
export const grupoDe = (tipo: string, zona: string) => `${tipo}|${zona}`;

// A guided shot that is a file handed in apart (a PDF, an OTDR trace, a video, a signed document), not a photo taken
// in the app. «Captura o video…» stays a photo: a screenshot is enough.
const DOCUMENTO = /(\(pdf\)|\botdr\b|^video\b|protocolo firmado|as-built|acta firmada|^certificado)/i;

const mayuscula = (s: string) => s[0].toLocaleUpperCase('es-CL') + s.slice(1);

/** Splits on commas outside parentheses: «canastillo y brazo (en NT), placa» → two items. */
function porComas(texto: string): string[] {
  const out: string[] = [];
  let nivel = 0, actual = '';
  for (const c of texto) {
    if (c === '(') nivel++;
    if (c === ')') nivel = Math.max(0, nivel - 1);
    if (c === ',' && nivel === 0) { out.push(actual); actual = ''; } else actual += c;
  }
  out.push(actual);
  return out;
}

/**
 * The guided shots of a stage, from «Protocolo (tomas guiadas mínimas)»: one per item separated by «;» or «,» (outside
 * parentheses). An item that starts with «con …» qualifies the one before it («Luminarias retiradas e instaladas, con
 * cantidad»), so it stays with it; one that says where something goes «solo en …» is an instruction for the shot before
 * it («Prueba de lectura por vía; las patentes de prueba solo en el protocolo»), shown in parentheses.
 */
export function tomasDe(protocolo: string | null): TomaApp[] {
  const items: string[] = [];
  for (const parte of (protocolo ?? '').split(/[;\n·]/)) {
    for (const item of porComas(parte).map(x => x.trim()).filter(Boolean)) {
      if (/^con\s/i.test(item) && items.length) items[items.length - 1] += `, ${item}`;
      else if (/\bsolo en\b/i.test(item) && items.length) items[items.length - 1] += ` (${item})`;
      else items.push(item);
    }
  }
  return items.map((label, i) => ({
    codigo: String(i + 1),
    label: mayuscula(label),
    ...(DOCUMENTO.test(label) ? { tipo: 'documento' as const } : {}),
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
    (out[grupoDe(h.tipo, h.zona)] ??= []).push({ codigo: h.etapa, label: h.nombre, tomas: tomasDe(h.protocolo) });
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
  if (!l.ejecuto.every(e => e && typeof e.valor === 'string' && e.valor)) return null;
  return { puntos: p, listas: { hecho: l.hecho, ejecuto: l.ejecuto, archivo: Array.isArray(l.archivo) ? l.archivo : [] } };
}
