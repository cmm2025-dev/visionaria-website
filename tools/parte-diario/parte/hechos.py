"""Hechos e instrucciones (Costa Arauco, E2.5; CAR-01-ES-001 §7 y CAR-01-ES-002 §3.4 y §3.5).

La app de terreno deja un JSON por registro en la cola de hechos (y sus fotos o documentos en la carpeta de hechos). El
servicio lo valida, lo guarda (de solo agregar), le abre su folio y su plazo en el libro de comunicaciones y avisa por
correo interno a quienes proyecto.json nombra en «hechos» (gestión; nunca un externo, regla 12).

- Hecho con efecto en plazo o costo: folio interno con el plazo del contrato que corresponde (ampliación de plazo, 30
  días corridos con aviso interno en 48 horas; cobro, 20 días corridos, cl. 35.6; caso fortuito, aviso inmediato). A
  los 20 días de su inicio, si su folio sigue abierto, el servicio avisa que la solicitud de ampliación vence el día 30.
- Instrucción de COAR o del Inspector Fiscal: folio entrante CL (con el número de la orden, si lo trae) y su plazo
  fijado por el documento; el libro avisa a 5 y 2 días hábiles. Si es verbal, el aviso recuerda pedirla por escrito.
- El correo de aviso no lleva el texto libre del registro (puede traer nombres o montos): solo el tipo, las
  ubicaciones, las fechas y el folio. El detalle se ve en «Comunicaciones» de la Intranet.
"""
import datetime
import hashlib
import json
import logging
import re

from psycopg.types.json import Jsonb

from . import comunicaciones, correo, seguro
from .dropbox import DropboxError

log = logging.getLogger('parte.hechos')
VERSION = 1
EFECTOS = ('plazo', 'costo', 'ambos')
QUIENES = ('COAR', 'Inspector Fiscal')
FORMAS = ('escrita', 'verbal')
ARCHIVO = re.compile(r'^[A-Za-z0-9._-]{1,120}\.(jpe?g|png|webp|heic|heif|pdf)$', re.I)
ID = re.compile(r'^[A-Za-z0-9-]{8,64}$')
TEMAS = {'clima': 'Clima', 'falla energética': 'Energía', 'distribuidora': 'Energía', 'incendio': 'Prevención',
         'entorpecimiento de la cenco o de una comisaría': 'Centros'}


class HechoError(ValueError):
    pass


def config():
    p = correo.proyecto() or {}
    h = p.get('hechos') or {}
    return {'cola': str(h.get('cola') or '').rstrip('/'), 'carpeta': str(h.get('carpeta') or '').rstrip('/'), 'tipos': list(h.get('tipos') or [])}


def _texto(v, campo, maximo, obligatorio=False):
    t = str(v or '').strip()
    if obligatorio and not t:
        raise HechoError('Falta «%s».' % campo)
    if len(t) > maximo:
        raise HechoError('«%s» supera los %d caracteres.' % (campo, maximo))
    return t or None


def _fecha_hora(v, campo, obligatorio=False):
    if v in (None, ''):
        if obligatorio:
            raise HechoError('Falta «%s».' % campo)
        return None
    try:
        d = datetime.datetime.fromisoformat(str(v).replace('Z', '+00:00'))
    except ValueError:
        raise HechoError('«%s» no es una fecha válida.' % campo)
    d = d if d.tzinfo else d.replace(tzinfo=comunicaciones.CHILE)
    if not 2020 <= d.year <= 2100:
        raise HechoError('«%s» no es una fecha creíble.' % campo)
    return d


