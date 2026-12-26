"""Lo que el servicio revisa de todo registro que llega por una cola, antes de creerle (auditoría de 26-12-2026).

Un teléfono escribe su registro directamente en Dropbox con un enlace de un solo archivo: el servidor web revisó la ruta,
pero no el contenido. Por eso aquí:

- **Tamaño:** un registro de cola es un JSON chico; uno enorme se rechaza sin descargarlo.
- **Adjuntos:** la `ruta` de cada archivo debe estar en la carpeta de adjuntos de su propio módulo y terminar en su
  `nombre`. Sin esto, un registro podría hacer que el servicio enlazara o copiara cualquier archivo de la cuenta
  (un respaldo, una planilla de Entrada) hacia la Intranet o un expediente.
- **Autoría:** antes de entregar el enlace, el servidor web deja una constancia firmada (HMAC con el token del panel, que
  ningún teléfono tiene) con el correo de la sesión, nombrada por la huella del contenido. `registrado_por` debe
  coincidir con ella. Con `constancias.exigir`, un registro sin constancia se rechaza.
"""
import hashlib
import hmac
import json
import logging

from . import correo
from .dropbox import DropboxError

log = logging.getLogger('parte.seguro')
MAX_JSON = 512 * 1024
BLOQUE = 4 * 1024 * 1024


def RELOJ():
    """La hora actual (las pruebas, que usan fechas fijas, lo reemplazan)."""
    import datetime
    return datetime.datetime.now(datetime.timezone.utc)


class RegistroInseguro(ValueError):
    pass


def descargar_json(dbx, entrada):
    """El contenido de un registro de cola, si su tamaño es razonable."""
    if (entrada.get('size') or 0) > MAX_JSON:
        raise RegistroInseguro('El archivo pesa más de lo que puede pesar un registro (%d KB).' % (MAX_JSON // 1024))
    datos, _ = dbx.descargar(entrada['path_display'])
    if len(datos) > MAX_JSON:
        raise RegistroInseguro('El archivo pesa más de lo que puede pesar un registro (%d KB).' % (MAX_JSON // 1024))
    return datos


def ruta_adjunto(ruta, nombre, carpeta=None):
    """La ruta de un adjunto, revisada. carpeta: la de adjuntos del módulo (con o sin _PILOTO debajo)."""
    if not isinstance(ruta, str) or not isinstance(nombre, str) or not ruta.startswith('/') or len(ruta) > 400:
        raise RegistroInseguro('Un archivo del registro no es válido.')
    partes = ruta.split('/')[1:]
    if any(p in ('', '.', '..') for p in partes) or any(ord(c) < 32 or c == '\\' for c in ruta) or ruta.lower().startswith('/id:'):
        raise RegistroInseguro('La ruta de un archivo del registro no es válida.')
    if partes[-1] != nombre:
        raise RegistroInseguro('La ruta de un archivo no termina en su nombre.')
    if carpeta and not ruta.lower().startswith(carpeta.rstrip('/').lower() + '/'):
        raise RegistroInseguro('Un archivo del registro está fuera de la carpeta de adjuntos (%s).' % carpeta)
    return ruta


def momento_razonable(d, campo='hora'):
    """Una fecha y hora de un registro de terreno: ni de otro siglo ni del futuro (más allá de un reloj desajustado)."""
    import datetime
    ahora = RELOJ()
    if d.year < 2020 or d > ahora + datetime.timedelta(days=2):
        raise RegistroInseguro('La %s del registro no es creíble (%s).' % (campo, d.date().isoformat()))
    return d


def huella_dropbox(datos):
    """La «content_hash» de Dropbox: SHA-256 de los SHA-256 de cada bloque de 4 MB."""
    bloques = b''.join(hashlib.sha256(datos[i:i + BLOQUE]).digest() for i in range(0, max(len(datos), 1), BLOQUE))
    return hashlib.sha256(bloques).hexdigest()


def config():
    c = (correo.proyecto() or {}).get('constancias') or {}
    return {'carpeta': str(c.get('carpeta') or '').rstrip('/'), 'exigir': bool(c.get('exigir'))}


def constancia(dbx, datos, cfg=None, clave=None):
    """La constancia firmada del servidor para este contenido, o None si no hay (o su firma no es válida)."""
    from . import comunicaciones
    cfg = cfg or config()
    if not cfg['carpeta']:
        return None
    try:
        crudo, _ = dbx.descargar('%s/%s.json' % (cfg['carpeta'], huella_dropbox(datos)))
    except DropboxError as e:
        if e.es('not_found'):
            return None
        raise
    try:
        c = json.loads(crudo.decode('utf-8'))
        cuerpo = {k: v for k, v in c.items() if k != 'firma'}
        esperada = hmac.new(clave if clave is not None else comunicaciones.clave_firma(),
                            ('constancia:' + comunicaciones.canonico(cuerpo)).encode('utf-8'), hashlib.sha256).hexdigest()
        if not isinstance(c.get('firma'), str) or not hmac.compare_digest(c['firma'].encode('utf-8', 'replace'), esperada.encode()):
            log.warning('Constancia con firma no válida: %s', huella_dropbox(datos))
            return None
        return c if isinstance(c.get('por'), str) else None
    except (ValueError, UnicodeDecodeError, AttributeError):
        return None


def autor(dbx, datos, registrado_por, empresa=None, cfg=None, clave=None):
    """Revisa que quien dice haber registrado sea quien pidió el enlace. Devuelve la constancia, o None si el proyecto
    no las usa (o no las exige y falta)."""
    cfg = cfg or config()
    if not cfg['carpeta']:
        return None
    c = constancia(dbx, datos, cfg, clave)
    if c is None:
        if cfg['exigir']:
            raise RegistroInseguro('No hay constancia del servidor de quién subió este registro.')
        return None
    if c['por'].strip().lower() != str(registrado_por or '').strip().lower():
        raise RegistroInseguro('El registro dice ser de %s, pero lo subió %s.' % (registrado_por, c['por']))
    if c.get('externo') and empresa and c.get('empresa') != empresa:
        raise RegistroInseguro('El registro es de %s, pero la cuenta que lo subió es de %s.' % (empresa, c.get('empresa')))
    return c
