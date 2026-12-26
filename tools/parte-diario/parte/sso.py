"""Prevención e incidentes (Costa Arauco, E4; CAR-01-ES-002 §5).

La app deja en la cola de prevención (`sso.cola` de proyecto.json) tres clases de registro, con sus fotos o firmas en la
carpeta de prevención:

- **incidente** (botón «Incidente», funciona sin señal): tipo de `listas.json`, lugar, hora, qué pasó, testigos (solo
  nombre y empresa), si hubo usuarios de la vía y fotos. El servicio lo guarda, avisa de inmediato por correo INT a
  «sso» (Prevención, Administrador y Director), deja preparado en el libro el folio CL del aviso a COAR (Borrador, con el
  plazo «De inmediato» del contrato) y lleva el plazo interno de 48 horas del informe de investigación (PP09-F01).
- **charla** diaria: tema, zona, empresa y asistentes habilitados, cada uno con su firma.
- **verificacion** de EPP o de un permiso de trabajo crítico: la lista de chequeo; un ítem que no cumple avisa.

Medidas, investigación y cierre (E4.3) llegan como solicitudes firmadas de la Intranet por la cola del libro: un evento
se cierra solo con su investigación registrada y todas sus medidas verificadas. Nada se borra.

Sin datos de salud: los registros dicen qué pasó, no diagnósticos.
"""
import datetime
import hashlib
import json
import logging
import re

from psycopg.types.json import Jsonb

from . import comunicaciones, correo, seguro
from .dropbox import DropboxError

log = logging.getLogger('parte.sso')
TIPOS = ['Accidente fatal o grave', 'Accidente con tiempo perdido', 'Accidente sin tiempo perdido', 'Incidente o casi accidente',
         'Evento con usuarios de la vía', 'Daño a instalaciones de COAR o de terceros', 'Evento ambiental', 'Condición insegura']
ACCIDENTES = TIPOS[:3]
PERMISOS = ['Trabajo en altura', 'Trabajo eléctrico con bloqueo y etiquetado', 'Excavación', 'Izaje con camión pluma', 'Espacio confinado', 'Trabajo nocturno']
VERIFICACIONES = ['EPP'] + PERMISOS
ID = re.compile(r'^[A-Za-z0-9-]{8,64}$')
ARCHIVO = re.compile(r'^[A-Za-z0-9._-]{1,120}\.(jpe?g|png|webp|heic|heif|pdf)$', re.I)
HORAS_INFORME = 48


class SsoError(ValueError):
    pass


def config():
    p = correo.proyecto() or {}
    s = p.get('sso') or {}
    return {'cola': str(s.get('cola') or '').rstrip('/'), 'carpeta': str(s.get('carpeta') or '').rstrip('/')}


def _texto(v, campo, maximo, obligatorio=False):
    t = str(v or '').strip()
    if obligatorio and not t:
        raise SsoError('Falta «%s».' % campo)
    if len(t) > maximo:
        raise SsoError('«%s» supera los %d caracteres.' % (campo, maximo))
    return t or None


def _momento(v, campo):
    try:
        d = datetime.datetime.fromisoformat(str(v or '').replace('Z', '+00:00'))
    except ValueError:
        raise SsoError('Falta «%s» o no es válida.' % campo)
    return seguro.momento_razonable(d if d.tzinfo else d.replace(tzinfo=comunicaciones.CHILE), campo)


def _archivos(lista, carpeta=None):
    out = []
    if lista is not None and (not isinstance(lista, list) or len(lista) > 250):
        raise SsoError('Los archivos del registro no son válidos.')
    for a in lista or []:
        if not isinstance(a, dict) or not ARCHIVO.match(str(a.get('nombre') or '')):
            raise SsoError('Un archivo del registro no es válido.')
        out.append({'nombre': a['nombre'], 'ruta': seguro.ruta_adjunto(a.get('ruta'), a['nombre'], carpeta),
                    'dropbox_id': a['dropbox_id'] if isinstance(a.get('dropbox_id'), str) else None, **({'trabajador': str(a['trabajador'])[:64]} if a.get('trabajador') else {})})
    return out