def validar(r, cfg):
    """El registro normalizado, o HechoError con el motivo."""
    if not isinstance(r, dict) or r.get('version') != VERSION:
        raise HechoError('Versión de registro no reconocida.')
    if not isinstance(r.get('id'), str) or not ID.match(r['id']):
        raise HechoError('Falta el identificador del registro.')
    por = _texto(r.get('registrado_por'), 'registrado por', 200, True)
    if '@' not in por:
        raise HechoError('Falta quién lo registró.')
    ubicaciones = r.get('ubicaciones') or []
    if not isinstance(ubicaciones, list) or len(ubicaciones) > 50 or not all(isinstance(u, str) and re.match(r'^[A-Z0-9-]{2,20}$', u) for u in ubicaciones):
        raise HechoError('Las ubicaciones no son válidas.')
    archivos = []
    for a in r.get('archivos') or []:
        if not isinstance(a, dict) or not ARCHIVO.match(str(a.get('nombre') or '')):
            raise HechoError('Un archivo del registro no es válido.')
        archivos.append({'nombre': a['nombre'], 'ruta': seguro.ruta_adjunto(a.get('ruta'), a['nombre'], cfg.get('carpeta')),
                         'dropbox_id': a['dropbox_id'] if isinstance(a.get('dropbox_id'), str) else None})
    out = {'version': VERSION, 'id': r['id'], 'clase': r.get('clase'), 'registrado_por': por.lower(),
           'registrado_en': _fecha_hora(r.get('registrado_en'), 'registrado en', True), 'zona': _texto(r.get('zona'), 'zona', 20),
           'ubicaciones': ubicaciones, 'archivos': archivos, 'piloto': bool(r.get('piloto'))}
    if r.get('clase') == 'hecho':
        h = r.get('hecho') or {}
        tipo = _texto(h.get('tipo'), 'tipo', 120, True)
        if cfg['tipos'] and tipo not in cfg['tipos']:
            raise HechoError('El tipo de hecho %r no está en la lista del proyecto.' % tipo)
        if h.get('efecto') not in EFECTOS:
            raise HechoError('Indica si el efecto es en plazo, en costo o en ambos.')
        inicio = _fecha_hora(h.get('inicio'), 'inicio', True)
        termino = _fecha_hora(h.get('termino'), 'término')
        if termino and termino < inicio:
            raise HechoError('El término es anterior al inicio.')
        dias = h.get('dias_estimados')
        if dias not in (None, '') and (not isinstance(dias, int) or not 0 <= dias <= 3650):
            raise HechoError('Los días estimados deben ser un número entero.')
        out['hecho'] = {'tipo': tipo, 'efecto': h['efecto'], 'inicio': inicio, 'termino': termino,
                        'dias_estimados': dias if dias not in (None, '') else None,
                        'actividades': _texto(h.get('actividades'), 'actividades afectadas', 500),
                        'testigos': _texto(h.get('testigos'), 'testigos', 300),
                        'descripcion': _texto(h.get('descripcion'), 'descripción', 2000, True)}
    elif r.get('clase') == 'instruccion':
        i = r.get('instruccion') or {}
        if i.get('quien') not in QUIENES:
            raise HechoError('Indica si la instrucción es de COAR o del Inspector Fiscal.')
        if i.get('forma') not in FORMAS:
            raise HechoError('Indica si la instrucción es escrita o verbal.')
        plazo = _texto(i.get('plazo'), 'plazo', 10)
        if plazo:
            try:
                datetime.date.fromisoformat(plazo)
            except ValueError:
                raise HechoError('El plazo no es una fecha válida.')
        numero = _texto(i.get('numero'), 'número de la orden', 41)
        if numero and not comunicaciones.FOLIO_COAR.match(numero):
            raise HechoError('El número de la orden no es válido.')
        out['instruccion'] = {'quien': i['quien'], 'forma': i['forma'], 'numero': numero,
                              'nombre': _texto(i.get('nombre'), 'quién la dio', 200),
                              'pide': _texto(i.get('pide'), 'qué pide', 2000, True), 'plazo': plazo,
                              'recibida': _fecha_hora(i.get('recibida'), 'recibida', True)}
    else:
        raise HechoError('El registro debe ser un hecho o una instrucción.')
    return out


