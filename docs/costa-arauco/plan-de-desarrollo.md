# Costa Arauco · Plan de desarrollo

Respuesta del área de desarrollo al traspaso `CAR-01-ES-003` (25-12-2026). El avance por fases y la bitácora se llevan
en `roadmap.md`. Contrasta cada entrega con el código del
repositorio al 25-12-2026 (`main` en `9706041`) y fija lo que desarrollo necesita para cumplir las fechas.

---

## 1. Resumen

| # | Entrega | Fecha pedida | Estado o esfuerzo estimado | Bloqueos |
|---|---|---|---|---|
| E0 | Arquitectura con varios proyectos | 08-01-2027 | **Hecha y en producción** (25-12-2026). Script de pruebas de aislamiento listo (§4.5) | — |
| E1 | CAR base y rol `terreno_externo` | Piloto semana del 11-01-2027 | **Parte web lista** (25-12-2026, §4.4 y §4.5). Falta la instancia del servicio y su prueba con las planillas | Carpetas de frente dentro de la raíz, estructura de las planillas, usuarios (pendientes 2 y 3 del traspaso) |
| E2 | Comunicaciones, plazos, hechos e instrucciones | 15-02-2027 | 8 a 10 días | Feriados 2028, modelos de carta |
| E3 | Personal habilitado | 15-02-2027 | 4 a 5 días | Primera lista publicada por Prevención |
| E4 | Prevención e incidentes | 15-03-2027 | 4 a 5 días | Formato del informe PP09-F01 |
| E5 | Señalización y segregación | 15-03-2027 | 4 a 5 días | Formato de la autorización de trabajo en ruta, Plan de Gestión de Tránsito |
| E6 | Imprevistos y clima | 15-04-2027 | 5 a 7 días | — (la planilla y los datos de prueba ya vienen en el paquete) |
| E7 | Fibra subterránea e importación de línea base | 30-04-2027 | 5 a 7 días | Formulario «Tendido FO» de CAR, coordenadas y tramos |

Los días son de trabajo efectivo de desarrollo. Todo lo que corre en el servidor de oficina (segunda instancia del
servicio, lectura de planillas, escritura con LibreOffice) necesita acceso a ese servidor: con el PC conectado por
Remote Control o por la sesión que trabaja allí.

---

## 2. E0 · Arquitectura con varios proyectos

Se hizo el 25-12-2026 (commit `7e1b637`, en `main` con `9706041`). Detalle en
`docs/arquitectura-control-y-seguimiento.md`, §5.

| Punto de ES-001 §11 | Estado |
|---|---|
| 1. Mover a `PROJECTS` lo fijo de DPR | Hecho: comunas, actividades, ejecutores, catálogo, quién ve todo, redirección, raíz, colas y token del panel. Los roles de Personas siguen siendo los de la fibra de DPR: CAR agrega los suyos en E1 |
| 2. Panel y latidos por proyecto | Hecho: blobs bajo `intranet/proyectos/<slug>/` y `ingest` que reconoce el proyecto por su token |
| 3. App con el proyecto, catálogos propios, service worker e IndexedDB con el slug | Hecho, con una diferencia de forma: la app de CAR vive en `/api/evidencias/p/costa-arauco/app` (no `?p=costa-arauco`) y sus datos en `src/evidencias-assets/proyectos/costa-arauco/`. Es equivalente y evita que un parámetro mal puesto abra un proyecto con el almacenamiento de otro |
| 7. Pruebas de aislamiento | Hechas a mano con un proyecto temporal (accesos, tokens, panel, almacenamiento en el teléfono, sin señal). **Falta** dejarlas como script que se corra antes de cada publicación |

Criterio «el servicio de CAR no lee colas de DPR»: el servicio ya es una instancia por proyecto con su propio `.env`.
En E1 se agrega una verificación al arrancar: rechaza cualquier ruta configurada fuera de su raíz.

---

## 3. Decisiones que hacen falta

