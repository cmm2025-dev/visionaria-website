# Costa Arauco · Roadmap de desarrollo y bitácora

Documento vivo del área de desarrollo. Ordena las entregas E0 a E7 del traspaso `CAR-01-ES-003` en fases verificables y
registra el avance. Cada fase termina con algo que se puede probar, y se publica en `main` solo con sus pruebas y las
de regresión de DPR en verde (`node tools/pruebas-aislamiento/probar.mjs`).

**Estados:** ✅ hecha · 🔄 en curso · ⏳ pendiente · ⛔ bloqueada por un dato externo.

Las fechas objetivo son las del traspaso; las de las fases son internas de desarrollo.

---

## Resumen

| Entrega | Objetivo | Estado | Avance |
|---|---|---|---|
| E0 · Varios proyectos y acceso acotado | 08-01-2027 | 🔄 código listo; falta la cuenta técnica y los permisos en Dropbox | 5/6 fases |
| E1 · CAR base y terreno externo | Piloto semana del 11-01-2027 | 🔄 web en producción; falta servicio y prueba real | 5/7 fases |
| E2 · Comunicaciones, plazos, hechos e instrucciones | 15-02-2027 | ✅ publicado 25-12-2026 | 7/7 fases |
| E3 · Personal habilitado | 15-02-2027 | ✅ publicado 26-12-2026 | 4/4 fases |
| E4 · Prevención e incidentes | 15-03-2027 | ✅ publicado 26-12-2026 | 4/4 fases |
| E5 · Señalización y segregación | 15-03-2027 | ✅ código listo; se enciende con la primera ATR (hacia el 19-01-2027) | 4/4 fases |
| E6 · Imprevistos y clima | 15-04-2027 | ⏳ | 0/5 fases |
| E7 · Fibra subterránea e importación de línea base | 30-04-2027 | ⏳ | 0/4 fases |

---

## Cómo encaja cada módulo en la arquitectura

Todos los módulos nuevos siguen el mismo camino que el parte diario, para respetar los principios de la arquitectura
(la oficina no se expone, nada se borra, primero el teléfono):

```
App o Intranet ──► Dropbox: _Colas/<módulo>/ (un JSON por envío o solicitud)
                        │
Servicio de oficina ◄───┘  asigna folio y hora del servidor, calcula la huella SHA-256 y los plazos,
   (PostgreSQL, solo        guarda sin borrar, escribe las planillas con LibreOffice, envía avisos INT
    conexiones salientes)   │
                            └──► resumen cifrado por proyecto ──► Intranet (solo los roles que corresponden)
```

- **Folios correlativos sin huecos:** los asigna solo el servicio, que es el único que escribe en la base.
- **Hora del servidor:** la del servicio al registrar; la del teléfono o la Intranet queda como dato informativo.
- **La Intranet nunca lee la base:** recibe un resumen cifrado con el token del proyecto, como el panel.
- **Ningún correo sale a COAR ni al Inspector Fiscal:** el servicio solo envía correos internos (`correo.py`).

---

## E0 · Varios proyectos y acceso acotado 🔄

El traspaso actualizado (ES-003 §3.4) agrega a E0 el acceso acotado: cuenta técnica de Dropbox propia de la app, tres
zonas (`Nucleo`, `Entrada`, `Salida`) dentro de la carpeta de la app y ninguna credencial en los teléfonos.

| Fase | Contenido | Estado |
|---|---|---|
| E0.1 | Todo lo propio de un proyecto en `PROJECTS` | ✅ 25-12-2026 |
| E0.2 | Panel y latidos por proyecto, con token propio | ✅ 25-12-2026 |
| E0.3 | App por proyecto (`/api/evidencias/p/<slug>`), almacenamiento separado en el teléfono | ✅ 25-12-2026 |
| E0.4 | Pruebas de aislamiento repetibles | ✅ 25-12-2026 |
| E0.5 | **Acceso acotado en el código:** CAR usa solo su cuenta técnica (nunca la app de la empresa); nadie recibe token, todos suben por enlace de un archivo; fotos en `Nucleo/Fotos/<zona>/…` y colas en `Nucleo/Colas/…`; la app y el servicio no escriben en `Entrada`, no salen de la carpeta de la app y no tocan la Sala ni Operaciones | ✅ 25-12-2026 |
| E0.6 | **Acceso acotado en Dropbox:** cuenta técnica, `Nucleo` restringido a ella, edición en `Entrada` y lectura en `Salida` para el equipo; prueba real contra la Sala y Operaciones | ⛔ pendientes 11 a 14 del traspaso |

**Criterios de aceptación (traspaso):**
- [x] DPR en producción sigue igual (regresión en verde).
- [x] CAR se carga solo desde `PROJECTS`.
- [x] Aislamiento entre proyectos, teléfonos y colas (pruebas automáticas).
- [ ] La cuenta técnica no puede leer ni escribir fuera de la carpeta de la app (E0.6: prueba con Dropbox real). En el código ya hay dos candados más: rutas prohibidas y «solo dentro», en la app y en el servicio.
- [x] Ningún teléfono guarda una credencial de Dropbox (el servidor niega el token en CAR; probado en el navegador).
- [ ] Un enlace emitido para una zona no permite escribir en otra: el servidor solo emite enlaces para rutas de las zonas de la persona (probado); que Dropbox respete la ruta del enlace se confirma en E0.6.
- [x] La app no modifica nada en `Entrada`: el servidor no emite enlaces ahí y el servicio rechaza toda escritura (probado).

---

## E1 · CAR base y rol «terreno externo» 🔄

