-- Parte diario en línea. Nada se borra: los registros se anulan y cada cambio deja un evento.

CREATE TABLE IF NOT EXISTS comunas (
  comuna        text PRIMARY KEY,
  prefijo       text NOT NULL,                 -- ANT, CAL, TOC
  planilla      text,                          -- ruta de la planilla de terreno en Dropbox
  colas         text[] NOT NULL DEFAULT '{}',  -- carpetas de cola que alimenta la app
  rev_generada  text,                          -- revisión de Dropbox que dejó la última generación
  generada_en   timestamptz,
  filas_generadas jsonb,                       -- {fila: [B..H]} tal como quedó escrito; detecta ediciones a mano
  ultimo_aviso  text                           -- para no repetir el mismo aviso en cada ciclo
);

CREATE TABLE IF NOT EXISTS registros (
  id              text PRIMARY KEY,            -- id de captura de la app, o manual:<comuna>:<fila>
  comuna          text NOT NULL REFERENCES comunas,
  fila            integer NOT NULL,            -- fila en la hoja «Parte diario»; nunca cambia
  id_planilla     text NOT NULL,               -- TOC-P0001, calculado desde la fila
  fecha           date NOT NULL,
  punto           text NOT NULL,
  hecho           text NOT NULL,
  tipo            text,                        -- Etapa / Novedad, según la app
  ejecuto         text,
  observacion     text,
  registrado_por  text,                        -- correo del técnico; nadie registra a nombre de otro
  gps_lat         double precision,
  gps_lon         double precision,
  gps_precision   integer,
  gps_origen      text,                        -- camera / gallery
  foto            text NOT NULL DEFAULT '',    -- Sí / No / '' tal como va en la columna G
  piloto          boolean NOT NULL DEFAULT false,
  origen          text NOT NULL,               -- app / manual
  detalle_manual  text,                        -- filas importadas: el Detalle tal como estaba escrito
  guardado_en     timestamptz,                 -- cuándo lo guardó el técnico en el teléfono
  recibido_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  anulado_en      timestamptz,
  anulado_por     text,
  motivo_anulacion text,
  control         text,                        -- lo que dijo «Control» en la última generación
  nombre_foto     text,
  UNIQUE (comuna, fila)
);
CREATE INDEX IF NOT EXISTS registros_comuna_actualizado ON registros (comuna, actualizado_en);
-- Respaldo ante la ITO: cuándo se tomó la primera foto (hora local de la cámara, del EXIF si vino de la galería) y si
-- alguna foto se cargó después desde la galería (carga diferida). La fecha del hecho y guardado_en siguen aparte.
ALTER TABLE registros ADD COLUMN IF NOT EXISTS foto_tomada_en timestamp;
ALTER TABLE registros ADD COLUMN IF NOT EXISTS carga_diferida boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS fotos (
  id          bigserial PRIMARY KEY,
  registro_id text NOT NULL REFERENCES registros,
  nombre      text NOT NULL,
  ruta        text,
  toma        text,                            -- código de la toma del protocolo, si aplica
  dropbox_id  text,
  hash        text
);
CREATE INDEX IF NOT EXISTS fotos_registro ON fotos (registro_id);

CREATE TABLE IF NOT EXISTS eventos (
  id          bigserial PRIMARY KEY,
  en          timestamptz NOT NULL DEFAULT now(),
  tipo        text NOT NULL,                   -- recibido, rechazado, anulado, importado, generada, aviso, ...
  comuna      text,
  registro_id text,
  quien       text,
  detalle     jsonb
);

-- Levantamiento en terreno (formulario DEC-020): un punto, un levantamiento vigente; cada envío queda guardado.
CREATE TABLE IF NOT EXISTS levantamientos (
  codigo          text PRIMARY KEY,            -- código del punto (columna A del formulario)
  comuna          text NOT NULL,
  valores         jsonb NOT NULL,              -- {columna: valor} de S..BU, ya validados contra el contrato
  fotos           jsonb NOT NULL DEFAULT '[]', -- [{toma, nombre, ruta}]
  gps             jsonb,                       -- la coordenada tal como la dio el teléfono, con su precisión
  registrado_por  text,
  envio_id        text NOT NULL,               -- el envío que dejó estos valores
  guardado_en     timestamptz NOT NULL,        -- cuándo lo guardó el técnico; gana el más reciente
  recibido_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  control         text                         -- lo que dijo «Control» en la última generación
);