def validar(r, habilitados=None, carpeta=None):
    """El registro normalizado. habilitados: {id: trabajador} de la última lista (E3), para la charla."""
    if not isinstance(r, dict) or r.get('version') != 1 or not isinstance(r.get('id'), str) or not ID.match(r['id']):
        raise SsoError('Registro de prevención no reconocido.')
    por = _texto(r.get('registrado_por'), 'registrado por', 200, True).lower()
    base = {'id': r['id'], 'clase': r.get('clase'), 'registrado_por': por, 'zona': _texto(r.get('zona'), 'zona', 20, True),
            'ubicacion': _texto(r.get('ubicacion'), 'ubicación', 20), 'momento': _momento(r.get('momento'), 'hora'),
            'archivos': _archivos(r.get('archivos'), carpeta), 'piloto': bool(r.get('piloto')),
            'gps': {k: r['gps'].get(k) for k in ('lat', 'lon', 'accuracy')} if isinstance(r.get('gps'), dict) else None}
    if r.get('clase') == 'incidente':
        if r.get('tipo') not in TIPOS:
            raise SsoError('El tipo de evento no está en la lista.')
        base.update({'tipo': r['tipo'], 'descripcion': _texto(r.get('descripcion'), 'qué pasó', 2000, True),
                     'testigos': _texto(r.get('testigos'), 'testigos', 300), 'usuarios_via': bool(r.get('usuarios_via')),
                     'empresa': _texto(r.get('empresa'), 'empresa', 80)})
    elif r.get('clase') == 'charla':
        asistentes = r.get('asistentes')
        if not isinstance(asistentes, list) or not asistentes or len(asistentes) > 200:
            raise SsoError('La charla no trae asistentes.')
        firmados = {a.get('trabajador') for a in base['archivos']}
        faltan = [i for i in asistentes if i not in firmados]
        if faltan:
            raise SsoError('Faltan firmas de: %s.' % ', '.join(map(str, faltan)))
        if habilitados is not None:
            from .personal import estado_efectivo
            malos = [i for i in asistentes if i not in habilitados or estado_efectivo(habilitados[i], base['momento'].astimezone(comunicaciones.CHILE).date(), {})[0] == 'Bloqueado']
            if malos:
                raise SsoError('Asistentes no habilitados: %s.' % ', '.join(map(str, malos)))
            otros = [i for i in asistentes if habilitados[i]['empresa'] != r.get('empresa')]
            if otros:
                raise SsoError('Asistentes de otra empresa: %s.' % ', '.join(map(str, otros)))
        base.update({'tema': _texto(r.get('tema'), 'tema', 300, True), 'empresa': _texto(r.get('empresa'), 'empresa', 80, True), 'asistentes': asistentes})
    elif r.get('clase') == 'verificacion':
        if r.get('tipo') not in VERIFICACIONES:
            raise SsoError('La verificación es de EPP o de un permiso de la lista.')
        items = r.get('items')
        if not isinstance(items, list) or not items or len(items) > 40:
            raise SsoError('La verificación no trae ítems.')
        limpios = []
        for i in items:
            if not isinstance(i, dict) or i.get('estado') not in ('cumple', 'no_cumple', 'no_aplica'):
                raise SsoError('Cada ítem es «cumple», «no cumple» o «no aplica».')
            limpios.append({'item': _texto(i.get('item'), 'ítem', 200, True), 'estado': i['estado'], 'observacion': _texto(i.get('observacion'), 'observación', 300)})
        base.update({'tipo': r['tipo'], 'items': limpios, 'empresa': _texto(r.get('empresa'), 'empresa', 80)})
    else:
        raise SsoError('El registro debe ser un incidente, una charla o una verificación.')
    return base


# --- Avisos --------------------------------------------------------------------------------------------------------------

def _enviar(conn, descripcion, texto, evento, folio=None):
    if correo.proyecto() is None:
        return None
    destinatarios = correo.destinatarios('sso') or correo.destinatarios('plazos')
    try:
        if correo.codificacion():
            return correo.enviar(conn, 'INT', 'Incidente' if folio or 'ncidente' in descripcion else 'Prevención', destinatarios, texto, evento,
                                 descripcion=descripcion, folio=folio)
        return correo.enviar(conn, 'INT', descripcion.upper(), destinatarios, texto, evento)
    except Exception:
        # Si la transacción quedó abortada, el registro en curso no se puede guardar: se deshace y se propaga, para que
        # no quede como «registrado» algo que se perdió. Si no, solo falló el aviso (se reintenta) y el registro sigue.
        if correo.transaccion_rota(conn):
            conn.rollback()
            raise
        log.exception('No se pudo enviar el aviso de prevención.')
        return 'error'


