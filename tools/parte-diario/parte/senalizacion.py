"""Señalización y segregación por faena (Costa Arauco, E5; CAR-01-ES-002 §6).

- **Plan** `PSS-<ubicación>-<n>`: lo registra gestión desde la Intranet (solicitud firmada por la cola del libro), con la
  ubicación del catálogo, la tipología del Plan de Gestión de Tránsito (SG-01 a SG-09), elementos, banderilleros,
  vehículo de protección, ventana, empresa y responsable en terreno. Todo cambio de pista, horario o tipología es una
  **versión nueva** (con su motivo); nada se reescribe.
- **Autorización de Trabajo en Ruta (ATR)**: la emite COAR y gestión la registra contra una versión del plan, con su
  vigencia. Una versión nueva del plan necesita su propia ATR. Anular una ATR exige el motivo.
- **Terreno** (app, cola `senalizacion.cola`): instalación con su lista de verificación y fotos con GPS, inspecciones,
  incidencias y el retiro, que cierra el plan.
- **Faena habilitada** para el parte diario de su ubicación: plan abierto, ATR vigente hoy para la versión actual e
  instalación completa de esa versión (sin «no cumple» y con las fotos mínimas). El servicio publica las faenas en
  `Nucleo/Estado/faenas.json`; la app bloquea el parte diario de una ubicación de los frentes con plan sin una faena
  habilitada, y el servicio marca como observación un parte que llegue igual.
- **Avisos INT** a «senalizacion»: ATR por vencer (el umbral más cercano, una vez), ATR vencida con la señalización
  instalada, inspección que no cumple, incidencia y parte diario sin faena habilitada.

Nada se borra: tablas de solo agregar, cada registro con su huella.
"""
import datetime
import hashlib
import json
import logging
import re

from psycopg.types.json import Jsonb

from . import comunicaciones, correo, plazos, seguro
from .dropbox import DropboxError

log = logging.getLogger('parte.senalizacion')
TIPOLOGIAS = {'SG-01': 'Trabajo en berma sin afectar pistas', 'SG-02': 'Trabajo en mediana con doble segregación', 'SG-03': 'Cierre parcial de pista',
              'SG-04': 'Cruce de calzada con tunelera', 'SG-05': 'Faena lineal móvil', 'SG-06': 'Trabajo en plaza de peaje', 'SG-07': 'Trabajo nocturno',
              'SG-08': 'Obra de arte o pasarela', 'SG-09': 'Ingreso y salida de maquinaria'}
CLASES = ('instalacion', 'inspeccion', 'incidencia', 'retiro')
ID = re.compile(r'^[A-Za-z0-9-]{8,64}$')
UBICACION = re.compile(r'^[A-Za-z0-9-]{2,20}$')
PLAN = re.compile(r'^PSS-[A-Za-z0-9-]{2,20}-\d{1,3}$')
ARCHIVO = re.compile(r'^[A-Za-z0-9._-]{1,120}\.(jpe?g|png|webp|heic|heif)$', re.I)
FOTOS_MIN = {'instalacion': 2, 'retiro': 2}


class SenalizacionError(ValueError):
    pass


def config():
    p = correo.proyecto() or {}
    s = p.get('senalizacion') or {}
    return {'cola': str(s.get('cola') or '').rstrip('/'), 'carpeta': str(s.get('carpeta') or '').rstrip('/'), 'estado': str((p.get('entrada') or {}).get('estado') or s.get('estado') or '').rstrip('/'),
            'zonas': list(s.get('zonas') or []), 'avisar_dias': sorted(int(x) for x in s.get('avisar_dias') or [3, 1]),
            'fotos_min': {**FOTOS_MIN, **(s.get('fotos_min') or {})},
            # Decisiones de la Dirección del 26-12-2026 (ES-002 §6.5): aviso por fotos sin GPS acumuladas y por carga diferida.
            'sin_gps_umbral': int(s.get('sin_gps_umbral') or 3), 'diferido_dias_habiles': int(s.get('diferido_dias_habiles') or 2)}


def _texto(v, campo, maximo, obligatorio=True):
    t = str(v or '').strip()
    if obligatorio and not t:
        raise comunicaciones.LibroError('Falta «%s».' % campo)
    if len(t) > maximo:
        raise comunicaciones.LibroError('«%s» supera los %d caracteres.' % (campo, maximo))
    return t or None


def _fecha(v, campo):
    try:
        return datetime.date.fromisoformat(str(v or ''))
    except ValueError:
        raise comunicaciones.LibroError('La fecha «%s» no es válida.' % campo)


def _avisar(conn, clave, descripcion, texto, administrador=False):
    """Un aviso INT a «senalizacion», una sola vez por clave. administrador: también al rol «administrador»."""
    if conn.execute('SELECT 1 FROM pss_avisos WHERE clave=%s', (clave,)).fetchone():
        return None
    resultado = None
    if correo.proyecto() is not None:
        para = correo.destinatarios('senalizacion') or correo.destinatarios('sso') or correo.destinatarios('plazos')
        if administrador:
            para = list(dict.fromkeys(para + correo.destinatarios('administrador')))
        try:
            if correo.codificacion():
                resultado = correo.enviar(conn, 'INT', 'Señalización', para, texto, 'pss:' + clave, descripcion=descripcion[:120])
            else:
                resultado = correo.enviar(conn, 'INT', 'SEÑALIZACIÓN', para, texto, 'pss:' + clave)
        except Exception:
            # Si la transacción quedó abortada, el registro en curso no se puede guardar: se deshace y se propaga, para que
            # no quede como «registrado» algo que se perdió. Si no, solo falló el aviso (se reintenta) y el registro sigue.
            if correo.transaccion_rota(conn):
                conn.rollback()
                raise
            log.exception('No se pudo enviar el aviso de señalización.')
            resultado = 'error'
    conn.execute('INSERT INTO pss_avisos (clave, resultado) VALUES (%s,%s) ON CONFLICT DO NOTHING', (clave, resultado))
    return resultado


