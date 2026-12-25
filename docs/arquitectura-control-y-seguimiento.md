# Arquitectura de control y seguimiento de proyectos

Estado al 25-12-2026, rama `claude/repo-access-check-tlm2nq`, con el código ya separado por proyecto.

Este documento describe lo construido para el proyecto **DPR Antofagasta** (licitación 1604-4-LR25, cámaras y
pórticos en Antofagasta, Calama y Tocopilla) y qué hay que hacer para montar **otro proyecto, con su propio dominio y
sus propios datos**, sobre la misma arquitectura.

---

## 1. En una frase

Los técnicos registran en terreno con una **app web instalable que funciona sin señal**. Lo registrado viaja por
**Dropbox** a un **servicio en el servidor de oficina** que lo guarda en **PostgreSQL**, escribe las **planillas
Excel del contrato** (que siguen siendo el entregable) y envía un **resumen cifrado** a la **Intranet**, donde la
gerencia ve el avance en tiempo real.

```
 TERRENO                          NUBE                                  OFICINA
 ───────                          ────                                  ───────
 Teléfono (app Evidencias, PWA)                                         Servidor Ubuntu + Docker
  · captura, levantamiento,        Vercel (Next.js)                      (solo conexiones salientes)
    fibra                          · Intranet y login por enlace
  · guarda todo en el teléfono     · sirve la app y su configuración     servicio «parte»
  · envía solo al volver la señal  · entrega un token temporal de        · lee las colas de Dropbox
        │                            Dropbox                             · guarda en PostgreSQL
        │ fotos + 1 JSON           · recibe los latidos de los           · escribe las planillas
        │ por registro               teléfonos                             (LibreOffice)
        ▼                          · guarda el resumen del panel         · envía correos (DIR-P07)
   Dropbox de la empresa ◄────────── (Vercel Blob privado, cifrado) ◄─── · empuja el resumen del panel
   · <raíz>/<Comuna>/Fotos/…                     ▲                       · respaldo diario a Dropbox
   · Cola parte diario/<Comuna>                  │
   · Cola levantamiento/<Comuna>     Panel ejecutivo en la Intranet
   · Cola levantamiento/Fibra/…      (gerencia)
   · planillas .xlsx del contrato ◄─────────────────────────────────────── el servicio las regenera
```

---

## 2. Componentes

### 2.1 Sitio e Intranet (Vercel, Next.js 16)

El sitio público de Visionaria y la Intranet viven en el mismo proyecto (`src/app/[locale]/…`, español e inglés con
`next-intl`). Lo relevante para el control de proyectos:

| Pieza | Dónde | Qué hace |
|---|---|---|
| Login por enlace mágico | `api/intranet/auth/{request,verify,logout}`, `lib/session.ts` | Envía por correo (Resend) un enlace de 15 min. Acepta correos `@visionaria.cl` y, además, personas externas que estén **vigentes** en «Personas del proyecto». La sesión es una cookie cifrada (AES-256-GCM con `SESSION_SECRET`) de 8 h. |
| Proyectos y roles | `lib/projects.ts` | Lista `PROJECTS`. Cada proyecto tiene un mini-sitio en `/intranet/proyectos/<slug>` y módulos visibles según el rol: `tecnico` (Terreno), `gestion` (Gestión y control), `calidad` (Calidad de fibra) y `personas` (administra Personas del proyecto). Los roles internos salen de listas de correos en variables de entorno. Los administradores de la Intranet tienen `gestion` en todos los proyectos. |
| Personas del proyecto | `lib/personas.ts`, `api/intranet/proyectos/[slug]/personas`, página `…/[slug]/personas` | Registro por proyecto (JSON en Blob privado) con nombre, cargo, empresa, roles, comunas y fecha de término. Es la forma de darle cuenta a un externo (contratista o inspector de fibra). Los externos solo ven los módulos de su proyecto, nunca el contenido interno. |
| Panel ejecutivo | `lib/panelStore.ts`, `api/intranet/panel`, `api/intranet/panel/ingest`, `…/[slug]/panel/PanelClient.tsx` | El servicio de oficina empuja un resumen (`POST /ingest` con `Bearer PANEL_INGEST_TOKEN`). Se guarda cifrado en Vercel Blob privado. El panel muestra hechos por día, avance por etapa, resumen por comuna, teléfonos, novedades, filas por corregir y últimos registros. |
| Latidos de teléfonos | `lib/latidos.ts`, `api/evidencias/latido` | Cada teléfono informa cuántos registros guarda sin enviar y desde cuándo. Solo conteos, cifrados. El panel lista los teléfonos y avisa pasadas 24 h. |
| Contenido de la Intranet | `lib/intranetContent.ts`, `api/intranet/content`, página `intranet/admin` | Enlaces internos editables por los administradores. |