def _hora(d):
    return d.astimezone(comunicaciones.CHILE).strftime('%d-%m-%Y %H:%M')


# --- Registro --------------------------------------------------------------------------------------------------------------

def registrar(conn, dbx, r, lcfg=None):
    """Guarda el registro (y para un incidente, su folio CL preparado). Devuelve el folio o None. No hace commit."""
    tabla = {'incidente': 'eventos_sso', 'charla': 'charlas', 'verificacion': 'permisos'}[r['clase']]
    if conn.execute('SELECT 1 FROM %s WHERE id=%%s' % tabla, (r['id'],)).fetchone():
        return None
    datos = json.loads(comunicaciones.canonico(r))
    huella = hashlib.sha256(comunicaciones.canonico(r).encode('utf-8')).hexdigest()
    lugar = r['ubicacion'] or r['zona']
    folio = None
    if r['clase'] == 'incidente':
        lcfg = lcfg or comunicaciones.config()
        if lcfg['cola']:
            # Aviso a COAR (Reglamento 8.6): el folio queda en Borrador para que el Administrador lo envíe desde su correo.
            folio = comunicaciones.registrar(conn, {
                'sentido': 'saliente', 'tipo': 'CL', 'tema': 'Incidente', 'descripcion': ('Aviso de %s en %s' % (r['tipo'].lower(), lugar))[:200],
                'plazo': {'id': 'CONDICION_PELIGROSA' if r['tipo'] == 'Condición insegura' else 'ACCIDENTE', 'gatillo': r['momento'].isoformat()},
                'clausula': 'Reglamento 8.6', 'fecha_documento': r['momento'].isoformat(), 'relaciones': {'evento_sso': r['id']},
                'id': 'sso:' + r['id']}, r['registrado_por'], origen='sso', cfg=lcfg)
        conn.execute('''INSERT INTO eventos_sso (id, tipo, datos, folio, registrado_por, momento, informe_limite, huella)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)''',
                     (r['id'], r['tipo'], Jsonb(datos), folio, r['registrado_por'], r['momento'],
                      r['momento'] + datetime.timedelta(hours=HORAS_INFORME), huella))
        grave = r['tipo'] == 'Accidente fatal o grave'
        pasos = ['Administrador: aviso a COAR de inmediato (Reglamento 8.6)%s.' % (' con el folio %s preparado' % folio if folio else '')]
        if r['usuarios_via'] or r['tipo'] == 'Evento con usuarios de la vía':
            pasos.append('Hay usuarios de la vía: aviso también al Centro de Operaciones de Tráfico de COAR (Reglamento 5 d iv).')
        if grave:
            pasos.append('Grave o fatal: el empleador directo suspende la faena afectada y avisa a la Inspección del Trabajo y a la SEREMI de Salud; se reanuda solo tras la fiscalización.')
        if r['tipo'] in ACCIDENTES:
            pasos.append('Denuncia DIAT ante la mutualidad, según la Ley 16.744.')
        if r['tipo'] == 'Daño a instalaciones de COAR o de terceros':
            pasos.append('Daño a bienes: aviso al corredor de seguros dentro del plazo de la póliza (folio EXT).')
        pasos.append('Prevención: informe de investigación en el PP09-F01 dentro de 48 horas, antes del %s.' % _hora(r['momento'] + datetime.timedelta(hours=HORAS_INFORME)))
        texto = ('%s en %s (%s), %s.\nRegistrado por %s.\n\n%s\n\nEl detalle y las fotos están en «Prevención» de la Intranet.' % (
            r['tipo'], lugar, r['zona'], _hora(r['momento']), r['registrado_por'], '\n'.join('- ' + p for p in pasos)))
        resultado = _enviar(conn, ('%s en %s' % (r['tipo'], lugar))[:120], texto, 'sso:' + r['id'], folio=folio)
        conn.execute('INSERT INTO sso_avisos (clave, resultado) VALUES (%s,%s) ON CONFLICT DO NOTHING', ('creado:' + r['id'], resultado))
    elif r['clase'] == 'charla':
        conn.execute('''INSERT INTO charlas (id, datos, empresa, zona, momento, asistentes, registrado_por, huella)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)''',
                     (r['id'], Jsonb(datos), r['empresa'], r['zona'], r['momento'], Jsonb(r['asistentes']), r['registrado_por'], huella))
    else:
        no_cumple = [i for i in r['items'] if i['estado'] == 'no_cumple']
        conn.execute('''INSERT INTO permisos (id, tipo, datos, zona, momento, cumple, registrado_por, huella)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)''',
                     (r['id'], r['tipo'], Jsonb(datos), r['zona'], r['momento'], not no_cumple, r['registrado_por'], huella))
        if no_cumple:
            texto = ('Verificación de %s en %s (%s): no cumple.\n%s\n\nSin EPP, COAR puede excluir al trabajador y suspender la '
                     'faena a nuestro cargo (Reglamento 8.5 e).' % (r['tipo'], lugar, _hora(r['momento']),
                                                                    '\n'.join('- %s%s' % (i['item'], ': ' + i['observacion'] if i['observacion'] else '') for i in no_cumple)))
            resultado = _enviar(conn, 'Verificación de %s: no cumple en %s' % (r['tipo'], lugar), texto, 'sso-verif:' + r['id'])
            conn.execute('INSERT INTO sso_avisos (clave, resultado) VALUES (%s,%s) ON CONFLICT DO NOTHING', ('verificacion:' + r['id'], resultado))
    return folio


