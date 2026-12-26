import type { Project } from '@/lib/projects';
import type { AccesoEvidencias } from '@/lib/evidenciasAuth';
import { evidenciasRoot, leerJsonDropbox } from '@/lib/dropboxServer';

/**
 * The list of enabled personnel (Costa Arauco, ES-002 §4) as the office service publishes it in the Núcleo: name,
 * company, role, zones, tasks, validity and status. Nothing else ever reaches a phone (no RUT, no documents, no health
 * data). An external account gets only its company and zones, without the blocking reason.
 */

export interface Trabajador { id: string; nombre: string; empresa: string; cargo: string; zonas: string[]; tareas: string[]; vigente_hasta: string; estado: 'Habilitado' | 'Por vencer' | 'Bloqueado'; motivo: string | null }
export interface Vehiculo { patente: string; tipo: string; empresa: string; zonas: string[]; vigente_hasta: string; estado: Trabajador['estado']; motivo: string | null }
export interface ListaHabilitados { trabajadores: Trabajador[]; vehiculos: Vehiculo[]; empresas: string[]; calculado: string; origen?: { archivo?: string; publicada?: string } }

const cache = new Map<string, { lista: ListaHabilitados | null; hasta: number }>();

/** The company as a folder name: no accents, letters, digits and dashes (the same in the office service). */
export const empresaCarpeta = (empresa: string) =>
  empresa.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

export async function listaHabilitados(project: Project): Promise<ListaHabilitados | null> {
  const p = project.evidencias?.personal;
  const raiz = evidenciasRoot(project);
  if (!p || !raiz) return null;
  const previo = cache.get(project.slug);
  if (previo && previo.hasta > Date.now()) return previo.lista;
  let lista: ListaHabilitados | null = previo?.lista ?? null;
  try {
    const leida = (await leerJsonDropbox(project, `${raiz}/${p.estado.replace(/^\/+/, '')}`)) as ListaHabilitados | null;
    if (leida && Array.isArray(leida.trabajadores) && Array.isArray(leida.vehiculos)) lista = soloLoPermitido(leida);
  } catch (error) {
    if (!previo) console.warn(`${project.slug}: no se pudo leer la lista de habilitados (${error instanceof Error ? error.message : error}).`);
  }
  cache.set(project.slug, { lista, hasta: Date.now() + (lista ? 5 * 60_000 : 60_000) });
  return lista;
}

const texto = (v: unknown, max = 160) => (typeof v === 'string' ? v.slice(0, max) : '');
const textos = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(x => x.slice(0, 80)) : []);
const ESTADOS = ['Habilitado', 'Por vencer', 'Bloqueado'];
const estado = (v: unknown) => (ESTADOS.includes(v as string) ? v as Trabajador['estado'] : 'Bloqueado');

/**
 * Only the fields a phone may get, whatever the published file brings: if a column with personal data ever slipped
 * into it (a RUT, a document), it stops here. Name, company, role, zones, tasks, validity, status and generic reason.
 */
function soloLoPermitido(l: ListaHabilitados): ListaHabilitados {
  return {
    trabajadores: l.trabajadores.filter(t => t && typeof t === 'object').map(t => ({ id: texto(t.id, 64), nombre: texto(t.nombre), empresa: texto(t.empresa, 80),
      cargo: texto(t.cargo), zonas: textos(t.zonas), tareas: textos(t.tareas), vigente_hasta: texto(t.vigente_hasta, 10), estado: estado(t.estado), motivo: texto(t.motivo) || null })),
    vehiculos: l.vehiculos.filter(v => v && typeof v === 'object').map(v => ({ patente: texto(v.patente, 12), tipo: texto(v.tipo, 80), empresa: texto(v.empresa, 80),
      zonas: textos(v.zonas), vigente_hasta: texto(v.vigente_hasta, 10), estado: estado(v.estado), motivo: texto(v.motivo) || null })),
    empresas: textos(l.empresas), calculado: texto(l.calculado, 40),
    ...(l.origen && typeof l.origen === 'object' ? { origen: { archivo: texto(l.origen.archivo), publicada: texto(l.origen.publicada, 10) } } : {}),
  };
}

/** What a person may see: staff, everything (with the generic reason); an external account, its company and zones only. */
export function listaPara(lista: ListaHabilitados, acceso: AccesoEvidencias, zonas: string[]): ListaHabilitados {
  if (!acceso.externo) return lista;
  const empresa = acceso.persona?.empresa ?? '';
  const suya = (x: { empresa: string; zonas: string[] }) => x.empresa === empresa && x.zonas.some(z => zonas.includes(z));
  return {
    trabajadores: lista.trabajadores.filter(suya).map(t => ({ ...t, motivo: null })),
    vehiculos: lista.vehiculos.filter(suya).map(v => ({ ...v, motivo: null })),
    empresas: lista.empresas.includes(empresa) ? [empresa] : [],
    calculado: lista.calculado,
  };
}