CREATE TABLE IF NOT EXISTS levantamiento_envios (
  id           text PRIMARY KEY,               -- id de envío de la app
  codigo       text NOT NULL,
  contenido    jsonb NOT NULL,                 -- el JSON tal como llegó
  estado       text NOT NULL,                  -- vigente / reemplazado / anterior (llegó después uno más nuevo)
  recibido_en  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS planilla_levantamiento (
  id              integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  rev_generada    text,
  generada_en     timestamptz,
  filas_generadas jsonb,                       -- {codigo: [S..BU]} tal como quedó escrito; detecta ediciones a mano
  ultimo_aviso    text
);

-- Levantamiento v2 (DEC-020 y vía rápida): de qué formulario es cada punto, la coordenada del poste CGE y el trámite.
-- Las claves de «valores» pasan a ser los encabezados del formulario (parte migrar convierte lo de la v1).
ALTER TABLE levantamientos ADD COLUMN IF NOT EXISTS formulario text;
ALTER TABLE levantamientos ADD COLUMN IF NOT EXISTS gps_poste jsonb;
ALTER TABLE levantamientos ADD COLUMN IF NOT EXISTS tramite text;
-- Anulación desde la app: el punto queda sin valores y la fila de la planilla vacía; el motivo y la historia se guardan.
ALTER TABLE levantamientos ADD COLUMN IF NOT EXISTS anulado boolean NOT NULL DEFAULT false;
ALTER TABLE levantamientos ADD COLUMN IF NOT EXISTS motivo_anulacion text;
CREATE TABLE IF NOT EXISTS planillas_levantamiento (
  formulario      text PRIMARY KEY,            -- DEC-020, VR-Antofagasta, …
  rev_generada    text,
  generada_en     timestamptz,
  filas_generadas jsonb,                       -- {codigo: [campos]} tal como quedó escrito; detecta ediciones a mano
  ultimo_aviso    text
);

-- Fibra óptica, levantamiento de ruta y apoyos: un registro vigente por fila de «Ruta» o «Apoyos»; cada envío queda.
CREATE TABLE IF NOT EXISTS fibra_registros (
  clave           text PRIMARY KEY,            -- <comuna>|<hoja>|<código>
  comuna          text NOT NULL,
  hoja            text NOT NULL,               -- Ruta o Apoyos
  codigo          text NOT NULL,
  valores         jsonb NOT NULL,              -- {encabezado: valor} de las columnas amarillas, validados contra el contrato
  fotos           jsonb NOT NULL DEFAULT '[]',
  gps             jsonb,
  registrado_por  text,
  registro_id     text NOT NULL,               -- identidad del registro en el teléfono (resuelve choques de códigos NC)
  envio_id        text NOT NULL,
  guardado_en     timestamptz NOT NULL,
  recibido_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  calculado       jsonb                        -- Control, Veredicto, Permisos del tramo tal como los calculó la planilla
);
CREATE TABLE IF NOT EXISTS fibra_envios (
  id           text PRIMARY KEY,
  comuna       text NOT NULL,
  hoja         text NOT NULL,
  codigo       text NOT NULL,                  -- el código con que quedó (puede ser otro NC si hubo choque)
  contenido    jsonb NOT NULL,
  estado       text NOT NULL,                  -- vigente / reemplazado / anterior
  recibido_en  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fibra_nc (
  comuna       text NOT NULL,
  codigo       text NOT NULL,
  registro_id  text NOT NULL,
  asignado_en  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comuna, codigo)
);
CREATE TABLE IF NOT EXISTS planillas_fibra (
  comuna          text PRIMARY KEY,
  rev_generada    text,
  generada_en     timestamptz,
  filas_generadas jsonb,                       -- {"<hoja>|<código>": [columnas amarillas]} tal como quedó escrito
  ultimo_aviso    text
);

-- Correos del contrato (DIR-P07): cada envío o intento, con su asunto final. Nada se borra.
CREATE TABLE IF NOT EXISTS correos (
  id            bigserial PRIMARY KEY,
  en            timestamptz NOT NULL DEFAULT now(),
  en_chile      text NOT NULL,                 -- fecha y hora en America/Santiago, tal como se informa
  evento        text NOT NULL,                 -- clave del hecho; los avisos del mismo hecho van en el mismo hilo
  tipo          text NOT NULL,                 -- INT / CL / EXT
  tema          text NOT NULL,
  asunto        text NOT NULL,                 -- el asunto final, con el prefijo
  para          text[] NOT NULL,
  estado        text NOT NULL,                 -- enviado / rechazado / sin_configurar / error
  detalle       text,
  proveedor_id  text                           -- id que devolvió Resend
);
CREATE INDEX IF NOT EXISTS correos_evento ON correos (evento);

-- Libro de comunicaciones (Costa Arauco, CAR-01-ES-002 §3). Registro único, numerado y de solo agregar: ninguna fila
-- se modifica ni se borra (lo impiden los disparadores de abajo). El estado de un folio es su último evento de estado;
-- una corrección es un folio nuevo que cita al anterior. Cada folio y cada evento llevan la hora del servidor y una
-- huella SHA-256; la de cada evento incluye la del anterior, así que alterar una fila rompe la cadena.
CREATE TABLE IF NOT EXISTS com_series (
  serie   text PRIMARY KEY,                    -- CL / INT / EXT
  ultimo  integer NOT NULL DEFAULT 0           -- último número asignado; sube en la misma transacción que el folio
);
CREATE TABLE IF NOT EXISTS comunicaciones (
  folio           text PRIMARY KEY,            -- CAR-CL-0001, CAR-INT-0001, CAR-EXT-0001, COAR-<código propio>
  serie           text NOT NULL,               -- CL / INT / EXT / COAR
  numero          integer,                     -- correlativo de la serie (sin valor en COAR)
  sentido         text NOT NULL CHECK (sentido IN ('entrante', 'saliente', 'interno')),
  tipo            text NOT NULL CHECK (tipo IN ('INT', 'CL', 'EXT')),
  asunto          text NOT NULL,
  tema            text NOT NULL,
  remitente       text,
  destinatarios   jsonb NOT NULL DEFAULT '[]',
  copias          jsonb NOT NULL DEFAULT '[]',
  clausula        text,                        -- cláusula o norma que lo motiva
  relaciones      jsonb NOT NULL DEFAULT '{}', -- hechos, órdenes, multas, estados de pago, folio al que responde
  decision_mayor  boolean NOT NULL DEFAULT false,  -- necesita la aprobación de la Dirección (ES-002 §3.3)
  plazo           jsonb,                       -- {id, gatillo, evento, fijada} o {base} con que se calculó el límite
  limite          date,
  limite_hora     timestamptz,
  plazo_notas     jsonb NOT NULL DEFAULT '[]',
  responsable     text,
  fecha_documento timestamptz,                 -- la del documento, informativa
  corrige         text REFERENCES comunicaciones (folio),
  origen          text NOT NULL,               -- intranet / correspondencia / importado / hecho
  registrado_por  text NOT NULL,
  registrado_en   timestamptz NOT NULL,        -- hora del servidor
  solicitud_id    text UNIQUE,                 -- la solicitud de la cola que lo creó (una sola vez)
  huella          text NOT NULL
);
CREATE INDEX IF NOT EXISTS comunicaciones_limite ON comunicaciones (limite);
CREATE TABLE IF NOT EXISTS com_eventos (
  id              bigserial PRIMARY KEY,
  folio           text NOT NULL REFERENCES comunicaciones (folio),
  clase           text NOT NULL CHECK (clase IN ('estado', 'nota', 'correccion', 'plazo')),
  estado          text,                        -- el estado al que pasa (clase «estado»)
  detalle         jsonb NOT NULL DEFAULT '{}', -- acuse: {fecha, medio, evidencia}; respuesta: {folio}; …
  por             text NOT NULL,
  registrado_en   timestamptz NOT NULL,        -- hora del servidor
  solicitud_id    text UNIQUE,
  huella_anterior text NOT NULL,               -- la del evento anterior del folio, o la del folio
  huella          text NOT NULL
);
CREATE INDEX IF NOT EXISTS com_eventos_folio ON com_eventos (folio, id);
-- «plazo»: la fecha límite se recalculó (p. ej. cambió la tabla de feriados); el folio no se toca, vale el último evento.
ALTER TABLE com_eventos DROP CONSTRAINT IF EXISTS com_eventos_clase_check;
ALTER TABLE com_eventos ADD CONSTRAINT com_eventos_clase_check CHECK (clase IN ('estado', 'nota', 'correccion', 'plazo'));
CREATE TABLE IF NOT EXISTS com_documentos (
  id              bigserial PRIMARY KEY,
  folio           text NOT NULL REFERENCES comunicaciones (folio),
  nombre          text NOT NULL,
  ruta            text,                        -- bajo la raíz del proyecto (por id), nunca con el nombre de la carpeta
  dropbox_id      text,
  sha256          text NOT NULL,
  bytes           bigint,
  por             text NOT NULL,
  registrado_en   timestamptz NOT NULL,
  UNIQUE (folio, sha256)
);
CREATE TABLE IF NOT EXISTS com_alertas (
  folio           text NOT NULL REFERENCES comunicaciones (folio),
  alerta          text NOT NULL,               -- 5_dias / 2_dias / vencida
  limite          date NOT NULL,               -- la fecha límite a la que se refería
  enviada_en      timestamptz NOT NULL DEFAULT clock_timestamp(),
  resultado       text,
  PRIMARY KEY (folio, alerta, limite)
);
-- Correspondencia (E2.3): cada archivo de Entrada/Correspondencia visto, por su huella de Dropbox, y lo que se hizo con él.
CREATE TABLE IF NOT EXISTS com_correspondencia (
  content_hash    text PRIMARY KEY,            -- la de Dropbox: un archivo ya visto no se vuelve a descargar
  sha256          text,                        -- la del correo completo (sin valor si no se pudo leer)
  nombre          text NOT NULL,
  ruta            text,                        -- bajo la raíz del proyecto (por id), nunca con el nombre de la carpeta
  dropbox_id      text,
  folio           text REFERENCES comunicaciones (folio),
  resultado       text NOT NULL,               -- registrado / agregado / enviada / repetido / error: …
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS com_correspondencia_sha ON com_correspondencia (sha256);
-- Resultado de cada solicitud de la Intranet (E2.4): la Intranet lo muestra; se agrega, nunca se cambia.
CREATE TABLE IF NOT EXISTS com_solicitudes (
  id              text PRIMARY KEY,            -- el de la solicitud, o archivo:<nombre> si no traía uno válido
  accion          text,
  por             text,
  folio           text,
  estado          text NOT NULL,               -- registrado / aplicado / ya_recibido / rechazado
  motivo          text,
  procesado_en    timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Hechos e instrucciones (E2.5): lo que registra la app de terreno; cada uno abre su folio en el libro.
CREATE TABLE IF NOT EXISTS hechos (
  id              text PRIMARY KEY,            -- el del registro de la app (una sola vez)
  clase           text NOT NULL CHECK (clase IN ('hecho', 'instruccion')),
  datos           jsonb NOT NULL,              -- el registro validado
  folio           text NOT NULL REFERENCES comunicaciones (folio),
  registrado_por  text NOT NULL,
  registrado_en   timestamptz NOT NULL,        -- en el teléfono
  recibido_en     timestamptz NOT NULL DEFAULT clock_timestamp(),
  huella          text NOT NULL
);
CREATE TABLE IF NOT EXISTS hecho_envios (
  hecho_id        text NOT NULL REFERENCES hechos (id),
  aviso           text NOT NULL,               -- creado / 20_dias
  enviado_en      timestamptz NOT NULL DEFAULT clock_timestamp(),
  resultado       text,
  PRIMARY KEY (hecho_id, aviso)
);
ALTER TABLE com_solicitudes ADD COLUMN IF NOT EXISTS detalle jsonb;    -- expediente: carpeta, folios, documentos
-- Libro llevado fuera del sistema (E2.6): cada versión publicada de la planilla, una sola vez.
CREATE TABLE IF NOT EXISTS com_importaciones (
  content_hash    text PRIMARY KEY,
  nombre          text NOT NULL,
  resultado       text NOT NULL,
  folios          jsonb NOT NULL DEFAULT '[]',
  importado_en    timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Personal habilitado (E3): cada versión de la lista que publica Prevención (sin RUT ni datos personales más allá de
-- nombre, empresa, cargo, tareas y vigencia), la asistencia en faena y los avisos.
CREATE TABLE IF NOT EXISTS personal_versiones (
  id              bigserial PRIMARY KEY,
  content_hash    text NOT NULL UNIQUE,
  archivo         text NOT NULL,
  publicada       date,                        -- la fecha del nombre del archivo (_AAAA-MM-DD)
  leido_en        timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE personal_versiones ADD COLUMN IF NOT EXISTS publicada date;
CREATE TABLE IF NOT EXISTS habilitaciones (
  version_id      bigint NOT NULL REFERENCES personal_versiones (id),
  trabajador_id   text NOT NULL,               -- interno, nunca un RUT
  nombre          text NOT NULL,
  empresa         text NOT NULL,
  cargo           text,
  zonas           jsonb NOT NULL,
  tareas          jsonb NOT NULL,
  vigente_hasta   date NOT NULL,
  estado          text NOT NULL,               -- el de la lista: Habilitado / Bloqueado
  motivo          text,                        -- genérico
  actualizado     date NOT NULL,
  PRIMARY KEY (version_id, trabajador_id)
);
CREATE TABLE IF NOT EXISTS vehiculos (
  version_id      bigint NOT NULL REFERENCES personal_versiones (id),
  patente         text NOT NULL,
  tipo            text,
  empresa         text NOT NULL,
  zonas           jsonb NOT NULL,
  vigente_hasta   date NOT NULL,
  estado          text NOT NULL,
  motivo          text,
  actualizado     date NOT NULL,
  PRIMARY KEY (version_id, patente)
);
CREATE OR REPLACE VIEW trabajadores AS
  SELECT h.* FROM habilitaciones h WHERE h.version_id = (SELECT max(id) FROM personal_versiones);
CREATE TABLE IF NOT EXISTS empresas_autorizadas (
  empresa         text NOT NULL,
  datos           jsonb NOT NULL,              -- alcance y autorización de COAR (GGCA-072/26)
  huella          text PRIMARY KEY,
  registrada_en   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS asistencias (
  id              text PRIMARY KEY,            -- el del registro de la app
  empresa         text NOT NULL,
  zona            text NOT NULL,
  ubicacion       text,
  momento         timestamptz NOT NULL,
  trabajadores    jsonb NOT NULL,              -- ids internos
  registrado_por  text NOT NULL,
  gps             jsonb,
  piloto          boolean NOT NULL DEFAULT false,
  version_id      bigint REFERENCES personal_versiones (id),
  recibido_en     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS personal_avisos (
  clave           text PRIMARY KEY,
  resultado       text,
  detalle         jsonb,
  enviado_en      timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Prevención e incidentes (E4): eventos, charlas y verificaciones de la app; medidas, investigación y cierre de la
-- Intranet; avisos. Todo de solo agregar.
CREATE TABLE IF NOT EXISTS eventos_sso (
  id              text PRIMARY KEY,
  tipo            text NOT NULL,
  datos           jsonb NOT NULL,
  folio           text REFERENCES comunicaciones (folio),   -- el aviso a COAR preparado en el libro
  registrado_por  text NOT NULL,
  momento         timestamptz NOT NULL,
  informe_limite  timestamptz NOT NULL,                       -- 48 horas para el informe de investigación (PP09-F01)
  recibido_en     timestamptz NOT NULL DEFAULT clock_timestamp(),
  huella          text NOT NULL
);
CREATE TABLE IF NOT EXISTS sso_acciones (
  id              bigserial PRIMARY KEY,
  evento_id       text NOT NULL REFERENCES eventos_sso (id),
  clase           text NOT NULL CHECK (clase IN ('medida', 'verificacion', 'investigacion', 'cierre')),
  detalle         jsonb NOT NULL,
  por             text NOT NULL,
  solicitud_id    text UNIQUE,
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE VIEW medidas AS
  SELECT m.evento_id, m.detalle->>'medida' AS medida, m.detalle->>'descripcion' AS descripcion, m.detalle->>'responsable' AS responsable,
         (m.detalle->>'plazo')::date AS plazo, v.registrado_en AS verificada_en
  FROM sso_acciones m LEFT JOIN sso_acciones v ON v.clase = 'verificacion' AND v.detalle->>'medida' = m.detalle->>'medida'
  WHERE m.clase = 'medida';
CREATE TABLE IF NOT EXISTS charlas (
  id              text PRIMARY KEY,
  datos           jsonb NOT NULL,
  empresa         text NOT NULL,
  zona            text NOT NULL,
  momento         timestamptz NOT NULL,
  asistentes      jsonb NOT NULL,              -- ids internos de la lista de habilitados, cada uno con su firma
  registrado_por  text NOT NULL,
  recibido_en     timestamptz NOT NULL DEFAULT clock_timestamp(),
  huella          text NOT NULL
);
CREATE TABLE IF NOT EXISTS permisos (
  id              text PRIMARY KEY,
  tipo            text NOT NULL,               -- EPP o el permiso de trabajo crítico
  datos           jsonb NOT NULL,
  zona            text NOT NULL,
  momento         timestamptz NOT NULL,
  cumple          boolean NOT NULL,
  registrado_por  text NOT NULL,
  recibido_en     timestamptz NOT NULL DEFAULT clock_timestamp(),
  huella          text NOT NULL
);
CREATE TABLE IF NOT EXISTS sso_avisos (
  clave           text PRIMARY KEY,
  resultado       text,
  enviado_en      timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Señalización y segregación (E5): planes con versiones, autorizaciones de trabajo en ruta, registros de terreno,
-- cierres y anulaciones (con motivo) y avisos. Todo de solo agregar.
CREATE TABLE IF NOT EXISTS pss_versiones (
  id              bigserial PRIMARY KEY,
  plan            text NOT NULL,                -- PSS-<ubicación>-<n>
  version         integer NOT NULL,
  ubicacion       text NOT NULL,
  zona            text NOT NULL,
  datos           jsonb NOT NULL,               -- ficha del plan (§6.3); desde la 2, con el motivo del cambio
  por             text NOT NULL,
  solicitud_id    text UNIQUE,
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp(),
  huella          text NOT NULL,
  UNIQUE (plan, version)
);
CREATE TABLE IF NOT EXISTS atr (
  id              text PRIMARY KEY,
  plan            text NOT NULL,
  version         integer NOT NULL,             -- la versión del plan que autoriza
  numero          text NOT NULL,                -- el de COAR
  desde           date NOT NULL,
  hasta           date NOT NULL,
  folio           text REFERENCES comunicaciones (folio),
  por             text NOT NULL,
  solicitud_id    text UNIQUE,
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (plan, version) REFERENCES pss_versiones (plan, version)
);
CREATE TABLE IF NOT EXISTS pss_registros (
  id              text PRIMARY KEY,
  plan            text NOT NULL,
  version_plan    integer NOT NULL,
  clase           text NOT NULL CHECK (clase IN ('instalacion', 'inspeccion', 'incidencia', 'retiro')),
  datos           jsonb NOT NULL,
  completa        boolean NOT NULL,             -- instalación sin «no cumple», con las fotos mínimas y de la versión vigente
  momento         timestamptz NOT NULL,
  registrado_por  text NOT NULL,
  recibido_en     timestamptz NOT NULL DEFAULT clock_timestamp(),
  huella          text NOT NULL
);
CREATE TABLE IF NOT EXISTS pss_acciones (
  id              bigserial PRIMARY KEY,
  plan            text NOT NULL,
  clase           text NOT NULL CHECK (clase IN ('anular_atr', 'cierre')),
  detalle         jsonb NOT NULL,               -- siempre con el motivo
  por             text NOT NULL,
  solicitud_id    text UNIQUE,
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS pss_avisos (
  clave           text PRIMARY KEY,
  resultado       text,
  enviado_en      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION com_solo_agregar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El libro de comunicaciones es de solo agregar: % en % no está permitido.', TG_OP, TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS comunicaciones_solo_agregar ON comunicaciones;
CREATE TRIGGER comunicaciones_solo_agregar BEFORE UPDATE OR DELETE ON comunicaciones FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_eventos_solo_agregar ON com_eventos;
CREATE TRIGGER com_eventos_solo_agregar BEFORE UPDATE OR DELETE ON com_eventos FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_documentos_solo_agregar ON com_documentos;
CREATE TRIGGER com_documentos_solo_agregar BEFORE UPDATE OR DELETE ON com_documentos FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_correspondencia_solo_agregar ON com_correspondencia;
CREATE TRIGGER com_correspondencia_solo_agregar BEFORE UPDATE OR DELETE ON com_correspondencia FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_correspondencia_sin_truncar ON com_correspondencia;
CREATE TRIGGER com_correspondencia_sin_truncar BEFORE TRUNCATE ON com_correspondencia FOR EACH STATEMENT EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_solicitudes_solo_agregar ON com_solicitudes;
CREATE TRIGGER com_solicitudes_solo_agregar BEFORE UPDATE OR DELETE ON com_solicitudes FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS hechos_solo_agregar ON hechos;
CREATE TRIGGER hechos_solo_agregar BEFORE UPDATE OR DELETE ON hechos FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS hechos_sin_truncar ON hechos;
CREATE TRIGGER hechos_sin_truncar BEFORE TRUNCATE ON hechos FOR EACH STATEMENT EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_importaciones_solo_agregar ON com_importaciones;
CREATE TRIGGER com_importaciones_solo_agregar BEFORE UPDATE OR DELETE ON com_importaciones FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS habilitaciones_solo_agregar ON habilitaciones;
CREATE TRIGGER habilitaciones_solo_agregar BEFORE UPDATE OR DELETE ON habilitaciones FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS vehiculos_solo_agregar ON vehiculos;
CREATE TRIGGER vehiculos_solo_agregar BEFORE UPDATE OR DELETE ON vehiculos FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS asistencias_solo_agregar ON asistencias;
CREATE TRIGGER asistencias_solo_agregar BEFORE UPDATE OR DELETE ON asistencias FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS personal_versiones_solo_agregar ON personal_versiones;
CREATE TRIGGER personal_versiones_solo_agregar BEFORE UPDATE OR DELETE ON personal_versiones FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS eventos_sso_solo_agregar ON eventos_sso;
CREATE TRIGGER eventos_sso_solo_agregar BEFORE UPDATE OR DELETE ON eventos_sso FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS sso_acciones_solo_agregar ON sso_acciones;
CREATE TRIGGER sso_acciones_solo_agregar BEFORE UPDATE OR DELETE ON sso_acciones FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS charlas_solo_agregar ON charlas;
CREATE TRIGGER charlas_solo_agregar BEFORE UPDATE OR DELETE ON charlas FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS permisos_solo_agregar ON permisos;
CREATE TRIGGER permisos_solo_agregar BEFORE UPDATE OR DELETE ON permisos FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS pss_versiones_solo_agregar ON pss_versiones;
CREATE TRIGGER pss_versiones_solo_agregar BEFORE UPDATE OR DELETE ON pss_versiones FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS atr_solo_agregar ON atr;
CREATE TRIGGER atr_solo_agregar BEFORE UPDATE OR DELETE ON atr FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS pss_registros_solo_agregar ON pss_registros;
CREATE TRIGGER pss_registros_solo_agregar BEFORE UPDATE OR DELETE ON pss_registros FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS pss_acciones_solo_agregar ON pss_acciones;
CREATE TRIGGER pss_acciones_solo_agregar BEFORE UPDATE OR DELETE ON pss_acciones FOR EACH ROW EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS comunicaciones_sin_truncar ON comunicaciones;
CREATE TRIGGER comunicaciones_sin_truncar BEFORE TRUNCATE ON comunicaciones FOR EACH STATEMENT EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_eventos_sin_truncar ON com_eventos;
CREATE TRIGGER com_eventos_sin_truncar BEFORE TRUNCATE ON com_eventos FOR EACH STATEMENT EXECUTE FUNCTION com_solo_agregar();
DROP TRIGGER IF EXISTS com_documentos_sin_truncar ON com_documentos;
CREATE TRIGGER com_documentos_sin_truncar BEFORE TRUNCATE ON com_documentos FOR EACH STATEMENT EXECUTE FUNCTION com_solo_agregar();

-- Auditoría del 26-12-2026 -------------------------------------------------------------------------------------------------
-- El cuerpo de un correo cuyo envío falló, para reintentarlo (correo.reintentar).
ALTER TABLE correos ADD COLUMN IF NOT EXISTS texto text;
-- Ninguna tabla de solo agregar se puede vaciar (antes, solo cinco tenían este candado).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['comunicaciones', 'com_eventos', 'com_documentos', 'com_correspondencia', 'com_solicitudes', 'com_importaciones', 'hechos',
                           'habilitaciones', 'vehiculos', 'asistencias', 'personal_versiones', 'eventos_sso', 'sso_acciones', 'charlas', 'permisos',
                           'pss_versiones', 'atr', 'pss_registros', 'pss_acciones'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_sin_truncar', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION com_solo_agregar()', t || '_sin_truncar', t);
  END LOOP;
END $$;
