# Auditoría del desarrollo de Costa Arauco (E0 a E5)

**Fecha:** 26-12-2026 · **Alcance:** todo lo construido hasta E5 (web en `main` hasta E4; E5 en la rama) y el roadmap
`docs/costa-arauco/roadmap.md`. **Rama:** `claude/repo-access-check-tlm2nq`.

## 1. Resumen

- Se revisaron las tres piezas del sistema: el servidor web (Next.js en Vercel), el servicio de oficina (Python y
  PostgreSQL) y la app de terreno (PWA). Cada una tuvo una revisión independiente del código, además de la revisión de
  dependencias, configuración y cumplimiento de las reglas del traspaso `CAR-01-ES-003`.
- **Resultado:** 2 hallazgos críticos, 9 altos y una veintena entre medios y bajos. **Se corrigieron los 2 críticos, 8
  de los 9 altos y 11 medios** en este mismo trabajo, con pruebas. Lo que queda abierto está en el §4, con dueño y motivo.
- **Efecto en DPR:** las correcciones del servicio y del ingreso valen para los dos proyectos. Lo único que cambia a la
  vista en DPR es que un aviso con un monto ahora llega sin el monto en vez de no llegar, y que los envíos fallidos se
  reintentan. El envío con token de DPR no se tocó (§4, P2).
- **Lo que estaba bien:** el aislamiento entre DPR y Costa Arauco, los permisos por rol en cada ruta, la validación de las
  rutas de subida (no se encontró forma de saltarla), que ningún teléfono de CAR recibe credenciales de Dropbox, que el
  servicio solo envía correos internos, y las consultas SQL (todas con parámetros).
- **Pruebas después de corregir:** servicio 144 (13 nuevas), aislamiento 230 de 230 (5 nuevas), compilación correcta.

Marcos usados como referencia (no es una certificación): OWASP ASVS 4.0 y OWASP Top 10 (2021) para la web y la app,
OWASP Mobile/PWA para el almacenamiento en el teléfono, CIS Docker Benchmark y el principio de mínimo privilegio para
el servicio, NIST SSDF (SP 800-218) para el proceso de desarrollo, e ISO/IEC 27001:2022 anexo A (controles 5.15, 8.3,
8.13, 8.15, 8.25 a 8.29) para control de acceso, respaldos, registro y desarrollo seguro. En datos personales, la Ley
19.628 y su reforma (Ley 21.719): minimización y finalidad.

## 2. Hallazgos corregidos

### Críticos

| # | Hallazgo | Corrección |
|---|---|---|
| C1 | **Next.js 16.2.12 con avisos críticos publicados**, entre ellos ejecución remota de código en `next/og` (el sitio usa `opengraph-image`) y en la optimización de imágenes. | Actualizado a **16.5.3** (misma versión mayor), con `npm audit fix` para el resto. De 13 avisos quedan 4, todos de una dependencia indirecta de `@vercel/blob` (§4, P1). |
| C2 | **«Solo agregar» no se imponía al propio servicio.** El servicio se conectaba a la base como dueño de las tablas: podía quitar o desactivar los disparadores, y 14 tablas protegidas se podían vaciar con `TRUNCATE`. | (a) Candado de `TRUNCATE` en las 19 tablas de solo agregar. (b) Rol `parte_servicio` sin permisos sobre el esquema: con `PARTE_DB_SERVICIO_PASSWORD`, `migrar` corre como dueño y el ciclo diario con ese rol, que no puede quitar candados, vaciar tablas ni cambiar el esquema (probado). **Requiere poner esa variable en el `.env` del servidor.** |

### Altos

