"""Libro de comunicaciones (Costa Arauco, CAR-01-ES-002 §3; E2.2 del traspaso CAR-01-ES-003).

Registro único, numerado y de solo agregar de toda comunicación formal, entrante o saliente, y de toda decisión o
instrucción interna. Solo el servicio escribe en él, así que los folios son correlativos y sin huecos.

- Folios: <código>-CL-0001 (salientes a COAR), <código>-INT-0001 (internas), <código>-EXT-0001 (terceros) y
  COAR-<código propio> (entrantes de COAR). El código es el del proyecto en proyecto.json («codigo»).
- Nada se modifica ni se borra (lo impide también la base). El estado de un folio es su último evento de estado; una
  corrección es un folio nuevo que cita al anterior.
- Hora del servidor y huella SHA-256 en cada folio y cada evento; la huella de un evento incluye la del anterior, y
  `verificar` recorre la cadena.
- Estados (ES-002 §3.2): salientes Borrador → Revisión técnica → Aprobación de la Dirección (si es decisión mayor) →
  Firma del Administrador → Enviada → Acuse → Respondida o cerrada; entrantes Recibida → Respondida o cerrada;
  internas Registrada → Respondida o cerrada. «Vencida» se agrega sola cuando pasa el plazo sin cierre.
- La aprobación de la Dirección y la firma del Administrador solo las registran las personas que proyecto.json nombra
  para eso («libro»: «direccion», «administrador»).
- Plazos con el motor de `plazos.py`. Alertas internas a 5 y 2 días hábiles y al vencer, por correo INT (correo.py) al
  rol «plazos» de proyecto.json. El sistema nunca envía nada a COAR ni al Inspector Fiscal.

Las solicitudes llegan por la cola <libro.cola> (un JSON por solicitud, firmado con HMAC-SHA256 con el token del panel
del proyecto, el mismo que conoce la Intranet), así que nadie puede dejar un JSON en Dropbox a nombre de otro.
"""
import datetime
import hashlib
import hmac
import json
import logging
import os
import re

from psycopg.types.json import Jsonb

from . import correo, plazos, seguro
from .dropbox import DropboxError

log = logging.getLogger('parte.libro')
VERSION = 1
SERIES = {'saliente': {'CL'}, 'interno': {'INT'}, 'externo': {'EXT'}}
SERIE_DE_TIPO = {'CL': 'CL', 'INT': 'INT', 'EXT': 'EXT'}
CERRADO = 'Respondida o cerrada'
VENCIDA = 'Vencida'
ESTADOS = {
    'saliente': ['Borrador', 'Revisión técnica', 'Aprobación de la Dirección', 'Firma del Administrador', 'Enviada', 'Acuse', CERRADO],
    'entrante': ['Recibida', CERRADO],
    'interno': ['Registrada', CERRADO],
}
FOLIO_COAR = re.compile(r'^[A-Za-z0-9][A-Za-z0-9/._-]{0,40}$')
CHILE = plazos.CHILE  # America/Santiago, con su cambio de hora


class LibroError(ValueError):
    pass


def ahora():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)


def hoy_chile():
    try:
        from zoneinfo import ZoneInfo
        return datetime.datetime.now(ZoneInfo('America/Santiago')).date()
    except Exception:
        return datetime.datetime.now(CHILE).date()


def canonico(obj):
    def conv(v):
        if isinstance(v, datetime.datetime):
            return v.astimezone(datetime.timezone.utc).isoformat()
        if isinstance(v, datetime.date):
            return v.isoformat()
        raise TypeError(type(v))
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(',', ':'), default=conv)


def huella(obj):
    return hashlib.sha256(canonico(obj).encode('utf-8')).hexdigest()


def config():
    p = correo.proyecto() or {}
    libro = p.get('libro') or {}
    return {
        'codigo': str(p.get('codigo') or '').strip(),
        'cola': str(libro.get('cola') or '').rstrip('/'),
        'direccion': [x.lower() for x in libro.get('direccion') or []],
        'administrador': [x.lower() for x in libro.get('administrador') or []],
        'feriados': feriados_vigentes(p),
    }


def feriados_vigentes(p=None):
    """Los feriados del último extracto bueno del registro maestro (Entrada) o, si todavía no hay, los de proyecto.json."""
    from . import entrada
    locales = entrada.feriados_locales(os.environ.get('PARTE_TRABAJO'))
    return plazos.Feriados(locales) if locales else plazos.Feriados.del_proyecto(p if p is not None else correo.proyecto())


# --- Folios y eventos ------------------------------------------------------------------------------------------------

CAMPOS_FOLIO = ('folio', 'serie', 'numero', 'sentido', 'tipo', 'asunto', 'tema', 'remitente', 'destinatarios', 'copias',
                'clausula', 'relaciones', 'decision_mayor', 'plazo', 'limite', 'limite_hora', 'plazo_notas', 'responsable',
                'fecha_documento', 'corrige', 'origen', 'registrado_por', 'registrado_en', 'solicitud_id')


def _texto(s, campo, maximo=300, obligatorio=True):
    v = str(s or '').strip()
    if obligatorio and not v:
        raise LibroError('Falta «%s».' % campo)
    if len(v) > maximo:
        raise LibroError('«%s» supera los %d caracteres.' % (campo, maximo))
    return v or None


def _lista(v, campo):
    if v is None:
        return []
    if not isinstance(v, list) or not all(isinstance(x, str) and x.strip() for x in v) or len(v) > 50:
        raise LibroError('«%s» debe ser una lista de textos.' % campo)
    return [x.strip() for x in v]


def _fecha_hora(v, campo):
    if v in (None, ''):
        return None
    try:
        d = datetime.datetime.fromisoformat(str(v).replace('Z', '+00:00'))
    except ValueError:
        raise LibroError('«%s» no es una fecha válida.' % campo)
    return d if d.tzinfo else d.replace(tzinfo=CHILE)


