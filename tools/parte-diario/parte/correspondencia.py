"""Correspondencia (Costa Arauco, E2.3; CAR-01-ES-002 §3 y CAR-01-ES-003 §3.4 y §3.5).

El Administrador de Contrato deja en `Entrada/Correspondencia/` una copia de cada correo formal enviado o recibido
(`.eml`, o `.msg` de Outlook, completos y con sus adjuntos). El servicio los lee sin moverlos ni modificarlos, los
reconoce por su huella (un archivo ya visto no se vuelve a registrar, aunque cambie de nombre o de carpeta) y los
registra en el libro de comunicaciones:

- Sentido y tipo por las direcciones: del dominio propio a COAR o al Inspector Fiscal es una saliente CL; de ellos, una
  entrante CL; con terceros, EXT; solo entre direcciones propias, INT (ES-003 §3.5).
- Asunto con la codificación del proyecto si la trae (tipo, tema, descripción y folio); si no (los que inicia COAR), por
  remitente, con el tema «Otro» y marcado para que el Administrador lo revise.
- Entrantes de COAR con el número de su carta (GGCA-072/26, del asunto o del nombre del adjunto) como folio COAR-<n>.
- Fecha de efecto (cl. 36.1): la constancia de envío del correo (su fecha de envío).
- Un correo de un folio que ya existe (una carta de COAR ya registrada, o una saliente cuyo folio va en el asunto) no
  abre otro: se agregan sus documentos al folio y, si era una saliente firmada, pasa a «Enviada».
- Del correo se guardan solo los datos del libro: asunto, direcciones, fechas, número de la carta y huellas del correo y
  de sus adjuntos. El cuerpo no se guarda (puede traer montos y datos personales).
"""
import datetime
import email
import email.policy
import email.utils
import hashlib
import io
import logging
import re
import struct

from . import comunicaciones, correo
from .dropbox import DropboxError

log = logging.getLogger('parte.correspondencia')
EXTENSIONES = ('.eml', '.msg')
LARGO_MAXIMO = 25 * 1024 * 1024
# «GGCA-072/26», «GGCA - 072/26» o, en nombres de archivo, «FD_GGCA-072.26_…» («_» cuenta como letra para \b).
CARTA_COAR = r'(?<![A-Za-z0-9])GGCA\s*[-–]?\s*(\d{2,4})\s*[/.]\s*(\d{2})(?![0-9])'


class CorreoIlegible(ValueError):
    pass


def config():
    p = correo.proyecto() or {}
    c = (p.get('libro') or {}).get('correspondencia') or {}
    return {
        'carpeta': str(c.get('carpeta') or '').rstrip('/'),
        'propios': [d.lower() for d in (c.get('dominios_propios') or p.get('dominios_internos') or [])],
        'cl': [d.lower() for d in c.get('dominios_cl') or []],
        'carta_coar': c.get('carta_coar') or CARTA_COAR,
    }


# --- Lectura de los correos ------------------------------------------------------------------------------------------

def _direcciones(*valores):
    return [a.lower() for _, a in email.utils.getaddresses([v for v in valores if v]) if '@' in a]


def leer_eml(datos):
    m = email.message_from_bytes(datos, policy=email.policy.default)
    if not m.get('From') and not m.get('Subject'):
        raise CorreoIlegible('El archivo no parece un correo .eml.')
    fecha = None
    if m.get('Date'):
        try:
            fecha = email.utils.parsedate_to_datetime(str(m['Date']))
        except (TypeError, ValueError):
            fecha = None
    adjuntos = []
    for parte in m.walk():
        nombre = parte.get_filename()
        if not nombre or parte.is_multipart():
            continue
        if parte.get('Content-ID') and (parte.get_content_maintype() == 'image'):
            continue                                          # imágenes de la firma, dentro del cuerpo
        contenido = parte.get_payload(decode=True) or b''
        adjuntos.append({'nombre': nombre, 'sha256': hashlib.sha256(contenido).hexdigest(), 'bytes': len(contenido)})
    return {'asunto': str(m.get('Subject') or '').strip(), 'de': (_direcciones(str(m.get('From') or '')) or [None])[0],
            'para': _direcciones(str(m.get('To') or '')), 'copia': _direcciones(str(m.get('Cc') or '')),
            'enviado': fecha, 'message_id': str(m.get('Message-ID') or '').strip() or None, 'adjuntos': adjuntos}


