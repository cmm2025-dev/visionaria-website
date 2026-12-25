import { isIntranetAdmin, emailInAllowlists } from '@/lib/session';
import { personaVigente, registroExterno, ROLES_EXTERNOS, type RolPersona } from '@/lib/personas';

/**
 * Projects the Intranet groups its tools under. Each project gets its own mini-site at
 * /intranet/proyectos/<slug>, visible only to its members, with the modules each member's role allows.
 *
 * Membership lives in env vars (comma- or semicolon-separated emails), one list per role. A role may name
 * several vars so a project can keep a legacy list while moving to its own. Intranet admins get the
 * management role on every project; field work (which uploads under their name) still needs the list.
 *
 * To add a project: add an entry below and create its PROYECTO_<CODIGO>_<ROL> vars in Vercel. A project with field
 * work also gets an `evidencias` block (its own Evidencias app at /api/evidencias/p/<slug>/app, its data folder, its
 * Dropbox folders) and, with an executive panel, a `panel` block (its own ingest token and encrypted store).
 * docs/arquitectura-control-y-seguimiento.md walks through it.
 */

export type ProjectRole = 'tecnico' | 'gestion' | 'calidad' | 'personas' | 'terreno_externo';

export const ROLE_LABEL: Record<ProjectRole, string> = {
  tecnico: 'Terreno',
  gestion: 'Gestión y control',
  calidad: 'Calidad de fibra',
  personas: 'Personas del proyecto',
  terreno_externo: 'Terreno externo',
};

export interface ProjectModule {
  id: string;
  title: string;
  description: string;
  href: string;
  /** Standalone page served by a route handler (opens with a full navigation, not client routing). */
  standalone?: boolean;
  roles: ProjectRole[];
}

export interface Project {
  slug: string;
  code: string;
  name: string;
  summary: string;
  details: string[];
  status: string;
  /** Env-var allowlists per role. «calidad» comes from the project's people registry (src/lib/personas.ts). */
  members: Partial<Record<ProjectRole, string[]>>;
  /** Who administers «Personas del proyecto» (besides the Intranet admins). */
  adminPersonas: string[];
  /**
   * Roles «Personas del proyecto» may give in this project. The fiber roles (DPR) give the project role «calidad»;
   * «terreno_externo» (a subcontractor's field supervisor) gives the project role of the same name.
   */
  rolesPersonas: RolPersona[];
  comunas: string[];
  modules: ProjectModule[];
  evidencias?: EvidenciasConfig;
  panel?: PanelConfig;
}

/** One activity of the parte diario: its label and file slug mirror the planilla's «Listas» sheet. */
export type Actividad = [label: string, slug: string, tipo: 'Etapa' | 'Novedad'];

/** One guided shot of a stage. A «documento» (a PDF, an OTDR file, a video) is listed as a reminder, not taken. */
export interface Toma { codigo: string; label: string; tipo?: 'foto' | 'documento' }

/** One stage of a kind of location, with its guided shots. Its label is the planilla's «Hecho» text. */
export interface Etapa { codigo: string; label: string; tomas: Toma[] }

/**
 * Capture by stages (Costa Arauco): the stages depend on the kind of location (catalogue «grupo»), each stage has its
 * guided shots, and photos are named <prefijo>-<ubicación>-<etapa>-<AAAAMMDD>-<hhmmss>-<n>.<ext> inside
 * <raíz>/<carpetaFotos>/[_PILOTO_CAPTURA/]<zona>/<ubicación>/<etapa>/. Without it the app works as for DPR.
 */
export interface CapturaPorEtapas {
  prefijo: string;
  /** Photos folder, relative to the root (Costa Arauco: Nucleo/Fotos, CAR-01-ES-003 §3.4). */
  carpetaFotos: string;
  etapas: Record<string, Etapa[]>;
}

/** The parte diario activities of a project that captures by stages: every stage, once, as an «Etapa». */
export function actividadesDeEtapas(c: CapturaPorEtapas): Actividad[] {
  const vistas = new Set<string>();
  return Object.values(c.etapas).flat().filter(e => !vistas.has(e.label) && vistas.add(e.label)).map(e => [e.label, e.codigo.toLowerCase(), 'Etapa']);
}

