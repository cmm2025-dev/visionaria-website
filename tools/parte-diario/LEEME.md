# Parte diario en línea

La base de datos es la fuente y la planilla de terreno (DPR-04-PL-00n) se regenera desde ella. Desde la fecha
de corte, **nadie escribe a mano en la hoja «Parte diario»**: lo que hay que anotar entra por la app
Evidencias, y lo que hay que anular, por el comando `anular`. Las demás hojas de la planilla no se tocan.

```
Teléfono (app Evidencias) ─ fotos ──────────► Dropbox/<Comuna>/Fotos
                          └ registro JSON ───► Dropbox/Común/Cola parte diario/<Comuna>
                                                      │
Servidor (Docker, solo conexiones salientes)          ▼
   ingesta: cola → PostgreSQL (una fila fija por registro)
   generación: PostgreSQL → «Parte diario» (LibreOffice) → Dropbox, con revisión condicionada
```

## Qué escribe en la planilla

Solo las columnas de ingreso B..H de cada fila; A (ID), I (Nombre de la foto), J (Control) y K (Tipo) las
calcula la planilla y quedan guardadas en el archivo.

| Columna | Valor |
|---|---|
| B Fecha | fecha del hecho |
| C Punto | código del punto, o GENERAL |
| D Hecho | texto exacto de la lista de la planilla |
| E Ejecutó | lo que eligió el técnico (obligatorio en etapas) |
| F Detalle | observación · GPS lat, lon ±m · a N m del punto KMZ · registró usuario |
| G Foto | Sí / No |
| H Anular | «Anulada» si el registro está anulado |

Cada registro recibe su fila al entrar a la base y no cambia nunca, así que el ID (`TOC-P0012`) es estable.

## Qué pasa si alguien edita la planilla a mano

El servicio compara lo que hay con lo que él mismo escribió la última vez:

- **«Anulada» escrita en H**: se absorbe como anulación (es lo que pide la instrucción 7 de la planilla).
- **Filas nuevas escritas a mano**: avisa y no regenera. Se importan con `parte importar --comuna X`; si una ocupa
  la fila ya asignada a un registro de la app que aún no estaba en la planilla, ese registro se corre al final.
- **Filas cambiadas o vaciadas**: avisa y no regenera. Se decide con `parte resolver --comuna X --prevalece bd`
  (la base manda; lo descartado queda en eventos) o `--prevalece planilla` (lo escrito a mano pasa a la base).

Los avisos quedan en `Cola parte diario/<Comuna>/AVISOS/` y en la tabla `eventos`. También espera si la planilla
cambió hace menos de `PARTE_REPOSO_MIN` minutos o tiene un archivo de bloqueo de Excel al lado, y nunca pisa una
versión que no haya leído (si la planilla cambió durante la generación, reintenta en el ciclo siguiente).

## Instalación en el servidor (Ubuntu con Docker)

```bash
git clone -b <rama> https://github.com/cmm2025-dev/visionaria-website.git /opt/visionaria-website
cd /opt/visionaria-website/tools/parte-diario
./instalar.sh            # crea .env y comunas.json la primera vez; completarlos y volver a ejecutar
```

- `.env`: credenciales de Dropbox (las mismas de la app en Vercel) y contraseña de la base local. No se sube al repositorio.
- `comunas.json`: por comuna, el prefijo, la ruta de la planilla y las carpetas de cola. **Durante las pruebas la
  planilla debe ser una copia** (por ejemplo, en `_Ejemplo (ficticio)`), y la cola la de `_PILOTO/<Comuna>`.
- PostgreSQL vive en un volumen de Docker y no expone puertos. Respaldo diario a Dropbox si se define
  `PARTE_RESPALDO_DROPBOX`.

Actualizar: `git pull && docker compose up -d --build`. Registro: `docker compose logs -f parte`.

## Comandos

```bash
./parte.sh estado --comuna Tocopilla                 # filas, ID y lo que dice Control
./parte.sh anular TOC-P0012 --por correo --motivo "…"  # la planilla se actualiza en el próximo ciclo
./parte.sh importar --comuna Tocopilla               # filas escritas a mano → base de datos
./parte.sh resolver --comuna Tocopilla --prevalece bd|planilla
./parte.sh generar                                   # forzar una regeneración
./parte.sh respaldar                                 # pg_dump a Dropbox ahora
./parte.sh levantamiento [--forzar ANT-006 …]          # una pasada del levantamiento DEC-020 ahora
```

