import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { Resend } from 'resend';
import { put, get } from '@vercel/blob';
import { encodeIntranetMagicLink, isStaffEmail, safeIntranetNext } from '@/lib/session';
import { PROJECTS } from '@/lib/projects';
import { personaVigente, registroExterno } from '@/lib/personas';

/**
 * Staff by domain, or an outside person a project lists in «Personas del proyecto», active and in date. An account a
 * registry lists with an external role is external even with a company email: out of date, it cannot sign in.
 */
async function puedeEntrar(email: string): Promise<boolean> {
  const externo = await registroExterno(email, PROJECTS.map(p => p.slug));
  if (externo.registrado) return externo.vigente;
  if (isStaffEmail(email)) return true;
  for (const p of PROJECTS) if (await personaVigente(p.slug, email)) return true;
  return false;
}

export const runtime = 'nodejs';

const ESPERA_MS = 60_000;

/**
 * One sign-in e-mail per address per minute: without it anyone could flood a person's inbox and use up the mail quota,
 * which would lock everybody out. Kept in the private store by the address's hash; if the store fails, the e-mail goes.
 */
async function reciente(email: string): Promise<boolean> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return false;
  const ruta = `intranet/ingresos/${createHash('sha256').update(email).digest('hex').slice(0, 40)}.json`;
  try {
    const res = await get(ruta, { access: 'private', useCache: false }).catch(() => null);
    if (res?.statusCode === 200) {
      const { enviado } = (await new Response(res.stream).json()) as { enviado?: number };
      if (typeof enviado === 'number' && Date.now() - enviado < ESPERA_MS) return true;
    }
    await put(ruta, JSON.stringify({ enviado: Date.now() }), { access: 'private', contentType: 'application/json', allowOverwrite: true });
  } catch (error) {
    console.error('intranet/auth/request: no se pudo revisar el límite de envíos', error);
  }
  return false;
}

function isValidEmail(e: string): boolean {
  return e.length <= 254 && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(e);
}

/**
 * Requests an intranet sign-in email. Always responds the same way regardless of whether the
 * address is a recognized staff domain, so this endpoint can't be used to probe for one.
 */
export async function POST(req: NextRequest) {
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const email = String(body.email ?? '').trim().toLowerCase();
  const locale = body.locale === 'en' ? 'en' : 'es';
  const next = safeIntranetNext(body.next, locale);

  if (!isValidEmail(email)) {
    return NextResponse.json({ error: 'invalid_email' }, { status: 400 });
  }

  if ((await puedeEntrar(email)) && !(await reciente(email))) {
    try {
      const token = encodeIntranetMagicLink({ email, locale, next });
      // The link's host is fixed by configuration where it is set, never taken from the request (a forged Host header
      // would otherwise put an attacker's site in a real sign-in e-mail).
      const origen = (process.env.SITIO_URL ?? '').trim().replace(/\/+$/, '') || req.nextUrl.origin;
      const magicUrl = `${origen}/api/intranet/auth/verify?token=${encodeURIComponent(token)}`;

      const apiKey = process.env.RESEND_API_KEY;
      if (apiKey) {
        const resend = new Resend(apiKey);
        const subject = locale === 'en' ? 'Your Visionaria intranet sign-in link' : 'Tu enlace de acceso a la Intranet Visionaria';
        const greeting = locale === 'en'
          ? `Click the button below to sign in to the Visionaria staff intranet. This link expires in 15 minutes and can only be used once.`
          : `Haz clic en el botón para acceder a la Intranet de personal Visionaria. Este enlace expira en 15 minutos y solo se puede usar una vez.`;
        const cta = locale === 'en' ? 'Sign in' : 'Iniciar sesión';
        await resend.emails.send({
          from: process.env.CONTACT_FROM_EMAIL ?? 'Intranet Visionaria <onboarding@resend.dev>',
          to: [email],
          subject,
          text: `${greeting}\n\n${magicUrl}`,
          html: `
            <div style="font-family:sans-serif;max-width:480px">
              <p style="color:#222">${greeting}</p>
              <p style="text-align:center;margin:24px 0">
                <a href="${magicUrl}" style="background:#F09422;color:#1E1B18;font-weight:600;padding:12px 28px;border-radius:999px;text-decoration:none;display:inline-block">${cta}</a>
              </p>
              <p style="color:#888;font-size:12px">${magicUrl}</p>
            </div>
          `,
        });
      } else {
        console.error('RESEND_API_KEY not set — intranet magic link email not sent');
      }
    } catch (err) {
      console.error('intranet/auth/request failed', err);
      // Fall through to the generic response below regardless — never leak whether it worked.
    }
  }

  return NextResponse.json({ ok: true });
}
