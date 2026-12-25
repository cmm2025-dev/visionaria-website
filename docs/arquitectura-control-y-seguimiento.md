# Arquitectura de control y seguimiento de proyectos

Estado al 25-12-2026, rama `claude/repo-access-check-tlm2nq` (`5dd9558`), igual a `main`.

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

## 5. Qué es genérico y qué está atado a DPR Antofagasta

La arquitectura ya contempla varios proyectos (`PROJECTS`, mini-sitio por `slug`, Personas por proyecto), pero varias
piezas todavía tienen DPR escrito en el código. Esto es lo que hay que parametrizar antes de sumar un segundo
proyecto:

| Pieza | Situación hoy | Archivo |
|---|---|---|
| Proyecto de la app Evidencias | Constante `PROYECTO = 'dpr-antofagasta'` | `src/lib/evidenciasAuth.ts` |
| Quién ve todo | Correo fijo y `'dpr-antofagasta'` | `src/app/api/evidencias/config/route.ts` |
| Redirección sin acceso | A `/es/intranet/proyectos/dpr-antofagasta` | `src/app/api/evidencias/app/route.ts` |
| Panel | Solo acepta el slug de DPR, comunas y enlace fijos, lee `catalogue.json` | `…/[slug]/panel/page.tsx`, `PanelClient.tsx`, `api/intranet/panel/route.ts`, `intranet/panel/page.tsx` |
| Resumen del panel | **Un solo blob para todo**, sin proyecto en la ruta | `src/lib/panelStore.ts` |
| Latidos | **Un solo prefijo**, sin proyecto | `src/lib/latidos.ts` |
| Comunas | Antofagasta, Calama y Tocopilla repetidas | `dropboxServer.ts`, `core.mjs`, `fibra.mjs`, `PanelClient.tsx`, `projects.ts`, `personas.ts`, `tools/…/fibra.py` |
| Actividades, ejecutores | Listas de la planilla DPR | `src/evidencias-assets/core.mjs` |
| Catálogos y contratos | Datos de DPR | `catalogue.json`, `levantamiento.json`, `fibra_*.json` |
| Dropbox y colas | Una sola app de Dropbox y una sola raíz por variable de entorno | `src/lib/dropboxServer.ts` |
| Roles de Personas | Roles de fibra (`contratista_fo`, `inspector_fo`, `oficina`) y semilla de DPR | `src/lib/personas.ts` |
| Raíz por defecto | `/2026-DPR-ANF_OPERACIONES` | `dropboxServer.ts`, `app.mjs` |
| Dominio | `https://www.visionaria.cl` en el sitemap; login, sesión y app sin dominio propio | `src/app/sitemap.ts` |
| Servicio de oficina | Una instancia = un proyecto (bien). Columnas B..H de la planilla y comunas de fibra fijas | `tools/parte-diario/…` |

---

## 6. Cómo sumar un proyecto nuevo con dominio y datos propios

### 6.1 Decisión previa: ¿un solo sistema o una copia?

| | A. Mismo repositorio, multi-proyecto (recomendada) | B. Copia del repositorio |
|---|---|---|
| Dominio | Se agrega a este proyecto de Vercel y el sitio decide por dominio qué proyecto muestra | Proyecto de Vercel nuevo con su dominio |
| Datos | Separados por proyecto: Dropbox, Blob, claves y servicio de oficina propios | Totalmente separados |
| Mejoras | Una mejora de la app o del panel llega a todos los proyectos | Hay que portar cada mejora a mano |
| Trabajo inicial | Parametrizar lo de la sección 5 | Copiar y reemplazar DPR por el nuevo |
| Riesgo | Un error de configuración podría mezclar proyectos: requiere pruebas de aislamiento | Bajo acoplamiento, pero las dos copias divergen |

La opción A es la que aprovecha la arquitectura de control y seguimiento. La B solo conviene si el nuevo proyecto
será de otra empresa o necesita otro ciclo de publicación.

### 6.2 Pasos con la opción A

**1. Parametrizar el código (una sola vez)**

- Mover a cada entrada de `PROJECTS` lo que hoy está fijo: comunas o zonas, actividades y ejecutores, catálogo,
  contratos de levantamiento, quién ve todo, roles de Personas y, por proyecto, los nombres de las variables de
  Dropbox, colas, piloto y token del panel.
