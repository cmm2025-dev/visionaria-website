import { NextRequest, NextResponse } from 'next/server';
import { decodeIntranetSession, isIntranetAdmin, isStaffEmail, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { projectsFor } from '@/lib/projects';
import { esCuentaExterna } from '@/lib/evidenciasAuth';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  const session = cookie ? decodeIntranetSession(cookie) : null;
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const locale = req.nextUrl.searchParams.get('locale') === 'en' ? 'en' : 'es';
  return NextResponse.json({
    email: session.email,
    isAdmin: isIntranetAdmin(session.email),
    /**
     * Outside staff (an external contractor) only sees its project modules, never the staff content. An account a
     * registry lists as external counts as such even with a company email (permissions by role, never by domain).
     */
    externo: !isStaffEmail(session.email) || (await esCuentaExterna(session.email)),
    projects: await projectsFor(session.email, locale),
  });
}