## La app (Vercel)

`EVIDENCIAS_PARTE_COLA` es la carpeta raíz de la cola en Dropbox, por ejemplo
`/Proyectos/2026-DPR-ANF_OPERACIONES/Común/Cola parte diario`. La app agrega `/<Comuna>`, o `/_PILOTO/<Comuna>`
mientras está en modo piloto. Cuando la variable está definida, las novedades pueden guardarse sin foto.

Lo que el servicio deja en la cola para la app: `<cola>/procesados/<registro>.resultado.json` (fila e ID
asignados) y `<cola>/estado/<Comuna>.json` (todas las filas con su Control, tras cada generación).

## Levantamiento en terreno (formulario DEC-020)

La pantalla «Levantamiento» de la app pide exactamente las columnas amarillas S..BU de la hoja «Levantamiento» del
formulario: su contrato de datos es `src/evidencias-assets/levantamiento.json` (con una copia en
`parte/levantamiento_contrato.json`), generado desde el propio formulario. Si el formulario cambia:

```bash
python3 tools/parte-diario/contrato_levantamiento.py <formulario.xlsx> \
    src/evidencias-assets/levantamiento.json tools/parte-diario/parte/levantamiento_contrato.json
```

La app guarda cada ficha en el teléfono a medida que se llena y, con señal, sube las fotos guiadas a
`<raíz>/<Comuna>/Fotos/Levantamiento/<código>/` y un JSON por envío a `EVIDENCIAS_LEVANTAMIENTO_COLA/<Comuna>/`.
El servicio guarda todos los envíos, deja vigente el más reciente de cada punto y escribe S..BU en la fila de su
código; las columnas calculadas (ángulos LPR y «Control») las sigue calculando la planilla, y la columna
«Fotos (Dropbox)» enlaza la carpeta del punto. Una fila cambiada a mano no se pisa: queda un aviso en
`<cola>/AVISOS/` hasta decidir con `./parte.sh levantamiento --forzar <código>`.

Se activa con `PARTE_LEVANTAMIENTO_PLANILLA` y `PARTE_LEVANTAMIENTO_COLA` en `.env` (y `EVIDENCIAS_LEVANTAMIENTO_COLA`
en Vercel, con la misma carpeta de cola).

## Correos del contrato (directriz DIR-P07)

Todo correo que envía el servicio pasa por `parte/correo.py`, que arma el asunto
`[licitación][proyecto][TIPO][TEMA]` con los datos de `proyecto.json` (copia de `proyecto.ejemplo.json`; no se sube
al repositorio). Ahí también están el máximo del asunto (120), los dominios internos, el remitente y los
destinatarios por rol. La app solo envía correos INT al equipo: un CL o EXT, un destinatario externo, montos, RUT o
teléfonos en el cuerpo hacen que el correo se rechace. Cada intento queda en la tabla `correos` con su asunto final
y la hora de Chile. Sin `PARTE_RESEND_API_KEY` en `.env` no se envía nada.

Hoy envía un correo: las fallas de planilla (rol `fallas`), además del aviso en `AVISOS`. Los avisos de una misma
planilla van en el mismo hilo.

```bash
docker compose run --rm -v "$PWD/tests:/app/tests:ro" -v "$PWD/proyecto.ejemplo.json:/app/proyecto.ejemplo.json:ro" \
    parte python3 -m unittest discover -s /app/tests -v
docker compose exec db psql -U parte -d parte -c "select en_chile, estado, asunto, para from correos order by id desc limit 20"
```

## Prueba sin Dropbox ni servidor

Con PostgreSQL y LibreOffice locales, `PARTE_DB` apuntando a una base de prueba y un Dropbox simulado se puede
recorrer todo el flujo; así se probó esta versión sobre una copia de la planilla de Tocopilla.

## Segunda instancia: Costa Arauco

Cada proyecto tiene su propia instancia del servicio, con su base, su volumen y su configuración. Costa Arauco va en
otra carpeta y con otro nombre de proyecto de Docker Compose, así no comparte nada con DPR:

```bash
git clone -b main https://github.com/cmm2025-dev/visionaria-website.git /opt/costa-arauco
cd /opt/costa-arauco/tools/parte-diario
cp ejemplos/costa-arauco/env.ejemplo .env && chmod 600 .env        # completar
cp ejemplos/costa-arauco/comunas.json comunas.json                 # planillas CAR-04-PL-00x cuando estén verificadas
cp ejemplos/costa-arauco/proyecto.json proyecto.json
docker compose -p car-parte up -d --build
docker compose -p car-parte logs -f parte
```