# Origen MOP (ES-002 §3.2; ES-003 §3.6): un acto del MOP o del Inspector Fiscal que nos llega por COAR.
ORIGEN_MOP = {'tipos': ['Anotación en el libro de explotación', 'Oficio', 'Resolución', 'Otro'],
              'medios': list(plazos.MEDIOS_COAR), 'copia': ['Adjunta', 'Sin copia']}
FALTA_VENCIMIENTO = 'Falta el vencimiento para COAR.'


def _fecha_simple(v, campo):
    try:
        return datetime.date.fromisoformat(str(v or '')[:10])
    except ValueError:
        raise LibroError('Falta «%s» o no es una fecha válida.' % campo)


def _origen_mop(o):
    """El bloque «Origen MOP» normalizado, con la fecha desde la que corren los plazos (cl. 36.1)."""
    if not isinstance(o, dict):
        raise LibroError('El origen MOP no es válido.')
    if o.get('tipo') not in ORIGEN_MOP['tipos']:
        raise LibroError('Origen MOP: elige el tipo de acto (%s).' % ', '.join(ORIGEN_MOP['tipos']))
    if o.get('medio') not in ORIGEN_MOP['medios']:
        raise LibroError('Origen MOP: indica cómo lo comunicó COAR (%s).' % ', '.join(ORIGEN_MOP['medios']))
    copia = o.get('copia') or 'Sin copia'
    if copia not in ORIGEN_MOP['copia']:
        raise LibroError('Origen MOP: la copia del acto es «Adjunta» o «Sin copia».')
    acto, comunicacion = _fecha_simple(o.get('fecha_acto'), 'fecha del acto'), _fecha_simple(o.get('fecha_comunicacion_coar'), 'fecha de la comunicación de COAR')
    if comunicacion < acto:
        raise LibroError('Origen MOP: la comunicación de COAR no puede ser anterior al acto.')
    return {'tipo': o['tipo'], 'numero': _texto(o.get('numero'), 'número del acto', 60), 'fecha_acto': acto.isoformat(),
            'fecha_comunicacion_coar': comunicacion.isoformat(), 'medio': o['medio'], 'copia': copia,
            'efecto': plazos.efecto_comunicacion(comunicacion, o['medio']).isoformat()}


def _plazo(p, feriados, origen=None):
    """(definición guardada, límite, límite con hora, notas) de la solicitud. Con origen MOP, el plazo corre desde la
    comunicación de COAR, salvo los que el contrato fija contra el vencimiento de COAR."""
    if not p:
        return None, None, None, []
    if not isinstance(p, dict):
        raise LibroError('El plazo no es válido.')
    if p.get('id'):
        definicion = plazos.contrato().get(p['id'])
        if not definicion:
            raise LibroError('Plazo desconocido: %s.' % p['id'])
        if definicion.get('requiere_origen_mop') and not origen:
            raise LibroError('El plazo %s es de un acto del MOP o del Inspector Fiscal: registra su origen MOP.' % p['id'])
        unidad, antes_de = definicion['plazo']['unidad'], definicion['plazo'].get('antes_de') or ''
        guardado = {k: p[k] for k in ('id', 'gatillo', 'evento', 'fijada') if p.get(k)}
        guardado['base'] = definicion.get('base')
        if 'COAR' in antes_de and not p.get('evento'):
            # Se calcula contra el vencimiento de COAR: sin él no hay fecha, y se le pide (ES-002 §3.2).
            return guardado, None, None, [FALTA_VENCIMIENTO]
        if origen and unidad not in ('antes_de', 'fijado_por_documento') and not antes_de:
            p = {**p, 'gatillo': origen['efecto']}
            guardado['gatillo'] = origen['efecto']
            guardado['desde'] = 'comunicación de COAR (cl. 36.1)'
        gatillo = _fecha_hora(p.get('gatillo'), 'gatillo del plazo')
        if not gatillo and unidad not in ('antes_de', 'fijado_por_documento') and not antes_de:
            raise LibroError('El plazo %s necesita la fecha del hecho que lo gatilla.' % p['id'])
        try:
            r = plazos.calcular(definicion, gatillo or ahora(), feriados, evento=p.get('evento'), fijada=p.get('fijada'))
        except (plazos.PlazoError, ValueError) as e:
            raise LibroError(str(e))
        return guardado, r['limite'], r['limite_hora'], r['notas']
    if p.get('limite'):
        try:
            limite = datetime.date.fromisoformat(str(p['limite']))
        except ValueError:
            raise LibroError('La fecha límite no es válida.')
        return {'limite_manual': limite.isoformat(), 'base': _texto(p.get('base'), 'base del plazo', 200)}, limite, None, []
    raise LibroError('El plazo necesita «id» (de plazos_contrato.json) o «limite» y «base».')


def _siguiente_numero(conn, serie):
    conn.execute('INSERT INTO com_series (serie) VALUES (%s) ON CONFLICT (serie) DO NOTHING', (serie,))
    return conn.execute('UPDATE com_series SET ultimo = ultimo + 1 WHERE serie=%s RETURNING ultimo', (serie,)).fetchone()['ultimo']