| # | Hallazgo | Corrección |
|---|---|---|
| A1 | **La autoría de los registros la declaraba el teléfono.** El servidor revisaba la ruta de subida, no el contenido: una cuenta externa podía subir un incidente «registrado por» el Director, y el servicio abría un folio y avisaba a su nombre. | **Constancia firmada:** antes de entregar el enlace de un registro, el servidor deja en `Nucleo/Constancias/` quién lo pidió, firmado con el token del panel (que ningún teléfono tiene) y nombrado por la huella del contenido. El servicio compara `registrado_por` (y la empresa, si la cuenta es externa) y rechaza lo que no coincide o no tiene constancia. Aplica a hechos, prevención, señalización y asistencia. |
| A2 | **Un registro podía hacer que el servicio enlazara o copiara cualquier archivo de la cuenta** (por ejemplo un respaldo de la base, o una planilla de `Entrada`) hacia la Intranet o un expediente, porque la `ruta` de los adjuntos no se revisaba. | Cada adjunto debe estar en la carpeta de adjuntos de su propio módulo y terminar en su nombre; se rechazan `..`, rutas por id y caracteres de control. El candado de rutas del servicio también rechaza `..`. |
| A3 | **Un archivo mal formado detenía una cola para siempre** (y, en el libro, dejaba sin correr «Vencida» y las alertas de plazo). Bastaba un carácter nulo, un tipo equivocado o un JSON muy anidado. | Todo archivo que no se puede procesar se rechaza, se mueve a `rechazados/` y se avisa; la cola sigue. Las etapas del libro corren por separado. Límite de 512 KB por registro, sin descargarlo si lo supera. |
| A4 | **Avisos que se perdían en silencio.** Si el envío fallaba, el aviso quedaba anotado como hecho y no se reintentaba. Un aviso con un monto en el asunto de una carta («Multa $ 500.000») se rechazaba completo. | Los envíos fallidos se reintentan cada 15 minutos durante 3 días. Un aviso con un monto, RUT o teléfono **sale sin ese dato** y lo dice, en vez de perderse (también se limpia el asunto, que antes no se revisaba). |
| A5 | **Plazos corridos en un día.** Un hecho a las 21:30 con la hora en UTC caía en el día siguiente; además se usaba UTC-3 fijo todo el año (en invierno Chile está en UTC-4). | El día del plazo es el de `America/Santiago`, con su cambio de hora. Se agregó `tzdata` a la imagen. |
| A6 | **Un «retiro» cualquiera cerraba un plan de señalización para siempre**, sin instalación previa, y una instalación con fotos inexistentes habilitaba la faena. | El retiro exige una instalación registrada; las fotos que no existen en Dropbox no cuentan; una cuenta externa solo registra en planes de su empresa (lo dice la constancia). |
| A7 | **Asistencia que se perdía en el teléfono:** un registro guardado mientras otro se enviaba (o en otra pestaña) quedaba sobrescrito, con el mensaje «guardada» en pantalla. | La lista se relee antes de cada escritura y solo se toca el registro en curso; un registro sin enviar nunca se recorta; si no hay espacio, se dice. |
| A8 | **Incidentes, señalización, asistencia y hechos no se reintentaban** y no contaban como pendientes: un incidente cuyo envío fallaba se quedaba en el teléfono hasta reabrir la app, y el panel mostraba 0 pendientes. | El envío automático (cada 5 minutos, al volver la señal y al abrir) los incluye, y cuentan en los pendientes del teléfono y en el panel. |

### Medios