def ingestar(dbx, conn, cfg=None):
    cfg = cfg or config()
    if not cfg['cola']:
        return 0
    from . import personal
    _, trab, _ = personal._ultima(conn)
    habilitados = {t['id']: t for t in trab} if trab else None
    n = 0
    for carpeta in (cfg['cola'], cfg['cola'] + '/_PILOTO'):
        try:
            archivos = [e for e in dbx.listar(carpeta) if e['.tag'] == 'file' and e['name'].lower().endswith('.json')]
        except DropboxError as e:
            if e.es('not_found'):
                continue
            raise
        for e in sorted(archivos, key=lambda x: x['name']):
            motivo, resultado = None, {}
            try:
                datos = seguro.descargar_json(dbx, e)
                r = validar(json.loads(datos.decode('utf-8')), habilitados, cfg.get('carpeta'))
                seguro.autor(dbx, datos, r['registrado_por'], r.get('empresa'))
                folio = registrar(conn, dbx, r)
                conn.commit()
                resultado = {'estado': 'registrado', 'folio': folio}
                n += 1
            except (ValueError, UnicodeDecodeError, RecursionError) as err:
                conn.rollback()
                motivo = str(err) if isinstance(err, (SsoError, comunicaciones.LibroError, seguro.RegistroInseguro)) else 'El archivo no es un JSON válido.'
            except DropboxError:
                conn.rollback()
                raise                      # Dropbox no responde: se reintenta en el próximo ciclo
            except Exception as err:       # un archivo que no se puede procesar no debe detener la cola para siempre
                conn.rollback()
                log.exception('%s no se pudo procesar.', e['name'])
                motivo = 'El registro no se pudo procesar (%s).' % type(err).__name__
            if motivo:
                resultado = {'estado': 'rechazado', 'motivo': motivo}
                log.warning('Prevención: %s rechazado: %s', e['name'], motivo)
                correo.avisar_falla(conn, 'PREVENCION', '%s no se registró: %s' % (e['name'], motivo))
            destino = 'rechazados' if motivo else 'procesados'
            dbx.subir('%s/%s/%s.resultado.json' % (carpeta, destino, e['name'][:-5]), json.dumps(resultado, ensure_ascii=False).encode('utf-8'), 'overwrite', sobrescribir=True)
            dbx.mover(e['path_display'], '%s/%s/%s' % (carpeta, destino, e['name']))
    return n


# --- Medidas, investigación y cierre (solicitudes firmadas de la Intranet) ---------------------------------------------

def _evento(conn, evento_id):
    e = conn.execute('SELECT * FROM eventos_sso WHERE id=%s', (evento_id,)).fetchone()
    if not e:
        raise comunicaciones.LibroError('No existe el evento %s.' % evento_id)
    if conn.execute("SELECT 1 FROM sso_acciones WHERE evento_id=%s AND clase='cierre'", (evento_id,)).fetchone():
        raise comunicaciones.LibroError('El evento ya está cerrado.')
    return e