/**
 * A project's Evidencias app. Settings that change per deployment are read from env vars, by the names given here, so
 * DPR keeps its original EVIDENCIAS_* vars and a new project uses its own PROYECTO_<CODIGO>_* vars.
 */
export interface EvidenciasConfig {
  /**
   * DPR's app is served at /api/evidencias/* with the storage names phones already have; every other project at
   * /api/evidencias/p/<slug>/*, with its own names on the phone, so one phone can work for two projects.
   */
  legado?: boolean;
  /** Folder under src/evidencias-assets with catalogue.json, levantamiento.json and fibra_<Comuna>.json. */
  datos: string;
  actividades: Actividad[];
  ejecutores: string[];
  /** Offers the «Levantamiento» screen (needs levantamiento.json in the data folder). */
  levantamiento: boolean;
  /** Comunas with a fiber survey (fibra_<Comuna>.json in the data folder); empty for none. */
  fibraComunas: string[];
  /**
   * Dropbox root the app shows before the config arrives. With `env.raizId` it is only a label: every path starts with
   * it, and the server and the app swap it for the root's fixed Dropbox id before calling Dropbox.
   */
  raizPorDefecto: string;
  /** What the app calls a zone («Comuna» in DPR, «Frente» in Costa Arauco) and the hint of the location search. */
  etiquetaZona: string;
  ejemploPunto: string;
  /** Who sees everything in the app («Por ubicar» points included), besides management. */
  verTodo: string[];
  /** Capture by stages with guided shots and the project's own photo names (see CapturaPorEtapas). */
  capturaPorEtapas?: CapturaPorEtapas;
  /** Dropbox folders the app and the server never read or write, whatever the configuration says. */
  rutasProhibidas?: string[];
  /**
   * No phone ever holds a Dropbox credential: every upload, staff included, goes through a one-file link the server
   * issues after checking the role, company and zone (Costa Arauco, CAR-01-ES-003 rule 13). The token route refuses.
   */
  soloEnlaces?: boolean;
  env: {
    /** Root by name (DPR). */
    raiz?: string;
    /**
     * Root by its fixed Dropbox id («id:…»), which survives moving or renaming the folder (Costa Arauco). Paths are
     * then kept relative to that root, so nothing stored ever depends on the folder's name or place.
     */
    raizId?: string;
    alias: string;
    piloto: string;
    colaParte: string;
    colaLevantamiento: string;
    verTodo: string;
    /**
     * The project's own Dropbox identity (Costa Arauco: a technical account that only reaches its folder). When set,
     * only these vars are used: never the company's shared app, which reaches everything.
     */
    dropbox?: { appKey: string; appSecret: string; refreshToken: string };
  };
}

/** A project's executive panel: the office service pushes its summary with this token, which also encrypts it. */
export interface PanelConfig {
  /** Env var with the ingest token (32+ characters), different for every project. */
  tokenEnv: string;
  /** DPR keeps the blob names it had before projects were separated. */
  legado?: boolean;
}

const foto = (codigo: string, label: string): Toma => ({ codigo, label });
const doc = (codigo: string, label: string): Toma => ({ codigo, label, tipo: 'documento' });