| # | Hallazgo | Corrección |
|---|---|---|
| M1 | El registro de personas **fallaba abierto**: si no se podía leer, una cuenta externa con correo de la empresa pasaba por personal propio. | Falla cerrado: sin registro (y sin una copia de menos de 10 minutos) se niega el acceso. |
| M2 | Quien administra personas de un proyecto podía **dejar sin acceso a la gestión de otro**, registrándola como externa. | No se puede registrar como externo a un administrador de la Intranet, a un administrador de personas ni a la gestión de ningún proyecto. La ruta de personas ahora también excluye cuentas externas. |
| M3 | **Sin límite de enlaces de ingreso:** se podía inundar el correo de una persona y agotar la cuota de envío. El enlace se armaba con el host de la petición. | Un enlace por dirección por minuto. El host del enlace se fija con `SITIO_URL` cuando está configurada. |
| M4 | La lista de habilitados se reenviaba al teléfono **sin lista blanca de campos**: una columna con RUT que se colara en el archivo publicado habría llegado al teléfono. | El servidor entrega solo los campos permitidos, con su tipo. El servicio rechaza un RUT escrito en el nombre o el cargo. |
| M5 | **Teléfono compartido:** otra cuenta veía la lista de habilitados (con motivos) que descargó la anterior, y los registros pendientes de la anterior se enviaban con la sesión nueva. | Al cambiar de cuenta se borran las listas descargadas; los pendientes de otra cuenta quedan marcados y solo se envían con su propia sesión. La constancia (A1) lo respalda en el servicio. |
| M6 | Los planes de señalización guardados en el teléfono **no caducaban**: una autorización anulada seguía habilitando. | Caducan a los 2 días; la app avisa si la fecha del teléfono no coincide con la de la oficina. El servidor valida la forma de `faenas.json`. |
| M7 | Guardar en el teléfono sin espacio podía **quedar colgado sin aviso** (prevención, señalización, hechos). | Se informa el error y no se pierde lo escrito en pantalla. |
| M8 | «Eliminar copia local» no advertía cuando el registro **todavía no llegaba al parte diario**. | Advierte también en ese caso. |
| M9 | **Respaldos:** la clave de la base iba en los argumentos de `pg_dump`; si el respaldo fallaba, no se reintentaba ni se avisaba. | La clave va por el entorno; tres reintentos y aviso por correo si falla. |
| M10 | Dos instancias del servicio sobre la misma base duplicaban avisos y expedientes. | Candado de instancia única en la base. |
| M11 | Fechas imposibles (año 9999) en un registro o en un plazo hacían trabajar de más al servicio en cada ciclo. | Se rechazan. |

### Bajos corregidos

`Cache-Control: no-store` en la configuración de la app y en el token; un nombre de archivo como `constructor` ya no da
error 500; la ruta rechazada se registra sin saltos de línea; dos valores sin escapar en «Faena del día»; la firma de
una solicitud con caracteres raros ya no lanza una excepción.

## 3. Cambios que hay que hacer en la instalación

| Dónde | Qué | Para qué |
|---|---|---|
| `.env` del servicio | `PARTE_DB_SERVICIO_PASSWORD=<clave nueva>` | Activa el rol sin permisos sobre el esquema (C2). Sin ella todo sigue como antes. |
| `.env` del servicio (CAR) | `PARTE_SOLO_DENTRO=/CAR`, `PARTE_SOLO_LECTURA=/CAR/Entrada` | Ya estaban en el ejemplo de CAR; confirmar que están puestas. |
| `proyecto.json` del servicio (CAR) | Bloque `constancias` y las `carpeta` de `hechos`, `sso` y `senalizacion` (están en el ejemplo) | Autoría (A1) y adjuntos (A2). |
| Vercel | `SITIO_URL=https://www.visionaria.cl` | Host fijo de los enlaces de ingreso (M3). |
| Dropbox | Carpeta `Nucleo/Constancias` (la crea la primera constancia) | — |

**Orden de publicación:** primero la web (empieza a dejar constancias), después el servicio con `constancias.exigir`.
Al revés, el servicio rechazaría los registros que lleguen sin constancia.

## 4. Lo que queda abierto

