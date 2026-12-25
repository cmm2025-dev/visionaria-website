import { NextRequest, NextResponse } from 'next/server';
import { decodeIntranetSession, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { getProject, hasProjectRole, type Project } from '@/lib/projects';
import { esCuentaExterna } from '@/lib/evidenciasAuth';
import { getPanelSnapshot } from '@/lib/panelStore';
import { evidenciasRoot, raizSegura, subirArchivoNuevo } from '@/lib/dropboxServer';
import { solicitudFirmada } from '@/lib/libroSolicitudes';

export const runtime = 'nodejs';

/**
 * «Comunicaciones» (Costa Arauco, E2.4): the libro de comunicaciones for management. GET reads it from the summary the
 * office service pushes (the office database is never exposed). POST leaves a signed request in the project's queue:
 * the service applies it, or refuses it, in its next cycle, and the result comes back in the summary.
 */

type Acceso = { email: string; project: Project & { comunicaciones: { cola: string } } };

async function acceso(req: NextRequest, slug: string): Promise<Acceso | NextResponse> {
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  const session = cookie ? decodeIntranetSession(cookie) : null;
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const project = getProject(slug);
  if (!project?.comunicaciones || !project.panel) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  // Management only; an external account never, even if it is in a staff list by mistake (rule 12).
  if (!hasProjectRole(session.email, project.slug, 'gestion') || (await esCuentaExterna(session.email))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return { email: session.email.trim().toLowerCase(), project: project as Acceso['project'] };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await acceso(req, (await params).slug);
  if (a instanceof NextResponse) return a;
  try {
    const snapshot = await getPanelSnapshot(a.project);
    return NextResponse.json({
      proyecto: a.project.name,
      email: a.email,
      generado: snapshot?.generado ?? null,
      libro: snapshot?.libro ?? null,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'unavailable' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await acceso(req, (await params).slug);
  if (a instanceof NextResponse) return a;
  if (req.headers.get('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const clave = process.env[a.project.panel!.tokenEnv] ?? '';
  if (clave.length < 32) return NextResponse.json({ error: 'El proyecto no tiene su token del panel: no se pueden firmar solicitudes.' }, { status: 503 });
  const raiz = evidenciasRoot(a.project);
  if (!raiz || !(await raizSegura(a.project))) return NextResponse.json({ error: 'La carpeta del proyecto no está disponible.' }, { status: 503 });
  let solicitud: Record<string, unknown>;
  try {
    const entrada = (await req.json()) as Record<string, unknown>;
    solicitud = solicitudFirmada(entrada ?? {}, a.email, clave);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Solicitud no válida.' }, { status: 400 });
  }
  const sello = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const ruta = `${raiz}/${a.project.comunicaciones.cola.replace(/^\/+|\/+$/g, '')}/${sello}_${solicitud.id}.json`;
  try {
    await subirArchivoNuevo(a.project, ruta, JSON.stringify(solicitud, null, 1));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'dropbox_unavailable' }, { status: 503 });
  }
  return NextResponse.json({ ok: true, id: solicitud.id }, { headers: { 'Cache-Control': 'no-store' } });
}