# --- Planes y ATR (solicitudes firmadas de la Intranet) ----------------------------------------------------------------

def _plan_datos(s, previa=None):
    """La ficha del plan (§6.3) normalizada. previa: la versión anterior, para los campos que no cambian."""
    previa = previa or {}
    tip = s.get('tipologias') if s.get('tipologias') is not None else previa.get('tipologias')
    if not isinstance(tip, list) or not tip or any(t not in TIPOLOGIAS for t in tip):
        raise comunicaciones.LibroError('Indica la tipología del Plan de Gestión de Tránsito (SG-01 a SG-09).')
    v = s.get('ventana') if isinstance(s.get('ventana'), dict) else previa.get('ventana') or {}
    desde, hasta = _fecha(v.get('desde'), 'ventana desde'), _fecha(v.get('hasta'), 'ventana hasta')
    if hasta < desde:
        raise comunicaciones.LibroError('La ventana termina antes de empezar.')
    val = lambda k: s.get(k) if s.get(k) is not None else previa.get(k)  # noqa: E731
    try:
        banderilleros = int(val('banderilleros') or 0)
    except (TypeError, ValueError):
        raise comunicaciones.LibroError('Los banderilleros son un número.')
    if not 0 <= banderilleros <= 20:
        raise comunicaciones.LibroError('Los banderilleros van de 0 a 20.')
    return {'tipologias': sorted(set(tip)), 'km': _texto(val('km'), 'km', 40, False), 'sentido': _texto(val('sentido'), 'sentido', 60, False),
            'pista': _texto(val('pista'), 'pista', 60, False), 'elementos': _texto(val('elementos'), 'elementos y cantidades', 1500),
            'banderilleros': banderilleros, 'vehiculo_proteccion': bool(val('vehiculo_proteccion')),
            'ventana': {'desde': desde.isoformat(), 'hasta': hasta.isoformat(), 'horario': _texto(v.get('horario'), 'horario', 80)},
            'empresa': _texto(val('empresa'), 'empresa', 80), 'responsable': _texto(val('responsable'), 'responsable en terreno', 120),
            'evaluacion': _texto(val('evaluacion'), 'evaluación de riesgos', 200, False), 'procedimiento': _texto(val('procedimiento'), 'procedimiento', 200, False),
            'croquis': _texto(val('croquis'), 'esquema o croquis', 300, False),
            # Una faena de un frente sin plan (CPD) que gestión marca «afecta la vía» (decisión 2): se le exige plan.
            'afecta_via': bool(val('afecta_via'))}


def _version_actual(conn, plan):
    return conn.execute('SELECT * FROM pss_versiones WHERE plan=%s ORDER BY version DESC LIMIT 1', (plan,)).fetchone()


def _cerrado(conn, plan):
    return conn.execute("SELECT 1 FROM pss_registros WHERE plan=%s AND clase='retiro' UNION SELECT 1 FROM pss_acciones WHERE plan=%s AND clase='cierre'",
                        (plan, plan)).fetchone() is not None