| # | Riesgo | Por qué no se corrigió aquí | Dueño |
|---|---|---|---|
| P1 | 4 avisos «altos» de `zod`, dependencia indirecta de `@vercel/blob` 2.x (agotamiento de memoria al validar). No es alcanzable desde una petición. | Se corrige con `@vercel/blob` 3.x, un cambio mayor del almacén donde vive el registro de personas. Compila, pero no se puede probar aquí contra el almacén real. Probar en un despliegue de vista previa y subir. | Desarrollo |
| P2 | **DPR:** sus teléfonos reciben un token de Dropbox de la cuenta compartida. Si esa cuenta alcanza otras carpetas, un técnico de DPR también. | Cambia el comportamiento de DPR, que quedó fuera de alcance. Recomendación: pasar DPR a enlaces por archivo, como CAR, o darle una cuenta técnica acotada. | Dirección |
| P3 | El token del panel se usa para cuatro cosas (ingreso del resumen, cifrado, firma de solicitudes y de constancias). Una filtración sirve para todo. | Separarlo exige cambiar web y servicio a la vez. Recomendación: derivar una clave por uso y agregar fecha de emisión a lo firmado. | Desarrollo |
| P4 | El enlace de ingreso se puede reutilizar durante 15 minutos (el correo dice «una vez»). | Hacerlo de un solo uso en un `GET` rompe el ingreso cuando el correo corporativo «previsualiza» los enlaces. Solución correcta: página de confirmación con `POST`. | Desarrollo |
| P5 | Sin cuota de subida por usuario ni revisión del tipo real de los archivos; latidos de dispositivos sin tope por cuenta. | Riesgo bajo (cuentas autenticadas e identificables por la constancia). | Desarrollo |
| P6 | El respaldo de la base queda sin cifrar en `Nucleo/Respaldos`. | Decisión operativa: cifrarlo con una clave que no esté en el mismo servidor, y probar una restauración. | Dirección |
| P7 | Imagen base y paquetes del servicio sin versión fija. | Fijar por digest al definir el servidor (E0.6). | Desarrollo |
| P8 | El bloqueo de señalización vive en el teléfono (se puede saltar cambiando la fecha o los datos guardados). | Es por diseño: tiene que funcionar sin señal. El control real es el servicio, que revisa cada parte contra la faena de ese día y avisa. | — |
| P9 | El dictado por voz de la app usa el reconocimiento del navegador (el audio va al proveedor del navegador). | Ya existía en DPR. Decidir si se mantiene en CAR. | Dirección |

## 5. Mejoras operativas propuestas

1. **Integración continua.** Hoy las pruebas se corren a mano. Un flujo de GitHub Actions que corra en cada cambio la
   compilación, `tsc`, ESLint, `npm audit`, las 144 pruebas del servicio (con PostgreSQL) y las 230 de aislamiento, y
   que impida publicar en `main` si algo falla. Es la mejora de mayor retorno.
2. **Avisos de dependencias.** Activar Dependabot (o Renovate): el aviso crítico de Next.js llevaba publicado un tiempo
   y nadie lo vio.
3. **Tablero de salud del servicio en el panel:** correos no enviados en 7 días, archivos en `rechazados/`, fecha del
   último respaldo y del último ciclo. Los datos ya están en la base; hoy solo se ven en el registro del servidor.
4. **Prueba de restauración trimestral** del respaldo, con acta. Un respaldo que nunca se ha restaurado no es un respaldo.
5. **Rotación de secretos** (token del panel, credenciales de Dropbox, clave de Resend) con fecha y responsable, y
   procedimiento escrito para una filtración.
6. **Baja de personas:** al terminar un subcontrato, revisar que la cuenta quede vencida en «Personas del proyecto» el
   mismo día (hoy depende de la fecha que se haya escrito).
7. **Retención y borrado en el teléfono:** borrar del teléfono los registros ya enviados después de 30 días, y un botón
   «cerrar sesión en este teléfono» que limpie listas y configuración.
8. **Registro de decisiones.** El roadmap ya lleva bitácora; conviene que cada decisión de la Dirección que cambia una
   regla (como las ocho de señalización) quede con su número y fecha también en el código de prueba, como ya se hizo
   en E5.
9. **Encendidos por configuración.** El interruptor de señalización funcionó bien como patrón: usarlo también para E6
   y E7, de modo que el código se publique temprano y la regla se active el día que corresponde.

## 6. Roadmap

- **Coherencia:** el resumen del roadmap coincide con lo construido (E2 a E4 publicadas, E5 lista y apagada). E0 y E1
  siguen dependiendo de la cuenta técnica y los permisos de Dropbox (pendientes 11 y 12) y del servidor del servicio.
- **Riesgo de calendario:** el piloto es la semana del 11-01-2027 y la primera autorización de trabajo en ruta se estima
  hacia el 19-01-2027. Ambos dependen de E0.6. Es la ruta crítica; conviene fijarle fecha.
- **Confirmaciones que acumula el desarrollo** (siguen abiertas): destinatarios definitivos de los avisos; listas de EPP,
  permisos y señalización (pendiente 18); formatos de la ATR y del PP09-F01 (pendiente 9); formato del F-30-1; planilla
  del libro importado; Plan de Gestión de Tránsito (pendiente 10).
- **Antes de E6:** resolver P1 y montar la integración continua, para no seguir acumulando sobre una base sin red de
  seguridad automática.