def _canonico(r):
    return comunicaciones.canonico(r)


# --- Libro --------------------------------------------------------------------------------------------------------------

def solicitud_libro(r):
    """(solicitud para comunicaciones.registrar, días de aviso) del folio que abre el registro."""
    lugares = ', '.join(r['ubicaciones'][:5]) + (' y otras' if len(r['ubicaciones']) > 5 else '') if r['ubicaciones'] else (r['zona'] or 'sin ubicación')
    if r['clase'] == 'hecho':
        h = r['hecho']
        if 'fortuito' in h['tipo'].lower():
            plazo = {'id': 'CASO_FORTUITO', 'gatillo': h['inicio'].isoformat()}
        elif h['efecto'] in ('costo', 'ambos'):
            plazo = {'id': 'COBRO', 'gatillo': h['inicio'].isoformat()}
        else:
            plazo = {'id': 'AMPLIACION_PLAZO', 'gatillo': h['inicio'].isoformat()}
        return {'sentido': 'interno', 'tipo': 'INT', 'tema': TEMAS.get(h['tipo'].lower(), 'Contrato'),
                'descripcion': ('Hecho: %s en %s' % (h['tipo'], lugares))[:200], 'plazo': plazo,
                'fecha_documento': h['inicio'].isoformat(), 'relaciones': {'hecho': r['id']}, 'id': 'hecho:' + r['id']}
    i = r['instruccion']
    s = {'sentido': 'entrante', 'tipo': 'CL', 'tema': 'Contrato',
         'folio_coar': i['numero'] or 'SN-%s-%s' % (i['recibida'].strftime('%Y%m%d'), r['id'][:6]),
         'descripcion': ('Instrucción %s de %s en %s' % (i['forma'], i['quien'], lugares))[:200],
         'remitente': ('%s · %s' % (i['quien'], i['nombre']) if i['nombre'] else i['quien'])[:200],
         'fecha_documento': i['recibida'].isoformat(), 'relaciones': {'instruccion': r['id']}, 'id': 'hecho:' + r['id']}
    if i['plazo']:
        s['plazo'] = {'id': 'ORDEN_ESCRITA' if i['quien'] == 'COAR' else 'REQUERIMIENTO_IF', 'fijada': i['plazo']}
    return s