def aplicar(conn, s, cfg=None):
    """pss_plan (plan nuevo o versión nueva), pss_atr, pss_anular_atr o pss_cerrar."""
    cfg = cfg or config()
    por, sid, accion = s['por'].lower(), s['id'], s['accion']
    if conn.execute('SELECT 1 FROM pss_versiones WHERE solicitud_id=%s UNION SELECT 1 FROM atr WHERE solicitud_id=%s '
                    'UNION SELECT 1 FROM pss_acciones WHERE solicitud_id=%s', (sid, sid, sid)).fetchone():
        return {'estado': 'ya_recibido'}
    if accion == 'pss_plan':
        if s.get('plan'):
            previa = _version_actual(conn, s['plan'])
            if not previa:
                raise comunicaciones.LibroError('No existe el plan %s.' % s['plan'])
            if _cerrado(conn, s['plan']):
                raise comunicaciones.LibroError('El plan %s está cerrado: una faena nueva es un plan nuevo.' % s['plan'])
            datos = _plan_datos(s, previa['datos'])
            plan, version, ubicacion, zona = s['plan'], previa['version'] + 1, previa['ubicacion'], previa['zona']
            datos['motivo'] = _texto(s.get('motivo'), 'motivo del cambio', 500)
        else:
            ubicacion = str(s.get('ubicacion') or '').strip()
            zona = str(s.get('zona') or '').strip()
            if not UBICACION.match(ubicacion):
                raise comunicaciones.LibroError('Falta la ubicación del catálogo.')
            datos = _plan_datos(s)
            if cfg['zonas'] and zona not in cfg['zonas'] and not datos['afecta_via']:
                raise comunicaciones.LibroError('El frente %s no lleva plan de señalización, salvo una faena marcada «afecta la vía».' % (zona or '(sin frente)'))
            n = conn.execute('SELECT count(DISTINCT plan) AS n FROM pss_versiones WHERE ubicacion=%s', (ubicacion,)).fetchone()['n'] + 1
            plan, version = 'PSS-%s-%d' % (ubicacion, n), 1
        huella = hashlib.sha256(comunicaciones.canonico({'plan': plan, 'version': version, **datos}).encode('utf-8')).hexdigest()
        conn.execute('''INSERT INTO pss_versiones (plan, version, ubicacion, zona, datos, por, solicitud_id, huella)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)''', (plan, version, ubicacion, zona, Jsonb(datos), por, sid, huella))
        return {'estado': 'aplicado', 'plan': plan, 'version': version}
    if accion == 'pss_atr':
        v = conn.execute('SELECT 1 FROM pss_versiones WHERE plan=%s AND version=%s', (s.get('plan'), s.get('version'))).fetchone()
        if not v:
            raise comunicaciones.LibroError('No existe la versión %s del plan %s.' % (s.get('version'), s.get('plan')))
        if _cerrado(conn, s['plan']):
            raise comunicaciones.LibroError('El plan está cerrado.')
        desde, hasta = _fecha(s.get('desde'), 'vigente desde'), _fecha(s.get('hasta'), 'vigente hasta')
        if hasta < desde:
            raise comunicaciones.LibroError('La autorización vence antes de empezar.')
        numero = _texto(s.get('numero'), 'número de la autorización', 60)
        folio = _texto(s.get('folio'), 'folio del libro', 60, False)
        if folio and not conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (folio,)).fetchone():
            raise comunicaciones.LibroError('El folio %s no está en el libro.' % folio)
        atr_id = 'ATR-' + sid[:8]
        conn.execute('''INSERT INTO atr (id, plan, version, numero, desde, hasta, folio, por, solicitud_id)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)''', (atr_id, s['plan'], int(s['version']), numero, desde, hasta, folio, por, sid))
        return {'estado': 'aplicado', 'atr': atr_id}
    if accion == 'pss_anular_atr':
        a = conn.execute('SELECT plan FROM atr WHERE id=%s', (s.get('atr'),)).fetchone()
        if not a:
            raise comunicaciones.LibroError('No existe la autorización %s.' % s.get('atr'))
        if conn.execute("SELECT 1 FROM pss_acciones WHERE clase='anular_atr' AND detalle->>'atr'=%s", (s['atr'],)).fetchone():
            raise comunicaciones.LibroError('La autorización ya está anulada.')
        detalle = {'atr': s['atr'], 'motivo': _texto(s.get('motivo'), 'motivo', 500)}
        conn.execute("INSERT INTO pss_acciones (plan, clase, detalle, por, solicitud_id) VALUES (%s,'anular_atr',%s,%s,%s)",
                     (a['plan'], Jsonb(detalle), por, sid))
        return {'estado': 'aplicado', 'atr': s['atr']}
    if accion == 'pss_cerrar':
        if not _version_actual(conn, s.get('plan')):
            raise comunicaciones.LibroError('No existe el plan %s.' % s.get('plan'))
        if _cerrado(conn, s['plan']):
            raise comunicaciones.LibroError('El plan ya está cerrado.')
        est = estado_plan(conn, s['plan'])
        if est['instalada']:
            raise comunicaciones.LibroError('La señalización está instalada: el plan se cierra con el retiro y sus fotos desde la app.')
        detalle = {'motivo': _texto(s.get('motivo'), 'motivo', 500)}
        conn.execute("INSERT INTO pss_acciones (plan, clase, detalle, por, solicitud_id) VALUES (%s,'cierre',%s,%s,%s)",
                     (s['plan'], Jsonb(detalle), por, sid))
        return {'estado': 'aplicado', 'plan': s['plan']}
    raise comunicaciones.LibroError('Acción desconocida.')


# --- Registros de terreno (app) -------------------------------------------------------------------------------------------

