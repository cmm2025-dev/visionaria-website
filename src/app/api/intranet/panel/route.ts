import { readFileSync } from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { decodeIntranetSession, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { getProject, hasProjectRole, PROYECTO_EVIDENCIAS_LEGADO, type Project } from '@/lib/projects';
import { getPanelSnapshot } from '@/lib/panelStore';
import { listarLatidos } from '@/lib/latidos';
import { esCuentaExterna } from '@/lib/evidenciasAuth';
import { estadoEvidencias } from '@/lib/estadoNucleo';
import { resumenLibroPanel } from '@/lib/libroPanel';

export const runtime = 'nodejs';

interface Punto { code: string; commune: string; type: string; address: string }

// Points per comuna come from the same catalogue the project's Evidencias app offers, so "puntos con avance"
// is measured against the points a technician can actually register (for Costa Arauco, the one published in the Núcleo).
async function puntos(project: Project) {
  if (!project.evidencias) return [];
  if (project.evidencias.estadoNucleo) {
    return (await estadoEvidencias(project)).catalogo.map(p => ({ code: p.code, comuna: p.commune, tipo: p.type, direccion: p.address }));
  }
  const archivo = path.join(process.cwd(), 'src', 'evidencias-assets', project.evidencias.datos, 'catalogue.json');
  return (JSON.parse(readFileSync(archivo, 'utf8')) as Punto[])
    .map(p => ({ code: p.code, comuna: p.commune, tipo: p.type, direccion: p.address }));
}

/** A project's executive panel (?p=<slug>; without it, DPR Antofagasta's, as before projects were separated). */
export async function GET(req: NextRequest) {
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  const session = cookie ? decodeIntranetSession(cookie) : null;
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const project = getProject(req.nextUrl.searchParams.get('p') ?? PROYECTO_EVIDENCIAS_LEGADO);
  if (!project?.panel) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  // Management only; an external account never, even if it is in a staff list by mistake.
  if (!hasProjectRole(session.email, project.slug, 'gestion') || (await esCuentaExterna(session.email))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  try {
    // The phones' heartbeats are a side list: if they cannot be read the panel still shows the office summary.
    const [snapshot, telefonos, lista] = await Promise.all([getPanelSnapshot(project), listarLatidos(project).catch(() => []), puntos(project)]);
    // The libro de comunicaciones has its own page («Comunicaciones»); the panel only shows deadlines, open facts,
    // instructions and MOP acts, by folio and date, without their content (E2.7).
    const sinLibro = snapshot ? (({ libro: _libro, sso, senalizacion, ...resto }) => (void _libro, {
      ...resto,
      // Prevention in the panel: figures only; the events themselves are in «Prevención».
      sso: sso ? { ...sso, eventos: [] } : sso,
      // Signage in the panel: the open worksites with their status and observations; records and photos are in «Señalización».
      senalizacion: senalizacion ? {
        ...senalizacion,
        planes: senalizacion.planes.filter(p => !p.cerrado).map(p => ({ ...p, registros: [], versiones: [], atr: [] })),
      } : senalizacion,
    }))(snapshot) : snapshot;
    const libro = snapshot?.libro ? resumenLibroPanel(snapshot.libro) : null;
    return NextResponse.json({ snapshot: sinLibro, puntos: lista, telefonos, libro }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'panel unavailable' }, { status: 500 });
  }
}