| Fase | Contenido | Estado |
|---|---|---|
| E1.1 | Proyecto, frentes, catálogo de 34 ubicaciones | ✅ 25-12-2026 |
| E1.2 | Parte diario por etapa con tomas guiadas, nombres y carpetas de CAR | ✅ 25-12-2026 |
| E1.3 | Rol `terreno_externo`, enlaces por archivo, regla 12 | ✅ 25-12-2026 |
| E1.4 | Raíz por id de Dropbox, guardia de la Sala | ✅ 25-12-2026 |
| E1.5 | Publicación en `main` | ✅ 25-12-2026 (`ceac6db`) |
| E1.6 | Segunda instancia del servicio (`car-parte`) y revisión de las planillas `CAR-04-PL-00x` | ⛔ servidor conectado, planillas |
| E1.7 | Piloto en el frente CPD con Dropbox real | ⛔ variables de Vercel, cuenta técnica, supervisores cargados |
| E1.8 | Lectura de `Entrada`: listas del parte diario y extracto del registro maestro (hojas «Puntos» y «Feriados»), publicados por el servicio en `Nucleo/Estado/` para la app | ✅ 25-12-2026 (en la rama; falta probar con la cuenta técnica real, E0.6) |

**Criterios de aceptación (traspaso):**
- [ ] Un supervisor externo captura sin señal, envía al recuperarla, y el registro llega a la planilla de su frente, en `Salida/Planillas de terreno/` (E1.7).
- [x] Las listas del parte diario se leen de `Entrada/Listas del parte diario/` (E1.8): el servicio las publica en `Nucleo/Estado/` y la app, la validación de subidas y el panel las usan; sin lectura, la copia incluida.
- [x] No ve registros de otra empresa ni de otra zona, ni los módulos de gestión (pruebas automáticas).
- [x] Al vencer su fecha de término pierde el acceso (pruebas automáticas).

---

## E2 · Comunicaciones, plazos, hechos e instrucciones ✅

Base: ES-002 §3 y ES-001 §7. Es la entrega más grande; se divide así:

| Fase | Contenido | Estado |
|---|---|---|
| E2.1 | **Motor de plazos:** fecha límite de cada tipo de plazo de `plazos.json` (días hábiles y corridos, «antes de», inmediato, fijado por el documento, mensual, estado de pago siguiente), feriados, semáforo y alertas a 5 y 2 días hábiles (criterio interno). Pruebas unitarias | ✅ 25-12-2026 |
| E2.2 | **Libro en el servicio:** tablas `comunicaciones`, `com_documentos`, `com_eventos`, `plazos` y `feriados`; folios `CAR-CL-`, `CAR-INT-`, `CAR-EXT-` y `COAR-<n>` correlativos sin huecos; huella SHA-256 y hora del servidor; estados y «Vencida» automática; correcciones como folio nuevo que cita al anterior | ✅ 25-12-2026 |
| E2.3 | **Correspondencia:** el servicio registra las copias que el Administrador deja en `Entrada/Correspondencia/` (`.eml` y `.msg`), con folio, huella y fecha de efecto (cl. 36.1); las reconoce por su huella y no las mueve. Feriados leídos del extracto del registro maestro (E1.8) | ✅ 25-12-2026 (en la rama; falta probar con el `.msg` real y la cuenta técnica) |
| E2.4 | **Intranet «Comunicaciones»** (solo `gestion`): libro, plazos con semáforo, búsqueda, ficha del folio y alta o cambio de estado, que viajan al servicio por la cola | ✅ 25-12-2026 (en la rama; falta probar con la cuenta técnica y el servidor) |
| E2.5 | **Hechos e instrucciones:** pantalla en la app (`tecnico` registra sin ver el listado; `terreno_externo` no la ve), cola `_Colas/Hechos/`, tablas `hechos` y `hecho_envios`; correo INT al crearse; aviso a los 20 días de un hecho (la ampliación vence el día 30) y 2 días antes del vencimiento de una instrucción; un hecho abre su folio y su plazo | ✅ 25-12-2026 (en la rama; falta probar con la cuenta técnica y el servidor) |
| E2.6 | **Expediente por tema e importación:** exportación ordenada de folios y documentos de un hecho, multa o reclamo; importación del libro llevado fuera del sistema, con sus fechas originales | ✅ 25-12-2026 (en la rama; falta probar con la cuenta técnica y el servidor) |
| E2.7 | **Panel y avisos:** plazos por vencer y vencidos (sin contenido), hechos abiertos frente al límite de 30 días, instrucciones por vencer; avisos solo a `gestion` y `personas` | ✅ 25-12-2026 (en la rama; falta probar con la cuenta técnica y el servidor) |

**Criterios de aceptación (traspaso):**
- [x] Folios correlativos sin huecos (E2.2): numeración en la misma transacción que el folio; probado que una solicitud fallida no deja hueco.
- [x] Huella SHA-256 y hora del servidor en cada folio y documento (E2.2 folios y eventos, con cadena verificable; E2.3 correos y adjuntos de la correspondencia).
- [x] Sin borrado: una corrección es un folio nuevo que cita al anterior (E2.2): la base rechaza UPDATE, DELETE y TRUNCATE en el libro.
- [x] Fechas límite calculadas con `plazos.json` y la tabla de feriados (E2.1, E2.3): feriados del extracto del registro maestro; si la tabla cambia, los plazos abiertos se recalculan con un evento «plazo», sin tocar el folio.
- [x] Alertas a 5 y a 2 días, y estado «Vencida» automático (E2.1, E2.2, E2.7).
- [x] Expediente por tema exportable (E2.6): por folio o por tema, a `Salida/Expedientes/` con índice HTML y PDF, huellas y copia de los documentos.
- [x] Importa el libro llevado fuera del sistema, conservando las fechas originales (E2.6): planilla en `Entrada/Libro de comunicaciones/`, con sus folios y su estado; la serie sigue desde el mayor.
- [x] Ningún correo sale a COAR ni al Inspector Fiscal (pruebas de `correo.py` y de E2.5: todos los avisos son INT a roles internos).