def validar(r, carpeta=None):
    if not isinstance(r, dict) or r.get('version') != 1 or not isinstance(r.get('id'), str) or not ID.match(r['id']):
        raise SenalizacionError('Registro de señalización no reconocido.')
    if r.get('clase') not in CLASES:
        raise SenalizacionError('El registro es una instalación, una inspección, una incidencia o un retiro.')
    if not isinstance(r.get('plan'), str) or not PLAN.match(r['plan']):
        raise SenalizacionError('Falta el plan de señalización.')
    try:
        version_plan = int(r.get('version_plan'))
        momento = datetime.datetime.fromisoformat(str(r.get('momento') or '').replace('Z', '+00:00'))
    except (TypeError, ValueError):
        raise SenalizacionError('Falta la versión del plan o la hora.')
    if not momento.tzinfo:
        momento = momento.replace(tzinfo=comunicaciones.CHILE)
    seguro.momento_razonable(momento)
    items = []
    for i in r.get('items') or []:
        if not isinstance(i, dict) or i.get('estado') not in ('cumple', 'no_cumple', 'no_aplica'):
            raise SenalizacionError('Cada ítem es «cumple», «no cumple» o «no aplica».')
        obs = str(i.get('observacion') or '').strip()[:300] or None
        if i['estado'] == 'no_cumple' and not obs:
            raise SenalizacionError('Lo que no cumple lleva su observación.')
        items.append({'item': str(i.get('item') or '').strip()[:200], 'estado': i['estado'], 'observacion': obs})
    if r['clase'] in ('instalacion', 'inspeccion', 'retiro') and not items:
        raise SenalizacionError('Falta la lista de verificación.')
    observacion = str(r.get('observacion') or '').strip()[:1000] or None
    if r['clase'] == 'incidencia' and not observacion:
        raise SenalizacionError('Describe la incidencia.')
    archivos = []
    if r.get('archivos') is not None and (not isinstance(r['archivos'], list) or len(r['archivos']) > 20):
        raise SenalizacionError('Los archivos del registro no son válidos.')
    if r.get('items') is not None and (not isinstance(r['items'], list) or len(r['items']) > 40):
        raise SenalizacionError('La lista de verificación no es válida.')
    for a in r.get('archivos') or []:
        if not isinstance(a, dict) or not ARCHIVO.match(str(a.get('nombre') or '')):
            raise SenalizacionError('Un archivo del registro no es válido.')
        archivos.append({'nombre': a['nombre'], 'ruta': seguro.ruta_adjunto(a.get('ruta'), a['nombre'], carpeta),
                         'dropbox_id': a['dropbox_id'] if isinstance(a.get('dropbox_id'), str) else None})
    gps = r.get('gps') if isinstance(r.get('gps'), dict) and r['gps'].get('lat') is not None else None
    por = str(r.get('registrado_por') or '').strip().lower()
    if '@' not in por:
        raise SenalizacionError('Falta quién registra.')
    return {'id': r['id'], 'clase': r['clase'], 'plan': r['plan'], 'version_plan': version_plan, 'momento': momento, 'items': items,
            'observacion': observacion, 'archivos': archivos, 'gps': {k: gps.get(k) for k in ('lat', 'lon', 'accuracy')} if gps else None,
            'registrado_por': por, 'empresa': str(r.get('empresa') or '').strip()[:80] or None, 'piloto': bool(r.get('piloto'))}


def _existentes(dbx, archivos):
    """Los adjuntos que de verdad están en Dropbox (un registro no habilita una faena con fotos que no existen)."""
    if dbx is None:
        return archivos
    ok = []
    for a in archivos:
        try:
            if dbx.metadata(a['ruta']).get('.tag') == 'file':
                ok.append(a)
        except DropboxError as e:
            if not e.es('not_found'):
                raise
    return ok


def registrar(conn, r, cfg=None, dbx=None):
    """Guarda el registro de terreno y avisa lo que corresponda. No hace commit. Devuelve las observaciones.
    dbx: si viene, las fotos que no existen en Dropbox no cuentan."""
    cfg = cfg or config()
    if conn.execute('SELECT 1 FROM pss_registros WHERE id=%s', (r['id'],)).fetchone():
        return None
    v = _version_actual(conn, r['plan'])
    if not v:
        raise SenalizacionError('No existe el plan %s.' % r['plan'])
    if _cerrado(conn, r['plan']):
        raise SenalizacionError('El plan %s ya está cerrado.' % r['plan'])
    observaciones = []
    if r['clase'] == 'retiro' and not conn.execute("SELECT 1 FROM pss_registros WHERE plan=%s AND clase='instalacion'", (r['plan'],)).fetchone():
        # Un retiro cierra el plan para siempre: sin una instalación registrada no hay nada que retirar.
        raise SenalizacionError('El plan %s no tiene una instalación registrada: no se puede retirar. Si la faena no se hizo, gestión lo cierra en la Intranet.' % r['plan'])
    if r['clase'] in ('instalacion', 'retiro'):
        presentes = _existentes(dbx, r['archivos'])
        if len(presentes) < len(r['archivos']):
            observaciones.append('%d foto(s) del registro no están en Dropbox.' % (len(r['archivos']) - len(presentes)))
            r = {**r, 'archivos': presentes}
    if r['version_plan'] != v['version']:
        observaciones.append('Registrado con la versión %d del plan; la vigente es la %d.' % (r['version_plan'], v['version']))
    if r['clase'] in ('instalacion', 'retiro') and not r['gps']:
        observaciones.append('Sin GPS.')
    no_cumple = [i for i in r['items'] if i['estado'] == 'no_cumple']
    if no_cumple:
        observaciones.append('No cumple: ' + '; '.join('%s (%s)' % (i['item'], i['observacion']) for i in no_cumple))
    minimo = int(cfg['fotos_min'].get(r['clase'], 0))
    if len(r['archivos']) < minimo:
        observaciones.append('Tiene %d foto(s); se piden %d.' % (len(r['archivos']), minimo))
    completa = r['clase'] != 'instalacion' or (not no_cumple and len(r['archivos']) >= minimo and r['version_plan'] == v['version'])
    if r['empresa'] and r['empresa'] != v['datos'].get('empresa'):
        observaciones.append('Registrado por %s; el plan es de %s.' % (r['empresa'], v['datos'].get('empresa')))
    datos = json.loads(comunicaciones.canonico({**r, 'observaciones': observaciones}))
    huella = hashlib.sha256(comunicaciones.canonico(r).encode('utf-8')).hexdigest()
    conn.execute('''INSERT INTO pss_registros (id, plan, version_plan, clase, datos, completa, momento, registrado_por, huella)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)''',
                 (r['id'], r['plan'], r['version_plan'], r['clase'], Jsonb(datos), completa, r['momento'], r['registrado_por'], huella))
    if r['clase'] in ('instalacion', 'retiro') and not r['gps']:
        mes = r['momento'].astimezone(comunicaciones.CHILE).strftime('%Y-%m')
        n = conn.execute('''SELECT count(*) AS n FROM pss_registros WHERE registrado_por=%s AND clase IN ('instalacion', 'retiro')
                            AND datos->'gps' = 'null'::jsonb AND momento > %s''', (r['registrado_por'], r['momento'] - datetime.timedelta(days=30))).fetchone()['n']
        if n >= cfg.get('sin_gps_umbral', 3):
            _avisar(conn, 'sin_gps:%s:%s' % (r['registrado_por'], mes), 'Fotos de señalización sin GPS de %s' % r['registrado_por'],
                    '%s lleva %d instalaciones o retiros sin GPS en los últimos 30 días (el último, en %s).\nRevisar que el teléfono tenga la '
                    'ubicación activada; mientras tanto, cada foto debe mostrar el hito kilométrico u otra referencia visible.' % (r['registrado_por'], n, r['plan']))
    lugar = '%s (%s)' % (r['plan'], v['ubicacion'])
    hora = r['momento'].astimezone(comunicaciones.CHILE).strftime('%d-%m-%Y %H:%M')
    if r['clase'] == 'incidencia' or (no_cumple and r['clase'] != 'instalacion') or (r['clase'] == 'instalacion' and not completa):
        que = {'incidencia': 'Incidencia', 'inspeccion': 'Inspección que no cumple', 'retiro': 'Retiro con observaciones',
               'instalacion': 'Instalación incompleta'}[r['clase']]
        texto = ('%s en %s, %s.\nRegistrado por %s.\n%s%s\n\nMulta por incumplimiento de la señalización: 15 UF y 1 UF por cada día que se mantenga '
                 '(cl. 21.2.1 h). Corregir de inmediato.\nEl detalle y las fotos están en «Señalización» de la Intranet.' % (
                     que, lugar, hora, r['registrado_por'], ('\n' + r['observacion']) if r['observacion'] else '',
                     ''.join('\n- ' + o for o in observaciones)))
        _avisar(conn, 'registro:' + r['id'], '%s en %s' % (que, v['ubicacion']), texto)
    return observaciones