def aplicar(conn, s):
    """Una solicitud de la Intranet: sso_medida, sso_verificar, sso_investigacion o sso_cerrar."""
    por, sid, accion = s['por'].lower(), s['id'], s['accion']
    if conn.execute('SELECT 1 FROM sso_acciones WHERE solicitud_id=%s', (sid,)).fetchone():
        return {'estado': 'ya_recibido'}
    if accion == 'sso_medida':
        _evento(conn, s.get('evento'))
        try:
            plazo = datetime.date.fromisoformat(str(s.get('plazo') or ''))
        except ValueError:
            raise comunicaciones.LibroError('La medida necesita un plazo.')
        detalle = {'medida': 'M-' + sid[:8], 'descripcion': comunicaciones._texto(s.get('descripcion'), 'medida', 500),
                   'responsable': comunicaciones._texto(s.get('responsable'), 'responsable', 200), 'plazo': plazo.isoformat()}
        clase, evento_id = 'medida', s['evento']
    elif accion == 'sso_verificar':
        m = conn.execute("SELECT evento_id FROM sso_acciones WHERE clase='medida' AND detalle->>'medida'=%s", (s.get('medida'),)).fetchone()
        if not m:
            raise comunicaciones.LibroError('No existe la medida %s.' % s.get('medida'))
        _evento(conn, m['evento_id'])
        if conn.execute("SELECT 1 FROM sso_acciones WHERE clase='verificacion' AND detalle->>'medida'=%s", (s['medida'],)).fetchone():
            raise comunicaciones.LibroError('La medida ya está verificada.')
        detalle = {'medida': s['medida'], 'evidencia': comunicaciones._texto(s.get('evidencia'), 'cómo se verificó', 500)}
        clase, evento_id = 'verificacion', m['evento_id']
    elif accion == 'sso_investigacion':
        _evento(conn, s.get('evento'))
        detalle = {'hechos': comunicaciones._texto(s.get('hechos'), 'hechos', 3000), 'causas': comunicaciones._texto(s.get('causas'), 'causas', 3000),
                   'informe': comunicaciones._texto(s.get('informe'), 'informe PP09-F01', 200, obligatorio=False)}
        clase, evento_id = 'investigacion', s['evento']
    elif accion == 'sso_cerrar':
        _evento(conn, s.get('evento'))
        estado = estado_evento(conn, s['evento'])
        if not estado['investigado']:
            raise comunicaciones.LibroError('Antes de cerrar, registra la investigación.')
        if estado['medidas_pendientes']:
            raise comunicaciones.LibroError('No se cierra con medidas sin verificar: %s.' % ', '.join(estado['medidas_pendientes']))
        detalle, clase, evento_id = {'difusion': comunicaciones._texto(s.get('difusion'), 'difusión en la charla', 300, obligatorio=False)}, 'cierre', s['evento']
    else:
        raise comunicaciones.LibroError('Acción desconocida.')
    conn.execute('INSERT INTO sso_acciones (evento_id, clase, detalle, por, solicitud_id) VALUES (%s,%s,%s,%s,%s)',
                 (evento_id, clase, Jsonb(detalle), por, sid))
    return {'estado': 'aplicado', 'evento': evento_id, **({'medida': detalle['medida']} if clase == 'medida' else {})}


def estado_evento(conn, evento_id, hoy=None):
    hoy = hoy or comunicaciones.hoy_chile()
    acciones = conn.execute('SELECT clase, detalle, por, registrado_en FROM sso_acciones WHERE evento_id=%s ORDER BY id', (evento_id,)).fetchall()
    verificadas = {a['detalle']['medida'] for a in acciones if a['clase'] == 'verificacion'}
    medidas = [{**a['detalle'], 'verificada': a['detalle']['medida'] in verificadas,
                'vencida': a['detalle']['medida'] not in verificadas and datetime.date.fromisoformat(a['detalle']['plazo']) < hoy}
               for a in acciones if a['clase'] == 'medida']
    return {'medidas': medidas, 'medidas_pendientes': [m['medida'] for m in medidas if not m['verificada']],
            'investigado': any(a['clase'] == 'investigacion' for a in acciones), 'cerrado': any(a['clase'] == 'cierre' for a in acciones),
            'acciones': [{'clase': a['clase'], 'detalle': a['detalle'], 'por': a['por'], 'registrado_en': a['registrado_en'].isoformat()} for a in acciones]}