### 2.2 App Evidencias de terreno (PWA)

Es una app web autónoma: HTML, CSS y módulos JS sin framework, en `src/evidencias-assets/`. La sirven
`api/evidencias/app` y `api/evidencias/assets/[file]` (lista blanca de archivos), siempre detrás de la sesión de la
Intranet. Un service worker (`sw.js`) la deja disponible sin señal.

| Módulo | Archivo | Qué hace |
|---|---|---|
| Núcleo | `app.mjs`, `core.mjs`, `media.mjs`, `storage.mjs` | Navegación, configuración, IndexedDB, GPS, compresión de fotos con EXIF, estado de señal, envío automático, latidos, «Preparar» el teléfono para trabajar sin conexión, aviso de antigüedad de los datos de oficina. |
| Nueva evidencia / parte diario | `app.mjs`, `catalogue.json` | Foto (cámara o galería, conserva fecha, hora y GPS originales) + punto + actividad (etapas y novedades de la planilla) + ejecutor + observación (con dictado). Modo «protocolo de instalación» con tomas guiadas. Sube las fotos y deja un JSON por registro en la cola del parte diario. |
| Mis registros | `app.mjs` | Lo guardado en el teléfono, su estado (pendiente / enviado), envío manual y respaldo ZIP con CSV. |
| Levantamiento | `levantamiento.mjs`, `levantamiento.json` | Formularios de levantamiento (DEC-020 y uno municipal por comuna). Ficha por punto con las columnas amarillas del formulario, fotos guiadas, GPS del punto y del poste CGE, ruta sugerida en Google Maps, tablero por comuna con el avance del equipo, descartar borrador y anular un envío con motivo. |
| Fibra | `fibra.mjs`, `fibra-reglas.mjs`, `fibra_<Comuna>.json` | Levantamiento de ruta y apoyos de la fibra: recorre un tramo, identifica cada poste contra el catastro SEC (o le asigna un código NC), llena «Apoyos» y «Ruta» y calcula «Control», «Veredicto» y «Permisos» con las mismas reglas de la planilla. |
| Dropbox | `dropbox-client.mjs` | Sube directo del navegador a Dropbox con un token de corta duración que entrega el servidor (`api/evidencias/dropbox-token`), así no se topa con el límite de 4,5 MB de Vercel. Admite alias de carpetas para sobrevivir a un cambio de nombre. |

Qué ve cada persona lo decide `api/evidencias/config`. Terreno y gestión ven la app completa y reciben token de
Dropbox. Un externo de «Personas del proyecto» ve solo «Calidad de fibra». Gestión y quien asigna el levantamiento
ven todo, incluidos los puntos «Por ubicar».

### 2.3 Dropbox como almacén y como bus

Dropbox es a la vez donde quedan las fotos y las planillas del contrato, y el canal entre la nube y la oficina. El
servidor de oficina no recibe conexiones: solo lee y escribe en Dropbox y llama a la Intranet.

- `<raíz>/<Comuna>/Fotos/…`: fotos (bajo `_PILOTO_CAPTURA` en modo piloto).
- `<cola parte diario>/<Comuna>/`: un JSON por registro. El servicio devuelve `procesados/<id>.resultado.json` y
  `estado/<Comuna>.json`.
