import { isIntranetAdmin, emailInAllowlists } from '@/lib/session';
import { personaVigente, registroExterno, ROLES_EXTERNOS, type RolPersona } from '@/lib/personas';
import { capturaDesdeEstado, type ListasEstado } from '@/lib/estadoCaptura';
import estadoCar from '@/evidencias-assets/proyectos/costa-arauco/estado.json';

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
  /**
   * The libro de comunicaciones (Costa Arauco, E2.4): the office service keeps it and pushes it in the panel summary; the
   * Intranet's «Comunicaciones» shows it to management and leaves signed requests in this queue, relative to the
   * Evidencias root (by id), with the panel token as the signing key.
   */
  comunicaciones?: { cola: string };
}

/** One activity of the parte diario: its label and file slug mirror the planilla's «Listas» sheet. */
export type Actividad = [label: string, slug: string, tipo: 'Etapa' | 'Novedad'];

/**
 * One guided shot of a stage. A «foto» is taken in the app; a «video» or «documento» is listed as a reminder, not
 * taken; a «dato» is a value written in the form.
 */
export interface Toma {
  codigo: string; label: string; tipo?: 'foto' | 'video' | 'documento' | 'dato'; archivo?: string; obligatoria?: boolean;
  condicion?: string; regla?: { campo: 'camaras'; contiene: string }; repeticion?: string; varias?: boolean; unidad?: string; nota?: string;
}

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
  /** «Ejecutó» values that need the name written in the note («Requiere nombre: Sí» in the lists). */
  ejecutoresConNombre?: string[];
  /**
   * Folder under the root where the office service publishes the catalogue and lists the team keeps in Entrada
   * (catalogo.json, listas.json). With it, the data folder holds estado.json (the bundled copy) instead of
   * catalogue.json, and the server serves what is published (src/lib/estadoNucleo.ts).
   */
  estadoNucleo?: string;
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
  /**
   * Folder (relative to the root) where the server leaves a signed record of who asked to upload each queue record
   * (see constanciaDeSubida). The office service takes the author from there, not from what the phone wrote.
   */
  constancias?: string;
  /** Dropbox folders the app and the server never read or write, whatever the configuration says. */
  rutasProhibidas?: string[];
  /**
   * Hechos e instrucciones (Costa Arauco, ES-001 §7): the app's screen for field staff and management (never external
   * accounts). Folders relative to the root (by id): `cola` gets one JSON per record, `carpeta` its photos and documents.
   */
  hechos?: { cola: string; carpeta: string; tipos: string[] };
  /**
   * Personal habilitado (Costa Arauco, ES-002 §4): the list the office service publishes (relative to the root, by id)
   * and the queue for attendance in the field. External accounts see only their company, without the blocking reason.
   */
  personal?: { estado: string; colaAsistencia: string };
  /**
   * Prevención e incidentes (Costa Arauco, ES-002 §5): the «Incidente» button (every account of the app, external ones
   * included), the daily talk with signatures and the checklists. Folders relative to the root (by id).
   */
  sso?: { cola: string; carpeta: string; tipos: string[]; verificaciones: Record<string, string[]> };
  /**
   * Señalización y segregación (Costa Arauco, ES-002 §6): the «Faena del día» screen (installation with its checklist
   * and photos with GPS, inspections, incidents and removal) and the lock on the parte diario of a location in the
   * `zonas` that has no enabled worksite (plan, road-work authorization in force and complete installation). Folders
   * relative to the root (by id); `estado` is the faenas.json the office service publishes. A worksite of another front
   * (CPD) that management marks «afecta la vía» takes a plan too. Only field shots are locked: documents are handed in apart.
   */
  senalizacion?: {
    cola: string; carpeta: string; estado: string; zonas: string[]; tipologias: Record<string, string>;
    listas: { instalacion: string[]; inspeccion: string[]; retiro: string[] }; fotosMin: { instalacion: number; retiro: number };
  };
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
    /**
     * Turns the signage module on («true»). Off by default: it is published when the first road-work authorization is
     * about to be issued (ES-002 §6.5, decision 8), because from then on no field shot of the fronts with a plan is saved
     * without plan, authorization and installation.
     */
    senalizacion?: string;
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