def ingestar(dbx, conn, cfg=None):
    cfg = cfg or config()
    if not cfg['cola']:
        return 0
    n = 0
    for carpeta in (cfg['cola'], cfg['cola'] + '/_PILOTO'):
        try:
            planes = [e for e in dbx.listar(carpeta) if e['.tag'] == 'folder' and PLAN.match(e['name'])]
        except DropboxError as e:
            if e.es('not_found'):
                continue
            raise
        for p in planes:
            sub = '%s/%s' % (carpeta, p['name'])
            for e in sorted((x for x in dbx.listar(sub) if x['.tag'] == 'file' and x['name'].lower().endswith('.json')), key=lambda x: x['name']):
                motivo, resultado = None, {}
                try:
                    datos = seguro.descargar_json(dbx, e)
                    r = validar(json.loads(datos.decode('utf-8')), cfg.get('carpeta'))
                    if r['plan'] != p['name']:
                        raise SenalizacionError('El registro no es del plan de su carpeta.')
                    c = seguro.autor(dbx, datos, r['registrado_por'])
                    # Una cuenta externa solo registra en los planes de su empresa (lo dice el servidor, no el teléfono).
                    if c and c.get('externo'):
                        r['empresa'] = c.get('empresa')
                        v = _version_actual(conn, r['plan'])
                        if v and v['datos'].get('empresa') != c.get('empresa'):
                            raise SenalizacionError('El plan %s es de %s, no de %s.' % (r['plan'], v['datos'].get('empresa'), c.get('empresa')))
                    obs = registrar(conn, r, cfg, dbx)
                    conn.commit()
                    resultado = {'estado': 'registrado', 'observaciones': obs or []}
                    n += 1
                except (ValueError, UnicodeDecodeError, RecursionError) as err:
                    conn.rollback()
                    motivo = str(err) if isinstance(err, (SenalizacionError, seguro.RegistroInseguro)) else 'El archivo no es un JSON válido.'
                except DropboxError:
                    conn.rollback()
                    raise                          # Dropbox no responde: se reintenta en el próximo ciclo
                except Exception as err:       # un archivo que no se puede procesar no debe detener la cola para siempre
                    conn.rollback()
                    log.exception('%s no se pudo procesar.', e['name'])
                    motivo = 'El registro no se pudo procesar (%s).' % type(err).__name__
                if motivo:
                    resultado = {'estado': 'rechazado', 'motivo': motivo}
                    log.warning('Señalización: %s rechazado: %s', e['name'], motivo)
                    correo.avisar_falla(conn, 'SEÑALIZACIÓN', '%s no se registró: %s' % (e['name'], motivo))
                destino = 'rechazados' if motivo else 'procesados'
                dbx.subir('%s/%s/%s.resultado.json' % (sub, destino, e['name'][:-5]), json.dumps(resultado, ensure_ascii=False).encode('utf-8'),
                          'overwrite', sobrescribir=True)
                dbx.mover(e['path_display'], '%s/%s/%s' % (sub, destino, e['name']))
    return n