- `<cola levantamiento>/<Comuna>/` y `<cola levantamiento>/Fibra/<Comuna>/`: un JSON por envío (y por anulación).
- `AVISOS/` en cada cola: lo que el servicio no pudo escribir sin pisar cambios manuales.

### 2.4 Servicio de oficina «parte diario» (`tools/parte-diario`)

Python + PostgreSQL 15 + LibreOffice, en Docker Compose (`db` sin puertos expuestos y `parte`). Corre un ciclo cada
`PARTE_INTERVALO` segundos:

1. **Ingesta**: cola → base. Cada registro recibe una fila fija y un ID estable (`TOC-P0012`).
2. **Generación**: base → hoja «Parte diario» de la planilla de cada comuna. Solo escribe las columnas de ingreso;
   las calculadas las calcula la planilla. Espera si la planilla cambió hace poco o está abierta, nunca pisa una
   versión que no leyó y, si alguien la editó a mano, avisa y espera una decisión (`resolver`, `importar`).
3. **Levantamiento y fibra**: guarda todos los envíos, deja vigente el más reciente de cada punto o registro, y
   escribe las columnas amarillas de su fila buscando por encabezado. Las anulaciones vacían la fila. Reasigna
   códigos NC duplicados.
4. **Panel**: empuja el resumen a la Intranet si algo cambió, o cada `PARTE_PANEL_LATIDO_MIN` minutos.
5. **Correos (DIR-P07)**: todo correo pasa por `parte/correo.py`, que arma el asunto
   `[licitación][proyecto][TIPO][TEMA]` y rechaza lo que no corresponde. Cada intento queda en la tabla `correos`.
6. **Respaldo**: `pg_dump` diario a Dropbox.

Tablas: `comunas`, `registros`, `fotos`, `eventos`, `levantamientos`, `levantamiento_envios`,
`planilla_levantamiento`, `planillas_levantamiento`, `fibra_registros`, `fibra_envios`, `fibra_nc`, `planillas_fibra`,
`correos` (ver `schema.sql`). Comandos: `ciclo`, `migrar`, `ingestar`, `generar`, `importar`, `estado`, `resolver`,
`anular`, `respaldar`, `panel`, `levantamiento`, `fibra`, `reenlazar` (ver `LEEME.md`).

### 2.5 Contratos de datos generados desde las planillas

Las columnas que pide la app salen del propio Excel del contrato, no se escriben a mano:

- `contrato_levantamiento.py <formulario.xlsx>` genera `levantamiento.json` (app) y `levantamiento_contrato.json`
  (servicio).
- `contrato_fibra.py` genera `fibra_<Comuna>.json` para ambos lados.
- `catalogue.json` es el catálogo de puntos (código, comuna, tipo, dirección, situación).
- `core.mjs` replica las listas «Hecho», «Archivo» y «Ejecutó» de la hoja «Listas» de la planilla de terreno.

---

## 3. Principios que conviene conservar en el nuevo proyecto

1. **La planilla del contrato es el entregable y el contrato de datos.** La app pide exactamente sus columnas de
   ingreso y el servicio las escribe. Las columnas calculadas («Control», etc.) las sigue calculando Excel.
2. **La base de datos es la fuente; la planilla se regenera.** Desde la fecha de corte nadie escribe a mano en las
   hojas que maneja el servicio. Los cambios manuales no se pisan: generan un aviso y se resuelven con un comando.
3. **Nada se borra.** Los envíos se guardan todos, el último queda vigente y las anulaciones son un envío más, con
   motivo.
4. **Primero el teléfono.** Todo se guarda localmente antes de enviarse y se envía solo al volver la señal. La
   oficina ve cuántos registros siguen en cada teléfono.
5. **La oficina no se expone.** El servidor solo hace conexiones salientes. Al exterior sale únicamente un
   resumen sin valores ni fotos, cifrado.