/** Costa Arauco's stages and guided shots per kind of location (CAR-01-ES-001 §4.1). */
const CAPTURA_CAR: CapturaPorEtapas = {
  prefijo: 'CAR',
  // Inside the app's folder, in the zone only its technical account reaches (CAR-01-ES-003 §3.4).
  carpetaFotos: 'Nucleo/Fotos',
  etapas: {
    captura: [
      { codigo: 'E00', label: 'Condición inicial', tomas: [foto('1', 'Orientación norte'), foto('2', 'Orientación sur'), foto('3', 'Orientación oriente'), foto('4', 'Orientación poniente'), foto('5', 'Empalme o luminaria existente'), foto('6', 'Calzada y berma'), foto('7', 'Daños preexistentes')] },
      { codigo: 'E01', label: 'Replanteo y autorización de trabajo en ruta', tomas: [foto('1', 'Autorización vigente'), foto('2', 'Señalización instalada'), foto('3', 'Replanteo')] },
      { codigo: 'E02', label: 'Mecánica de suelos', tomas: [foto('1', 'Toma de muestra'), doc('2', 'Certificado del laboratorio (PDF)')] },
      { codigo: 'E03', label: 'Excavación y fundación', tomas: [foto('1', 'Excavación'), foto('2', 'Armadura y pernos antes de hormigonar'), foto('3', 'Guía del hormigón'), foto('4', 'Probetas')] },
      { codigo: 'E04', label: 'Malla de puesta a tierra', tomas: [foto('1', 'Malla antes de tapar'), foto('2', 'Instrumento con la lectura (menos de 5 ohm)')] },
      { codigo: 'E05', label: 'Poste de 14 m', tomas: [foto('1', 'Izado'), foto('2', 'Aplomado'), foto('3', 'Canastillo y brazo (en NT)'), foto('4', 'Placa del poste')] },
      { codigo: 'E06', label: 'Canalización', tomas: [foto('1', 'Cañería galvanizada antes de tapar'), foto('2', 'Conduit antes de tapar'), foto('3', 'Cruces antes de tapar')] },
      { codigo: 'E07', label: 'Energía', tomas: [foto('1', 'Empalme o subestación'), foto('2', 'Tablero'), foto('3', 'Protecciones'), foto('4', 'Supresor'), foto('5', 'Número de medidor')] },
      { codigo: 'E08', label: 'Acometida de fibra', tomas: [foto('1', 'Derivación'), foto('2', 'Bandeja de empalme'), doc('3', 'Archivo OTDR')] },
      { codigo: 'E09', label: 'Montaje de equipos', tomas: [foto('1', 'Cámara'), foto('2', 'Cámara dual térmica (en NT)'), foto('3', 'Gabinetes'), foto('4', 'Respaldo eléctrico'), foto('5', 'Etiqueta con número de serie de cada equipo')] },
      { codigo: 'E10', label: 'Iluminación', tomas: [foto('1', 'Luminarias retiradas'), foto('2', 'Luminarias instaladas')] },
      { codigo: 'E11', label: 'Energización y pruebas', tomas: [foto('1', 'Prueba de autonomía de 6 horas'), doc('2', 'Video del punto en la plataforma'), doc('3', 'Protocolo firmado')] },
      { codigo: 'E12', label: 'Entrega', tomas: [foto('1', 'Punto terminado'), doc('2', 'As-built del punto'), foto('3', 'Observaciones del Inspector Fiscal cerradas')] },
    ],
    peaje: [
      { codigo: 'E00', label: 'Condición inicial por vía y sala técnica', tomas: [foto('1', 'Cada vía'), foto('2', 'Sala técnica')] },
      { codigo: 'E01', label: 'Tablero exclusivo y UPS de 10 kVA', tomas: [foto('1', 'Tablero exclusivo'), foto('2', 'UPS de 10 kVA')] },
      { codigo: 'E02', label: 'Postación y montaje por vía', tomas: [foto('1', 'Postación'), foto('2', 'Montaje por vía'), foto('3', 'Serie de cada lector')] },
      { codigo: 'E03', label: 'Cableado y comunicaciones', tomas: [foto('1', 'Cableado'), foto('2', 'Comunicaciones')] },
      { codigo: 'E04', label: 'Integración y prueba de lectura por vía', tomas: [foto('1', 'Prueba de lectura por vía (las patentes de prueba solo en el protocolo)'), doc('2', 'Protocolo de prueba')] },
    ],
    recinto: [
      { codigo: 'E00', label: 'Condición inicial y acta de disponibilidad', tomas: [foto('1', 'Condición inicial'), doc('2', 'Acta de disponibilidad')] },
      { codigo: 'E01', label: 'Habilitación del recinto', tomas: [foto('1', 'Obra civil'), foto('2', 'Resistencia al fuego'), foto('3', 'Climatización'), foto('4', 'Instalación eléctrica')] },
      { codigo: 'E02', label: 'Montaje de racks y equipos', tomas: [foto('1', 'Racks'), foto('2', 'Servidores y almacenamiento'), foto('3', 'Conmutación'), foto('4', 'Pantallas'), foto('5', 'Series de los equipos')] },
      { codigo: 'E03', label: 'Configuración y pruebas de conmutación', tomas: [foto('1', 'Pruebas de conmutación')] },
      { codigo: 'E04', label: 'Capacitación', tomas: [foto('1', 'Lista de asistencia')] },
    ],
  },
};