### 3.1 Cómo sube sus archivos un `terreno_externo` · resuelto el 25-12-2026: enlaces por archivo

La decisión del 25-12-2026 da al externo «un token de Dropbox de corta duración» con **escritura solo en las colas y
carpetas de fotos de sus zonas**. Dropbox no permite eso: un token de acceso, aunque dure 4 horas, tiene el mismo
alcance que la app de Dropbox completa. Con él, el supervisor de un subcontrato podría leer, escribir o borrar
cualquier archivo de Operaciones de los dos proyectos. No hay forma de acotarlo a una carpeta.

La única manera de cumplir la condición es que el servidor autorice cada archivo:

| | A. Token de Dropbox (lo decidido) | B. Enlace de subida por archivo (recomendado) |
|---|---|---|
| Cómo funciona | El teléfono recibe el token y sube donde quiere | El teléfono pide permiso para subir un archivo a una ruta exacta. El servidor revisa que la ruta sea de su empresa, su zona y su proyecto, y entrega un enlace de Dropbox válido solo para ese archivo (`get_temporary_upload_link`) |
| Qué ve el externo | Todo Operaciones, de los dos proyectos | Nada: no tiene acceso a Dropbox, solo a los enlaces que el servidor le da |
| Captura sin señal y envío al volver | Sí | Sí, igual |
| Trabajo | Ninguno extra, pero no cumple la condición | 1 a 2 días dentro de E1 |

Recomiendo **B para los externos**, manteniendo el token para el personal interno, como en DPR. Cumple lo que pide la
decisión (el supervisor captura y envía, y escribe solo en sus zonas) y es lo que el código ya anunciaba para los
externos de DPR, que hoy no pueden enviar.

### 3.2 Ubicaciones sin frente (no bloquea)

`BOD-STK` (bodega) e `ING` (ingeniería de detalle) no tienen zona, y el servicio escribe una planilla por zona.
Propuesta: `ING` no entra a la app de terreno. `BOD-STK` queda fuera de E1 y entra cuando se defina en qué planilla se
anotan la recepción y el inventario.

### 3.3 Listas del parte diario mientras no estén en las planillas (no bloquea)

Por el principio 1, «Hecho», «Archivo» y «Ejecutó» salen de la hoja «Listas» de cada planilla `CAR-04-PL-00x`, que
todavía no están cargadas (pendiente 5). Para no frenar el piloto, E1 usa la propuesta de ES-001 §4 en la
configuración del proyecto y agrega un comando que compara esas listas con las de las planillas cuando existan. Si
difieren, prevalece la planilla.

---

## 4. E1 · CAR base

### 4.1 Lo que se construye

1. **Proyecto en `PROJECTS`:** `costa-arauco`, zonas `R160`, `LPR` y `CPD`, módulos según la tabla de permisos del
   traspaso (§4.2), quién ve todo (el Director) y token de panel propio.
2. **Catálogo:** las 35 ubicaciones con frente, convertidas al formato de la app, todas «Por ubicar» hasta cargar las
   coordenadas.
3. **Parte diario de CAR en la app:**
   - etapas según el tipo de ubicación (punto de captura, plaza de peaje, recinto), con las tomas guiadas de cada etapa
     (hoy la app tiene un solo protocolo para todo);
   - nombre de foto `CAR-<ubicación>-<etapa>-<AAAAMMDD>-<hhmmss>-<n>.<ext>` y carpeta
     `<frente>/Fotos/<ubicación>/<etapa>/`, como regla del proyecto (DPR sigue con la suya);
   - fechas DD-MM-AAAA en pantalla y rutas de 200 caracteres o menos;
   - sin «Novedades» como actividad: pasan al módulo de hechos (E2).
4. **Rol `terreno_externo`:** nuevo rol en «Personas del proyecto», con empresa, zonas y fecha de término. Con la
   decisión 3.1:
   - sube por enlaces de un solo archivo, solo en sus zonas;
   - ve solo los registros de su empresa;
   - no ve módulos de gestión;
   - pierde el acceso al día siguiente de su fecha de término (ya se revisa en cada consulta).