# --- Estado ---------------------------------------------------------------------------------------------------------------

def estado_plan(conn, plan, hoy=None):
    hoy = hoy or comunicaciones.hoy_chile()
    versiones = conn.execute('SELECT * FROM pss_versiones WHERE plan=%s ORDER BY version', (plan,)).fetchall()
    v = versiones[-1]
    anuladas = {a['detalle']['atr']: a['detalle']['motivo'] for a in
                conn.execute("SELECT detalle FROM pss_acciones WHERE plan=%s AND clase='anular_atr'", (plan,)).fetchall()}
    atrs = [{'id': a['id'], 'version': a['version'], 'numero': a['numero'], 'desde': a['desde'].isoformat(), 'hasta': a['hasta'].isoformat(),
             'folio': a['folio'], 'anulada': anuladas.get(a['id'])}
            for a in conn.execute('SELECT * FROM atr WHERE plan=%s ORDER BY registrado_en', (plan,)).fetchall()]
    validas = [a for a in atrs if not a['anulada'] and a['version'] == v['version']]
    vigente = max((a for a in validas if a['desde'] <= hoy.isoformat() <= a['hasta']), key=lambda a: a['hasta'], default=None)
    registros = conn.execute('SELECT * FROM pss_registros WHERE plan=%s ORDER BY momento', (plan,)).fetchall()
    instalaciones = [r for r in registros if r['clase'] == 'instalacion' and r['version_plan'] == v['version']]
    instalacion = instalaciones[-1] if instalaciones else None
    retiro = next((r for r in registros if r['clase'] == 'retiro'), None)
    cierre = conn.execute("SELECT detalle, por, registrado_en FROM pss_acciones WHERE plan=%s AND clase='cierre'", (plan,)).fetchone()
    cerrado = bool(retiro or cierre)
    instalada = bool(instalacion and instalacion['completa'] and not cerrado)
    habilitada = bool(instalada and vigente)
    ultima_hasta = max((a['hasta'] for a in validas), default=None)
    if cerrado:
        estado = 'Cerrado'
    elif not validas:
        estado = 'Sin ATR'
    elif not vigente:
        estado = 'ATR vencida' if ultima_hasta and ultima_hasta < hoy.isoformat() else 'ATR no vigente hoy'
    elif instalacion and not instalacion['completa']:
        estado = 'Instalación incompleta'
    elif not instalada:
        estado = 'Por instalar'
    else:
        estado = 'Habilitada'
    observaciones = [{'registro': r['id'], 'clase': r['clase'], 'momento': r['momento'].isoformat(), 'texto': o}
                     for r in registros for o in r['datos'].get('observaciones') or []]
    if r_obs := [r for r in registros if r['clase'] == 'incidencia']:
        observaciones += [{'registro': r['id'], 'clase': 'incidencia', 'momento': r['momento'].isoformat(), 'texto': r['datos'].get('observacion')} for r in r_obs]
    if instalada and not vigente:
        observaciones.append({'registro': None, 'clase': 'atr', 'momento': None, 'texto': 'Señalización instalada sin ATR vigente.'})
    return {'plan': plan, 'version': v['version'], 'ubicacion': v['ubicacion'], 'zona': v['zona'], 'datos': v['datos'],
            'versiones': [{'version': x['version'], 'por': x['por'], 'registrado_en': x['registrado_en'].isoformat(), 'motivo': x['datos'].get('motivo')} for x in versiones],
            'atr': atrs, 'atr_vigente': vigente, 'estado': estado, 'instalada': instalada, 'habilitada': habilitada, 'cerrado': cerrado,
            'cierre': {'motivo': cierre['detalle']['motivo'], 'por': cierre['por']} if cierre else ({'motivo': 'Retiro', 'por': retiro['registrado_por']} if retiro else None),
            'registros': [{'id': r['id'], 'clase': r['clase'], 'version_plan': r['version_plan'], 'momento': r['momento'].isoformat(), 'completa': r['completa'],
                           'registrado_por': r['registrado_por'], 'items': r['datos'].get('items') or [], 'observacion': r['datos'].get('observacion'),
                           'gps': bool(r['datos'].get('gps')), 'archivos': [{'nombre': a['nombre'], 'ruta': a['ruta']} for a in r['datos'].get('archivos') or []]}
                          for r in registros],
            'observaciones': observaciones}


def planes(conn, hoy=None, abiertos=True):
    ids = [r['plan'] for r in conn.execute('SELECT DISTINCT plan FROM pss_versiones ORDER BY plan').fetchall()]
    out = [estado_plan(conn, p, hoy) for p in ids]
    return [p for p in out if not p['cerrado']] if abiertos else out


