import { NextRequest, NextResponse } from 'next/server';
import { decodeIntranetMagicLink, encodeIntranetSession, isStaffEmail, safeIntranetNext, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { PROJECTS } from '@/lib/projects';
import { personaVigente, registroExterno } from '@/lib/personas';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token');
  const payload = token ? decodeIntranetMagicLink(token) : null;

  // Re-check the domain at verify time too, not just at request time -- defense in depth in
  // case a token is ever minted or replayed outside the request flow above.
  // An account a registry lists with an external role goes by that registry only, whatever its domain.
  const puedeEntrar = async (email: string) => {
    const externo = await registroExterno(email, PROJECTS.map(p => p.slug));
    if (externo.registrado) return externo.vigente;
    if (isStaffEmail(email)) return true;
    for (const p of PROJECTS) if (await personaVigente(p.slug, email)) return true;
    return false;
  };
  if (!payload || !(await puedeEntrar(payload.email))) {
    return NextResponse.redirect(new URL('/es/intranet?error=1', req.nextUrl.origin));
  }

  const cookieValue = encodeIntranetSession({ email: payload.email, issuedAt: Date.now() });
  const destino = safeIntranetNext(payload.next, payload.locale) ?? `/${payload.locale}/intranet`;
  const res = NextResponse.redirect(new URL(destino, req.nextUrl.origin));
  res.cookies.set(INTRANET_SESSION_COOKIE, cookieValue, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 8,
  });
  return res;
}