**Dependencias externas:** ~~el extracto del registro maestro~~ (publicado el 25-12-2026) · ~~un ejemplo de correo~~ (el `.msg` real de COAR con la carta GGCA-072/26, en la Sala) · modelos de carta `CAR-09-MD-001`
(pendiente 4 de la Sala; no bloquean, el libro funciona sin ellos).

---

## E3 · Personal habilitado ✅

| Fase | Contenido | Estado |
|---|---|---|
| E3.1 | Lectura de la lista publicada por Prevención (`Común/Personal/`), tablas `trabajadores` (sin RUT), `habilitaciones`, `vehiculos`, `empresas_autorizadas` | ✅ 25-12-2026 (publicado el 26-12-2026; falta la primera lista de Prevención) |
| E3.2 | Estados «Habilitado», «Por vencer» (30 días o menos), «Bloqueado»; avisos INT de vencimientos, bloqueos y lista sin publicar por más de 7 días | ✅ 25-12-2026 (publicado el 26-12-2026; falta la primera lista de Prevención) |
| E3.3 | App: lista de habilitados por zona y empresa (el externo solo la suya, sin motivo de bloqueo), asistencia en faena que no deja elegir a un no habilitado, ficha de vehículos | ✅ 25-12-2026 (publicado el 26-12-2026; falta la primera lista de Prevención) |
| E3.4 | Cruce mensual con el F-30-1 | ✅ 25-12-2026 (publicado el 26-12-2026; falta la primera lista de Prevención) |

**Criterios:** ✅ un no habilitado no se puede elegir (la app lo deshabilita y el servicio rechaza el registro) · ✅ el
motivo que se muestra es genérico (y el externo no lo ve) · ✅ ningún dato personal llega al teléfono (solo nombre,
empresa, cargo, zonas, tareas y vigencia) · ✅ se avisan vencimientos (30, 15 y 7 días), bloqueos y falta de publicación
(más de 7 días). **Depende de:** primera lista publicada por Prevención (`CAR-12-RG-001_Extracto_habilitados_<AAAA-MM-DD>.xlsx`, resuelto en el traspaso v7; falta crear el registro `CAR-12-RG-001` con su hoja «Habilitación»).

---

## E4 · Prevención e incidentes ✅

| Fase | Contenido | Estado |
|---|---|---|
| E4.1 | Botón «Incidente» sin señal (tipo, lugar, hora, fotos, testigos), cola y tabla `eventos_sso` | ✅ 25-12-2026 (publicado el 26-12-2026) |
| E4.2 | Avisos INT inmediatos al Administrador, a Prevención y al Director; folio CL del aviso a COAR preparado en el libro (E2) | ✅ 25-12-2026 (publicado el 26-12-2026); destinatarios por confirmar |
| E4.3 | Medidas, investigación y cierre: un evento no se cierra con medidas sin verificar | ✅ 25-12-2026 (publicado el 26-12-2026); formato del informe PP09-F01 pendiente (9) |
| E4.4 | Charla diaria con firma, listas de EPP y permisos; panel con días sin accidentes, eventos abiertos y medidas vencidas | ✅ 25-12-2026 (publicado el 26-12-2026); ítems de EPP y permisos propuestos |

**Criterios:** ✅ el botón funciona sin señal y queda «Pendiente de envío» hasta que sube · ✅ un incidente abre su folio CL
en Borrador con el plazo del contrato y avisa al instante (solo INT, nunca a COAR) · ✅ un evento no se cierra sin
investigación ni con medidas sin verificar · ✅ la charla solo acepta firmas de habilitados de la misma empresa · ✅ nada
de datos de salud ni rostros de usuarios de la vía (la app lo recuerda al fotografiar). **Depende de:** E2 (folios) ·
formato del informe PP09-F01 (pendiente 9).

---

## E5 · Señalización y segregación ✅

| Fase | Contenido | Estado |
|---|---|---|
| E5.1 | Plan de señalización por faena (`PSS-<ubicación>-<n>`) con versiones y tipologías del Plan de Gestión de Tránsito | ✅ 26-12-2026 (en la rama); tipologías SG-01 a SG-09 de `listas.json` hasta tener el Plan de Gestión de Tránsito (pendiente 10) |
| E5.2 | Autorización de trabajo en ruta con vigencia; aviso de vencimiento | ✅ 26-12-2026 (en la rama); formato de la ATR pendiente (9) |
| E5.3 | «Faena del día»: el parte diario de una ubicación se bloquea sin autorización vigente o sin la lista de verificación con fotos | ✅ 26-12-2026 (en la rama); ítems de la lista propuestos |
| E5.4 | Panel: faenas activas con plan y autorización, y faenas con observaciones | ✅ 26-12-2026 (en la rama) |

**Criterios:** ✅ el parte diario de una ubicación de R160 o LPR se bloquea (ni siquiera deja tomar las fotos) sin plan
abierto, ATR vigente para su versión e instalación completa con fotos; CPD, bajo techo, no lleva plan · ✅ avisa la ATR
por vencer (3 y 1 días) y la señalización instalada sin ATR · ✅ una versión nueva del plan necesita su propia ATR y una
instalación nueva · ✅ el plan se cierra con el retiro y sus fotos (o, si la faena no se hizo, desde la Intranet con
motivo). **Publicación (decisión 8 de la Dirección):** el módulo queda apagado hasta
que esté por emitirse la primera autorización; se enciende con `PROYECTO_CAR_SENALIZACION=true` en Vercel y el bloque
`senalizacion` en el `proyecto.json` del servicio. **Depende de:** formato de la autorización y qué cambios no requieren
una nueva (pendiente 9) · Plan de Gestión de Tránsito de COAR (pendiente 10) · listas de verificación (pendiente 18).

---

## E6 · Imprevistos y clima ⏳