- Que la app Evidencias reciba el proyecto (`/api/evidencias/app?p=<slug>`, o según el dominio) y cargue sus
  catálogos desde `assets/<slug>/…`. El service worker y la base local (IndexedDB) deben llevar el slug en el
  nombre, para que un teléfono con dos proyectos no los mezcle.
- Panel y latidos por proyecto: `intranet/proyectos/<slug>/panel/…` en Blob, cada uno con su propio
  `PANEL_INGEST_TOKEN`, e `/api/intranet/panel/ingest` que identifique el proyecto por el token.
- Quitar las constantes de la sección 5 y las comunas repetidas.

**2. Dominio propio**

- Agregar el dominio en Vercel (Settings → Domains) al mismo proyecto.
- En `src/middleware.ts`, si el dominio es el del proyecto nuevo, llevar a su mini-sitio
  (`/intranet/proyectos/<slug>`) o a una portada propia, y no mostrar el sitio de Visionaria.
- Login: la cookie de sesión vale para el dominio desde el que se inició sesión. Hay que confirmar que el enlace
  mágico vuelva al mismo dominio (hoy usa `req.nextUrl.origin`, así que funciona) y decidir si el remitente y el
  texto del correo cambian según el dominio.
- Si el cliente debe ver su propia marca: logo, colores y textos por proyecto.

**3. Datos propios**

- **Dropbox**: una carpeta raíz propia y, si el cliente exige separación total, una app de Dropbox propia con sus
  credenciales.
- **Vercel Blob**: un almacén propio, o al menos todo bajo `intranet/proyectos/<slug>/` con su propia clave de
  cifrado.
- **Servidor de oficina**: otra instancia del servicio en otra carpeta
  (`/opt/<proyecto>/tools/parte-diario`), con su propio nombre de proyecto de Docker Compose, por lo tanto su propia
  base PostgreSQL y su propio volumen, y su propio `.env`, `comunas.json` y `proyecto.json`.
- **Correos**: licitación, nombre, dominios internos y destinatarios propios en `proyecto.json`.

**4. Contrato de datos del nuevo proyecto**

- Conseguir las planillas oficiales (planilla de terreno, formularios de levantamiento) y generar los JSON con
  `contrato_levantamiento.py` / `contrato_fibra.py`. Si las planillas tienen otra estructura, adaptar o escribir un
  generador nuevo.
- Armar el catálogo de puntos.
- Si el parte diario usa otras columnas que B..H, adaptar `parte/planilla.py` y `parte/generar.py`.

**5. Personas y accesos**

- Crear las variables `PROYECTO_<CODIGO>_TERRENO` y `PROYECTO_<CODIGO>_GESTION` en Vercel.
- Definir quién administra Personas del proyecto y cargar a los externos con fecha de término.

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

- **Subida de externos**: el código dice que un externo de «Calidad de fibra» sube por «enlaces de un solo uso que
  emite el servidor», pero esa ruta no existe todavía. Hoy `api/evidencias/dropbox-token` solo responde a terreno y
  gestión, así que un externo puede llenar fichas en el teléfono pero no enviarlas.
- **Panel y latidos sin proyecto**: hoy son globales. Con un segundo proyecto se mezclarían (sección 5).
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
  app/api/evidencias/              app, assets/[file], config, dropbox-token, latido, levantamiento
  lib/                             session, projects, personas, panelStore, latidos, dropboxServer,
                                   evidenciasAuth, intranetContent
  evidencias-assets/               PWA: index.html, sw.js, app/core/media/storage/dropbox-client.mjs,
                                   levantamiento.mjs, fibra.mjs, fibra-reglas.mjs, catalogue.json,
                                   levantamiento.json, fibra_<Comuna>.json
  middleware.ts                    idioma (next-intl); aquí iría el ruteo por dominio
tools/parte-diario/
  parte/                           cli, db, dropbox, ingestar, generar, planilla, office (LibreOffice),
                                   levantamiento, fibra, panel, correo, reenlazar
  contrato_levantamiento.py        genera el contrato del levantamiento desde el formulario
  contrato_fibra.py                genera el contrato de fibra desde «Tendido FO»
  schema.sql, docker-compose.yml, Dockerfile, instalar.sh, parte.sh
  .env.ejemplo, comunas.ejemplo.json, proyecto.ejemplo.json, LEEME.md
```