def _avisar(conn, r, folio, texto, descripcion, evento):
    tema = conn.execute('SELECT tema FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()['tema']
    if correo.proyecto() is None:
        return None
    destinatarios = correo.destinatarios('hechos') or correo.destinatarios('plazos')
    try:
        if correo.codificacion():
            return correo.enviar(conn, 'INT', tema, destinatarios, texto, evento, descripcion=descripcion,
                                 folio=folio if not folio.startswith('COAR-') else None)
        return correo.enviar(conn, 'INT', '%s %s' % (descripcion, folio), destinatarios, texto, evento)
    except Exception:
        # Si la transacción quedó abortada, el registro en curso no se puede guardar: se deshace y se propaga, para que
        # no quede como «registrado» algo que se perdió. Si no, solo falló el aviso (se reintenta) y el registro sigue.
        if correo.transaccion_rota(conn):
            conn.rollback()
            raise
        log.exception('No se pudo enviar el aviso de %s.', folio)
        return 'error'


def _fecha(d):
    return d.astimezone(comunicaciones.CHILE).strftime('%d-%m-%Y %H:%M') if isinstance(d, datetime.datetime) else d.strftime('%d-%m-%Y')


def registrar(conn, dbx, r, lcfg=None):
    """Guarda el registro, abre su folio, agrega sus archivos y avisa. Devuelve el folio. No hace commit."""
    previo = conn.execute('SELECT folio FROM hechos WHERE id=%s', (r['id'],)).fetchone()
    if previo:
        return previo['folio']
    lcfg = lcfg or comunicaciones.config()
    folio = comunicaciones.registrar(conn, solicitud_libro(r), r['registrado_por'], origen='hecho', cfg=lcfg)
    for a in r['archivos']:
        try:
            datos, _ = dbx.descargar(a['ruta'])
        except DropboxError as e:
            raise HechoError('No se pudo leer el archivo %s: %s' % (a['nombre'], e))
        comunicaciones.agregar_documento(conn, folio, a['nombre'], hashlib.sha256(datos).hexdigest(), r['registrado_por'],
                                         ruta=a['ruta'], dropbox_id=a.get('dropbox_id'), bytes_=len(datos))
    conn.execute('''INSERT INTO hechos (id, clase, datos, folio, registrado_por, registrado_en, huella)
                    VALUES (%s,%s,%s,%s,%s,%s,%s)''',
                 (r['id'], r['clase'], Jsonb(json.loads(_canonico(r))), folio, r['registrado_por'], r['registrado_en'],
                  hashlib.sha256(_canonico(r).encode('utf-8')).hexdigest()))
    lugares = ', '.join(r['ubicaciones']) or (r['zona'] or 'sin ubicación')
    if r['clase'] == 'hecho':
        h = r['hecho']
        limite = conn.execute('SELECT limite FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()['limite']
        texto = ('Nuevo hecho registrado en terreno: %s (efecto en %s).\nUbicaciones: %s\nInicio: %s%s\nFolio: %s%s\n\n'
                 'Regla interna: aviso a COAR en 48 horas y antecedentes en 15 días (ES-002 §3.4). El detalle y la '
                 'evidencia están en «Comunicaciones» de la Intranet.' % (
                     h['tipo'], h['efecto'], lugares, _fecha(h['inicio']), ' · Término: %s' % _fecha(h['termino']) if h['termino'] else ' · Sigue abierto',
                     folio, ' · Fecha límite: %s' % limite.strftime('%d-%m-%Y') if limite else ''))
        envio = _avisar(conn, r, folio, texto, 'Nuevo hecho en terreno: %s' % h['tipo'], 'hecho:' + r['id'])
    else:
        i = r['instruccion']
        texto = ('Instrucción %s de %s registrada en terreno.\nUbicaciones: %s\nRecibida: %s%s\nFolio: %s\n\n%s'
                 'Nadie más acepta compromisos: el Administrador la gestiona (ES-002 §3.5). El detalle está en '
                 '«Comunicaciones» de la Intranet.' % (
                     i['forma'], i['quien'], lugares, _fecha(i['recibida']),
                     ' · Plazo: %s' % datetime.date.fromisoformat(i['plazo']).strftime('%d-%m-%Y') if i['plazo'] else '', folio,
                     'Es verbal: hay que pedirla por escrito hoy; si no, no existe.\n\n' if i['forma'] == 'verbal' else ''))
        envio = _avisar(conn, r, folio, texto, 'Instrucción %s de %s' % (i['forma'], i['quien']), 'hecho:' + r['id'])
    conn.execute('INSERT INTO hecho_envios (hecho_id, aviso, resultado) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING',
                 (r['id'], 'creado', envio))
    return folio


def avisos_20_dias(conn, hoy=None):
    """A los 20 días corridos del inicio de un hecho con efecto en plazo cuyo folio sigue abierto: aviso de que la
    solicitud de ampliación vence el día 30. Una sola vez por hecho. Devuelve los ids avisados."""
    hoy = hoy or comunicaciones.hoy_chile()
    avisados = []
    filas = conn.execute('''SELECT h.id, h.folio, h.datos FROM hechos h
                            WHERE h.clase = 'hecho' AND NOT EXISTS (SELECT 1 FROM hecho_envios e WHERE e.hecho_id = h.id AND e.aviso = '20_dias')''').fetchall()
    for f in filas:
        h = f['datos']['hecho']
        if h['efecto'] not in ('plazo', 'ambos'):
            continue
        inicio = datetime.datetime.fromisoformat(h['inicio']).astimezone(comunicaciones.CHILE).date()
        if hoy < inicio + datetime.timedelta(days=20):
            continue
        estado, _ = comunicaciones.estado_actual(conn, f['folio'])
        if estado == comunicaciones.CERRADO:
            continue
        vence = inicio + datetime.timedelta(days=30)
        texto = ('Hace 20 días se registró el hecho %s (%s), que sigue abierto.\nLa solicitud de ampliación de plazo vence '
                 'el %s (30 días corridos, DS 150 numeral 4.3.4): COAR debe presentarla mientras la fase siga en plazo.\n'
                 'Folio: %s' % (f['id'][:8], h['tipo'], vence.strftime('%d-%m-%Y'), f['folio']))
        envio = _avisar(conn, None, f['folio'], texto, 'Ampliación de plazo: vence el %s' % vence.strftime('%d-%m-%Y'), 'hecho20:' + f['id'])
        conn.execute('INSERT INTO hecho_envios (hecho_id, aviso, resultado) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING', (f['id'], '20_dias', envio))
        conn.commit()
        avisados.append(f['id'])
    return avisados


def ingestar(dbx, conn, cfg=None):
    """Procesa la cola de hechos (y su subcarpeta _PILOTO). Cada registro queda en procesados/ o rechazados/."""
    cfg = cfg or config()
    if not cfg['cola']:
        return 0
    n = 0
    for carpeta in (cfg['cola'], cfg['cola'] + '/_PILOTO'):
        try:
            archivos = [e for e in dbx.listar(carpeta) if e['.tag'] == 'file' and e['name'].lower().endswith('.json')]
        except DropboxError as e:
            if e.es('not_found'):
                continue
            raise
        for e in sorted(archivos, key=lambda x: x['name']):
            nombre, ruta = e['name'], e['path_display']
            motivo, resultado = None, {}
            try:
                datos = seguro.descargar_json(dbx, e)
                r = validar(json.loads(datos.decode('utf-8')), cfg)
                seguro.autor(dbx, datos, r['registrado_por'])
                folio = registrar(conn, dbx, r)
                conn.commit()
                resultado = {'estado': 'registrado', 'folio': folio}
                n += 1
            except (ValueError, UnicodeDecodeError, RecursionError) as err:
                conn.rollback()
                motivo = str(err) if isinstance(err, (HechoError, comunicaciones.LibroError, seguro.RegistroInseguro)) else 'El archivo no es un JSON válido.'
            except DropboxError:
                conn.rollback()
                raise                      # Dropbox no responde: se reintenta en el próximo ciclo
            except Exception as err:       # un archivo que no se puede procesar no debe detener la cola para siempre
                conn.rollback()
                log.exception('%s no se pudo procesar.', e['name'])
                motivo = 'El registro no se pudo procesar (%s).' % type(err).__name__
            if motivo:
                resultado = {'estado': 'rechazado', 'motivo': motivo}
                log.warning('Hechos: %s rechazado: %s', nombre, motivo)
                correo.avisar_falla(conn, 'HECHOS', '%s no se registró: %s' % (nombre, motivo))
            destino = 'rechazados' if motivo else 'procesados'
            resultado['procesado'] = comunicaciones.ahora().isoformat()
            dbx.subir('%s/%s/%s.resultado.json' % (carpeta, destino, nombre[:-5]),
                      json.dumps(resultado, ensure_ascii=False, indent=1).encode('utf-8'), 'overwrite', sobrescribir=True)
            dbx.mover(ruta, '%s/%s/%s' % (carpeta, destino, nombre))
    return n


def pasada(dbx, conn):
    """Una vuelta en el ciclo del servicio: la cola y el aviso de los 20 días."""
    if not config()['cola']:
        return
    n = ingestar(dbx, conn)
    if n:
        log.info('Hechos: %d registrados.', n)
    avisos_20_dias(conn)