La raíz de CAR va por identificador: `PARTE_DROPBOX_ALIAS=/CAR=id:…` hace que `/CAR` sea solo una etiqueta que el
servicio cambia por el id fijo de la carpeta raíz (hoy «COAR-Gestion») antes de llamar a Dropbox. Las rutas de
`comunas.json` y `proyecto.json` empiezan con `/CAR`, y las rutas de fotos que llegan de la app también, junto con el id
de cada archivo. Mover o renombrar la carpeta en Dropbox no obliga a cambiar nada ni a correr `reenlazar`.

**Acceso acotado (CAR-01-ES-003 §3.4):** el servicio de CAR usa la cuenta técnica de Dropbox de la app, que solo es
miembro de su carpeta, y además se impone tres candados: `PARTE_SOLO_DENTRO=/CAR` (nada fuera de la carpeta de la app),
`PARTE_SOLO_LECTURA=/CAR/Entrada` (lee lo que publica el equipo pero nunca lo modifica ni lo mueve) y
`PARTE_RUTAS_PROHIBIDAS` (la Sala y Operaciones). Las colas, fotos, estado y respaldos van en `/CAR/Nucleo/…`; las
planillas que escribe, en `/CAR/Salida/…` (piloto: `/CAR/Salida/_PILOTO/`).

Todos los comandos llevan `-p car-parte` (por ejemplo `docker compose -p car-parte exec parte python3 -m parte estado
--comuna CPD`). `PARTE_RUTAS_PROHIBIDAS` hace que cualquier operación sobre la Sala falle antes de llegar a Dropbox.
Las zonas son `R160`, `LPR` y `CPD`; mientras dure el piloto, las colas son las de `_Colas/Parte diario/_PILOTO/<Zona>`.

## Libro de comunicaciones (Costa Arauco)

Registro único, numerado y de solo agregar de las comunicaciones formales y de las decisiones internas
(CAR-01-ES-002 §3). Se activa con el bloque `libro` de `proyecto.json` (ver `ejemplos/costa-arauco/proyecto.json`):

- `codigo`: el del proyecto; los folios son `CAR-CL-0001`, `CAR-INT-0001`, `CAR-EXT-0001` y `COAR-<número de COAR>`.
- `libro.cola`: la cola de solicitudes que deja la Intranet. Cada solicitud va firmada con el token del panel del
  proyecto (`PARTE_PANEL_TOKEN`); una sin firma válida se rechaza.
- `libro.direccion` y `libro.administrador`: quiénes pueden registrar la aprobación de la Dirección y la firma del
  Administrador de Contrato.
- `destinatarios.plazos`: quiénes reciben las alertas internas de plazo (solo roles de gestión y personas, regla 12).
- `feriados`: fechas «AAAA-MM-DD», solo mientras no haya un extracto del registro maestro leído (los del extracto
  mandan; si la tabla cambia, los plazos abiertos se recalculan con un evento «plazo», sin tocar el folio).
- `asunto`: la codificación del asunto (CAR-01-ES-003 §3.5): referencia del contrato por fecha (`GGCA-037/26` hasta el
  27-12-2026, `SCCA 04-DS150` desde la firma), catálogo de temas, expresión regular y prefijos de respuesta. El asunto
  queda `[CONTRATO][Costa Arauco][TIPO][Tema] Descripción · Folio`; un tema fuera del catálogo va como «Otro» y queda
  para revisión. Sin este bloque (DPR), el asunto sigue la DIR-P07 como siempre.
- `libro.correspondencia`: la carpeta donde el Administrador deja la copia de cada correo formal (`.eml` o `.msg`
  completos), los dominios propios y los de COAR y la Inspección Fiscal (`dominios_cl`). Ver abajo.

### En la Intranet («Comunicaciones»)

El libro va en el resumen cifrado que el servicio manda al panel (`PARTE_PANEL_URL`, `PARTE_PANEL_TOKEN`): folios con su
estado, plazo vigente, semáforo en días hábiles, historia y documentos, y el resultado de cada solicitud. La Intranet lo
muestra solo a gestión y deja cada alta, cambio de estado o nota como una solicitud firmada en `libro.cola`; el servicio
la aplica o la rechaza en su ciclo. El servicio nunca expone la base.