5. **Regla 12 (permisos por rol, nunca por dominio):** hoy la Intranet trata a cualquier `@visionaria.cl` como
   personal interno y le muestra los enlaces internos. Una cuenta provisoria como la de Dictek los vería. En E1, una
   cuenta registrada como externa se trata como externa aunque sea del dominio, y los avisos internos van solo a
   `gestion` y `personas`.
6. **La Sala no se toca:** la app y el servicio rechazan cualquier ruta bajo `/Proyectos/2026-Sala_CostaArauco`, aunque
   alguien la configure por error.
7. **Servicio de oficina:** segunda instancia (`/opt/costa-arauco/tools/parte-diario`, Compose `car-parte`) con su
   `comunas.json` (R16, LPR, CPD), su `proyecto.json` (asunto `[SCCA 04-DS150][Costa Arauco][TIPO][TEMA]`, solo
   correos internos) y su token del panel. Si las planillas `CAR-04-PL-00x` no tienen las columnas B..H de DPR, se
   adapta `parte/planilla.py` y `parte/generar.py`.
8. **Script de pruebas de aislamiento** (cierra E0) y pruebas de los criterios de E1.

### 4.2 Lo que desarrollo necesita para el piloto del 11-01-2027

| Qué | Quién | A más tardar |
|---|---|---|
| Respuesta a la decisión 3.1 | Dirección | 29-12-2026 |
| Raíz exacta en Dropbox y nombres de las carpetas de frente | Dirección | 04-01-2027 |
| Planillas `CAR-04-PL-001` a `003` en Operaciones (al menos la del CPD), para revisar su estructura | Dirección e Ingeniería | 06-01-2027 |
| Correo del Jefe de Proyecto, supervisor de Dictek, zonas de los dos supervisores | Dirección | 06-01-2027 |
| Servidor de oficina conectado para instalar la segunda instancia | Dirección | 07-01-2027 |
| Variables de Vercel de CAR (desarrollo entrega la lista con los nombres exactos) | Quien administra Vercel | 08-01-2027 |

### 4.3 Configuración que no va al repositorio

Los usuarios iniciales (`usuarios_iniciales.csv`) se cargan como variables de Vercel (`PROYECTO_CAR_TERRENO`,
`PROYECTO_CAR_GESTION`) y en «Personas del proyecto» (los dos supervisores, con su empresa, zonas y fecha de término).
Desarrollo no sube ese archivo.

---

### 4.4 Raíz por identificador (decisión del 25-12-2026)

La raíz de Operaciones de CAR es la carpeta «COAR-Gestion», y se configura **solo por su id fijo de Dropbox**
(`id:_zcv9S0iaooAAAAAAAAAAg`), que no cambia al moverla ni al renombrarla. En el código y en el servicio, `/CAR` es una
etiqueta: todas las rutas empiezan con ella, y se cambia por el id justo antes de llamar a Dropbox.

- **Nada guarda el nombre de la carpeta:** la app guarda la ruta bajo `/CAR` y el id de cada archivo; el servicio
  guarda lo mismo en su base. Las colas se configuran relativas a la raíz.
- **Enlaces del panel:** el servidor pregunta a Dropbox dónde está la foto en el momento de abrirla, así que el enlace
  sigue funcionando después de mover o renombrar la carpeta.
- **Sin id configurado, la app no envía nada** (enviar a la etiqueta crearía una carpeta «/CAR» suelta).
- **La Sala:** la app y el servicio revisan dónde está de verdad ese id y no hacen nada si cae dentro de la Sala.
- **DPR** sigue con su raíz por nombre (y su alias de noviembre). Se puede migrar al mismo esquema más adelante; es un
  cambio aparte, porque DPR ya tiene en su base y en sus planillas rutas guardadas con el nombre.

