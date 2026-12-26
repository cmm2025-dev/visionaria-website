import { NextRequest, NextResponse } from 'next/server';
import { decodeIntranetSession, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { getProject, hasProjectRole, type Project, type ProjectRole } from '@/lib/projects';
import { esCuentaExterna } from '@/lib/evidenciasAuth';
import { evidenciasRoot, raizSegura, subirArchivoNuevo } from '@/lib/dropboxServer';
import { solicitudFirmada } from '@/lib/libroSolicitudes';

/**
 * Shared by the Intranet pages that write to the office service through the libro's queue («Comunicaciones»,
 * «Prevención»): who may use them (by role, never by domain; never an external account), and the signed request.
 */

export type ConCola = Project & { comunicaciones: { cola: string } };

export async function accesoCola(req: NextRequest, slug: string, roles: ProjectRole[]): Promise<{ email: string; project: ConCola } | NextResponse> {
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  const session = cookie ? decodeIntranetSession(cookie) : null;
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const project = getProject(slug);
  if (!project?.comunicaciones || !project.panel) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if (!roles.some(r => hasProjectRole(session.email, project.slug, r)) || (await esCuentaExterna(session.email))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return { email: session.email.trim().toLowerCase(), project: project as ConCola };
}

/** Signs the request with the project's panel token and leaves it in the queue with the technical account. */
export async function enviarACola(req: NextRequest, a: { email: string; project: ConCola }, permitidas: string[],
  preparar?: (entrada: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<NextResponse> {
  if (req.headers.get('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const clave = process.env[a.project.panel!.tokenEnv] ?? '';
  if (clave.length < 32) return NextResponse.json({ error: 'El proyecto no tiene su token del panel: no se pueden firmar solicitudes.' }, { status: 503 });
  const raiz = evidenciasRoot(a.project);
  if (!raiz || !(await raizSegura(a.project))) return NextResponse.json({ error: 'La carpeta del proyecto no está disponible.' }, { status: 503 });
  let solicitud: Record<string, unknown>;
  try {
    const entrada = ((await req.json()) ?? {}) as Record<string, unknown>;
    if (!permitidas.includes(String(entrada.accion))) throw new Error('Acción desconocida.');
    solicitud = solicitudFirmada(preparar ? await preparar(entrada) : entrada, a.email, clave);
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