def _filetime(valor):
    if not valor:
        return None
    return datetime.datetime(1601, 1, 1, tzinfo=datetime.timezone.utc) + datetime.timedelta(microseconds=valor // 10)


def _propiedades(ole, carpeta, encabezado):
    """Las propiedades de largo fijo de un .msg: {id de propiedad: valor de 8 bytes}."""
    ruta = carpeta + ['__properties_version1.0']
    if not ole.exists('/'.join(ruta)):
        return {}
    datos = ole.openstream(ruta).read()
    out = {}
    for i in range(encabezado, len(datos) - 15, 16):
        etiqueta, _, valor = struct.unpack('<IIQ', datos[i:i + 16])
        out[etiqueta >> 16] = valor
    return out


def leer_msg(datos, ole_desde=None):
    """Un .msg de Outlook (archivo compuesto OLE). ole_desde: para las pruebas, un objeto con la interfaz de olefile."""
    if ole_desde is not None:
        ole = ole_desde
    else:
        try:
            import olefile
        except ImportError:
            raise CorreoIlegible('Falta olefile en el servicio: no se pueden leer los .msg.')
        if not olefile.isOleFile(io.BytesIO(datos)):
            raise CorreoIlegible('El archivo no es un .msg de Outlook.')
        ole = olefile.OleFileIO(io.BytesIO(datos))

    def texto(carpeta, prop):
        for tipo, cod in (('001F', 'utf-16-le'), ('001E', 'cp1252')):
            ruta = carpeta + ['__substg1.0_%s%s' % (prop, tipo)]
            if ole.exists('/'.join(ruta)):
                return ole.openstream(ruta).read().decode(cod, 'replace').rstrip('\x00').strip()
        return None

    raiz = []
    asunto = texto(raiz, '0037') or ''
    de = texto(raiz, '5D01') or texto(raiz, '0C1F') or texto(raiz, '0065')
    para, copia = [], []
    adjuntos = []
    for entrada in ole.listdir(streams=False, storages=True):
        nombre = entrada[-1] if entrada else ''
        if len(entrada) != 1:
            continue
        if nombre.startswith('__recip_version1.0_'):
            direccion = texto([nombre], '39FE') or texto([nombre], '3003')
            tipo = _propiedades(ole, [nombre], 8).get(0x0C15, 1)
            if direccion and '@' in direccion:
                (copia if tipo == 2 else para).append(direccion.lower())
        elif nombre.startswith('__attach_version1.0_'):
            archivo = texto([nombre], '3707') or texto([nombre], '3704') or 'adjunto'
            contenido_id = texto([nombre], '3712')
            ruta = [nombre, '__substg1.0_37010102']
            contenido = ole.openstream(ruta).read() if ole.exists('/'.join(ruta)) else b''
            if contenido_id and re.search(r'\.(jpe?g|png|gif)$', archivo, re.I):
                continue                                      # imágenes de la firma, dentro del cuerpo
            adjuntos.append({'nombre': archivo, 'sha256': hashlib.sha256(contenido).hexdigest(), 'bytes': len(contenido)})
    props = _propiedades(ole, raiz, 32)
    enviado = _filetime(props.get(0x0039)) or _filetime(props.get(0x0E06))
    cabeceras = texto(raiz, '007D') or ''
    message_id = None
    m = re.search(r'^Message-ID:\s*(\S+)', cabeceras, re.I | re.M)
    if m:
        message_id = m.group(1)
    if de and '@' not in de:
        m = re.search(r'^From:.*?<([^>]+@[^>]+)>', cabeceras, re.I | re.M)
        de = m.group(1) if m else None
    return {'asunto': asunto, 'de': de.lower() if de else None, 'para': para, 'copia': copia, 'enviado': enviado,
            'message_id': message_id, 'adjuntos': adjuntos}


def leer(nombre, datos):
    if len(datos) > LARGO_MAXIMO:
        raise CorreoIlegible('El correo supera los 25 MB.')
    return leer_msg(datos) if nombre.lower().endswith('.msg') else leer_eml(datos)


# --- Clasificación ---------------------------------------------------------------------------------------------------

def _dominio(direccion):
    return (direccion or '').rsplit('@', 1)[-1].lower()


def _es_de(direccion, dominios):
    d = _dominio(direccion)
    return any(d == x or d.endswith('.' + x) for x in dominios)


def clasificar(c, cfg):
    """{sentido, tipo, tema, descripcion, folio_propio, revisar, carta_coar} de un correo leído."""
    propio = _es_de(c['de'], cfg['propios'])
    otros = (c['para'] + c['copia']) if propio else [c['de']]
    if propio and all(_es_de(x, cfg['propios']) for x in otros):
        sentido, tipo = 'interno', 'INT'
    else:
        sentido = 'saliente' if propio else 'entrante'
        tipo = 'CL' if any(_es_de(x, cfg['cl']) for x in otros) else 'EXT'
    leido = correo.leer_asunto(c['asunto']) if correo.codificacion() else None
    textos = ' '.join([c['asunto']] + [a['nombre'] for a in c['adjuntos']])
    m = re.search(cfg['carta_coar'], textos, re.I)
    carta = 'GGCA-%s/%s' % (m.group(1).zfill(3), m.group(2)) if m else None
    sin_prefijos = re.sub(r'^\s*((RE|RV|FW|FWD|TR)\s*:\s*)+', '', c['asunto'], flags=re.I).strip().strip('[]').strip()
    return {
        'sentido': sentido, 'tipo': tipo,
        'tema': leido['tema'] if leido else 'Otro',
        'descripcion': (leido['descripcion'] if leido else sin_prefijos)[:200],
        'folio_propio': leido['folio'] if leido else None,
        # Sin la codificación o con un tema fuera del catálogo, el Administrador le asigna tipo y tema.
        'revisar': not (leido and leido['tema_valido']),
        'carta_coar': carta if sentido == 'entrante' and tipo == 'CL' else None,
    }


# --- Registro en el libro --------------------------------------------------------------------------------------------

def _ya_visto(conn, content_hash):
    return conn.execute('SELECT 1 FROM com_correspondencia WHERE content_hash=%s', (content_hash,)).fetchone() is not None


def _anotar(conn, archivo, sha, folio, resultado):
    conn.execute('''INSERT INTO com_correspondencia (content_hash, sha256, nombre, ruta, dropbox_id, folio, resultado)
                    VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (content_hash) DO NOTHING''',
                 (archivo['content_hash'], sha, archivo['name'], archivo['ruta'], archivo.get('id'), folio, resultado))


def registrar_correo(conn, archivo, datos, cfg=None, lcfg=None):
    """Registra un correo ya descargado. archivo: {name, ruta, id, content_hash}. Devuelve (folio, qué se hizo)."""
    cfg = cfg or config()
    lcfg = lcfg or comunicaciones.config()
    sha = hashlib.sha256(datos).hexdigest()
    # La misma copia con otro nombre, o en otra carpeta: ya está.
    previo = conn.execute('SELECT folio FROM com_correspondencia WHERE sha256=%s AND folio IS NOT NULL LIMIT 1', (sha,)).fetchone()
    if previo:
        _anotar(conn, archivo, sha, previo['folio'], 'repetido')
        return previo['folio'], 'repetido'
    c = leer(archivo['name'], datos)
    k = clasificar(c, cfg)
    efecto = c['enviado'].astimezone(datetime.timezone.utc).isoformat() if c['enviado'] else None
    origen_correo = {'archivo': archivo['name'], 'message_id': c['message_id'], 'fecha_efecto': efecto,
                     'remitente': c['de'], 'revisar': k['revisar']}
    existente = None
    if k['carta_coar']:
        existente = 'COAR-' + k['carta_coar']
    elif k['folio_propio']:
        existente = k['folio_propio']
    if existente and conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (existente,)).fetchone():
        folio, hecho = existente, 'agregado'
        if k['sentido'] == 'saliente':
            try:
                comunicaciones.cambiar_estado(conn, folio, 'Enviada', 'servicio', {'fecha_efecto': efecto, 'constancia': archivo['name']}, cfg=lcfg)
                hecho = 'enviada'
            except comunicaciones.LibroError:
                comunicaciones.agregar_nota(conn, folio, 'Copia del correo enviado (%s), con fecha de efecto %s.' % (archivo['name'], efecto), 'servicio')
        else:
            comunicaciones.agregar_nota(conn, folio, 'Copia del correo (%s), con fecha de efecto %s.' % (archivo['name'], efecto), 'servicio')
    else:
        s = {'sentido': k['sentido'], 'tipo': k['tipo'], 'tema': k['tema'], 'descripcion': k['descripcion'],
             'remitente': c['de'], 'destinatarios': c['para'][:50], 'copias': c['copia'][:50],
             'fecha_documento': c['enviado'].isoformat() if c['enviado'] else None,
             'relaciones': {'correspondencia': origen_correo}}
        estado = None
        if k['sentido'] == 'entrante' and k['tipo'] == 'CL':
            s['folio_coar'] = k['carta_coar'] or 'SN-%s-%s' % ((c['enviado'] or datetime.datetime.now()).strftime('%Y%m%d'), sha[:6])
        elif k['sentido'] == 'saliente':
            # Ya salió del correo del Administrador: entra «Enviada», con su constancia de envío.
            estado = ('Enviada', {'fecha_efecto': efecto, 'constancia': archivo['name']})
        folio = comunicaciones.registrar(conn, s, 'servicio', origen='correspondencia', cfg=lcfg, estado_inicial=estado)
        hecho = 'registrado'
    comunicaciones.agregar_documento(conn, folio, archivo['name'][:200], sha, 'servicio', ruta=archivo['ruta'], dropbox_id=archivo.get('id'), bytes_=len(datos))
    for a in c['adjuntos']:
        comunicaciones.agregar_documento(conn, folio, a['nombre'][:200], a['sha256'], 'servicio', bytes_=a['bytes'])
    _anotar(conn, archivo, sha, folio, hecho)
    return folio, hecho


