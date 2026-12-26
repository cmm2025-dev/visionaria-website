import { senalizacionDe, type Project } from '@/lib/projects';
import type { AccesoEvidencias } from '@/lib/evidenciasAuth';
import { evidenciasRoot, leerJsonDropbox } from '@/lib/dropboxServer';

/**
 * The worksites with a signage plan (Costa Arauco, ES-002 §6) as the office service publishes them in the Núcleo
 * (faenas.json): plan and version, location, company, types, window, road-work authorization in force and whether the
 * installation is complete. An external account gets only its company's worksites in its zones.
 */

export interface Faena {
  plan: string; version: number; ubicacion: string; zona: string; empresa: string; tipologias: string[];
  km: string | null; sentido: string | null; pista: string | null; ventana: { desde: string; hasta: string; horario: string };
  responsable: string; elementos: string; banderilleros: number; vehiculo_proteccion: boolean;
  atr: { numero: string; desde: string; hasta: string } | null; afecta_via?: boolean; estado: string; instalada: boolean; habilitada: boolean;
}
export interface FaenasPublicadas { hoy: string; zonas: string[]; faenas: Faena[] }

const txt = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const lista = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(x => x.slice(0, 80)) : []);
const PLAN = /^PSS-[A-Za-z0-9-]{2,20}-\d{1,3}$/;
const valida = (f: Faena) => !!f && typeof f === 'object' && PLAN.test(String(f.plan)) && Number.isInteger(f.version) && typeof f.ubicacion === 'string' && typeof f.zona === 'string';
const atr = (a: Faena['atr']) => (a && typeof a === 'object' ? { numero: txt(a.numero, 60), desde: txt(a.desde, 10), hasta: txt(a.hasta, 10) } : null);
/** Only the known fields, with their types: what the phone renders never depends on the published file being well formed. */
const limpia = (f: Faena): Faena => ({
  plan: f.plan, version: f.version, ubicacion: txt(f.ubicacion, 20), zona: txt(f.zona, 20), empresa: txt(f.empresa, 80), tipologias: lista(f.tipologias),
  km: txt(f.km, 40) || null, sentido: txt(f.sentido, 60) || null, pista: txt(f.pista, 60) || null,
  ventana: { desde: txt(f.ventana?.desde, 10), hasta: txt(f.ventana?.hasta, 10), horario: txt(f.ventana?.horario, 80) },
  responsable: txt(f.responsable, 120), elementos: txt(f.elementos, 1500), banderilleros: Number.isInteger(f.banderilleros) ? f.banderilleros : 0,
  vehiculo_proteccion: f.vehiculo_proteccion === true, atr: atr(f.atr), afecta_via: f.afecta_via === true, estado: txt(f.estado, 40),
  instalada: f.instalada === true, habilitada: f.habilitada === true,
});

const cache = new Map<string, { datos: FaenasPublicadas | null; hasta: number }>();

export async function faenasPublicadas(project: Project): Promise<FaenasPublicadas | null> {
  const s = senalizacionDe(project);
  const raiz = evidenciasRoot(project);
  if (!s || !raiz) return null;
  const previo = cache.get(project.slug);
  if (previo && previo.hasta > Date.now()) return previo.datos;
  let datos: FaenasPublicadas | null = previo?.datos ?? null;
  try {
    const leidas = (await leerJsonDropbox(project, `${raiz}/${s.estado.replace(/^\/+/, '')}`)) as FaenasPublicadas | null;
    if (leidas && Array.isArray(leidas.faenas)) datos = { hoy: txt(leidas.hoy, 10), zonas: lista(leidas.zonas), faenas: leidas.faenas.filter(valida).map(limpia) };
  } catch (error) {
    if (!previo) console.warn(`${project.slug}: no se pudieron leer las faenas (${error instanceof Error ? error.message : error}).`);
  }
  // A short cache: an authorization or an installation changes what the phone may do the same day.
  cache.set(project.slug, { datos, hasta: Date.now() + (datos ? 60_000 : 30_000) });
  return datos;
}

/** Staff see every worksite; an external account, those of its company in its zones. */
export function faenasPara(datos: FaenasPublicadas, acceso: AccesoEvidencias, zonas: string[]): FaenasPublicadas {
  if (!acceso.externo) return datos;
  const empresa = acceso.persona?.empresa ?? '';
  return { ...datos, faenas: datos.faenas.filter(f => f.empresa === empresa && zonas.includes(f.zona)) };
}
