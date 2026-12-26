import { NextRequest, NextResponse } from 'next/server';
import { decodeIntranetSession, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { getProject, hasProjectRole } from '@/lib/projects';
import { evidenciasRoot, rutaActual } from '@/lib/dropboxServer';
import { esCuentaExterna } from '@/lib/evidenciasAuth';

export const runtime = 'nodejs';

/**
 * Opens a photo of the panel in Dropbox. For a project whose root goes by id, the stored path does not carry the
 * folder's name: the server asks Dropbox where the file is now and sends the browser there, so the link works after
 * moving or renaming the folder. Management and people administrators, never an external account.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  const session = cookie ? decodeIntranetSession(cookie) : null;
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const project = getProject(slug);
  if (!project?.evidencias) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  // Management, and the project's people administrators for the incident photos of «Prevención»; never an external account.
  if (!(hasProjectRole(session.email, project.slug, 'gestion') || hasProjectRole(session.email, project.slug, 'personas')) || (await esCuentaExterna(session.email))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const ruta = req.nextUrl.searchParams.get('ruta') ?? '';
  const raiz = evidenciasRoot(project);
  if (!raiz || !ruta.startsWith(`${raiz}/`) || ruta.includes('..') || ruta.length > 400) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  try {
    const actual = await rutaActual(project, ruta);
    if (!actual) return NextResponse.json({ error: 'La foto ya no está en Dropbox.' }, { status: 404 });
    const i = actual.lastIndexOf('/');
    return NextResponse.redirect(`https://www.dropbox.com/home${encodeURI(actual.slice(0, i))}?preview=${encodeURIComponent(actual.slice(i + 1))}`);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'dropbox_unavailable' }, { status: 503 });
  }
}