def registrar(conn, s, por, origen='intranet', cfg=None, estado_inicial=None, folio_fijo=None):
    """Crea un folio desde una solicitud validada. Devuelve el folio. No hace commit (lo hace quien llama).
    estado_inicial: solo para la correspondencia, que registra lo que ya ocurrió (una carta ya enviada entra «Enviada»,
    con la fecha de efecto en el detalle), y para el libro importado, que llega con su estado.
    folio_fijo: solo para el libro importado: el folio que ya tenía (la serie sigue desde el mayor)."""
    cfg = cfg or config()
    if s.get('id') and conn.execute('SELECT folio FROM comunicaciones WHERE solicitud_id=%s', (s['id'],)).fetchone():
        return conn.execute('SELECT folio FROM comunicaciones WHERE solicitud_id=%s', (s['id'],)).fetchone()['folio']
    sentido = s.get('sentido')
    if sentido not in ESTADOS:
        raise LibroError('«sentido» debe ser entrante, saliente o interno.')
    tipo = s.get('tipo')
    if tipo not in ('INT', 'CL', 'EXT'):
        raise LibroError('«tipo» debe ser INT, CL o EXT.')
    if sentido == 'interno' and tipo != 'INT':
        raise LibroError('Una comunicación interna es de tipo INT.')
    if sentido != 'interno' and tipo == 'INT':
        raise LibroError('Una comunicación INT es interna.')
    if not cfg['codigo']:
        raise LibroError('Falta «codigo» del proyecto en proyecto.json.')
    corrige = s.get('corrige')
    if corrige and not conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (corrige,)).fetchone():
        raise LibroError('El folio que se corrige no existe: %s.' % corrige)
    if sentido == 'entrante' and tipo == 'CL':
        codigo = _texto(s.get('folio_coar'), 'número de COAR', 41)
        if not FOLIO_COAR.match(codigo):
            raise LibroError('El número de COAR no es válido.')
        folio, serie, numero = 'COAR-' + codigo, 'COAR', None
        if conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (folio,)).fetchone():
            raise LibroError('Ya existe %s.' % folio)
    elif folio_fijo:
        if origen != 'importado':
            raise LibroError('Solo el libro importado trae su folio.')
        serie = SERIE_DE_TIPO[tipo]
        numero = int(folio_fijo.rsplit('-', 1)[1])
        folio = folio_fijo
        if conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (folio,)).fetchone():
            raise LibroError('Ya existe %s.' % folio)
        conn.execute('INSERT INTO com_series (serie) VALUES (%s) ON CONFLICT (serie) DO NOTHING', (serie,))
        conn.execute('UPDATE com_series SET ultimo = GREATEST(ultimo, %s) WHERE serie=%s', (numero, serie))
    else:
        serie = SERIE_DE_TIPO[tipo]
        numero = _siguiente_numero(conn, serie)
        folio = '%s-%s-%04d' % (cfg['codigo'], serie, numero)
    tema = _texto(s.get('tema'), 'tema', 120)
    relaciones = dict(s.get('relaciones')) if isinstance(s.get('relaciones'), dict) else {}
    mop = None
    if s.get('origen_mop'):
        if not (sentido == 'entrante' and tipo == 'CL'):
            raise LibroError('El origen MOP va solo en entrantes de COAR.')
        mop = relaciones['origen_mop'] = _origen_mop(s['origen_mop'])
    if correo.codificacion():
        # Asunto de Costa Arauco (ES-003 §3.5): tema del catálogo, descripción y, en lo propio, el folio al final.
        canon = correo.tema_del_catalogo(tema)
        if canon is None:
            relaciones['revisar_tema'] = tema
            canon = 'Otro'
        descripcion = _texto(s.get('descripcion'), 'descripción', 200, obligatorio=False)
        asunto = correo.asunto(tipo, canon, descripcion, folio if serie in SERIE_DE_TIPO.values() else None,
                               fecha=hoy_chile())
        tema = canon
    else:
        asunto, tema = correo.asunto(tipo, tema), correo.tema_normalizado(tema)
    plazo_guardado, limite, limite_hora, notas = _plazo(s.get('plazo'), cfg['feriados'], mop)
    fila = {
        'folio': folio, 'serie': serie, 'numero': numero, 'sentido': sentido, 'tipo': tipo,
        # El asunto sigue la regla 15 de la Sala, armado por correo.py con el prefijo del proyecto.
        'asunto': asunto, 'tema': tema,
        'remitente': _texto(s.get('remitente'), 'remitente', 200, obligatorio=False),
        'destinatarios': _lista(s.get('destinatarios'), 'destinatarios'), 'copias': _lista(s.get('copias'), 'copias'),
        'clausula': _texto(s.get('clausula'), 'cláusula', 200, obligatorio=False),
        'relaciones': relaciones,
        'decision_mayor': bool(s.get('decision_mayor')),
        'plazo': plazo_guardado, 'limite': limite, 'limite_hora': limite_hora, 'plazo_notas': notas,
        'responsable': _texto(s.get('responsable'), 'responsable', 200, obligatorio=False),
        'fecha_documento': _fecha_hora(s.get('fecha_documento'), 'fecha del documento'),
        'corrige': corrige, 'origen': origen, 'registrado_por': por.lower(), 'registrado_en': ahora(),
        'solicitud_id': s.get('id'),
    }
    fila['huella'] = huella({k: fila[k] for k in CAMPOS_FOLIO})
    conn.execute('INSERT INTO comunicaciones (%s, huella) VALUES (%s)' % (', '.join(CAMPOS_FOLIO), ', '.join(['%s'] * (len(CAMPOS_FOLIO) + 1))),
                 [Jsonb(fila[k]) if k in ('destinatarios', 'copias', 'relaciones', 'plazo_notas') or (k == 'plazo' and fila[k]) else fila[k]
                  for k in CAMPOS_FOLIO] + [fila['huella']])
    if estado_inicial:
        estado, detalle = estado_inicial
        if origen not in ('correspondencia', 'importado') or estado not in ESTADOS[sentido]:
            raise LibroError('Estado inicial no permitido: %s.' % estado)
        _evento(conn, folio, 'estado', estado, detalle, por, None)
    else:
        _evento(conn, folio, 'estado', ESTADOS[sentido][0], {}, por, None)
    if corrige:
        _evento(conn, corrige, 'correccion', None, {'folio': folio}, por, None)
    return folio