6. **Mínimo privilegio.** El token de Dropbox solo se entrega a terreno y gestión, y dura poco. Los externos
   entran solo mientras estén vigentes. Los secretos viven en Vercel o en el `.env` del servidor, nunca en el
   repositorio.
7. **Modo piloto.** Todo puede correr contra carpetas `_PILOTO` y copias de planillas antes de tocar los archivos
   reales.

---

## 4. Configuración actual

### 4.1 Vercel (proyecto del sitio)

| Variable | Uso |
|---|---|
| `SESSION_SECRET` | Cifra sesiones y enlaces de acceso. |
| `RESEND_API_KEY`, `CONTACT_FROM_EMAIL` | Envío de enlaces de acceso. |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob (almacén **privado**): panel, latidos, personas, enlaces de la Intranet. |
| `INTRANET_ADMIN_EMAILS` | Administradores de la Intranet (gestión en todos los proyectos). |
| `PROYECTO_DPR_ANF_TERRENO`, `EVIDENCIAS_TECH_EMAILS` | Rol Terreno de DPR. |
| `PROYECTO_DPR_ANF_GESTION`, `INTRANET_PANEL_EMAILS` | Rol Gestión de DPR. |
| `EVIDENCIAS_VER_TODO_EMAILS` | Personas extra que ven todo en la app. |
| `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN` | App de Dropbox de la empresa. |
| `EVIDENCIAS_DROPBOX_ROOT`, `EVIDENCIAS_DROPBOX_ALIAS`, `EVIDENCIAS_PILOT_MODE` | Raíz de fotos, alias de carpetas, modo piloto. |
| `EVIDENCIAS_PARTE_COLA`, `EVIDENCIAS_LEVANTAMIENTO_COLA` | Colas en Dropbox. Sin ellas la app guarda pero no envía. |
| `PANEL_INGEST_TOKEN` | Clave del servicio para empujar el panel (mínimo 32 caracteres). También deriva la clave de cifrado y los nombres de los blobs. |

### 4.2 Servidor de oficina (`tools/parte-diario`)

- `.env`: credenciales de Dropbox, `PARTE_DB_PASSWORD`, `PARTE_PANEL_URL`, `PARTE_PANEL_TOKEN`,
  `PARTE_LEVANTAMIENTO_PLANILLA` / `_COLA`, `PARTE_RESEND_API_KEY`, `PARTE_RESPALDO_DROPBOX`, `PARTE_DROPBOX_ALIAS`
  y tiempos.
- `comunas.json`: por comuna, prefijo de ID, planilla y colas.
- `proyecto.json`: licitación, nombre, dominios internos, remitente y destinatarios de correo, planillas de
  levantamiento y de fibra.

---

## 5. Separación por proyecto

El código ya no tiene a DPR escrito en las piezas compartidas. Todo lo
propio de un proyecto está en su entrada de `PROJECTS` (`src/lib/projects.ts`):

| Bloque | Qué define |
|---|---|
| `members`, `adminPersonas`, `comunas`, `modules` | Roles, administradores de Personas, comunas o zonas y módulos del mini-sitio. |
| `evidencias` | Carpeta de datos (`src/evidencias-assets/<datos>/`: `catalogue.json`, `levantamiento.json`, `fibra_<Comuna>.json`), actividades y ejecutores del parte diario, si tiene levantamiento, comunas con fibra, raíz de Dropbox por defecto, quién ve todo, y los **nombres** de las variables de entorno con su raíz, alias, modo piloto, colas y, si quiere, su propia app de Dropbox. |
| `panel` | El nombre de la variable con su token de ingreso. El token autentica al servicio de oficina, cifra el resumen y los latidos, y decide los nombres de los blobs. |

Cómo queda cada pieza:

- **App Evidencias**: DPR sigue en `/api/evidencias/*`. Cualquier otro proyecto vive en
  `/api/evidencias/p/<slug>/*`, con el mismo código. El servidor arma para cada uno la página, el manifiesto, el
  service worker y `proyecto.mjs` (comunas, actividades, pantallas). En el teléfono, cada proyecto guarda en su
  propia base local, caché y service worker (sufijo `-<slug>`), así que un teléfono puede trabajar para dos proyectos
  sin mezclarlos. Un proyecto responde solo en su propia dirección (`/p/dpr-antofagasta/…` da 404) y una persona solo
  entra a los proyectos donde tiene rol.
- **Panel**: `/intranet/proyectos/<slug>/panel` existe para todo proyecto con bloque `panel`, y lee
  `/api/intranet/panel?p=<slug>`. El ingreso (`/api/intranet/panel/ingest`) reconoce el proyecto por su token, así que
  el servicio de un proyecto no puede leer ni escribir el panel de otro.
- **Latidos**: por proyecto, dentro de la carpeta de su panel.
- **Dropbox**: raíz, colas, piloto y alias por proyecto. Puede compartir la app de Dropbox de la empresa o usar la suya.
- **Servicio de oficina**: ya era una instancia por proyecto. Las comunas de fibra salen ahora de `proyecto.json`
  (`"fibra": {"comunas": [...]}`); sin esa clave se usan las de DPR.

**Compatibilidad con DPR (comprobado en local antes de publicar):** la página que recibe un teléfono de DPR es igual a
la anterior salvo las rutas de sus archivos, que pasan a ser relativas. Las comunas, actividades y ejecutores son
idénticos. El service worker guarda los mismos archivos más `proyecto.mjs`. Los nombres de la base local, de la caché
y de las claves del teléfono no cambian, así que nada de lo guardado se pierde. El resumen del panel y los latidos
quedan en los mismos blobs, con la misma clave.

Lo que sigue siendo propio de DPR, a propósito:

- Los roles de Personas del proyecto (`contratista_fo`, `inspector_fo`, `oficina`) y la semilla del registro
  (`src/lib/personas.ts`) son los de la fibra de DPR. Un proyecto con otros roles externos necesita agregarlos.
- `levantamiento.mjs`, `fibra.mjs` y `fibra-reglas.mjs` implementan los formularios de DPR. Otro proyecto puede usarlos
  si sus planillas tienen la misma forma, o apagarlos (`levantamiento: false`, `fibraComunas: []`).
- Las columnas B..H que escribe el servicio en la hoja «Parte diario» son las de la planilla de terreno de DPR.
- El sitemap y el dominio siguen siendo `www.visionaria.cl`: el ruteo por dominio es el paso siguiente.

---

## 6. Cómo sumar un proyecto nuevo con dominio y datos propios

### 6.1 Decisión previa: ¿un solo sistema o una copia?

| | A. Mismo repositorio, multi-proyecto (recomendada) | B. Copia del repositorio |
|---|---|---|
| Dominio | Se agrega a este proyecto de Vercel y el sitio decide por dominio qué proyecto muestra | Proyecto de Vercel nuevo con su dominio |
| Datos | Separados por proyecto: Dropbox, Blob, claves y servicio de oficina propios | Totalmente separados |
| Mejoras | Una mejora de la app o del panel llega a todos los proyectos | Hay que portar cada mejora a mano |
| Trabajo inicial | La separación por proyecto ya está hecha (sección 5): falta la entrada del proyecto, sus datos y el dominio | Copiar y reemplazar DPR por el nuevo |
| Riesgo | Un error de configuración podría mezclar proyectos: requiere pruebas de aislamiento | Bajo acoplamiento, pero las dos copias divergen |

La opción A es la que aprovecha la arquitectura de control y seguimiento. La B solo conviene si el nuevo proyecto
será de otra empresa o necesita otro ciclo de publicación.

### 6.2 Pasos con la opción A

**1. Definir el proyecto en el código**

