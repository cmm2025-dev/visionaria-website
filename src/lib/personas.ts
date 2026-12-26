import { readFileSync } from 'fs';
import { put, get, BlobNotFoundError } from '@vercel/blob';

/**
 * «Personas del proyecto»: who works in a project beyond the staff env-var lists, with the minimum personal data the
 * contract allows (name, title, email, company, role, comuna) and how long the access lasts. It is how an external
 * fiber contractor gets an Intranet account: the Intranet accepts a non-staff email only while it is listed here,
 * active and within its date. It lives in the private Blob store, one JSON per project, edited from the project's
 * «Personas del proyecto» page by the people the project names as its administrators.
 */

export type RolPersona = 'contratista_fo' | 'inspector_fo' | 'oficina' | 'terreno_externo';

export const ROL_PERSONA_LABEL: Record<RolPersona, string> = {
  contratista_fo: 'Contratista de fibra (registra la ejecución)',
  inspector_fo: 'Inspector de fibra (registra la inspección)',
  oficina: 'Oficina (Administrador de Contrato o Ingeniería)',
  terreno_externo: 'Terreno externo (supervisor de un subcontrato: captura y envía el parte diario de sus zonas)',
};

/** Roles that make an account external everywhere, even with a company email (permissions by role, never by domain). */
export const ROLES_EXTERNOS: RolPersona[] = ['terreno_externo'];

export interface Persona {
  email: string;
  nombre: string;
  cargo: string;
  empresa: string;
  roles: RolPersona[];
  comunas: string[];
  /** Last day the access is valid (YYYY-MM-DD, Chile); null = no end date. */
  vigenteHasta: string | null;
  activo: boolean;
}

const EMPRESA = 'Sistemas de Seguridad y Tecnología SpA (Sistesa SpA)';
/** What the project starts with until someone saves the list (decision of 06-11-2026: the JP inspects for now). */
const SEMILLA: Record<string, Persona[]> = {
  'dpr-antofagasta': [{
    email: 'jp_anf@visionaria.cl', nombre: 'JP técnico', cargo: 'Jefe de proyecto técnico', empresa: EMPRESA,
    roles: ['inspector_fo'], comunas: ['Antofagasta', 'Calama', 'Tocopilla'], vigenteHasta: null, activo: true,
  }],
};

const ruta = (slug: string) => `intranet/proyectos/${slug}/personas.json`;

/**
 * Local test runs only (tools/pruebas-aislamiento): with no Blob store and outside Vercel, the registry can come from a
 * JSON file ({ "<slug>": Persona[] }). A deployment always has the store, so this never applies there.
 */
function personasDePrueba(slug: string): Persona[] | null {
  const archivo = process.env.PERSONAS_PRUEBA_ARCHIVO;
  if (!archivo || process.env.BLOB_READ_WRITE_TOKEN || process.env.VERCEL) return null;
  try {
    const data = JSON.parse(readFileSync(archivo, 'utf8')) as Record<string, Persona[]>;
    return Array.isArray(data[slug]) ? data[slug] : [];
  } catch {
    return null;
  }
}

// The last list read from the store, to ride out a short outage. The registry decides who is external: if it cannot be
// read and there is no recent copy, the answer is an error (deny), never «nobody is registered» (which would treat an
// external account with a company address as staff).
const ultimas = new Map<string, { personas: Persona[]; leida: number }>();
const TOLERANCIA_MS = 10 * 60_000;

export async function getPersonas(slug: string): Promise<Persona[]> {
  const prueba = personasDePrueba(slug);
  if (prueba) return prueba;
  if (!process.env.BLOB_READ_WRITE_TOKEN) return SEMILLA[slug] ?? [];
  try {
    const res = await get(ruta(slug), { access: 'private', useCache: false });
    // Not there yet (nobody saved a list): the seed. Anything else that is not a list is a failure.
    if (!res) return SEMILLA[slug] ?? [];
    if (res.statusCode !== 200) throw new Error(`estado ${res.statusCode}`);
    const data = await new Response(res.stream).json();
    if (!Array.isArray(data)) throw new Error('contenido no válido');
    ultimas.set(slug, { personas: data, leida: Date.now() });
    return data;
  } catch (error) {
    if (error instanceof BlobNotFoundError) return SEMILLA[slug] ?? [];
    const previa = ultimas.get(slug);
    if (previa && Date.now() - previa.leida < TOLERANCIA_MS) return previa.personas;
    console.error(`personas ${slug}: no se pudo leer el registro (${error instanceof Error ? error.message : error}); se niega el acceso.`);
    throw new Error('El registro de personas no está disponible.');
  }
}