### Expedientes, libro importado y estado de pago

- **Expediente:** se pide desde «Comunicaciones» (por folio o por tema). El servicio lo arma en `libro.expedientes`
  (`/CAR/Salida/Expedientes`): `indice.html`, `indice.pdf` (con LibreOffice), `huellas.txt` y `documentos/` con la copia
  de cada documento. Nada se mueve ni se modifica.
- **Libro llevado fuera del sistema:** `entrada.libro` de `proyecto.json` (carpeta y prefijo; un solo archivo vigente).
  Columnas: Folio · Sentido · Tipo · Tema · Descripción · Remitente · Destinatarios · Fecha del documento · Fecha de
  efecto · Estado · Fecha límite · Base del plazo · Cláusula · Responsable · N° de COAR. Cada versión se lee una vez; o
  entra completa o no entra ninguna fila (y se avisa a `fallas`).
- **Estado de pago:** el primer día hábil de cada mes, aviso a `hechos` con los hechos del mes anterior.

### Hechos e instrucciones

Con el bloque `hechos` de `proyecto.json` (cola y tipos) y el rol `destinatarios.hechos`, el servicio lee en cada pasada
del libro la cola de hechos que deja la app (y su `_PILOTO`): valida cada registro, le abre su folio y su plazo en el
libro, agrega sus fotos y documentos con su huella y avisa por correo INT (sin el texto libre). A los 20 días del inicio
de un hecho con efecto en plazo, si su folio sigue abierto, avisa que la solicitud de ampliación vence el día 30.

### Correspondencia

En cada pasada del libro, el servicio lee `Entrada/Correspondencia/` (con sus subcarpetas, sin «Reemplazadas») sin mover
ni modificar nada y registra cada correo nuevo, reconocido por su huella: la misma copia con otro nombre no se registra
dos veces.

- Sentido y tipo por las direcciones: propio → COAR o Inspección Fiscal es saliente `CL`; de ellos, entrante `CL`; con
  terceros, `EXT`; solo entre direcciones propias, `INT`.
- Una carta de COAR entra con su número como folio (`COAR-GGCA-072/26`, del asunto o del nombre del PDF adjunto). Si ya
  existe, se le agregan los documentos.
- Una saliente cuyo folio va en el asunto pasa a «Enviada» si ya tenía la firma del Administrador; una saliente sin
  folio entra como folio nuevo, ya «Enviada».
- Fecha de efecto (cl. 36.1): la constancia de envío del correo, en el detalle del folio.
- Se guardan el asunto, las direcciones, las fechas y las huellas del correo y de sus adjuntos (sin las imágenes de la
  firma). El cuerpo no se guarda.
- Un correo que no se puede leer queda anotado y se avisa una vez a `fallas`.

Las filas del libro no se pueden modificar ni borrar: lo impide la base. Una corrección es un folio nuevo que cita al
anterior. Cada folio y cada evento llevan la hora del servidor y una huella SHA-256 encadenada:

```bash
./parte.sh libro               # una pasada: solicitudes, «Vencida» y alertas de plazo
./parte.sh libro-verificar     # recalcula las huellas y revisa que la numeración no tenga huecos
```

Las pruebas del libro corren contra un PostgreSQL de prueba: `PARTE_DB_PRUEBA=postgresql://…/postgres python3 -m
unittest discover -s tests` (sin esa variable se saltan).

## Personal habilitado (Costa Arauco)

Con el bloque `personal` de `proyecto.json` (carpeta, prefijo, carpeta del F-30-1, cola de asistencia, zonas y empresas
autorizadas con su alcance) y el rol `destinatarios.personal`:

- Lee la lista que publica Prevención (`CAR-12-RG-001_Extracto_habilitados_<AAAA-MM-DD>.xlsx`, extracto sin RUT del
  registro de personal; hojas «Habilitados» y «Vehículos», y «Origen», que no se lee), la valida (el id nunca es un RUT) y guarda cada versión sin borrar nada.
- Publica en `Nucleo/Estado/habilitados.json` lo único que llega a la app: nombre, empresa, cargo, zonas, tareas,
  vigencia y estado («Por vencer» con 30 días o menos; «Bloqueado» por la lista, por vencimiento o por empresa no
  autorizada, con un motivo genérico).