Agregar una entrada a `PROJECTS` en `src/lib/projects.ts`, sin `legado` (eso es solo de DPR). Ejemplo para un proyecto
de código `ABC`:

```ts
{
  slug: 'abc', code: 'ABC', name: 'Proyecto ABC', summary: '…', details: ['…'], status: 'En ejecución',
  members: { tecnico: ['PROYECTO_ABC_TERRENO'], gestion: ['PROYECTO_ABC_GESTION'] },
  adminPersonas: ['…@visionaria.cl'],
  comunas: ['Zona 1', 'Zona 2'],
  modules: [
    { id: 'evidencias', title: 'Evidencias de terreno', description: '…', href: '/api/evidencias/p/abc/app', standalone: true, roles: ['tecnico', 'gestion'] },
    { id: 'panel', title: 'Panel ejecutivo · Parte diario', description: '…', href: '/intranet/proyectos/abc/panel', roles: ['gestion'] },
  ],
  evidencias: {
    datos: 'proyectos/abc',                       // src/evidencias-assets/proyectos/abc/catalogue.json, …
    actividades: [['Instalación', 'instalacion', 'Etapa'], ['Otro', 'otro', 'Novedad']],   // = hoja «Listas» de su planilla
    ejecutores: ['Equipo propio', 'Contratista'],
    levantamiento: false, fibraComunas: [],
    raizPorDefecto: '/2027-ABC_OPERACIONES', verTodo: [],
    env: { raiz: 'PROYECTO_ABC_DROPBOX_ROOT', alias: 'PROYECTO_ABC_DROPBOX_ALIAS', piloto: 'PROYECTO_ABC_PILOTO',
           colaParte: 'PROYECTO_ABC_COLA_PARTE', colaLevantamiento: 'PROYECTO_ABC_COLA_LEVANTAMIENTO', verTodo: 'PROYECTO_ABC_VER_TODO' },
  },
  panel: { tokenEnv: 'PROYECTO_ABC_PANEL_TOKEN' },
}
```

Y crear `src/evidencias-assets/proyectos/abc/catalogue.json` (y `levantamiento.json` o `fibra_<Comuna>.json` si los
usa).

**2. Variables en Vercel**

Las que nombra el bloque: roles, raíz y colas de Dropbox, piloto, y `PROYECTO_ABC_PANEL_TOKEN` (32 caracteres o más,
distinto del de DPR). Si el cliente exige su propio Dropbox, agregar `env.dropbox` con los nombres de sus tres
credenciales.

**3. Datos propios**

- **Dropbox**: una carpeta raíz propia y, si hace falta separación total, una app de Dropbox propia.
- **Servidor de oficina**: otra instancia del servicio en otra carpeta (`/opt/<proyecto>/tools/parte-diario`), con
  otro nombre de proyecto de Docker Compose (por lo tanto su propia base y volumen) y su propio `.env`
  (`PARTE_PANEL_TOKEN` = el token del proyecto), `comunas.json` y `proyecto.json` (licitación, nombre, correos,
  planillas, `fibra.comunas`).
- **Vercel Blob**: cada proyecto ya escribe bajo `intranet/proyectos/<slug>/`, cifrado con su propio token. Un
  almacén aparte solo hace falta si el cliente lo pide.

**4. Contrato de datos del nuevo proyecto**

- Conseguir las planillas oficiales y generar los JSON con `contrato_levantamiento.py` / `contrato_fibra.py`, o
  escribir un generador nuevo si las planillas tienen otra estructura.
- Armar el catálogo de puntos.
- Si el parte diario usa otras columnas que B..H, adaptar `parte/planilla.py` y `parte/generar.py`.

**5. Dominio propio (pendiente de programar)**

- Agregar el dominio en Vercel (Settings → Domains) al mismo proyecto.
- En `src/middleware.ts`, si el dominio es el del proyecto nuevo, llevar a su mini-sitio
  (`/intranet/proyectos/<slug>`) o a una portada propia, y no mostrar el sitio de Visionaria.