| Fase | Contenido | Estado |
|---|---|---|
| E6.1 | Cálculo de horas, jornadas-cuadrilla, límites, alertas y holgura con `clima.json`, verificado contra `prueba_clima.json` | ⏳ |
| E6.2 | App: chequeo de inicio de jornada por frente y botón «Detención» sin señal | ⏳ |
| E6.3 | Clasificación A a D por `gestion`; plazos del numeral 4.3.4 y de la cl. 35.6 al libro (E2) | ⏳ |
| E6.4 | Escritura en «Chequeo diario» y «Registro» de `CAR-06-RG-001` con LibreOffice, sin tocar fórmulas | ⏳ |
| E6.5 | Panel: jornadas-cuadrilla perdidas frente a la holgura, eventos B, C y D abiertos | ⏳ |

---

## E7 · Fibra subterránea e importación de línea base ⏳

| Fase | Contenido | Estado |
|---|---|---|
| E7.1 | Formulario «Tendido FO» de CAR y su generador de contrato de datos | ⛔ formulario de CAR |
| E7.2 | Pantalla de fibra subterránea en la app (tramos, ductos, triducto, empalmes, certificación) | ⏳ |
| E7.3 | Formulario de línea base y su pantalla (levantamiento) | ⛔ formulario de CAR |
| E7.4 | Importación de la línea base hecha en Excel, con fotos y fechas originales | ⏳ |

**Depende de:** coordenadas y tramos de la troncal (pendiente 6).

---

## Bitácora de avance

Una línea por avance, la más reciente arriba. Incluye lo hecho, lo probado y lo que quedó pendiente.