export async function savePersonas(slug: string, personas: Persona[]): Promise<void> {
  ultimas.delete(slug);
  await put(ruta(slug), JSON.stringify(personas), { access: 'private', contentType: 'application/json', allowOverwrite: true });
}

export function hoyChile(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
}

export function estaVigente(p: Persona, hoy = hoyChile()): boolean {
  return p.activo && p.roles.length > 0 && (!p.vigenteHasta || hoy <= p.vigenteHasta);
}

export async function personaVigente(slug: string, email: string): Promise<Persona | null> {
  const target = email.trim().toLowerCase();
  const p = (await getPersonas(slug)).find(x => x.email === target);
  return p && estaVigente(p) ? p : null;
}

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** Checks and normalizes a list sent from the page; the message says what is wrong, in Spanish, for the page. */
export function validarPersonas(input: unknown, comunas: string[], permitidos: RolPersona[]): { personas: Persona[] } | { error: string } {
  if (!Array.isArray(input)) return { error: 'La lista no es válida.' };
  const vistos = new Set<string>();
  const out: Persona[] = [];
  for (const [i, raw] of input.entries()) {
    const x = raw as Partial<Persona>;
    const email = String(x.email ?? '').trim().toLowerCase();
    const fila = `Fila ${i + 1}`;
    if (!EMAIL.test(email) || email.length > 254) return { error: `${fila}: el correo no es válido.` };
    if (vistos.has(email)) return { error: `${fila}: ${email} está repetido.` };
    vistos.add(email);
    const nombre = String(x.nombre ?? '').trim(), cargo = String(x.cargo ?? '').trim(), empresa = String(x.empresa ?? '').trim();
    if (!nombre || !cargo || !empresa) return { error: `${fila}: faltan nombre, cargo o empresa.` };
    if ([nombre, cargo, empresa].some(s => s.length > 120)) return { error: `${fila}: un texto es demasiado largo.` };
    const roles = (Array.isArray(x.roles) ? x.roles : []).filter((r): r is RolPersona => permitidos.includes(r as RolPersona));
    const com = (Array.isArray(x.comunas) ? x.comunas : []).filter(c => comunas.includes(String(c))).map(String);
    if (!roles.length) return { error: `${fila}: elige al menos un rol.` };
    if (!com.length) return { error: `${fila}: elige al menos una zona o comuna.` };
    if (roles.some(r => ROLES_EXTERNOS.includes(r)) && !x.vigenteHasta) {
      return { error: `${fila}: un externo necesita la fecha de término de su subcontrato.` };
    }
    const vigenteHasta = x.vigenteHasta ? String(x.vigenteHasta) : null;
    if (vigenteHasta && !/^\d{4}-\d{2}-\d{2}$/.test(vigenteHasta)) return { error: `${fila}: la fecha de término no es válida.` };
    out.push({ email, nombre, cargo, empresa, roles, comunas: com, vigenteHasta, activo: x.activo !== false });
  }
  return { personas: out };
}

/**
 * Whether a project's registry lists this email with an external role, in date or not. Such an account is external
 * everywhere: it never reads staff content nor gets internal notices, even with a company email, and once out of date
 * it cannot sign in at all.
 */
export async function registroExterno(email: string, slugs: string[]): Promise<{ registrado: boolean; vigente: boolean }> {
  const target = email.trim().toLowerCase();
  let registrado = false, vigente = false;
  for (const slug of slugs) {
    const p = (await getPersonas(slug)).find(x => x.email === target);
    if (p && p.roles.some(r => ROLES_EXTERNOS.includes(r))) {
      registrado = true;
      if (estaVigente(p)) vigente = true;
    }
  }
  return { registrado, vigente };
}