/**
 * Costa Arauco's stages and guided shots per kind of location, from the copy bundled with the app of what the team
 * publishes in Entrada («Hecho» of CAR-04-PL-004). At run time the server uses what the office service publishes in
 * Nucleo/Estado (src/lib/estadoNucleo.ts); this copy is the fallback and what the panel lists before the first read.
 */
const ESTADO_CAR = capturaDesdeEstado(estadoCar.puntos, estadoCar as ListasEstado);
const CAPTURA_CAR: CapturaPorEtapas = {
  prefijo: 'CAR',
  // Inside the app's folder, in the zone only its technical account reaches (CAR-01-ES-003 §3.4).
  carpetaFotos: 'Nucleo/Fotos',
  etapas: ESTADO_CAR.etapas,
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
        id: 'comunicaciones',
        title: 'Comunicaciones',
        description: 'Libro de comunicaciones: folios, plazos con semáforo, alta, estados y notas.',
        href: '/intranet/proyectos/costa-arauco/comunicaciones',
        roles: ['gestion'],
      },
      {
        id: 'prevencion',
        title: 'Prevención',
        description: 'Incidentes, medidas, investigación y cierre; charlas y verificaciones de la faena.',
        href: '/intranet/proyectos/costa-arauco/prevencion',
        roles: ['gestion', 'personas'],
      },
      {
        id: 'senalizacion',
        title: 'Señalización',
        description: 'Planes de señalización por faena con sus versiones, autorizaciones de trabajo en ruta e inspecciones.',
        href: '/intranet/proyectos/costa-arauco/senalizacion',
        roles: ['gestion'],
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
      // From the lists the team publishes in Entrada (CAR-04-PL-004); bundled copy, the published one prevails.
      actividades: ESTADO_CAR.actividades,
      ejecutores: ESTADO_CAR.ejecutores,
      ejecutoresConNombre: ESTADO_CAR.ejecutoresConNombre,
      estadoNucleo: 'Nucleo/Estado',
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
      // The same folder as «constancias.carpeta» in the service's proyecto.json.
      constancias: 'Nucleo/Constancias',
      // The same queue as «sso» in the service's proyecto.json; types and permits from listas.json of the handoff. The
      // checklist items are a proposal for Prevención to confirm.
      sso: {
        cola: 'Nucleo/Colas/SSO',
        carpeta: 'Nucleo/SSO',
        tipos: ['Accidente fatal o grave', 'Accidente con tiempo perdido', 'Accidente sin tiempo perdido', 'Incidente o casi accidente',
          'Evento con usuarios de la vía', 'Daño a instalaciones de COAR o de terceros', 'Evento ambiental', 'Condición insegura'],
        verificaciones: {
          EPP: ['Casco', 'Ropa de alta visibilidad', 'Zapatos de seguridad', 'Guantes', 'Lentes de seguridad', 'Protección auditiva'],
          'Trabajo en altura': ['Procedimiento y evaluación de riesgos con visto bueno de COAR', 'Autorización de Trabajo en Ruta vigente', 'Personal habilitado para altura', 'Arnés y línea de vida', 'Punto de anclaje verificado', 'Área señalizada y segregada'],
          'Trabajo eléctrico con bloqueo y etiquetado': ['Procedimiento y evaluación de riesgos con visto bueno de COAR', 'Personal con licencia SEC', 'Bloqueo y etiquetado', 'Verificación de ausencia de tensión', 'Distancia a media tensión'],
          Excavación: ['Autorización del movimiento de tierra (Reglamento 8.11)', 'Servicios enterrados identificados', 'Excavación protegida y señalizada', 'Acopio fuera del borde'],
          'Izaje con camión pluma': ['Certificación de la pluma vigente', 'Operador habilitado', 'Área de izaje despejada', 'Señalero o banderillero'],
          'Espacio confinado': ['Permiso de ingreso', 'Medición de atmósfera', 'Vigía en el exterior', 'Rescate disponible'],
          'Trabajo nocturno': ['Iluminación de la faena', 'Ropa reflectante', 'Balizas y señalización luminosa'],
        },
      },
      // The same queue, fronts and minimum photos as «senalizacion» in the service's proyecto.json; the types of the
      // Plan de Gestión de Tránsito from listas.json of the handoff. The checklists are a proposal (chapter 5 of the
      // Manual de Señalización de Tránsito) for Prevención to confirm.
      senalizacion: {
        cola: 'Nucleo/Colas/Senalizacion',
        carpeta: 'Nucleo/Senalizacion',
        estado: 'Nucleo/Estado/faenas.json',
        zonas: ['R160', 'LPR'],
        tipologias: {
          'SG-01': 'Trabajo en berma sin afectar pistas', 'SG-02': 'Trabajo en mediana con doble segregación', 'SG-03': 'Cierre parcial de pista',
          'SG-04': 'Cruce de calzada con tunelera', 'SG-05': 'Faena lineal móvil', 'SG-06': 'Trabajo en plaza de peaje', 'SG-07': 'Trabajo nocturno',
          'SG-08': 'Obra de arte o pasarela', 'SG-09': 'Ingreso y salida de maquinaria',
        },
        listas: {
          instalacion: ['Zona de advertencia instalada según el esquema', 'Transición y canalización con conos o barreras', 'Área de trabajo protegida',
            'Banderilleros en posición', 'Vehículo de protección o camión de impacto', 'Elementos luminosos (trabajo nocturno)',
            'Ropa de alta visibilidad de todo el personal', 'Señal de fin de trabajos'],
          inspeccion: ['Elementos en su lugar y sin daños', 'Canalización ordenada', 'Banderilleros en posición', 'Elementos luminosos funcionando'],
          retiro: ['Todos los elementos retirados', 'Vía despejada', 'Berma y mediana sin restos de la faena'],
        },
        fotosMin: { instalacion: 2, retiro: 2 },
      },
      // The same files as «personal» in the service's proyecto.json.
      personal: { estado: 'Nucleo/Estado/habilitados.json', colaAsistencia: 'Nucleo/Colas/Asistencia' },
      // The same queue and types as «hechos» in the service's proyecto.json.
      hechos: {
        cola: 'Nucleo/Colas/Hechos',
        carpeta: 'Nucleo/Hechos',
        tipos: ['Entorpecimiento de la CENCO o de una comisaría', 'Falla energética', 'Incendio', 'Acto de terceros', 'Caso fortuito o fuerza mayor',
          'Clima', 'Distribuidora', 'Terreno o recinto no disponible', 'Interferencia no catastrada', 'Otro'],
      },
      env: {
        raizId: 'PROYECTO_CAR_DROPBOX_ID',
        // The app's technical Dropbox account (CAR-01-ES-003 §3.4), member only of the app's folder.
        dropbox: { appKey: 'PROYECTO_CAR_DROPBOX_APP_KEY', appSecret: 'PROYECTO_CAR_DROPBOX_APP_SECRET', refreshToken: 'PROYECTO_CAR_DROPBOX_REFRESH_TOKEN' },
        alias: 'PROYECTO_CAR_DROPBOX_ALIAS',
        piloto: 'PROYECTO_CAR_PILOTO',
        senalizacion: 'PROYECTO_CAR_SENALIZACION',
        colaParte: 'PROYECTO_CAR_COLA_PARTE',
        colaLevantamiento: 'PROYECTO_CAR_COLA_LEVANTAMIENTO',
        verTodo: 'PROYECTO_CAR_VER_TODO',
      },
    },
    panel: { tokenEnv: 'PROYECTO_CAR_PANEL_TOKEN' },
    // The same queue as «libro.cola» in the service's proyecto.json (/CAR/Nucleo/Colas/Comunicaciones).
    comunicaciones: { cola: 'Nucleo/Colas/Comunicaciones' },
  },
];

/** The signage module's configuration, only while it is turned on (see EvidenciasConfig.env.senalizacion). */
export function senalizacionDe(project: Project | undefined | null) {
  const s = project?.evidencias?.senalizacion;
  const v = s ? process.env[project!.evidencias!.env.senalizacion ?? '']?.trim().toLowerCase() : undefined;
  return v === 'true' || v === '1' ? s : undefined;
}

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
        .filter(m => m.roles.some(r => roles.includes(r)) && (m.id !== 'senalizacion' || !!senalizacionDe(p)))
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