export const PROJECTS: Project[] = [
  {
    slug: 'dpr-antofagasta',
    code: 'DPR-ANF',
    name: 'DPR Antofagasta',
    summary: 'Cámaras y pórticos · 2026',
    details: ['Licitación 1604-4-LR25', 'Antofagasta · Calama · Tocopilla'],
    status: 'En ejecución',
    members: {
      tecnico: ['PROYECTO_DPR_ANF_TERRENO', 'EVIDENCIAS_TECH_EMAILS'],
      gestion: ['PROYECTO_DPR_ANF_GESTION', 'INTRANET_PANEL_EMAILS'],
    },
    adminPersonas: ['iandaur@visionaria.cl', 'rmartinez@visionaria.cl'],
    rolesPersonas: ['contratista_fo', 'inspector_fo', 'oficina'],
    comunas: ['Antofagasta', 'Calama', 'Tocopilla'],
    modules: [
      {
        id: 'evidencias',
        title: 'Evidencias de terreno',
        description: 'Fotos, protocolo de instalación, levantamiento DEC-020 y registro del parte diario.',
        href: '/api/evidencias/app',
        standalone: true,
        roles: ['tecnico', 'gestion', 'calidad'],
      },
      {
        id: 'personas',
        title: 'Personas del proyecto',
        description: 'Cuentas y roles de quienes trabajan en el proyecto, incluido el contratista de fibra, con su vigencia.',
        href: '/intranet/proyectos/dpr-antofagasta/personas',
        roles: ['personas'],
      },
      {
        id: 'panel',
        title: 'Panel ejecutivo · Parte diario',
        description: 'Avance por etapa, novedades y filas por corregir, en tiempo real.',
        href: '/intranet/proyectos/dpr-antofagasta/panel',
        roles: ['gestion'],
      },
    ],
    evidencias: {
      legado: true,
      datos: '',
      // Labels and slugs mirror the planilla de terreno (sheet «Listas», columns Hecho and Archivo): the planilla
      // rebuilds each photo name from them, so any drift here leaves the photo unmatched.
      actividades: [
        ['Excavación', 'excavacion', 'Etapa'], ['Hormigón', 'hormigon', 'Etapa'], ['Izaje', 'izaje', 'Etapa'], ['Grout', 'grout', 'Etapa'],
        ['Preempalme', 'preempalme', 'Etapa'], ['Conexión eléctrica', 'conexion', 'Etapa'], ['Montaje tecnología', 'montaje', 'Etapa'],
        ['Fusión FO', 'fusion', 'Etapa'], ['Operativo', 'operativo', 'Etapa'],
        ['Bloqueo', 'bloqueo', 'Novedad'], ['Accidente o incidente', 'incidente', 'Novedad'], ['Permiso o inspección', 'permiso', 'Novedad'],
        ['Interferencia', 'interferencia', 'Novedad'], ['Vecinos o comunidad', 'vecinos', 'Novedad'], ['Clima', 'clima', 'Novedad'],
        ['Material o equipo', 'material', 'Novedad'], ['Visita o reunión', 'visita', 'Novedad'], ['Otro', 'otro', 'Novedad'],
      ],
      ejecutores: ['Equipo propio', 'Cuadrilla OOCC propia', 'Contratista OOCC', 'Contratista fibra', 'Contratista eléctrico', 'Distribuidora', 'Otro'],
      levantamiento: true,
      fibraComunas: ['Antofagasta', 'Calama', 'Tocopilla'],
      raizPorDefecto: '/2026-DPR-ANF_OPERACIONES',
      etiquetaZona: 'Comuna',
      ejemploPunto: 'Ej. ANT-006 o Salvador Allende',
      // Iván Andaur assigns the survey.
      verTodo: ['iandaur@visionaria.cl'],
      env: {
        raiz: 'EVIDENCIAS_DROPBOX_ROOT',
        alias: 'EVIDENCIAS_DROPBOX_ALIAS',
        piloto: 'EVIDENCIAS_PILOT_MODE',
        colaParte: 'EVIDENCIAS_PARTE_COLA',
        colaLevantamiento: 'EVIDENCIAS_LEVANTAMIENTO_COLA',
        verTodo: 'EVIDENCIAS_VER_TODO_EMAILS',
      },
    },
    panel: { tokenEnv: 'PANEL_INGEST_TOKEN', legado: true },
  },
  {
    // Costa Arauco: CAR-01-ES-001 (the project on this architecture) and CAR-01-ES-003 (handoff). Its zones are the
    // three «frentes» of the contract; nothing here comes from DPR (rule 14 of the Sala).
    slug: 'costa-arauco',
    code: 'CAR',
    name: 'Costa Arauco',
    summary: 'Obras CCTV Etapa 1 · Ruta 160',
    details: ['Contrato SCCA 04-DS150', 'Ruta 160 · Peajes LPR · CPD y centros de monitoreo'],
    status: 'En preparación',
    members: {
      tecnico: ['PROYECTO_CAR_TERRENO'],
      gestion: ['PROYECTO_CAR_GESTION'],
    },
    adminPersonas: ['cmejias@visionaria.cl', 'iandaur@visionaria.cl'],
    rolesPersonas: ['terreno_externo'],
    comunas: ['R160', 'LPR', 'CPD'],
    modules: [
      {
        id: 'evidencias',
        title: 'Evidencias de terreno',
        description: 'Parte diario por etapa, con las tomas guiadas de cada una.',
        href: '/api/evidencias/p/costa-arauco/app',
        standalone: true,
        roles: ['tecnico', 'gestion', 'terreno_externo'],
      },
      {
        id: 'personas',
        title: 'Personas del proyecto',
        description: 'Supervisores de los subcontratistas: empresa, zonas y fecha de término del subcontrato.',
        href: '/intranet/proyectos/costa-arauco/personas',
        roles: ['personas'],
      },
      {
        id: 'panel',
        title: 'Panel del proyecto',
        description: 'Avance por etapa y por frente, teléfonos con registros sin enviar y filas por corregir.',
        href: '/intranet/proyectos/costa-arauco/panel',
        roles: ['gestion'],
      },
    ],
    evidencias: {
      datos: 'proyectos/costa-arauco',
      // Proposal of CAR-01-ES-001 §4 until the planillas CAR-04-PL-00x have their «Listas» loaded; the planilla prevails.
      actividades: actividadesDeEtapas(CAPTURA_CAR),
      ejecutores: ['Visionaria', 'Dictek', 'Santander Import', 'Distribuidora eléctrica', 'COAR', 'Otro (con nombre)'],
      levantamiento: false,
      fibraComunas: [],
      // A label, not a folder: the root is PROYECTO_CAR_DROPBOX_ID (the «COAR-Gestion» folder's fixed id), so the folder
      // can be moved or renamed in Dropbox without touching the app, the service or anything stored.
      raizPorDefecto: '/CAR',
      etiquetaZona: 'Frente',
      ejemploPunto: 'Ej. R160-17 o Villa Alegre',
      // The Director jefe ejecutivo del proyecto (CAR-01-ES-003 §4).
      verTodo: ['cmejias@visionaria.cl'],
      capturaPorEtapas: CAPTURA_CAR,
      // The app only works in its own folder: never the Sala nor Operaciones (rule 6 of CAR-01-ES-003). Its technical
      // account cannot reach them either; this is the second lock.
      rutasProhibidas: ['/Proyectos/2026-Sala_CostaArauco', '/Proyectos/2026-CAR_OPERACIONES'],
      soloEnlaces: true,
      env: {
        raizId: 'PROYECTO_CAR_DROPBOX_ID',
        // The app's technical Dropbox account (CAR-01-ES-003 §3.4), member only of the app's folder.
        dropbox: { appKey: 'PROYECTO_CAR_DROPBOX_APP_KEY', appSecret: 'PROYECTO_CAR_DROPBOX_APP_SECRET', refreshToken: 'PROYECTO_CAR_DROPBOX_REFRESH_TOKEN' },
        alias: 'PROYECTO_CAR_DROPBOX_ALIAS',
        piloto: 'PROYECTO_CAR_PILOTO',
        colaParte: 'PROYECTO_CAR_COLA_PARTE',
        colaLevantamiento: 'PROYECTO_CAR_COLA_LEVANTAMIENTO',
        verTodo: 'PROYECTO_CAR_VER_TODO',
      },
    },
    panel: { tokenEnv: 'PROYECTO_CAR_PANEL_TOKEN' },
  },
];