- La cookie de sesión queda en el dominio desde el que se inició sesión, y el enlace mágico vuelve al mismo dominio
  (usa `req.nextUrl.origin`). Falta decidir el remitente y el texto del correo por dominio, y la marca (logo,
  colores) si el cliente debe ver la suya.

**6. Piloto y salida**

- Modo piloto con colas `_PILOTO` y copias de planillas.
- Pruebas de aislamiento: un usuario de un proyecto no ve nada del otro (app, panel, Personas, Dropbox), un teléfono
  con los dos proyectos no mezcla registros, y el servicio de un proyecto no lee las colas del otro.
- Fecha de corte desde la cual nadie escribe a mano en las hojas que maneja el servicio.

### 6.3 Lo que hay que definir con el nuevo proyecto

1. Dominio y si el cliente verá una marca propia o la de Visionaria.
2. Zonas o comunas, tipos de punto y catálogo inicial.
3. Planillas del contrato: cuál es el entregable y qué columnas se llenan desde terreno.
4. Qué módulos necesita (parte diario, levantamiento, fibra, otros) y qué roles.
5. Si habrá externos y qué podrán hacer.
6. Dónde correrá su servicio de oficina (mismo servidor u otro) y quién lo mantiene.
7. Reglas de correo del contrato (equivalentes a DIR-P07).

---

## 7. Brechas conocidas

- **Subida de externos**: resuelta para el rol `terreno_externo` (Costa Arauco): el servidor revisa cada ruta y entrega
  un enlace de Dropbox para un solo archivo (`/api/evidencias/p/<slug>/subida`). Los externos de «Calidad de fibra» de
  DPR todavía no envían: si hace falta, se les aplica el mismo mecanismo.
- **Pruebas de aislamiento**: `node tools/pruebas-aislamiento/probar.mjs`, después de `npm run build`, antes de cada
  publicación.
- **Usuario invitado de solo lectura**: se planteó y quedó en pausa. Se haría negando el token de Dropbox en el
  servidor y desactivando las acciones en la app.
- **Forma de publicar**: los últimos cambios llegaron a `main` por pull request (#38 a #40). Conviene fijar un solo
  método.
- **Pruebas automáticas**: solo hay pruebas unitarias del módulo de correos (`tools/parte-diario/tests`). La app y la
  Intranet se verifican con `tsc` y `npm run build`.

---

## 8. Mapa de archivos

```
src/
  app/[locale]/intranet/           Intranet: portada, admin, panel, proyectos/[slug]/{page,panel,personas}
  app/api/intranet/                auth, status, content, panel (+ingest), proyectos/[slug]/personas
  app/api/evidencias/              app, assets/[file], config, dropbox-token, latido, levantamiento (DPR)
  app/api/evidencias/p/[slug]/     lo mismo para cada otro proyecto
  lib/                             session, projects, personas, panelStore, latidos, dropboxServer,
                                   evidenciasAuth, evidenciasRutas (servidor de la app), intranetContent
  evidencias-assets/               PWA: index.html, sw.js, app/core/media/storage/dropbox-client.mjs,
                                   levantamiento.mjs, fibra.mjs, fibra-reglas.mjs, catalogue.json,
                                   levantamiento.json, fibra_<Comuna>.json (DPR);
                                   proyectos/<slug>/ con los datos de cada otro proyecto
  middleware.ts                    idioma (next-intl); aquí iría el ruteo por dominio
tools/parte-diario/
  parte/                           cli, db, dropbox, ingestar, generar, planilla, office (LibreOffice),
                                   levantamiento, fibra, panel, correo, reenlazar
  contrato_levantamiento.py        genera el contrato del levantamiento desde el formulario
  contrato_fibra.py                genera el contrato de fibra desde «Tendido FO»
  schema.sql, docker-compose.yml, Dockerfile, instalar.sh, parte.sh
  .env.ejemplo, comunas.ejemplo.json, proyecto.ejemplo.json, LEEME.md
```