### 4.5 Estado al 25-12-2026

**Hecho en el código (rama `claude/repo-access-check-tlm2nq`):**

- `costa-arauco` en `PROJECTS`: frentes R160, LPR y CPD, módulos por rol, el Director como «quien ve todo», token de
  panel propio y la Sala como ruta prohibida.
- Catálogo, etapas, tomas guiadas y «Ejecutó» desde lo que el equipo publica en `Entrada` (extracto del registro
  maestro y listas del parte diario), que el servicio deja en `Nucleo/Estado/` y el servidor lee con la cuenta técnica
  (`src/lib/estadoNucleo.ts`); copia incluida en `src/evidencias-assets/proyectos/costa-arauco/estado.json` (37
  ubicaciones del extracto del 25-12-2026) para cuando no se pueda leer. Reemplaza al catálogo de 34 del traspaso.
- Parte diario por etapa: las etapas dependen del tipo de ubicación (según «Hecho»: punto de cámara E00 a E12, plaza de
  peaje E00 a E04, CPD, CENCO y sala espejo E00 a E04, acceso web E01 y E02), cada etapa muestra sus tomas guiadas y recuerda los documentos que se entregan aparte, sin
  novedades ni «GENERAL». Fotos `CAR-<ubicación>-<etapa>-<AAAAMMDD>-<hhmmss>-<n>.jpg` en
  `<raíz>/<frente>/Fotos/[_PILOTO_CAPTURA/]<ubicación>/<etapa>/`, con rutas de 200 caracteres o menos. Si ejecutó un
  valor que «Requiere nombre» («Otro»), la observación es obligatoria.
- Rol `terreno_externo` en «Personas del proyecto» (exige fecha de término). El externo ve solo sus frentes y el parte
  diario; envía por **enlaces de un solo archivo**, y el servidor revisa que cada ruta sea de su zona, de una ubicación
  de esa zona y de una etapa de esa ubicación, dentro o fuera del piloto según corresponda. Nunca recibe el token de
  Dropbox ni el avance del equipo.
- Regla 12: una cuenta registrada como externa es externa aunque sea `@visionaria.cl` (no ve enlaces internos, no
  recibe roles de las listas de personal) y, vencida, no puede iniciar sesión.
- La Sala: la app rechaza raíces y colas que apunten ahí, y el servicio rechaza toda operación sobre ella
  (`PARTE_RUTAS_PROHIBIDAS`).
- Servicio: ejemplos de `comunas.json`, `proyecto.json` y `.env` de CAR en `tools/parte-diario/ejemplos/costa-arauco/`
  y cómo levantar la segunda instancia (`LEEME.md`).
- **Pruebas:** `node tools/pruebas-aislamiento/probar.mjs` (después de `npm run build`) corre las pruebas: accesos, tokens,
  enlaces de subida, panel, login, regla 12, raíz por identificador (también sin el id configurado) y, en un
  navegador, un teléfono con los dos proyectos (guardado de un registro en cada uno, nombres y carpetas, sin señal).
  Son 82, todas en verde. La página, las comunas, las actividades y los
  ejecutores de DPR son idénticos a los de antes de separar los proyectos.

**Variables de Vercel de CAR** (las crea quien administra Vercel):

| Variable | Valor |
|---|---|
| `PROYECTO_CAR_GESTION` | Director, Administrador de Contrato y Jefe de Proyecto |
| `PROYECTO_CAR_TERRENO` | Terreno interno (hoy, el Jefe de Proyecto) |
| `PROYECTO_CAR_DROPBOX_ID` | `id:_zcv9S0iaooAAAAAAAAAAg` (el id fijo de la carpeta raíz, hoy «COAR-Gestion») |
| `PROYECTO_CAR_COLA_PARTE` | `Nucleo/Colas/Parte diario` (relativa a la raíz) |
| `PROYECTO_CAR_DROPBOX_APP_KEY`, `PROYECTO_CAR_DROPBOX_APP_SECRET`, `PROYECTO_CAR_DROPBOX_REFRESH_TOKEN` | La cuenta técnica de la app (ES-003 §3.4). Sin ellas, CAR no llama a Dropbox: nunca usa la app de la empresa |
| `PROYECTO_CAR_PILOTO` | `1` durante el piloto |
| `PROYECTO_CAR_PANEL_TOKEN` | 32 caracteres o más, distinto del de DPR (el mismo en el `.env` del servicio de CAR) |

