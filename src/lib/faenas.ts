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
    if (leidas && Array.isArray(leidas.faenas)) datos = leidas;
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