| Fecha | Fase | Avance |
|---|---|---|
| 25-12-2026 | E3 | **Personal habilitado.** Servicio (`parte/personal.py`): lee la planilla de Prevención en `Entrada/Personal habilitado/` (`CAR-12-<tipo>-001_Personal_habilitado_<AAAA-MM-DD>.xlsx`, hojas «Habilitados» y «Vehículos» con las columnas de los CSV del traspaso; el código de tipo queda abierto hasta el pendiente 7), la valida (id interno que nunca puede ser un RUT, tareas y motivos de `listas.json`, zonas del proyecto, motivo genérico obligatorio en un bloqueo), guarda cada versión (tablas `personal_versiones`, `habilitaciones`, `vehiculos`, `empresas_autorizadas`, `asistencias`, `personal_avisos`, de solo agregar; `trabajadores` es la vista de la última), calcula el estado (bloqueado por la lista, por vencimiento o por empresa no autorizada; por vencer con 30 días o menos) y publica `Nucleo/Estado/habilitados.json` solo con nombre, empresa, cargo, zonas, tareas, vigencia y estado. Avisos INT a «personal»: vencimientos a 30, 15 y 7 días (el umbral más cercano, una vez), bloqueos y lista sin publicar por más de 7 días (desde la fecha del nombre). Asistencia: cola `Nucleo/Colas/Asistencia/[_PILOTO/]<zona>/<empresa>/`, que el servicio rechaza si trae a alguien no habilitado, de otra empresa o de otra zona, o si no corresponde a su carpeta. Cruce F-30-1 del mes anterior entre el primer y el tercer día hábil (propuesta: lista por empresa y mes en `Entrada/Personal habilitado/F30-1/` con id interno, sin RUT), aviso una vez. **App:** pantalla «Personal» para terreno, gestión y externos: asistencia que solo ofrece habilitados de la empresa y zona (los bloqueados no se pueden marcar; «No habilitado» sin motivo para el externo, que además tiene fija su empresa), lista de habilitados y ficha de vehículos; funciona sin señal. El servidor solo deja a un externo registrar en su empresa y sus zonas. **Panel:** habilitados, por vencer y bloqueados por empresa y por frente, vehículos, antigüedad de la lista y último cruce F-30-1 (solo cuentas). Pruebas: servicio 116, aislamiento 168 de 168 |
| 26-12-2026 | Auditoría | **Auditoría de E0 a E5** (`docs/costa-arauco/auditoria-2026-12-26.md`): revisión independiente del servidor web, el servicio y la app, más dependencias y configuración. Corregido: Next.js 16.2.12 → 16.5.3 (avisos críticos de ejecución remota); rol de base `parte_servicio` sin permisos sobre el esquema y candado de `TRUNCATE` en las 19 tablas de solo agregar; **constancia firmada de autoría** (el servidor deja quién pidió cada enlace y el servicio rechaza un registro que diga ser de otro); adjuntos solo en la carpeta de su módulo; un archivo malo ya no detiene una cola; correos fallidos se reintentan y un aviso con un monto sale sin el monto en vez de perderse; el día del plazo es el de Chile con su cambio de hora; el retiro exige instalación; asistencia que se perdía en el teléfono; reintento y conteo de incidentes, señalización, asistencia y hechos; registro de personas que falla cerrado; protección de la gestión frente al administrador de personas; límite de enlaces de ingreso; lista blanca de campos de la lista de habilitados; teléfono compartido; caducidad de los planes guardados; respaldos con reintento y aviso; instancia única. Quedan abiertos, con dueño: `@vercel/blob` 3.x, token de Dropbox en los teléfonos de DPR, separación de claves del token del panel, enlace de ingreso de un solo uso, cifrado del respaldo. Pruebas: servicio 144, aislamiento 230 de 230 |
| 26-12-2026 | E5 (traspaso v9) | **Decisiones de la Dirección** (ES-002 §6.5): (1) versión nueva exige su ATR e instalación nueva: ya estaba; la Intranet recuerda pedir de una vez las variantes previsibles. (2) CPD exento, salvo una faena marcada «afecta la vía» al crear el plan: entonces la app bloquea esa ubicación y el servicio revisa su parte diario. (3) Carga diferida: la app no bloquea una fecha pasada y avisa que queda como diferido; el servicio la revisa contra la faena de ese día y, si el retraso pasa de 2 días hábiles, avisa también al rol «administrador». (4) Sin GPS: se guarda con observación, la app recuerda mostrar el hito kilométrico y el servicio avisa cuando un supervisor acumula 3 instalaciones o retiros sin GPS en 30 días. (6) Destinatarios: Director y Administrador. (7) Se bloquean las tomas de terreno (fotos y datos); los documentos y videos no pasan por la app, se entregan aparte. (8) **Interruptor:** el módulo está apagado en la web hasta poner `PROYECTO_CAR_SENALIZACION=true`; apagado, la app, el servidor y la Intranet se comportan como antes de E5. Pruebas: servicio 131, aislamiento 225 de 225 |
| 26-12-2026 | E5 | **Señalización y segregación.** Servicio (`parte/senalizacion.py`): planes `PSS-<ubicación>-<n>` con versiones (todo cambio de pista, horario o tipología es una versión nueva con su motivo), tipologías SG-01 a SG-09, elementos, banderilleros, vehículo de protección, ventana, empresa y responsable; Autorización de Trabajo en Ruta registrada contra una versión, con vigencia, folio del libro opcional y anulación con motivo; registros de terreno (instalación con lista de verificación y fotos con GPS, inspección, incidencia, retiro que cierra el plan). Tablas `pss_versiones`, `atr`, `pss_registros`, `pss_acciones`, `pss_avisos`, de solo agregar. Faena habilitada = plan abierto, ATR vigente hoy para la versión actual e instalación completa de esa versión (sin «no cumple», con 2 fotos). Publica `Nucleo/Estado/faenas.json`. Avisos INT a «senalizacion»: ATR por vencer (3 y 1 días, una vez cada uno), señalización instalada sin ATR vigente, inspección o retiro que no cumple, incidencia, instalación incompleta y registro del parte diario de una ubicación sin faena habilitada ese día (cruce con la tabla `registros`). Planes, ATR, anulación y cierre llegan como solicitudes firmadas de la Intranet. **App:** pantalla «Faena del día» (terreno, gestión y externos; el externo ve solo los planes de su empresa) y bloqueo del parte diario en los frentes R160 y LPR: sin faena habilitada no deja guardar ni tomar las fotos y dice por qué; una instalación completa guardada en el teléfono habilita al instante, aunque no haya señal; una fecha pasada la revisa el servicio. El servidor solo da enlaces de subida para planes abiertos (y del externo, de su empresa). **Intranet:** página «Señalización» (gestión): planes, versiones, ATR, anulación, cierre sin retiro, registros con fotos y observaciones. **Panel:** faenas activas, habilitadas, con observaciones, ATR por vencer y partes sin faena habilitada. Pruebas: servicio 130, aislamiento 218 de 218 |
| 26-12-2026 | E1.8 (traspaso v8) | Las listas del parte diario pasan a llamarse `CAR-04-PL-004_Listas_parte_diario_<AAAA-MM-DD>.xlsx` (`CAR-04-LS-001` no estaba en el estándar de la Sala). Cambiado el prefijo en el servicio, el ejemplo de `proyecto.json` y las pruebas. Revisado en `Entrada` con el conector: ya está renombrado, con un solo archivo vigente y las revisiones anteriores en «Reemplazadas». Pruebas: servicio 124 |
| 26-12-2026 | E3 (traspaso v7) | Publicados E3 y E4 en `main` (`83ab250`). Pendiente 7 resuelto: la lista se llama `CAR-12-RG-001_Extracto_habilitados_<AAAA-MM-DD>.xlsx` (extracto sin RUT de la hoja «Habilitación» del registro de personal `CAR-12-RG-001`, que es restringido y queda en la Sala), con las hojas «Habilitados» y «Vehículos» y una hoja «Origen» informativa que el servicio no lee. El servicio busca ese prefijo fijo (ya no el texto `_Personal_habilitado_`). Falta que Prevención cree el registro y haga la primera publicación. Pruebas: servicio 124 |
| 25-12-2026 | E4 | **Prevención e incidentes.** Servicio (`parte/sso.py`): cola `Nucleo/Colas/SSO/[_PILOTO/]` con tres tipos de registro: incidente (tipo, momento, zona, ubicación, descripción, testigos sin RUT, si hubo usuarios de la vía, fotos), charla diaria (tema y firma de cada asistente, que debe estar habilitado y ser de la empresa de quien registra) y verificación (EPP o permiso de trabajo; «no cumple» exige observación y avisa). Tablas `eventos_sso`, `sso_acciones` (vista `medidas`), `charlas`, `permisos` y `sso_avisos`, de solo agregar. Un incidente abre un folio CL en Borrador, tema «Incidente», con el plazo ACCIDENTE o CONDICION_PELIGROSA del contrato (el aviso a COAR lo envía la persona, nunca el sistema), fija el informe a 48 horas y avisa por correo INT a «sso». Medidas, verificación, investigación y cierre llegan como solicitudes firmadas desde la Intranet; el cierre exige investigación y todas las medidas verificadas; avisos de medidas e informes vencidos (una vez). **App:** pantalla «Incidente · Prevención» para terreno, gestión y externos (incidente, charla con firma en pantalla, listas de EPP y permisos), sin señal. **Intranet:** página «Prevención» (gestión y personas) con eventos, medidas, investigación y cierre. **Panel:** días sin accidentes, eventos abiertos, medidas vencidas, charlas y verificaciones del mes. Pruebas: servicio 123, aislamiento 191 de 191 |
| 25-12-2026 | Publicación | E1.8 y la fase E2 completa publicadas en `main` (merge `6cf5784`, con autorización de la Dirección). Vercel despliega Production desde `main`. Queda probar con la cuenta técnica de Dropbox y el servidor de oficina (E0.6): variables de Vercel y de la instancia CAR, y `schema.sql` aplicado |
| 25-12-2026 | E2.6 y E2.7 | **Expediente** (`parte/expediente.py`): la Intranet lo pide por la cola firmada (acción nueva «expediente»), por folio (con los que lo corrigen o comparten su hecho o instrucción) o por tema (con «desde» y «hasta»); el servicio arma en `Salida/Expedientes/<fecha>_<criterio>_<id>/` un índice HTML y PDF (LibreOffice) con fechas, estados, plazos, origen MOP, historia y documentos, el archivo de huellas SHA-256 y la copia de cada documento dentro de Dropbox (sin mover nada); el resultado vuelve a «Comunicaciones». **Importación del libro llevado fuera del sistema**: planilla `CAR-09-RG-001_Libro_importado_<AAAA-MM-DD>.xlsx` en `Entrada/Libro de comunicaciones/` (nombre y columnas propuestos, por confirmar), una vez por versión (tabla `com_importaciones`), todo o nada: cada fila entra con su folio, sus fechas originales, su estado y su plazo; la serie sigue desde el mayor importado y la verificación no cuenta los huecos de antes del sistema. **Panel** (E2.7): sección «Plazos, hechos e instrucciones» con la cuenta por semáforo, plazos vencidos y por vencer (o «Falta el vencimiento para COAR»), hechos abiertos frente al día 30, instrucciones con su plazo y actos del MOP con la fecha del acto y la de la comunicación de COAR; solo folio, tipo, tema y fechas, nunca el asunto ni el contenido. **Estado de pago**: el primer día hábil de cada mes, aviso INT con los hechos del mes anterior para declararlos (cl. 8.11.1 g), una vez. Los avisos van solo a los roles internos de `proyecto.json` (gestión y personas). Pruebas: servicio 111, aislamiento 151 de 151. **Con esto queda completa la fase E2 en la rama** |
| 25-12-2026 | E2.2 y E2.4 (traspaso v6) | **Origen MOP** (ES-002 §3.2, ES-003 §3.6): el contrato no exige el LOD del MOP; los actos del MOP o del Inspector Fiscal llegan como entrantes de COAR con el bloque «Origen MOP» (tipo de acto, número, fecha del acto, fecha y medio de la comunicación de COAR, copia o «Sin copia»). El libro no los guarda sin los obligatorios ni fuera de un entrante de COAR; el plazo corre desde la comunicación de COAR (cl. 36.1: en mano, la entrega; carta certificada, dos días corridos después del envío; correo, la constancia), salvo los que se fijan contra el vencimiento de COAR (multa del MOP: sin ese vencimiento, el folio queda «Falta el vencimiento para COAR» y no se recalcula); los plazos `REQUERIMIENTO_IF` y `MULTA_MOP` exigen el origen MOP; todo folio con origen MOP avisa a la Dirección el mismo día (plazo interno `ORIGEN_MOP`, una vez). `plazos_contrato.json` al día con la v6 (`computo`, `mismo_dia`, 25 plazos). En «Comunicaciones»: formulario del origen MOP, plazo «desde la comunicación de COAR», campo del vencimiento para COAR, y la lista y la ficha muestran la fecha del acto y la de la comunicación. Pendiente 17 del traspaso (pedir a COAR copia de cada acto del libro de explotación): de la Dirección. Pruebas: servicio 105, aislamiento 145 de 145 |
| 25-12-2026 | E2.5 | **Hechos e instrucciones.** En la app, pantalla nueva solo para terreno y gestión del proyecto (nunca externos ni solo calidad; el servidor no les da la cola ni les firma enlaces): hecho con efecto en plazo o costo (tipo de la lista de ES-001 §7.1, efecto, inicio y término, ubicaciones, días estimados, actividades, testigos solo con nombre y empresa, qué pasó) o instrucción de COAR o del Inspector Fiscal (escrita o verbal, número de la orden, quién la dio, qué pide, plazo; si es verbal recuerda pedirla por escrito). Se guarda primero en el teléfono, sube fotos y PDF por enlace a `Nucleo/Hechos/[_PILOTO/]<AAAA-MM>/<id>/` y luego el registro a `Nucleo/Colas/Hechos/`; quien registra solo ve lo suyo desde ese teléfono. **Servicio** (`parte/hechos.py`, tablas `hechos` y `hecho_envios`, solo agregar): valida, abre el folio en el libro (hecho: INT con plazo de ampliación —30 días corridos, aviso interno 48 h—, de cobro —20 días, cl. 35.6— o caso fortuito; instrucción: entrante CL `COAR-<n° de la orden>` o `COAR-SN-…`, con el plazo fijado por el documento y las alertas del libro), agrega los archivos con su huella, avisa por correo INT a «hechos» (sin el texto libre) y a los 20 días del inicio, si el folio sigue abierto, avisa que la ampliación vence el día 30. La ficha de «Comunicaciones» muestra lo registrado en terreno. Pruebas: servicio 100, aislamiento 143 de 143 |
| 25-12-2026 | E2.4 | **Intranet «Comunicaciones»** (`/es/intranet/proyectos/costa-arauco/comunicaciones`, solo `gestion`, nunca una cuenta externa). El servicio manda el libro en el resumen cifrado del panel (`resumen_libro`): folios con estado, plazo vigente, semáforo y días hábiles que faltan (calculados con los feriados del registro maestro), historia, documentos con su huella, resultado de cada solicitud (tabla nueva `com_solicitudes`, solo agregar) y lo que el formulario necesita (temas §3.5, plazos del contrato, estados, Dirección y Administrador). La página muestra contadores por semáforo, búsqueda y filtros, la ficha de cada folio (historia, documentos que se abren por el servidor según la raíz por id, aviso de «por revisar») y permite registrar, cambiar de estado (solo los siguientes; la aprobación y la firma solo a quien corresponde) y agregar notas. Cada acción viaja como solicitud firmada con HMAC (el token del panel del proyecto) a `Nucleo/Colas/Comunicaciones`, por la cuenta técnica; el servicio la valida, la aplica o la rechaza, y el resultado vuelve en el siguiente resumen. Firma probada igual en Python y TypeScript con un mismo vector. El panel ya no lleva el libro. Pruebas: servicio 93, aislamiento 128 de 128 (12 de permisos del libro y 10 de la página con un libro de ejemplo) |
| 25-12-2026 | E1.8 (listas v2) | **Listas versión 2** y **traspaso v4** (ES-001 §4: antena satelital, UPS, banco de baterías, Starlink y prueba de conmutación). El servicio lee las 11 columnas de «Tomas»: Archivo (de la hoja «Archivo»; vacío en los datos), Unidad (solo en los datos: ohm, m, unidades o texto), Nota (se muestra), Repetición («Una» o «Una por …», que admite varias capturas; la v2 real trae también «Una por banco») y Condición («Con cámara térmica» se evalúa contra «Cámaras (EETT)» del punto; otra condición se muestra y se avisa). En la app: la toma con condición aparece solo donde aplica; «Una» reemplaza la captura anterior; los datos numéricos se validan; cada foto lleva su «Archivo»; lo obligatorio que falta se pregunta y queda en el registro del parte («faltan», «completa»), sin impedir guardar, porque las tomas con «No» no bloquean la etapa y las obligatorias la dejan pendiente. Probado con el `.xlsx` original de la v2 (113 tomas, 40 etapas, sin avisos); la copia incluida se generó con el propio lector del servicio. **Ojo:** en `Entrada` sigue publicado un archivo anterior (107 tomas, 19:08); hay que reemplazarlo por el de 113. Pruebas: servicio 91 en verde (con base de prueba), aislamiento 106 de 106 |
| 25-12-2026 | E2.3 | Dirección confirma los dominios de tipo CL (COAR e Inspección Fiscal): `costarauco.cl`, `globalvia.com`, `mop.gov.cl` y `applus.com` (ya en `libro.correspondencia.dominios_cl`). El `.msg` real de COAR (GGCA-072/26) ya estaba en `Entrada/Correspondencia/`, idéntico al de la Sala (misma huella); no se copió nada. Queda probar su lectura en el primer ciclo del servidor con la cuenta técnica |
| 25-12-2026 | E1.8 (hoja «Tomas»), E2.3 (correspondencia) y §3.5 | **Traspaso v3 revisado:** codificación del asunto (§3.5) y pendiente 16 (manda el maestro; ya aplicado). **Tomas:** las tomas guiadas se leen de la hoja «Tomas» de las listas (desde la versión 2: tipo de ubicación, etapa, N°, toma, clase Foto/Video/Documento/Dato, obligatoria, condición y repetición), validada contra «Hecho»; ya no se deduce nada del texto de «Protocolo». Sin la hoja, o en una etapa sin tomas, la app muestra una sola toma «Fotos de la etapa» y el servicio avisa. En la app: solo las Foto se fotografían; los Dato se escriben y viajan en el registro del parte («datos»); Video y Documento se recuerdan como entregas aparte; las obligatorias faltantes se preguntan antes de guardar. **Asunto §3.5:** `[CONTRATO][Costa Arauco][TIPO][Tema] Descripción · Folio`, con el contrato según la fecha (firma 28-12-2026), tema del catálogo (fuera de él, «Otro» y a revisión), y lectura de asuntos con la expresión del traspaso; DPR sigue con la DIR-P07. **Correspondencia:** `parte/correspondencia.py` lee `.eml` y `.msg` (olefile) de `Entrada/Correspondencia/` sin moverlos, por huella; clasifica sentido y tipo por dominios; la carta de COAR entra como `COAR-GGCA-072/26` (del asunto o del nombre del PDF); fecha de efecto = constancia de envío (cl. 36.1); salientes con folio en el asunto pasan a «Enviada»; no guarda el cuerpo. Revisado el correo real de COAR (respuesta sin codificación, carta en PDF, firmas en imagen) con el conector, sin copiarlo; las pruebas usan un correo sintético con su misma forma. Nueva tabla `com_correspondencia` (solo agregar). Pruebas: servicio 90 en verde (con base de prueba), aislamiento 99 de 99 |
| 25-12-2026 | E1.8 (app) y E2.3 (feriados) | **Listas reales revisadas** (`CAR-04-LS-001_Listas_parte_diario_2026-12-25.xlsx`): 40 filas de «Hecho» (Punto de cámara E00–E12; Plaza de peaje E00–E04; CPD principal, CPD secundario, CENCO y Sala espejo E00–E04; Acceso web E01–E02), «Ejecutó» con «Otro» que pide nombre, «Archivo» con 8 valores; todas sus llaves existen en «Puntos». **App:** el servidor lee `Nucleo/Estado/catalogo.json` y `listas.json` con la cuenta técnica, por el id de la raíz (`src/lib/estadoNucleo.ts`), los guarda 5 minutos y da a la app, a la validación de subidas y al panel el mismo catálogo (37 ubicaciones), etapas, tomas guiadas (del texto de «Protocolo», separadas por coma o punto y coma; PDF, OTDR, video, protocolo firmado, as-built y acta firmada quedan como documentos que se entregan aparte) y «Ejecutó»; sin lectura, la última buena o la copia incluida (`estado.json`, hecha con los dos archivos reales). Sale el catálogo del traspaso (34 ubicaciones). **Feriados (E2.3):** los 35 del extracto coinciden uno a uno con los cargados para 2027 y 2028 y suman 08-12-2026 y 25-12-2026; la tabla cubre desde el mes de su primer feriado; si cambia, los plazos del contrato de folios abiertos se recalculan con un evento «plazo» (fecha anterior y nueva) sin modificar el folio. Pruebas: servicio 73 en verde (con base de prueba), aislamiento 93 de 93, compilación y lint |
| 25-12-2026 | E1.8 (servicio) | Lectura de `Entrada` en el servicio (`parte/entrada.py`): toma el único archivo vigente por prefijo (ignora «Reemplazadas»; si hay más de uno o falta, avisa y no publica), lee el .xlsx sin modificarlo, valida («Puntos»: código único, frente conocido, coordenadas en Chile; «Feriados»: fechas de Excel sin repetir; «Hecho»: tipo de ubicación existente en «Puntos», etapa E00–E99, orden entero, sin repetidos; «Ejecutó»: Sí/No) y publica `catalogo.json`, `feriados.json` y `listas.json` en `Nucleo/Estado/` solo si cambiaron; si el extracto falla, las listas se validan contra el último catálogo bueno. El motor de plazos usa los feriados del extracto. Revisado el extracto real publicado (37 puntos, 35 feriados) con el conector de Dropbox: el catálogo difiere del traspaso (entran 4 «Acceso web», sale `COM-PIL`, tipos nuevos). 13 pruebas nuevas en verde. El archivo de listas todavía no está en `Entrada` |
| 25-12-2026 | E0.5 | Traspaso actualizado (ES-003 §3.4, acceso acotado). En el código: CAR solo con su cuenta técnica (sin respaldo de la app de la empresa); nadie recibe token de Dropbox, todos suben por enlace de un archivo (también terreno y gestión); fotos en `Nucleo/Fotos/<zona>/<ubicación>/<etapa>`, colas en `Nucleo/Colas/…`; el servidor no emite enlaces fuera de esas carpetas (ni en `Entrada`, `Salida`, la Sala u Operaciones); el servicio no sale de `/CAR` (`PARTE_SOLO_DENTRO`), no modifica `Entrada` (`PARTE_SOLO_LECTURA`) y traduce las rutas reales de Dropbox a la etiqueta antes de revisarlas. 90 pruebas de aislamiento y 4 nuevas del servicio en verde. Falta la parte de Dropbox (E0.6) |
| 25-12-2026 | E2.3 (parcial) | Feriados de 2027 recibidos (17, de los que 10 descuentan días hábiles) y cargados. Revisados: días de la semana, Viernes Santo desde la Pascua (28-03-2027), traslados al 28-06 y 11-10, 31-10 sin traslado y feriado adicional del 17-09 (Ley 20.983). 5 pruebas nuevas (27 del motor en verde). Con la firma del 28-12-2026: CTAIMA vence el 31-12-2026, pólizas el 05-01-2027 y cronograma el 12-01-2027 |
| 25-12-2026 | E2.3 (parcial) | Feriados de 2028 recibidos de la Dirección (16, de los que 12 descuentan días hábiles) y cargados en `ejemplos/costa-arauco/proyecto.json`. Revisados: día de la semana de cada uno, Viernes Santo desde la Pascua (16-04-2028) y traslados de las leyes 19.668 y 20.299. 4 pruebas nuevas con esos datos (22 del motor en verde). Faltan los de 2027 y el registro maestro en Operaciones. A revisar con el calendario oficial a fines de 2027 |
| 25-12-2026 | E2.2 | Libro de comunicaciones en el servicio (`parte/comunicaciones.py`, tablas en `schema.sql`): folios `CAR-CL/INT/EXT-0001` y `COAR-<n>` correlativos sin huecos; la base rechaza modificar, borrar o vaciar el libro; hora del servidor y huella SHA-256 encadenada en cada folio y evento, con `parte libro-verificar`; estados de ES-002 §3.2 que solo avanzan, aprobación de la Dirección en decisiones mayores y firma del Administrador registradas solo por ellos, acuse con fecha y medio; «Vencida» automática; correcciones como folio nuevo; plazos con el motor de E2.1; alertas INT a 5 y 2 días hábiles, una vez, solo a `destinatarios.plazos`; cola de solicitudes firmadas con HMAC (el token del panel del proyecto). 15 pruebas contra PostgreSQL real, 43 en total en verde |
| 25-12-2026 | E2.1 | Decisión de la Dirección: la fecha límite sigue siempre al contrato y al DS (días corridos o hábiles según cada cláusula); el semáforo y las alertas internas a 5 y 2 días cuentan **días hábiles**. Ajustado y probado (18 pruebas del motor en verde) |
| 25-12-2026 | E2.1 | Motor de plazos terminado (`tools/parte-diario/parte/plazos.py`): los 24 plazos del contrato, días hábiles y corridos, «antes de», inmediato con hora, fijado por el documento, mensual y estado de pago siguiente; reglas internas (aviso en 24 o 48 horas, antecedentes en 15 días, alerta 2 días antes); semáforo y alertas a 5 y 2 días, una sola vez. 17 pruebas nuevas en verde (27 con las de correo). Feriados por ahora en `proyecto.json` («feriados»); avisa si la fecha cae en un año sin feriados cargados. |
| 25-12-2026 | — | Roadmap por fases y bitácora creados |
| 25-12-2026 | E1.5 | E1 publicado en `main` (`ceac6db`). Vercel despliega Production |
| 25-12-2026 | E1.4 | Raíz de CAR por id de Dropbox (`COAR-Gestion`); nada guarda el nombre de la carpeta; 82 pruebas en verde |
| 25-12-2026 | E1.1–E1.3 | Proyecto CAR, parte diario por etapa, rol `terreno_externo` con enlaces por archivo, regla 12, guardia de la Sala |
| 25-12-2026 | E0 | Código separado por proyecto, en producción (`9706041`) |
| 25-12-2026 | — | Plan de desarrollo en respuesta al traspaso (`plan-de-desarrollo.md`) |