Los dos supervisores se cargan desde la página «Personas del proyecto» de CAR (la ven el Director y el Administrador),
con empresa, frente y fecha de término del subcontrato.

**Falta para cerrar E1:**

- Instalar la segunda instancia del servicio en el servidor de oficina y revisar las planillas `CAR-04-PL-00x`.
- Crear dentro de la raíz las carpetas de frente («Ruta 160», «Peajes LPR», «CPD y centros de monitoreo», como están en
  `carpetasZona`), `Común/…` y `_Colas/Parte diario/_PILOTO/<Zona>`: la carpeta «COAR-Gestion» está vacía.
- Confirmar con las credenciales reales que la app de Dropbox de la empresa ve la carpeta por su id.
- Probar con Dropbox real la subida por enlace desde un teléfono: el envío directo del navegador al enlace de Dropbox
  no se puede probar sin credenciales.
- El rol `calidad` del Jefe de Proyecto queda para E7 (revisión de línea base y fibra).

## 5. E2 a E7

| # | Qué se construye | Notas |
|---|---|---|
| E2 | Libro de comunicaciones con folios correlativos, huella SHA-256 y hora del servidor; motor de plazos con `plazos.json` y feriados; semáforo y alertas a 5 y 2 días; cola de correspondencia (`.eml`, `.msg`); expediente por tema; importación del libro previo. Hechos e instrucciones de ES-001 §7, con su cola y sus avisos | Solo `gestion`. Ningún correo sale a COAR ni al Inspector Fiscal: el servicio prepara y registra |
| E3 | Lectura de la lista publicada por Prevención; estados y avisos de vencimiento y de lista sin publicar; asistencia en faena que no deja elegir a un no habilitado; vehículos | Al teléfono llegan solo nombre, empresa, cargo, tareas y vigencia. Nunca RUT ni el motivo real del bloqueo |
| E4 | Botón «Incidente» sin señal, charla diaria, listas de EPP y permisos; avisos inmediatos; folio CL preparado; cierre solo con medidas verificadas | |
| E5 | «Faena del día» con plan de señalización y autorización de trabajo en ruta; bloqueo del parte diario sin autorización vigente o sin la lista con fotos; aviso de vencimiento | |
| E6 | Chequeo de clima diario, botón «Detención», clasificación A a D, holgura climática; escritura en «Chequeo diario» y «Registro» de `CAR-06-RG-001` con LibreOffice, sin tocar fórmulas | Se acepta con `prueba_clima.json` |
| E7 | Formulario y generador de fibra subterránea; importación de la línea base hecha en Excel con sus fotos y fechas | Necesita el formulario «Tendido FO» de CAR y los tramos de la troncal |

Cada entrega se publica en `main` solo después de pasar sus criterios de aceptación y las pruebas de regresión de DPR.

---

## 6. Riesgos

- **Plazo del piloto:** E1 cabe antes del 11-01-2027 solo si la decisión 3.1 y los datos del §4.2 llegan a tiempo.
  Sin las planillas de terreno, el piloto puede capturar y enviar a la cola, pero no escribir en la planilla.
- **Acta de entrega del 04-01-2027:** la app de CAR no estará en producción ese día. Vale el plan de contingencia de
  ES-001 §12 (fotos con la convención de nombres y formulario Excel, importados después).
- **Estructura de las planillas:** si `CAR-04-PL-00x` difiere de la de DPR, adaptar el servicio suma 2 a 3 días a E1.