def pasada(dbx, conn, cfg=None):
    """Lee la carpeta de correspondencia y registra lo nuevo. Devuelve [(archivo, folio, qué se hizo)]."""
    cfg = cfg or config()
    if not cfg['carpeta']:
        return []
    try:
        entradas = dbx.listar(cfg['carpeta'], recursivo=True)
    except DropboxError as e:
        if e.es('not_found'):
            log.warning('No existe la carpeta de correspondencia %s.', cfg['carpeta'])
            return []
        raise
    hechos = []
    for e in sorted(entradas, key=lambda x: x.get('server_modified', '')):
        if e['.tag'] != 'file' or not e['name'].lower().endswith(EXTENSIONES) or '/reemplazadas/' in e['path_lower']:
            continue
        archivo = {'name': e['name'], 'ruta': dbx.logica(e['path_display']), 'id': e.get('id'), 'content_hash': e.get('content_hash') or e['id']}
        if _ya_visto(conn, archivo['content_hash']):
            continue
        try:
            datos, _ = dbx.descargar(e['path_display'])
            folio, hecho = registrar_correo(conn, archivo, datos, cfg)
            conn.commit()
            log.info('Correspondencia: %s → %s (%s).', e['name'], folio, hecho)
            hechos.append((e['name'], folio, hecho))
        except (CorreoIlegible, comunicaciones.LibroError) as err:
            conn.rollback()
            _anotar(conn, archivo, None, None, 'error: %s' % str(err)[:300])
            conn.commit()
            log.warning('Correspondencia: %s no se registró: %s', e['name'], err)
            correo.avisar_falla(conn, 'CORRESPONDENCIA', '%s no se registró en el libro: %s' % (e['name'], err))
            hechos.append((e['name'], None, 'error'))
    return hechos
