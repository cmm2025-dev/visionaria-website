import { NextRequest } from 'next/server';
import { decodeIntranetSession, INTRANET_SESSION_COOKIE } from '@/lib/session';
import { hasProjectRole, PROJECTS, type Project } from '@/lib/projects';
import { personaVigente, registroExterno, ROLES_EXTERNOS, type Persona } from '@/lib/personas';

export function sessionEmail(req: NextRequest): string | null {
  const cookie = req.cookies.get(INTRANET_SESSION_COOKIE)?.value;
  return (cookie ? decodeIntranetSession(cookie) : null)?.email ?? null;
}

/**
 * Whether any project's registry lists this email with an external role. Permissions go by role, never by domain:
 * such an account gets no staff role anywhere, even if its email is also in a staff list by mistake.
 */
export async function esCuentaExterna(email: string): Promise<boolean> {
  return (await registroExterno(email, PROJECTS.map(p => p.slug))).registrado;
}

/** Field staff or management of this project, and not an external account: the whole app and a Dropbox token. */
async function completo(email: string, project: Project): Promise<boolean> {
  if (!(hasProjectRole(email, project.slug, 'tecnico') || hasProjectRole(email, project.slug, 'gestion'))) return false;
  return !(await esCuentaExterna(email));
}

/**
 * Field staff and management (directors, Gestión y control, who always see everything). Only they get a Dropbox token:
 * the browser then uploads straight to Dropbox, which reaches the whole project folder.
 */
export async function requireEvidenciasTech(req: NextRequest, project: Project): Promise<string | null> {
  const email = sessionEmail(req);
  return email && (await completo(email, project)) ? email : null;
}

export interface AccesoEvidencias {
  email: string;
  /** Terreno or Gestión y control: the whole app and a Dropbox token. */
  completo: boolean;
  /** A subcontractor's field supervisor: captures and sends in its zones only, through one-file upload links. */
  externo: boolean;
  /** «Personas del proyecto» entry (company, roles and zones), if any. */
  persona: Persona | null;
}

/**
 * Who may open a project's Evidencias app at all: staff with a field or management role in it, or someone its people
 * registry lists, active and in date, with a role this project gives. A fiber-quality account sees just «Calidad de
 * fibra»; a «terreno_externo» captures the parte diario of its zones.
 */
export async function accesoEvidencias(req: NextRequest, project: Project): Promise<AccesoEvidencias | null> {
  const email = sessionEmail(req);
  if (!email) return null;
  const pleno = await completo(email, project);
  const registrada = await personaVigente(project.slug, email);
  const persona = registrada && registrada.roles.some(r => project.rolesPersonas.includes(r)) ? registrada : null;
  const externo = !pleno && !!persona?.roles.some(r => ROLES_EXTERNOS.includes(r) && project.rolesPersonas.includes(r));
  if (!pleno && !persona) return null;
  return { email, completo: pleno, externo, persona };
}