def avisos_vencidos(conn, ahora=None):
    """Informe de investigación sin registrar a las 48 horas, y medidas vencidas sin verificar. Una vez cada uno."""
    ahora = ahora or comunicaciones.ahora()
    hoy = ahora.astimezone(comunicaciones.CHILE).date()
    avisados = []
    for e in conn.execute('SELECT id, tipo, folio, informe_limite, datos FROM eventos_sso ORDER BY momento').fetchall():
        est = estado_evento(conn, e['id'], hoy)
        if est['cerrado']:
            continue
        lugar = e['datos'].get('ubicacion') or e['datos'].get('zona')
        pendientes = []
        if not est['investigado'] and ahora > e['informe_limite']:
            pendientes.append(('informe:' + e['id'], 'El informe de investigación (PP09-F01) del %s en %s venció el %s.' % (e['tipo'].lower(), lugar, _hora(e['informe_limite']))))
        for m in est['medidas']:
            if m['vencida']:
                pendientes.append(('medida:' + m['medida'], 'La medida %s (%s), responsable %s, venció el %s sin verificar.' % (
                    m['medida'], m['descripcion'], m['responsable'], datetime.date.fromisoformat(m['plazo']).strftime('%d-%m-%Y'))))
        for clave, texto in pendientes:
            if conn.execute('SELECT 1 FROM sso_avisos WHERE clave=%s', (clave,)).fetchone():
                continue
            r = _enviar(conn, 'Prevención: plazo vencido en %s' % lugar, texto + '\n\nEl evento no se cierra hasta que esté todo verificado.', 'sso-vencido:' + clave)
            conn.execute('INSERT INTO sso_avisos (clave, resultado) VALUES (%s,%s) ON CONFLICT DO NOTHING', (clave, r))
            avisados.append(clave)
    conn.commit()
    return avisados


def resumen(conn, cfg=None, hoy=None):
    """Para la Intranet («Prevención») y el panel: eventos con su estado, medidas, charlas y verificaciones del mes, y
    los días sin accidentes."""
    cfg = cfg or config()
    if not cfg['cola']:
        return None
    hoy = hoy or comunicaciones.hoy_chile()
    eventos = []
    for e in conn.execute('SELECT * FROM eventos_sso ORDER BY momento DESC').fetchall():
        est = estado_evento(conn, e['id'], hoy)
        d = e['datos']
        eventos.append({'id': e['id'], 'tipo': e['tipo'], 'momento': e['momento'].isoformat(), 'zona': d.get('zona'), 'ubicacion': d.get('ubicacion'),
                        'descripcion': d.get('descripcion'), 'testigos': d.get('testigos'), 'usuarios_via': d.get('usuarios_via'), 'empresa': d.get('empresa'),
                        'registrado_por': e['registrado_por'], 'folio': e['folio'], 'informe_limite': e['informe_limite'].isoformat(),
                        'archivos': [{'nombre': a['nombre'], 'ruta': a['ruta']} for a in d.get('archivos') or []], **est})
    ultimo = conn.execute('SELECT max(momento) AS m FROM eventos_sso WHERE tipo = ANY(%s)', (ACCIDENTES,)).fetchone()['m']
    mes = hoy.strftime('%Y-%m')
    charlas = conn.execute("SELECT count(*) AS n FROM charlas WHERE to_char(momento AT TIME ZONE 'America/Santiago', 'YYYY-MM')=%s AND NOT (datos->>'piloto')::boolean", (mes,)).fetchone()['n']
    verif = conn.execute("""SELECT count(*) AS n, count(*) FILTER (WHERE NOT cumple) AS no FROM permisos
                            WHERE to_char(momento AT TIME ZONE 'America/Santiago', 'YYYY-MM')=%s""", (mes,)).fetchone()
    return {'eventos': eventos, 'dias_sin_accidentes': (hoy - ultimo.astimezone(comunicaciones.CHILE).date()).days if ultimo else None,
            'abiertos': sum(1 for e in eventos if not e['cerrado']),
            'medidas_vencidas': sum(1 for e in eventos for m in e['medidas'] if m['vencida'] and not e['cerrado']),
            'charlas_mes': charlas, 'verificaciones_mes': verif['n'], 'no_cumple_mes': verif['no'], 'hoy': hoy.isoformat(),
            'tipos': TIPOS, 'permisos': PERMISOS}


def pasada(dbx, conn):
    if not config()['cola']:
        return
    ingestar(dbx, conn)
    avisos_vencidos(conn)