- Avisa vencimientos (30, 15 y 7 días), bloqueos y la lista sin publicar por más de 7 días.
- Registra la asistencia que deja la app: solo habilitados de la empresa y la zona del registro.
- Entre el primer y el tercer día hábil del mes, cruza la asistencia del mes anterior con el F-30-1 de cada empresa
  (`<empresa>_F30-1_<AAAA-MM>.xlsx` con columnas empresa e id, sin RUT) y avisa las diferencias.

## Prevención e incidentes (Costa Arauco)

Con el bloque `sso` de `proyecto.json` (cola, carpeta, tipos de evento con su plazo del contrato, listas de EPP y
permisos) y el rol `destinatarios.sso`:

- Lee la cola `Nucleo/Colas/SSO/` que deja la app: incidentes, charlas diarias con firma y verificaciones de EPP o
  permisos. Rechaza la charla con alguien no habilitado o de otra empresa, y la verificación con un «no cumple» sin
  observación.
- Un incidente abre un folio CL en Borrador (tema «Incidente», plazo ACCIDENTE o CONDICION_PELIGROSA), fija el informe a
  48 horas y avisa al instante por correo interno. El aviso a COAR lo envía la persona; el sistema nunca.
- Medidas, verificación, investigación y cierre llegan como solicitudes firmadas desde la página «Prevención» de la
  Intranet. Un evento no se cierra sin investigación ni con medidas sin verificar.
- Avisa una vez las medidas y los informes vencidos, y los «no cumple».
- No guarda datos de salud, RUT ni rostros de usuarios de la vía.

## Señalización y segregación (Costa Arauco)

Con el bloque `senalizacion` de `proyecto.json` (cola, frentes que llevan plan, días de aviso y fotos mínimas) y el rol
`destinatarios.senalizacion`:

- Planes `PSS-<ubicación>-<n>` con versiones, Autorizaciones de Trabajo en Ruta (ATR) por versión, anulaciones y cierres
  llegan como solicitudes firmadas desde la página «Señalización» de la Intranet. Una versión nueva necesita su ATR.
- Lee la cola `Nucleo/Colas/Senalizacion/<plan>/` que deja la app: instalación (lista de verificación y fotos con GPS),
  inspecciones, incidencias y el retiro, que cierra el plan.
- Publica `Nucleo/Estado/faenas.json`: la app bloquea el parte diario de una ubicación de los frentes con plan sin una
  faena habilitada (plan abierto, ATR vigente hoy e instalación completa de la versión actual).
- Avisa la ATR por vencer, la señalización instalada sin ATR, lo que no cumple, las incidencias y el parte diario que
  llegue de una ubicación sin faena habilitada ese día.
- Un frente sin plan (CPD) lo exige solo para una faena marcada «afecta la vía». Un parte con fecha pasada no se
  bloquea: se revisa contra la faena de ese día y, si llegó más de `diferido_dias_habiles` (2) después, el aviso va
  también a `destinatarios.administrador`. Con `sin_gps_umbral` (3) instalaciones o retiros sin GPS en 30 días, avisa.
- **Encendido:** el módulo parte apagado. Se enciende cuando esté por emitirse la primera autorización, con este bloque
  en `proyecto.json` y `PROYECTO_CAR_SENALIZACION=true` en la web.

## Seguridad del servicio (auditoría del 26-12-2026)

- **Rol de la base:** con `PARTE_DB_SERVICIO_PASSWORD` en `.env`, `migrar` corre como dueño del esquema y el ciclo con el
  rol `parte_servicio`, que no puede quitar los candados de «solo agregar», vaciar tablas ni cambiar el esquema.
- **Constancias** (`constancias` en `proyecto.json`): el servidor web deja, firmado, quién pidió el enlace de cada
  registro. El servicio rechaza un registro cuyo `registrado_por` no coincide. Con `exigir`, también el que no tiene
  constancia: activarlo después de publicar la web que las deja.
- **Adjuntos:** cada módulo declara su `carpeta` de adjuntos; un registro no puede apuntar a un archivo fuera de ella.
- **Colas:** un archivo que no se puede procesar va a `rechazados/` con su motivo y se avisa; nunca detiene la cola.
- **Correos:** los envíos fallidos se reintentan cada 15 minutos durante 3 días; un monto, RUT o teléfono se omite del
  aviso en vez de rechazarlo.
- **Una sola instancia** por base de datos; el respaldo diario reintenta tres veces y avisa si falla.
