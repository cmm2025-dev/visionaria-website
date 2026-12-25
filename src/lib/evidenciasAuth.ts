import { NextRequest } from 'next/server';
import { decodeIntranetSession, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { hasProjectRole, type Project } from '@/lib/projects';
import { personaVigente, type Persona } from '@/lib/personas';

function sessionEmail(req: NextRequest): string | null {
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  return (cookie ? decodeIntranetSession(cookie) : null)?.email ?? null;
}

/** Field staff or management of this project: the whole app and a Dropbox token. */
function completo(email: string, project: Project): boolean {
  return hasProjectRole(email, project.slug, 'tecnico') || hasProjectRole(email, project.slug, 'gestion');
}

/**
 * Field staff and management (directors, Gestión y control, who always see everything). Only they get a Dropbox token:
 * the browser then uploads straight to Dropbox, which reaches the whole project folder.
 */
export function requireEvidenciasTech(req: NextRequest, project: Project): string | null {
  const email = sessionEmail(req);
  return email && completo(email, project) ? email : null;
}

export interface AccesoEvidencias {
  email: string;
  /** Terreno or Gestión y control: the whole app and a Dropbox token. */
  completo: boolean;
  /** «Personas del proyecto» entry (fiber quality roles and comunas), if any. */
  persona: Persona | null;
}

/**
 * Who may open a project's Evidencias app at all: staff with a field or management role in it, or someone its people
 * registry lists (an outside fiber contractor, an inspector). A registry-only person sees just «Calidad de fibra».
 */
export async function accesoEvidencias(req: NextRequest, project: Project): Promise<AccesoEvidencias | null> {
  const email = sessionEmail(req);
  if (!email) return null;
  const pleno = completo(email, project);
  const persona = await personaVigente(project.slug, email);
  if (!pleno && !persona) return null;
  return { email, completo: pleno, persona };
}