export function getProject(slug: string): Project | undefined {
  return PROJECTS.find(p => p.slug === slug);
}

/** The project the Evidencias app at /api/evidencias/* (without /p/<slug>) belongs to. */
export const PROYECTO_EVIDENCIAS_LEGADO = 'dpr-antofagasta';

/** Where a project's Evidencias app lives: the page is <base>/app, its files <base>/assets/<file>. */
export function evidenciasBase(project: Project): string {
  return project.evidencias?.legado ? '/api/evidencias' : `/api/evidencias/p/${project.slug}`;
}

export function projectRoles(email: string, project: Project): ProjectRole[] {
  const admin = isIntranetAdmin(email);
  const roles = (Object.entries(project.members) as [ProjectRole, string[]][])
    .filter(([role, vars]) => (admin && role === 'gestion') || emailInAllowlists(email, vars))
    .map(([role]) => role);
  if (admin || project.adminPersonas.includes(email.trim().toLowerCase())) roles.push('personas');
  return roles;
}

/**
 * The env-var roles plus what the people registry gives, while the person is active and in date: «terreno_externo»
 * for a subcontractor's field supervisor, «calidad» for the fiber roles.
 */
export async function projectRolesAsync(email: string, project: Project): Promise<ProjectRole[]> {
  // An account a registry lists as external gets only what the registry gives, whatever staff list or domain it is in.
  const externa = (await registroExterno(email, PROJECTS.map(p => p.slug))).registrado;
  const roles = externa ? [] : projectRoles(email, project);
  const persona = await personaVigente(project.slug, email);
  const propios = persona?.roles.filter(r => project.rolesPersonas.includes(r)) ?? [];
  if (propios.some(r => ROLES_EXTERNOS.includes(r))) roles.push('terreno_externo');
  if (propios.some(r => !ROLES_EXTERNOS.includes(r))) roles.push('calidad');
  return roles;
}

