/**
 * What the office service publishes in the project's core folder (Nucleo/Estado, from what the team publishes in
 * Entrada), turned into what the Evidencias app uses: its catalogue of locations, the stages of each kind of location
 * with their guided shots, and the «Ejecutó» list. Pure functions, no imports, so they can be tested on their own.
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
export interface ListasEstado { hecho: HechoEstado[]; ejecuto: { valor: string; requiere_nombre: boolean }[]; archivo: string[] }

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
}

export interface TomaApp { codigo: string; label: string; tipo?: 'foto' | 'documento' }
export interface EtapaApp { codigo: string; label: string; tomas: TomaApp[] }

/** The key that ties a location to its stages: its type and its zone, as «Hecho» lists them. */
export const grupoDe = (tipo: string, zona: string) => `${tipo}|${zona}`;

// A guided shot that is a file handed in separately (a PDF, an OTDR trace, a video), not a photo taken in the app.
const DOCUMENTO = /\b(pdf|otdr|video|protocolo firmado|as-built|certificado|acta)\b/i;

/** The guided shots of a stage, from the «Protocolo (tomas guiadas mínimas)» text: one per item («·», «;» or a new line). */
export function tomasDe(protocolo: string | null): TomaApp[] {
  const partes = (protocolo ?? '').split(/\s*(?:·|;|\n)\s*/).map(p => p.trim()).filter(Boolean);
  return partes.map((label, i) => ({
    codigo: String(i + 1),
    label: label[0].toLocaleUpperCase('es-CL') + label.slice(1),
    ...(DOCUMENTO.test(label) ? { tipo: 'documento' as const } : {}),
  }));
}

export function catalogoApp(puntos: PuntoEstado[]): UbicacionApp[] {
  return puntos.map(p => ({
    code: p.codigo,
    commune: p.zona,
    type: p.tipo,
    address: [p.sector, p.km ? `km ${p.km}` : null].filter(Boolean).join(' · ') || p.tipo,
    situation: p.lat !== null && p.lon !== null ? 'Ubicado' : 'Por ubicar',
    grupo: grupoDe(p.tipo, p.zona),
    ...(p.lat !== null && p.lon !== null ? { lat: p.lat, lon: p.lon } : {}),
    comuna: p.comuna,
    km: p.km,
  }));
}

export function etapasApp(listas: ListasEstado): Record<string, EtapaApp[]> {
  const out: Record<string, EtapaApp[]> = {};
  for (const h of [...listas.hecho].sort((a, b) => a.orden - b.orden || a.etapa.localeCompare(b.etapa))) {
    (out[grupoDe(h.tipo, h.zona)] ??= []).push({ codigo: h.etapa, label: h.nombre, tomas: tomasDe(h.protocolo) });
  }
  return out;
}

/** The kinds of location that have no stages in «Hecho»: their locations cannot get a parte diario. */
export function tiposSinEtapas(puntos: PuntoEstado[], listas: ListasEstado): string[] {
  const conEtapas = new Set(listas.hecho.map(h => grupoDe(h.tipo, h.zona)));
  return [...new Set(puntos.filter(p => !conEtapas.has(grupoDe(p.tipo, p.zona))).map(p => `${p.tipo} (${p.zona})`))];
}
