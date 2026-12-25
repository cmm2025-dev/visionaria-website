import { readFileSync } from 'fs';
import path from 'path';
import type { Project } from '@/lib/projects';
import { evidenciasRoot, leerJsonDropbox } from '@/lib/dropboxServer';
import { capturaDesdeEstado, estadoValido, tiposSinEtapas, type CapturaEstado, type ListasEstado, type PuntoEstado } from '@/lib/estadoCaptura';

/**
 * The catalogue and lists of a project whose team publishes them in Entrada (Costa Arauco): the office service checks
 * them and leaves catalogo.json and listas.json in <raíz>/<evidencias.estadoNucleo>; the server reads them with the
 * project's technical Dropbox account, keeps them a few minutes, and gives the app, the upload check and the panel the
 * same data. When they cannot be read it keeps the last good copy, or the one bundled with the app (estado.json).
 */

const ASSETS_DIR = path.join(process.cwd(), 'src', 'evidencias-assets');
const VIGENCIA_MS = 5 * 60_000;

export type EstadoEvidencias = CapturaEstado & { origen: 'nucleo' | 'incluido'; leido: string | null; avisos: string[] };

const cache = new Map<string, { estado: EstadoEvidencias; hasta: number }>();
const incluidos = new Map<string, EstadoEvidencias>();

function incluido(project: Project): EstadoEvidencias {
  if (!incluidos.has(project.slug)) {
    const e = JSON.parse(readFileSync(path.join(ASSETS_DIR, project.evidencias!.datos, 'estado.json'), 'utf8')) as
      { puntos: PuntoEstado[] } & ListasEstado;
    incluidos.set(project.slug, { ...capturaDesdeEstado(e.puntos, e), origen: 'incluido', leido: null, avisos: tiposSinEtapas(e.puntos, e.hecho) });
  }
  return incluidos.get(project.slug)!;
}

async function delNucleo(project: Project): Promise<EstadoEvidencias | null> {
  const raiz = evidenciasRoot(project);
  if (!raiz) return null;
  const carpeta = `${raiz}/${project.evidencias!.estadoNucleo!.replace(/^\/+|\/+$/g, '')}`;
  const [catalogo, listas] = await Promise.all([leerJsonDropbox(project, `${carpeta}/catalogo.json`), leerJsonDropbox(project, `${carpeta}/listas.json`)]);
  if (!catalogo || !listas) return null;
  const ok = estadoValido((catalogo as { puntos?: unknown }).puntos, listas, project.comunas);
  if (!ok) {
    console.error(`${project.slug}: el estado publicado en ${carpeta} no tiene la forma esperada; se usa la copia anterior.`);
    return null;
  }
  const leido = (catalogo as { origen?: { leido?: string } }).origen?.leido ?? null;
  return { ...capturaDesdeEstado(ok.puntos, ok.listas), origen: 'nucleo', leido, avisos: tiposSinEtapas(ok.puntos, ok.listas.hecho) };
}

/** The state the app works with now. Never throws: without Dropbox it answers with the last good copy. */
export async function estadoEvidencias(project: Project): Promise<EstadoEvidencias> {
  const previo = cache.get(project.slug);
  if (previo && previo.hasta > Date.now()) return previo.estado;
  let estado = previo?.estado ?? incluido(project);
  if (project.evidencias?.estadoNucleo) {
    try {
      estado = (await delNucleo(project)) ?? estado;
    } catch (error) {
      // No credentials yet, or Dropbox down: the app goes on with what it had.
      if (!previo) console.warn(`${project.slug}: no se pudo leer el estado del Núcleo (${error instanceof Error ? error.message : error}); se usa ${estado.origen === 'incluido' ? 'la copia incluida' : 'la última lectura'}.`);
    }
  }
  // Without an answer, try again sooner than after a good read.
  cache.set(project.slug, { estado, hasta: Date.now() + (estado.origen === 'nucleo' ? VIGENCIA_MS : 60_000) });
  return estado;
}