export function hasProjectRole(email: string, slug: string, role: ProjectRole): boolean {
  const project = getProject(slug);
  return !!project && projectRoles(email, project).includes(role);
}

/** What the Intranet shows a user: the projects they belong to and, inside each, the modules their roles open. */
export interface ProjectView {
  slug: string;
  code: string;
  name: string;
  summary: string;
  details: string[];
  status: string;
  roles: { id: ProjectRole; label: string }[];
  modules: Omit<ProjectModule, 'roles'>[];
}

export async function projectsFor(email: string, locale: string): Promise<ProjectView[]> {
  const vistas = await Promise.all(PROJECTS.map(async p => ({ p, roles: await projectRolesAsync(email, p) })));
  return vistas.flatMap(({ p, roles }) => {
    if (!roles.length) return [];
    return [{
      slug: p.slug,
      code: p.code,
      name: p.name,
      summary: p.summary,
      details: p.details,
      status: p.status,
      roles: roles.map(id => ({ id, label: ROLE_LABEL[id] })),
      modules: p.modules
        .filter(m => m.roles.some(r => roles.includes(r)))
        .map(m => ({
          id: m.id,
          title: m.title,
          description: m.description,
          standalone: m.standalone,
          href: m.standalone ? m.href : `/${locale}${m.href}`,
        })),
    }];
  });
}