def publicable(conn, cfg, hoy):
    """faenas.json: lo que la app necesita para la «Faena del día» y el bloqueo del parte diario. Sin datos personales:
    el responsable en terreno va por su nombre, como en la ficha del plan."""
    faenas = []
    for p in planes(conn, hoy):
        d = p['datos']
        faenas.append({'plan': p['plan'], 'version': p['version'], 'ubicacion': p['ubicacion'], 'zona': p['zona'], 'empresa': d.get('empresa'),
                       'tipologias': d.get('tipologias'), 'km': d.get('km'), 'sentido': d.get('sentido'), 'pista': d.get('pista'),
                       'ventana': d.get('ventana'), 'responsable': d.get('responsable'), 'elementos': d.get('elementos'),
                       'banderilleros': d.get('banderilleros'), 'vehiculo_proteccion': d.get('vehiculo_proteccion'), 'afecta_via': bool(d.get('afecta_via')),
                       'atr': {k: p['atr_vigente'][k] for k in ('numero', 'desde', 'hasta')} if p['atr_vigente'] else None,
                       'estado': p['estado'], 'instalada': p['instalada'], 'habilitada': p['habilitada']})
    return {'hoy': hoy.isoformat(), 'zonas': cfg['zonas'], 'faenas': faenas}


def publicar(dbx, conn, cfg=None, hoy=None):
    cfg = cfg or config()
    if not cfg['estado']:
        return None
    hoy = hoy or comunicaciones.hoy_chile()
    cuerpo = publicable(conn, cfg, hoy)
    huella = hashlib.sha256(json.dumps(cuerpo, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    ruta = '%s/faenas.json' % cfg['estado']
    try:
        if json.loads(dbx.descargar(ruta)[0].decode('utf-8')).get('huella') == huella:
            return cuerpo
    except DropboxError as e:
        if not e.es('not_found'):
            raise
    except (ValueError, UnicodeDecodeError):
        pass
    dbx.subir(ruta, json.dumps({**cuerpo, 'huella': huella}, ensure_ascii=False, indent=1).encode('utf-8'), 'overwrite', sobrescribir=True)
    return cuerpo


# --- Avisos ---------------------------------------------------------------------------------------------------------------

def avisos(conn, cfg=None, hoy=None):
    """ATR por vencer (el umbral más cercano, una vez), ATR vencida con señalización instalada y parte diario sin faena
    habilitada. Devuelve las claves avisadas."""
    cfg = cfg or config()
    hoy = hoy or comunicaciones.hoy_chile()
    avisadas = []
    abiertos = planes(conn, hoy)
    for p in abiertos:
        a = p['atr_vigente']
        if a:
            dias = (datetime.date.fromisoformat(a['hasta']) - hoy).days
            umbral = next((u for u in cfg['avisar_dias'] if dias <= u), None)
            # Si hay otra ATR que empieza al día siguiente del vencimiento, no hay nada que avisar.
            sigue = any(x['version'] == p['version'] and not x['anulada'] and x['desde'] <= (datetime.date.fromisoformat(a['hasta']) + datetime.timedelta(days=1)).isoformat() <= x['hasta']
                        for x in p['atr'])
            if umbral is not None and not sigue:
                clave = 'vence%d:%s' % (umbral, a['id'])
                texto = ('La Autorización de Trabajo en Ruta %s del plan %s (%s, %s) vence el %s (%s).\nSin una ATR vigente la app bloquea el parte '
                         'diario de esa ubicación. Pide la renovación a COAR desde el correo del Administrador de Contrato.' % (
                             a['numero'], p['plan'], p['ubicacion'], ', '.join(p['datos']['tipologias']), datetime.date.fromisoformat(a['hasta']).strftime('%d-%m-%Y'),
                             'hoy' if dias == 0 else 'en %d día%s' % (dias, '' if dias == 1 else 's')))
                # El umbral más cercano (el menor que cubre los días que faltan), una vez cada uno.
                if not conn.execute('SELECT 1 FROM pss_avisos WHERE clave=%s', (clave,)).fetchone():
                    _avisar(conn, clave, 'ATR por vencer en %s' % p['ubicacion'], texto)
                    avisadas.append(clave)
        instalacion = next((r for r in reversed(p['registros']) if r['clase'] == 'instalacion' and r['version_plan'] == p['version'] and r['completa']), None)
        if instalacion and not a:
            vencida = max((x for x in p['atr'] if x['version'] == p['version'] and not x['anulada']), key=lambda x: x['hasta'], default=None)
            clave = 'sin_atr:%s:%s' % (p['plan'], vencida['id'] if vencida else 'ninguna')
            texto = ('La señalización del plan %s (%s) está instalada y no tiene Autorización de Trabajo en Ruta vigente%s.\nRetirarla o regularizar '
                     'con COAR: multa de 15 UF y 1 UF por cada día que se mantenga (cl. 21.2.1 h).' % (
                         p['plan'], p['ubicacion'], ' (la %s venció el %s)' % (vencida['numero'], datetime.date.fromisoformat(vencida['hasta']).strftime('%d-%m-%Y')) if vencida else ''))
            if not conn.execute('SELECT 1 FROM pss_avisos WHERE clave=%s', (clave,)).fetchone():
                _avisar(conn, clave, 'Señalización sin ATR en %s' % p['ubicacion'], texto)
                avisadas.append(clave)
    avisadas += partes_sin_faena(conn, cfg, hoy)
    conn.commit()
    return avisadas


def partes_sin_faena(conn, cfg, hoy, dias=7):
    """Registros del parte diario (tabla registros) recibidos en los últimos días en ubicaciones de los frentes con plan, o
    con un plan marcado «afecta la vía», sin una faena habilitada el día declarado. La app bloquea el día de hoy; una
    fecha pasada llega como «diferido» (fecha declarada y recepción en el servidor) y el servicio la revisa aquí. Si el
    retraso pasa de los días hábiles configurados (2), el aviso va también al Administrador (decisión 3)."""
    afectan = {r['ubicacion']: r['desde'] for r in conn.execute(
        "SELECT ubicacion, min(registrado_en)::date AS desde FROM pss_versiones WHERE (datos->>'afecta_via')::boolean GROUP BY ubicacion").fetchall()}
    if not cfg['zonas'] and not afectan:
        return []
    feriados = comunicaciones.feriados_vigentes()
    avisadas = []
    desde = hoy - datetime.timedelta(days=dias)
    filas = conn.execute("""SELECT r.fecha, r.punto, r.comuna, min(r.registrado_por) AS por, min(r.recibido_en) AS recibido FROM registros r
                            WHERE r.origen = 'app' AND r.anulado_en IS NULL AND NOT r.piloto AND (r.comuna = ANY(%s) OR r.punto = ANY(%s))
                            AND (r.fecha >= %s OR r.recibido_en >= %s)
                            GROUP BY r.fecha, r.punto, r.comuna""", (cfg['zonas'], list(afectan), desde, desde)).fetchall()
    for f in filas:
        if f['comuna'] not in cfg['zonas'] and f['fecha'] < afectan.get(f['punto'], f['fecha']):
            continue
        clave = 'parte:%s:%s' % (f['fecha'].isoformat(), f['punto'])
        if conn.execute('SELECT 1 FROM pss_avisos WHERE clave=%s', (clave,)).fetchone():
            continue
        habilitada = any(_habilitada_en(conn, v['plan'], f['fecha'])
                         for v in conn.execute('SELECT DISTINCT plan FROM pss_versiones WHERE ubicacion=%s', (f['punto'],)).fetchall())
        if habilitada:
            continue
        recibido = f['recibido'].astimezone(comunicaciones.CHILE).date()
        retraso = plazos.habiles_restantes(f['fecha'], recibido, feriados) if recibido > f['fecha'] else 0
        diferido = recibido > f['fecha']
        texto = ('Llegó un registro del parte diario de %s (%s) del %s, de %s, sin una faena habilitada ese día (plan, ATR vigente e instalación '
                 'con fotos).%s\nRevisar si hubo trabajo en la vía sin señalización autorizada.' % (
                     f['punto'], f['comuna'], f['fecha'].strftime('%d-%m-%Y'), f['por'],
                     ' Carga diferida: recibido el %s, %d día%s hábil%s después.' % (recibido.strftime('%d-%m-%Y'), retraso, '' if retraso == 1 else 's', '' if retraso == 1 else 'es')
                     if diferido else ''))
        _avisar(conn, clave, 'Parte diario sin faena habilitada en %s' % f['punto'], texto, administrador=retraso > cfg.get('diferido_dias_habiles', 2))
        avisadas.append(clave)
    return avisadas


def _habilitada_en(conn, plan, dia):
    """Si el plan estaba habilitado algún momento de ese día (ATR vigente para una versión instalada antes del fin del día)."""
    fin = datetime.datetime.combine(dia + datetime.timedelta(days=1), datetime.time(), comunicaciones.CHILE)
    for i in conn.execute("SELECT version_plan, momento FROM pss_registros WHERE plan=%s AND clase='instalacion' AND completa AND momento < %s",
                          (plan, fin)).fetchall():
        retiro = conn.execute("SELECT momento FROM pss_registros WHERE plan=%s AND clase='retiro' AND momento < %s", (plan, i['momento'])).fetchone()
        if retiro:
            continue
        if conn.execute('''SELECT 1 FROM atr a WHERE a.plan=%s AND a.version=%s AND a.desde <= %s AND a.hasta >= %s
                           AND NOT EXISTS (SELECT 1 FROM pss_acciones x WHERE x.clase='anular_atr' AND x.detalle->>'atr' = a.id)''',
                        (plan, i['version_plan'], dia, dia)).fetchone():
            return True
    return False


def resumen(conn, cfg=None, hoy=None):
    """Para «Señalización» de la Intranet y el panel."""
    cfg = cfg or config()
    if not cfg['cola']:
        return None
    hoy = hoy or comunicaciones.hoy_chile()
    todos = planes(conn, hoy, abiertos=False)
    abiertos = [p for p in todos if not p['cerrado']]
    por_vencer = [p['plan'] for p in abiertos if p['atr_vigente'] and (datetime.date.fromisoformat(p['atr_vigente']['hasta']) - hoy).days <= max(cfg['avisar_dias'] or [0])]
    partes = [a['clave'] for a in conn.execute("SELECT clave FROM pss_avisos WHERE clave LIKE 'parte:%%' ORDER BY clave DESC LIMIT 50").fetchall()]
    return {'hoy': hoy.isoformat(), 'zonas': cfg['zonas'], 'tipologias': TIPOLOGIAS, 'planes': todos,
            'activos': len(abiertos), 'habilitadas': sum(1 for p in abiertos if p['habilitada']),
            'con_observaciones': sum(1 for p in abiertos if p['observaciones']), 'atr_por_vencer': por_vencer,
            'partes_sin_faena': [{'fecha': c.split(':')[1], 'ubicacion': c.split(':')[2]} for c in partes]}


def pasada(dbx, conn):
    cfg = config()
    if not cfg['cola']:
        return
    ingestar(dbx, conn, cfg)
    avisos(conn, cfg)
    publicar(dbx, conn, cfg)
