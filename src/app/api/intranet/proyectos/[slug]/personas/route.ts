import { NextRequest, NextResponse } from 'next/server';
import { decodeIntranetSession, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { getProject, projectRoles, PROJECTS } from '@/lib/projects';
import { esCuentaExterna } from '@/lib/evidenciasAuth';
import { isIntranetAdmin } from '@/lib/session';
import { getPersonas, savePersonas, validarPersonas, ROL_PERSONA_LABEL, ROLES_EXTERNOS } from '@/lib/personas';

export const runtime = 'nodejs';

/** Only the project's administrators of «Personas del proyecto» (and the Intranet admins) read or change the list. */
async function admin(req: NextRequest, slug: string) {
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  const session = cookie ? decodeIntranetSession(cookie) : null;
  const project = getProject(slug);
  if (!session || !project) return { error: NextResponse.json({ error: 'unauthenticated' }, { status: 401 }) };
  // Never an external account, even if it is in a list by mistake (as in the other management routes).
  if (!projectRoles(session.email, project).includes('personas') || (await esCuentaExterna(session.email))) return { error: NextResponse.json({ error: 'forbidden' }, { status: 403 }) };
  return { project, email: session.email };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const a = await admin(req, slug);
  if ('error' in a) return a.error;
  const roles = Object.fromEntries(a.project.rolesPersonas.map(r => [r, ROL_PERSONA_LABEL[r]]));
  return NextResponse.json({ proyecto: a.project.name, personas: await getPersonas(slug), roles, comunas: a.project.comunas },
    { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const a = await admin(req, slug);
  if ('error' in a) return a.error;
  if (req.headers.get('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'El contenido no es válido.' }, { status: 400 });
  }
  const r = validarPersonas((body as { personas?: unknown })?.personas, a.project.comunas, a.project.rolesPersonas);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  // An external role removes every other role in every project (rule 12). A project's people administrator must not
  // be able to do that to an Intranet administrator, a people administrator or the management of any project.
  const protegido = r.personas.find(p => p.roles.some(x => ROLES_EXTERNOS.includes(x)) && (isIntranetAdmin(p.email)
    || PROJECTS.some(pr => pr.adminPersonas.includes(p.email) || projectRoles(p.email, pr).includes('gestion'))));
  if (protegido) return NextResponse.json({ error: `${protegido.email} administra o gestiona un proyecto: no puede registrarse como externo.` }, { status: 400 });
  await savePersonas(slug, r.personas);
  console.info(`personas ${slug}: ${r.personas.length} guardadas por ${a.email}`);
  return NextResponse.json({ personas: r.personas });
}