def _ultima_huella(conn, folio):
    r = conn.execute('SELECT huella FROM com_eventos WHERE folio=%s ORDER BY id DESC LIMIT 1', (folio,)).fetchone()
    return r['huella'] if r else conn.execute('SELECT huella FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()['huella']


def _evento(conn, folio, clase, estado, detalle, por, solicitud_id):
    # Un evento por folio a la vez: así la cadena de huellas no se bifurca.
    conn.execute('SELECT pg_advisory_xact_lock(hashtext(%s))', (folio,))
    anterior = _ultima_huella(conn, folio)
    e = {'folio': folio, 'clase': clase, 'estado': estado, 'detalle': detalle, 'por': por.lower(), 'registrado_en': ahora(),
         'solicitud_id': solicitud_id, 'huella_anterior': anterior}
    e['huella'] = huella(e)
    conn.execute('''INSERT INTO com_eventos (folio, clase, estado, detalle, por, registrado_en, solicitud_id, huella_anterior, huella)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)''',
                 (folio, clase, estado, Jsonb(detalle), e['por'], e['registrado_en'], solicitud_id, anterior, e['huella']))
    return e


def estado_actual(conn, folio):
    """El último estado del folio, sin contar «Vencida» (que se agrega aparte), y si está vencido."""
    filas = conn.execute("SELECT estado FROM com_eventos WHERE folio=%s AND clase='estado' ORDER BY id", (folio,)).fetchall()
    estados = [f['estado'] for f in filas]
    sin_vencida = [e for e in estados if e != VENCIDA]
    return (sin_vencida[-1] if sin_vencida else None), VENCIDA in estados


def cambiar_estado(conn, folio, nuevo, por, detalle=None, solicitud_id=None, cfg=None):
    """Agrega el evento de estado si la transición vale. Devuelve el evento. No hace commit."""
    cfg = cfg or config()
    if solicitud_id and conn.execute('SELECT 1 FROM com_eventos WHERE solicitud_id=%s', (solicitud_id,)).fetchone():
        return None
    c = conn.execute('SELECT sentido, decision_mayor FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()
    if not c:
        raise LibroError('No existe el folio %s.' % folio)
    orden = ESTADOS[c['sentido']]
    if nuevo not in orden:
        raise LibroError('«%s» no es un estado de una comunicación %s.' % (nuevo, c['sentido']))
    actual, _ = estado_actual(conn, folio)
    if actual == CERRADO:
        raise LibroError('%s está cerrada: una corrección es un folio nuevo que la cita.' % folio)
    if orden.index(nuevo) <= orden.index(actual):
        raise LibroError('%s ya está en «%s»: los estados solo avanzan.' % (folio, actual))
    pasados = {e['estado'] for e in conn.execute("SELECT estado FROM com_eventos WHERE folio=%s AND clase='estado'", (folio,)).fetchall()}
    detalle = detalle if isinstance(detalle, dict) else {}
    quien = por.lower()
    if nuevo == 'Aprobación de la Dirección' and quien not in cfg['direccion']:
        raise LibroError('La aprobación la registra la Dirección.')
    if nuevo == 'Firma del Administrador' and quien not in cfg['administrador']:
        raise LibroError('La firma la registra el Administrador de Contrato.')
    if c['sentido'] == 'saliente':
        idx = orden.index(nuevo)
        if c['decision_mayor'] and idx >= orden.index('Firma del Administrador') and 'Aprobación de la Dirección' not in pasados and nuevo != 'Aprobación de la Dirección':
            raise LibroError('Es una decisión mayor: primero la aprobación de la Dirección.')
        if idx >= orden.index('Enviada') and 'Firma del Administrador' not in pasados and nuevo != 'Firma del Administrador':
            raise LibroError('Primero la firma del Administrador de Contrato.')
        if nuevo == 'Acuse' and not (detalle.get('fecha') and detalle.get('medio')):
            raise LibroError('El acuse necesita fecha y medio (y su evidencia).')
    return _evento(conn, folio, 'estado', nuevo, detalle, por, solicitud_id)


def agregar_nota(conn, folio, texto, por, solicitud_id=None):
    if not conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (folio,)).fetchone():
        raise LibroError('No existe el folio %s.' % folio)
    return _evento(conn, folio, 'nota', None, {'texto': _texto(texto, 'nota', 2000)}, por, solicitud_id)


def agregar_documento(conn, folio, nombre, sha256, por, ruta=None, dropbox_id=None, bytes_=None):
    if not re.fullmatch(r'[0-9a-f]{64}', sha256 or ''):
        raise LibroError('La huella del documento no es válida.')
    conn.execute('''INSERT INTO com_documentos (folio, nombre, ruta, dropbox_id, sha256, bytes, por, registrado_en)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (folio, sha256) DO NOTHING''',
                 (folio, _texto(nombre, 'nombre del documento', 200), ruta, dropbox_id, sha256, bytes_, por.lower(), ahora()))


# --- Plazos: «Vencida» y alertas -------------------------------------------------------------------------------------

def limite_vigente(conn, folio, limite, limite_hora=None):
    """(límite, límite con hora) que vale hoy: el del último evento «plazo» del folio, o el que se registró con él."""
    r = conn.execute("SELECT detalle FROM com_eventos WHERE folio=%s AND clase='plazo' ORDER BY id DESC LIMIT 1", (folio,)).fetchone()
    if not r:
        return limite, limite_hora
    d = r['detalle']
    return (datetime.date.fromisoformat(d['limite']) if d.get('limite') else None,
            datetime.datetime.fromisoformat(d['limite_hora']) if d.get('limite_hora') else None)


def abiertos_con_plazo(conn):
    filas = conn.execute('SELECT folio, asunto, tema, limite, limite_hora, plazo, responsable FROM comunicaciones '
                         'WHERE limite IS NOT NULL ORDER BY folio').fetchall()
    corregidos = {r['folio'] for r in conn.execute("SELECT folio FROM com_eventos WHERE clase='correccion'").fetchall()}
    out = []
    for f in filas:
        actual, vencida = estado_actual(conn, f['folio'])
        if actual != CERRADO and f['folio'] not in corregidos:
            limite, limite_hora = limite_vigente(conn, f['folio'], f['limite'], f['limite_hora'])
            out.append({**f, 'limite': limite, 'limite_hora': limite_hora, 'estado': actual, 'vencida': vencida})
    return sorted(out, key=lambda x: (x['limite'], x['folio']))


def recalcular_plazos(conn, cfg=None):
    """Vuelve a calcular con la tabla de feriados vigente los plazos del contrato de los folios abiertos y no vencidos.
    Si la fecha cambia (llegó un extracto nuevo del registro maestro, se agregó un feriado), agrega un evento «plazo»
    con la fecha anterior y la nueva: el folio no se modifica. Devuelve [(folio, anterior, nuevo)]. No hace commit."""
    cfg = cfg or config()
    feriados = cfg['feriados']
    definiciones = plazos.contrato()
    cambios = []
    for f in abiertos_con_plazo(conn):
        p = f['plazo'] or {}
        if f['vencida'] or not p.get('id') or p['id'] not in definiciones:
            continue
        if 'COAR' in (definiciones[p['id']]['plazo'].get('antes_de') or '') and not p.get('evento'):
            continue
        try:
            r = plazos.calcular(definiciones[p['id']], _fecha_hora(p.get('gatillo'), 'gatillo') or f['limite'],
                                feriados, evento=p.get('evento'), fijada=p.get('fijada'))
        except (plazos.PlazoError, LibroError, ValueError):
            log.exception('No se pudo recalcular el plazo de %s.', f['folio'])
            continue
        if r['limite'] == f['limite'] and r['limite_hora'] == f['limite_hora']:
            continue
        _evento(conn, f['folio'], 'plazo', None, {
            'limite_anterior': f['limite'].isoformat(), 'limite': r['limite'].isoformat() if r['limite'] else None,
            'limite_hora': r['limite_hora'].isoformat() if r['limite_hora'] else None, 'notas': r['notas'],
            'motivo': 'Recalculado con la tabla de feriados vigente.', 'feriados': feriados.huella()}, 'servicio', None)
        cambios.append((f['folio'], f['limite'], r['limite']))
    return cambios


def marcar_vencidas(conn, hoy=None):
    """Agrega «Vencida» a los folios abiertos cuyo plazo pasó. Devuelve los folios marcados."""
    hoy = hoy or hoy_chile()
    marcados = []
    for f in abiertos_con_plazo(conn):
        if f['limite'] < hoy and not f['vencida']:
            _evento(conn, f['folio'], 'estado', VENCIDA, {'limite': f['limite'].isoformat()}, 'servicio', None)
            marcados.append(f['folio'])
    return marcados


def alertas(conn, hoy=None, cfg=None):
    """Envía las alertas internas que corresponden hoy (5 y 2 días hábiles, y al vencer), una vez por folio y límite."""
    cfg = cfg or config()
    hoy = hoy or hoy_chile()
    enviadas = []
    for f in abiertos_con_plazo(conn):
        previas = [r['alerta'] for r in conn.execute('SELECT alerta FROM com_alertas WHERE folio=%s AND limite=%s', (f['folio'], f['limite'])).fetchall()]
        for alerta in plazos.alertas_debidas(f['limite'], hoy, cfg['feriados'], previas):
            texto = ('%s · %s\nFecha límite: %s · Estado: %s%s\n\nAviso interno del libro de comunicaciones. Lo formal lo envía el '
                     'Administrador de Contrato desde su correo.' % (
                         f['folio'], f['asunto'], f['limite'].strftime('%d-%m-%Y'), f['estado'],
                         ' · Responsable: %s' % f['responsable'] if f['responsable'] else ''))
            que = {'5_dias': 'VENCE EN 5 DIAS HABILES', '2_dias': 'VENCE EN 2 DIAS HABILES', 'vencida': 'VENCIDA'}[alerta]
            resultado = None
            if correo.proyecto() is not None:
                try:
                    if correo.codificacion():
                        # §3.5: el aviso es INT, con el tema del folio que avisa y su folio al final.
                        desc = {'5_dias': 'Aviso de plazo: vence en 5 días hábiles', '2_dias': 'Aviso de plazo: vence en 2 días hábiles',
                                'vencida': 'Aviso de plazo: vencido'}[alerta]
                        resultado = correo.enviar(conn, 'INT', f['tema'], correo.destinatarios('plazos'), texto, 'plazo:' + f['folio'],
                                                  descripcion=desc, folio=f['folio'] if not f['folio'].startswith('COAR-') else None)
                    else:
                        resultado = correo.enviar(conn, 'INT', 'PLAZO %s %s' % (f['folio'], que), correo.destinatarios('plazos'), texto, 'plazo:' + f['folio'])
                except Exception:
                    conn.rollback()
                    log.exception('No se pudo enviar la alerta de %s.', f['folio'])
                    resultado = 'error'
            conn.execute('INSERT INTO com_alertas (folio, alerta, limite, resultado) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING',
                         (f['folio'], alerta, f['limite'], resultado))
            conn.commit()
            enviadas.append((f['folio'], alerta, resultado))
    return enviadas


def avisos_origen_mop(conn, cfg=None):
    """Todo folio con origen MOP avisa a la Dirección el mismo día (ES-002 §3.2, regla 22 de la Sala; plazo
    ORIGEN_MOP). Una vez por folio. Devuelve los folios avisados."""
    cfg = cfg or config()
    avisados = []
    filas = conn.execute("""SELECT folio, asunto, tema, relaciones, limite, plazo_notas FROM comunicaciones c
                            WHERE relaciones ? 'origen_mop'
                              AND NOT EXISTS (SELECT 1 FROM correos k WHERE k.evento = 'origen_mop:' || c.folio)""").fetchall()
    for f in filas:
        o = f['relaciones']['origen_mop']
        if not isinstance(o, dict) or not all(isinstance(o.get(k), str) for k in ('tipo', 'fecha_acto', 'fecha_comunicacion_coar', 'medio', 'efecto')):
            continue  # un origen MOP incompleto no se avisa (y no detiene a los demás); el folio lo muestra la Intranet
        texto = ('Llegó por COAR un acto del MOP o del Inspector Fiscal.\nFolio: %s\nActo: %s%s, del %s\nComunicación de COAR: %s, %s'
                 '\nEl plazo corre desde el %s (cl. 36.1)%s%s%s\n\nRelaciónalo con el hecho, la orden, la multa o la variación que '
                 'corresponda, en «Comunicaciones» de la Intranet.' % (
                     f['folio'], o['tipo'], ' N° %s' % o['numero'] if o.get('numero') else '',
                     datetime.date.fromisoformat(o['fecha_acto']).strftime('%d-%m-%Y'),
                     datetime.date.fromisoformat(o['fecha_comunicacion_coar']).strftime('%d-%m-%Y'), o['medio'].lower(),
                     datetime.date.fromisoformat(o['efecto']).strftime('%d-%m-%Y'),
                     ' · Fecha límite: %s' % f['limite'].strftime('%d-%m-%Y') if f['limite'] else '',
                     '\n%s Pídelo a COAR.' % FALTA_VENCIMIENTO if FALTA_VENCIMIENTO in (f['plazo_notas'] or []) else '',
                     '\nSin copia del acto: el Administrador la pide a COAR.' if o.get('copia') == 'Sin copia' else ''))
        resultado = None
        if correo.proyecto() is not None:
            try:
                if correo.codificacion():
                    resultado = correo.enviar(conn, 'INT', f['tema'], cfg['direccion'] or correo.destinatarios('plazos'), texto,
                                              'origen_mop:' + f['folio'], descripcion='Acto del MOP: %s' % o['tipo'],
                                              folio=f['folio'] if not f['folio'].startswith('COAR-') else None)
                else:
                    resultado = correo.enviar(conn, 'INT', 'ORIGEN MOP %s' % f['folio'], cfg['direccion'] or correo.destinatarios('plazos'), texto, 'origen_mop:' + f['folio'])
            except Exception:
                conn.rollback()
                log.exception('No se pudo avisar el origen MOP de %s.', f['folio'])
                resultado = 'error'
        conn.commit()
        avisados.append((f['folio'], resultado))
    return avisados


# --- Resumen para la Intranet («Comunicaciones», E2.4) -------------------------------------------------------------

DETALLE_VISIBLE = ('fecha', 'medio', 'evidencia', 'fecha_efecto', 'constancia', 'texto', 'folio', 'limite', 'limite_anterior', 'motivo')


def _iso(v):
    return v.isoformat() if isinstance(v, (datetime.date, datetime.datetime)) else v


def resumen_libro(conn, cfg=None, hoy=None):
    """El libro como lo ve la Intranet (solo gestión): folios con su estado, plazo vigente y semáforo en días hábiles,
    eventos y documentos; los resultados de las solicitudes; y lo que el formulario necesita (temas, plazos, estados y
    quién aprueba y firma). None si el proyecto no lleva libro."""
    cfg = cfg or config()
    if not cfg['cola']:
        return None
    hoy = hoy or hoy_chile()
    feriados = cfg['feriados']
    corregidos = {r['folio']: r['detalle'].get('folio') for r in conn.execute("SELECT folio, detalle FROM com_eventos WHERE clase='correccion'").fetchall()}
    # El registro de terreno (hecho o instrucción, E2.5) que abrió el folio, para verlo en su ficha.
    registros = {r['folio']: r['datos'] for r in conn.execute('SELECT folio, datos FROM hechos').fetchall()}
    folios = []
    for f in conn.execute('SELECT * FROM comunicaciones ORDER BY registrado_en DESC, folio DESC').fetchall():
        estado, vencida = estado_actual(conn, f['folio'])
        limite, limite_hora = limite_vigente(conn, f['folio'], f['limite'], f['limite_hora'])
        cerrado = estado == CERRADO or f['folio'] in corregidos
        rel = f['relaciones'] or {}
        eventos = [{'clase': e['clase'], 'estado': e['estado'], 'por': e['por'], 'registrado_en': _iso(e['registrado_en']),
                    'detalle': {k: e['detalle'][k] for k in DETALLE_VISIBLE if k in (e['detalle'] or {})}}
                   for e in conn.execute('SELECT clase, estado, detalle, por, registrado_en FROM com_eventos WHERE folio=%s ORDER BY id', (f['folio'],)).fetchall()]
        documentos = [{'nombre': d['nombre'], 'sha256': d['sha256'], 'ruta': d['ruta'], 'bytes': d['bytes'], 'registrado_en': _iso(d['registrado_en'])}
                      for d in conn.execute('SELECT nombre, sha256, ruta, bytes, registrado_en FROM com_documentos WHERE folio=%s ORDER BY id', (f['folio'],)).fetchall()]
        folios.append({
            'folio': f['folio'], 'sentido': f['sentido'], 'tipo': f['tipo'], 'tema': f['tema'], 'asunto': f['asunto'],
            'remitente': f['remitente'], 'destinatarios': f['destinatarios'], 'clausula': f['clausula'],
            'decision_mayor': f['decision_mayor'], 'responsable': f['responsable'], 'origen': f['origen'],
            'estado': estado, 'vencida': vencida, 'limite': _iso(limite), 'limite_hora': _iso(limite_hora),
            'plazo': f['plazo'], 'plazo_notas': f['plazo_notas'],
            'semaforo': plazos.semaforo(limite, hoy, feriados, cerrado=cerrado),
            'habiles_restantes': plazos.habiles_restantes(hoy, limite, feriados) if limite and not cerrado else None,
            'fecha_documento': _iso(f['fecha_documento']), 'registrado_por': f['registrado_por'], 'registrado_en': _iso(f['registrado_en']),
            'corrige': f['corrige'], 'corregido_por': corregidos.get(f['folio']),
            'revisar': bool(rel.get('revisar_tema') or (rel.get('correspondencia') or {}).get('revisar')),
            'fecha_efecto': (rel.get('correspondencia') or {}).get('fecha_efecto'),
            'origen_mop': rel.get('origen_mop'),
            'eventos': eventos, 'documentos': documentos, 'registro': registros.get(f['folio']),
        })
    solicitudes = [{**r, 'procesado_en': _iso(r['procesado_en'])} for r in conn.execute(
        'SELECT id, accion, por, folio, estado, motivo, detalle, procesado_en FROM com_solicitudes ORDER BY procesado_en DESC LIMIT 200').fetchall()]
    meta = {
        'temas': list((correo.codificacion() or {}).get('temas') or []),
        'plazos': [{'id': p['id'], 'comunica': p.get('comunica'), 'gatillo': p.get('gatillo'), 'base': p.get('base'),
                    'unidad': p['plazo']['unidad'], 'antes_de': p['plazo'].get('antes_de'),
                    'requiere_origen_mop': bool(p.get('requiere_origen_mop')), 'interno': bool(p.get('interno'))}
                   for p in plazos.contrato().values()],
        'origen_mop': ORIGEN_MOP,
        'estados': ESTADOS, 'direccion': cfg['direccion'], 'administrador': cfg['administrador'], 'hoy': hoy.isoformat(),
    }
    return {'folios': folios, 'solicitudes': solicitudes, 'meta': meta}


# --- Auditoría -------------------------------------------------------------------------------------------------------

def verificar(conn):
    """Recalcula la huella de cada folio y la cadena de sus eventos. Devuelve la lista de problemas (vacía si todo cuadra)."""
    problemas = []
    for f in conn.execute('SELECT * FROM comunicaciones ORDER BY folio').fetchall():
        datos = {k: f[k] for k in CAMPOS_FOLIO}
        if huella(datos) != f['huella']:
            problemas.append('%s: la huella del folio no coincide.' % f['folio'])
        anterior = f['huella']
        for e in conn.execute('SELECT * FROM com_eventos WHERE folio=%s ORDER BY id', (f['folio'],)).fetchall():
            calc = huella({k: e[k] for k in ('folio', 'clase', 'estado', 'detalle', 'por', 'registrado_en', 'solicitud_id', 'huella_anterior')})
            if e['huella_anterior'] != anterior:
                problemas.append('%s: el evento %s no sigue al anterior.' % (f['folio'], e['id']))
            if calc != e['huella']:
                problemas.append('%s: la huella del evento %s no coincide.' % (f['folio'], e['id']))
            anterior = e['huella']
    numeros = {}
    # El libro importado trae sus números (puede tener huecos de antes del sistema); la serie sigue desde el mayor.
    for r in conn.execute("SELECT serie, numero FROM comunicaciones WHERE numero IS NOT NULL AND origen <> 'importado'").fetchall():
        numeros.setdefault(r['serie'], []).append(r['numero'])
    importados = {}
    for r in conn.execute("SELECT serie, max(numero) AS n FROM comunicaciones WHERE origen = 'importado' AND numero IS NOT NULL GROUP BY serie").fetchall():
        importados[r['serie']] = r['n']
    for serie, ns in numeros.items():
        faltan = sorted(set(range(importados.get(serie, 0) + 1, max(ns) + 1)) - set(ns))
        if faltan:
            problemas.append('Serie %s: faltan los números %s.' % (serie, ', '.join(map(str, faltan))))
    return problemas


# --- Cola de solicitudes ---------------------------------------------------------------------------------------------

def clave_firma():
    return (os.environ.get('PARTE_PANEL_TOKEN') or '').encode('utf-8')


def firma(solicitud, clave=None):
    cuerpo = {k: v for k, v in solicitud.items() if k != 'firma'}
    return hmac.new(clave if clave is not None else clave_firma(), ('libro:' + canonico(cuerpo)).encode('utf-8'), hashlib.sha256).hexdigest()


def validar_solicitud(s, clave=None):
    """Motivo de rechazo, o None. La firma prueba que la escribió la Intranet en nombre de quien dice «por»."""
    if not isinstance(s, dict) or s.get('version') != VERSION:
        return 'Versión de solicitud no reconocida.'
    k = clave if clave is not None else clave_firma()
    if len(k) < 32:
        return 'El servicio no tiene la clave para verificar solicitudes (PARTE_PANEL_TOKEN).'
    if not isinstance(s.get('firma'), str) or not hmac.compare_digest(s['firma'].encode('utf-8', 'replace'), firma(s, k).encode()):
        return 'La firma de la solicitud no es válida.'
    if s.get('accion') not in ('registrar', 'estado', 'nota', 'expediente', 'sso_medida', 'sso_verificar', 'sso_investigacion', 'sso_cerrar',
                               'pss_plan', 'pss_atr', 'pss_anular_atr', 'pss_cerrar'):
        return 'Acción desconocida.'
    if not isinstance(s.get('id'), str) or not re.fullmatch(r'[A-Za-z0-9-]{8,64}', s['id']):
        return 'Falta el identificador de la solicitud.'
    if not isinstance(s.get('por'), str) or '@' not in s['por']:
        return 'Falta quién la hace.'
    return None


def aplicar(conn, s, cfg=None, dbx=None):
    """Aplica una solicitud ya validada. Devuelve el resultado para la Intranet."""
    if s['accion'].startswith('sso_'):
        from . import sso
        return sso.aplicar(conn, s)
    if s['accion'].startswith('pss_'):
        from . import senalizacion
        return senalizacion.aplicar(conn, s)
    if s['accion'] == 'expediente':
        from . import expediente
        criterio = s.get('criterio') if isinstance(s.get('criterio'), dict) else {}
        criterio = {k: str(criterio[k])[:120] for k in ('folio', 'tema', 'desde', 'hasta') if criterio.get(k)}
        for k in ('desde', 'hasta'):
            if criterio.get(k):
                try:
                    datetime.date.fromisoformat(criterio[k])
                except ValueError:
                    raise LibroError('La fecha «%s» del expediente no es válida.' % k)
        if dbx is None:
            raise LibroError('El expediente necesita Dropbox.')
        try:
            r = expediente.generar(conn, dbx, criterio, s['id'])
        except expediente.ExpedienteError as e:
            raise LibroError(str(e))
        return {'estado': 'expediente', **r}
    if s['accion'] == 'registrar':
        folio = registrar(conn, {**(s.get('datos') or {}), 'id': s['id']}, s['por'], 'intranet', cfg)
        return {'estado': 'registrado', 'folio': folio}
    if s['accion'] == 'estado':
        e = cambiar_estado(conn, s.get('folio'), s.get('nuevo'), s['por'], s.get('detalle'), s['id'], cfg)
        return {'estado': 'ya_recibido' if e is None else 'aplicado', 'folio': s.get('folio')}
    agregar_nota(conn, s.get('folio'), s.get('texto'), s['por'], s['id'])
    return {'estado': 'aplicado', 'folio': s.get('folio')}


def ingestar(dbx, conn, cfg=None):
    """Procesa la cola del libro. Cada solicitud queda en procesados/ o rechazados/ con su resultado al lado."""
    cfg = cfg or config()
    if not cfg['cola']:
        return 0
    try:
        archivos = [e for e in dbx.listar(cfg['cola']) if e['.tag'] == 'file' and e['name'].lower().endswith('.json')]
    except DropboxError as e:
        if e.es('not_found'):
            return 0
        raise
    n = 0
    for e in sorted(archivos, key=lambda x: x['name']):
        nombre, ruta = e['name'], e['path_display']
        try:
            s = json.loads(seguro.descargar_json(dbx, e).decode('utf-8'))
            motivo = validar_solicitud(s)
        except seguro.RegistroInseguro as err:
            s, motivo = None, str(err)
        except (ValueError, UnicodeDecodeError, RecursionError):
            s, motivo = None, 'El archivo no es un JSON válido.'
        if not motivo:
            try:
                resultado = aplicar(conn, s, cfg, dbx)
                conn.commit()
                n += 1
            except LibroError as err:
                conn.rollback()
                motivo = str(err)
            except DropboxError:
                conn.rollback()
                raise                      # Dropbox no responde: se reintenta en el próximo ciclo
            except Exception as err:       # un archivo que no se puede procesar no debe detener la cola para siempre
                conn.rollback()
                log.exception('Libro: %s no se pudo procesar.', nombre)
                motivo = 'La solicitud no se pudo procesar (%s).' % type(err).__name__
        if motivo:
            resultado = {'estado': 'rechazado', 'motivo': motivo}
            log.warning('Libro: %s rechazada: %s', nombre, motivo)
        destino = 'rechazados' if motivo else 'procesados'
        resultado['procesado'] = ahora().isoformat()
        # El resultado también queda en la base, para que la Intranet lo muestre (va en el resumen del panel).
        sid = s.get('id') if isinstance(s, dict) and isinstance(s.get('id'), str) and re.fullmatch(r'[A-Za-z0-9-]{8,64}', s['id']) else 'archivo:' + nombre[:80]
        conn.execute('''INSERT INTO com_solicitudes (id, accion, por, folio, estado, motivo, detalle) VALUES (%s,%s,%s,%s,%s,%s,%s)
                        ON CONFLICT (id) DO NOTHING''',
                     (sid, (s or {}).get('accion') if isinstance(s, dict) else None, str((s or {}).get('por') or '')[:200] if isinstance(s, dict) else None,
                      resultado.get('folio'), resultado['estado'], resultado.get('motivo'),
                      Jsonb({k: resultado[k] for k in ('carpeta', 'folios', 'documentos', 'evento', 'medida') if k in resultado})))
        conn.commit()
        dbx.subir('%s/%s/%s.resultado.json' % (cfg['cola'], destino, nombre[:-5]),
                  json.dumps(resultado, ensure_ascii=False, indent=1).encode('utf-8'), 'overwrite', sobrescribir=True)
        dbx.mover(ruta, '%s/%s/%s' % (cfg['cola'], destino, nombre))
    return n


def pasada(dbx, conn):
    """Una vuelta del libro en el ciclo del servicio: cola, «Vencida» y alertas."""
    cfg = config()
    if not cfg['cola']:
        return
    from . import correspondencia, hechos, expediente

    def plazos_al_dia():
        for folio, antes, ahora_ in recalcular_plazos(conn, cfg):
            log.info('Libro: el plazo de %s pasa del %s al %s (tabla de feriados vigente).', folio, antes, ahora_)
        marcadas = marcar_vencidas(conn)
        conn.commit()
        if marcadas:
            log.info('Libro: vencidas %s', ', '.join(marcadas))

    # Cada etapa por separado: una que falle (un archivo malo, Dropbox caído) no deja sin correr «Vencida» ni las alertas.
    for nombre, etapa in (('cola', lambda: ingestar(dbx, conn, cfg)), ('correspondencia', lambda: correspondencia.pasada(dbx, conn)),
                          ('origen MOP', lambda: avisos_origen_mop(conn, cfg)), ('plazos', plazos_al_dia), ('alertas', lambda: alertas(conn, cfg=cfg)),
                          ('hechos', lambda: hechos.pasada(dbx, conn)), ('importación', lambda: expediente.importar(dbx, conn)),
                          ('estado de pago', lambda: expediente.aviso_estado_de_pago(conn))):
        try:
            etapa()
        except Exception:
            conn.rollback()
            log.exception('Libro: la etapa «%s» falló; las demás siguen y esta se reintenta en el próximo ciclo.', nombre)
