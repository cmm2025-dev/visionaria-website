"""Lo que el equipo publica en Entrada (Costa Arauco, CAR-01-ES-003 §3.4; E1.8 y E2.3 del roadmap).

El servicio lee, nunca modifica (PARTE_SOLO_LECTURA): toma en cada carpeta el único archivo vigente con el prefijo
indicado, ignora la subcarpeta «Reemplazadas», valida el contenido y publica una versión normalizada en el Núcleo
(`<estado>/catalogo.json`, `listas.json`, `feriados.json`), que es lo que lee la app. Si un archivo falta, hay más de
uno o trae un error, no se publica nada nuevo (sigue valiendo lo último bueno) y se avisa a los roles internos.

- Extracto del registro maestro (`CAR-01-RG-001_Extracto_app_<AAAA-MM-DD>.xlsx`): hojas «Puntos» y «Feriados».
- Listas del parte diario (`CAR-04-LS-001_Listas_parte_diario_<AAAA-MM-DD>.xlsx`): hojas «Hecho», «Tomas», «Ejecutó» y
  «Archivo». «Tipo de ubicación» usa los valores de «Tipo» de «Puntos»: es la llave de las etapas de cada ubicación.
  «Tomas» (desde la versión 2) trae una fila por toma guiada de cada etapa: N° (orden), Toma, Clase (Foto, Video,
  Documento o Dato), Archivo (de la hoja «Archivo»; vacío en los datos), Obligatoria, Condición (vacía = siempre; «Con
  cámara térmica» = solo si «Cámaras (EETT)» del punto dice «1 térmica»), Repetición («Una», o «Una por …» —equipo,
  vía, lector, banco—, que admite varias capturas), Unidad (solo en los datos: ohm, m, unidades o texto) y Nota (se muestra). Las
  tomas se leen de ahí y nunca se deducen del texto de «Protocolo», que queda como descripción.

Encabezados en la fila 1, datos desde la 2. Los .xlsx se leen con la biblioteca estándar (son XML comprimido): no se
escribe nada en ellos.

Configuración en proyecto.json:
    "entrada": {
      "estado": "/CAR/Nucleo/Estado",
      "registro": {"carpeta": "/CAR/Entrada/Registro maestro", "prefijo": "CAR-01-RG-001_Extracto_app_"},
      "listas": {"carpeta": "/CAR/Entrada/Listas del parte diario", "prefijo": "CAR-04-LS-001_Listas_parte_diario_"},
      "frentes": {"Ruta 160": "R160", "Peajes LPR": "LPR", "CPD y centros de monitoreo": "CPD"}
    }
"""
import datetime
import hashlib
import io
import json
import logging
import os
import re
import xml.etree.ElementTree as ET
import zipfile

from . import correo
from .dropbox import DropboxError

log = logging.getLogger('parte.entrada')
NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
      'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'rel': 'http://schemas.openxmlformats.org/package/2006/relationships'}
EXCEL_BASE = datetime.date(1899, 12, 30)
CODIGO = re.compile(r'^[A-Z0-9]{2,6}(-[A-Z0-9]{2,6})+$')
ETAPA = re.compile(r'^E\d{2}$')


class EntradaError(ValueError):
    pass


# --- Lector de .xlsx (solo lectura) ----------------------------------------------------------------------------------

def _columna(ref):
    letras = re.match(r'[A-Z]+', ref).group(0)
    n = 0
    for c in letras:
        n = n * 26 + ord(c) - 64
    return n - 1


def leer_xlsx(datos):
    """{nombre de hoja: [fila, …]}, cada fila una lista de valores (texto, número o None), con las celdas vacías en su lugar."""
    try:
        z = zipfile.ZipFile(io.BytesIO(datos))
    except zipfile.BadZipFile:
        raise EntradaError('El archivo no es un .xlsx válido.')
    compartidos = []
    if 'xl/sharedStrings.xml' in z.namelist():
        for si in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si', NS):
            compartidos.append(''.join(t.text or '' for t in si.iter('{%s}t' % NS['m'])))
    libro = ET.fromstring(z.read('xl/workbook.xml'))
    rels = {r.get('Id'): r.get('Target') for r in ET.fromstring(z.read('xl/_rels/workbook.xml.rels')).findall('rel:Relationship', NS)}
    hojas = {}
    for h in libro.find('m:sheets', NS).findall('m:sheet', NS):
        destino = rels[h.get('{%s}id' % NS['r'])].lstrip('/')
        ruta = destino if destino.startswith('xl/') else 'xl/' + destino
        filas = []
        for fila in ET.fromstring(z.read(ruta)).iter('{%s}row' % NS['m']):
            valores = {}
            for c in fila.findall('m:c', NS):
                tipo, v = c.get('t'), c.find('m:v', NS)
                if tipo == 's' and v is not None:
                    valor = compartidos[int(v.text)]
                elif tipo == 'inlineStr':
                    valor = ''.join(t.text or '' for t in c.iter('{%s}t' % NS['m']))
                elif tipo in ('str', 'e') and v is not None:
                    valor = v.text
                elif tipo == 'b' and v is not None:
                    valor = v.text == '1'
                elif v is not None and v.text not in (None, ''):
                    n = float(v.text)
                    valor = int(n) if n.is_integer() else n
                else:
                    valor = None
                if isinstance(valor, str):
                    valor = valor.strip() or None
                valores[_columna(c.get('r'))] = valor
            indice = int(fila.get('r')) - 1
            while len(filas) < indice:
                filas.append([])
            filas.append([valores.get(i) for i in range(max(valores) + 1)] if valores else [])
        hojas[h.get('name')] = filas
    return hojas


def tabla(hojas, nombre, columnas):
    """Las filas de la hoja como diccionarios por encabezado (fila 1), sin las filas vacías. Exige las columnas indicadas."""
    if nombre not in hojas:
        raise EntradaError('Falta la hoja «%s».' % nombre)
    filas = hojas[nombre]
    encabezados = [str(x).strip() if x is not None else '' for x in (filas[0] if filas else [])]
    faltan = [c for c in columnas if c not in encabezados]
    if faltan:
        raise EntradaError('La hoja «%s» no tiene las columnas %s.' % (nombre, ', '.join('«%s»' % c for c in faltan)))
    out = []
    for numero, fila in enumerate(filas[1:], start=2):
        d = {e: (fila[i] if i < len(fila) else None) for i, e in enumerate(encabezados) if e}
        if any(v not in (None, '') for v in d.values()):
            d['_fila'] = numero
            out.append(d)
    return out


def _fecha_excel(v):
    if isinstance(v, (int, float)):
        return EXCEL_BASE + datetime.timedelta(days=int(v))
    if isinstance(v, str):
        for formato in ('%d-%m-%Y', '%Y-%m-%d', '%d/%m/%Y'):
            try:
                return datetime.datetime.strptime(v, formato).date()
            except ValueError:
                pass
    raise EntradaError('Fecha no válida: %r.' % v)


def _decimal(v, campo, fila):
    if v in (None, ''):
        return None
    try:
        return float(str(v).replace(',', '.'))
    except ValueError:
        raise EntradaError('Fila %d: «%s» no es un número.' % (fila, campo))


def _texto(v):
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return str(v).strip() or None


# --- Contenido -------------------------------------------------------------------------------------------------------

def extracto(datos, frentes):
    """Puntos y feriados del extracto del registro maestro. frentes: {«Ruta 160»: «R160», …}."""
    hojas = leer_xlsx(datos)
    puntos, vistos = [], set()
    for f in tabla(hojas, 'Puntos', ['Código', 'Frente', 'Tipo', 'N° en las EETT', 'Sector o ubicación (EETT)', 'Latitud',
                                     'Longitud', 'Comuna', 'Km (EETT)', 'Cámaras (EETT)', 'Observaciones']):
        n = f['_fila']
        codigo = _texto(f['Código'])
        if not codigo or not CODIGO.match(codigo):
            raise EntradaError('Puntos, fila %d: el código %r no es válido.' % (n, codigo))
        if codigo in vistos:
            raise EntradaError('Puntos, fila %d: el código %s está repetido.' % (n, codigo))
        vistos.add(codigo)
        frente = _texto(f['Frente'])
        if frente not in frentes:
            raise EntradaError('Puntos, fila %d: el frente %r no es uno de %s.' % (n, frente, ', '.join(frentes)))
        tipo = _texto(f['Tipo'])
        if not tipo:
            raise EntradaError('Puntos, fila %d: falta el tipo.' % n)
        lat, lon = _decimal(f['Latitud'], 'Latitud', n), _decimal(f['Longitud'], 'Longitud', n)
        if (lat is None) != (lon is None):
            raise EntradaError('Puntos, fila %d: latitud y longitud van juntas.' % n)
        if lat is not None and not (-56 <= lat <= -17 and -76 <= lon <= -66):
            raise EntradaError('Puntos, fila %d: la coordenada no está en Chile.' % n)
        puntos.append({
            'codigo': codigo, 'zona': frentes[frente], 'frente': frente, 'tipo': tipo,
            'numero_eett': _texto(f['N° en las EETT']), 'sector': _texto(f['Sector o ubicación (EETT)']),
            'lat': lat, 'lon': lon, 'comuna': _texto(f['Comuna']), 'km': _texto(f['Km (EETT)']),
            'camaras': _texto(f['Cámaras (EETT)']), 'observaciones': _texto(f['Observaciones']),
        })
    feriados = []
    for f in tabla(hojas, 'Feriados', ['Fecha', 'Feriado', 'Nota']):
        try:
            fecha = _fecha_excel(f['Fecha'])
        except EntradaError as e:
            raise EntradaError('Feriados, fila %d: %s' % (f['_fila'], e))
        feriados.append({'fecha': fecha.isoformat(), 'feriado': _texto(f['Feriado']), 'nota': _texto(f['Nota'])})
    if len({x['fecha'] for x in feriados}) != len(feriados):
        raise EntradaError('Feriados: hay fechas repetidas.')
    return {'puntos': puntos, 'feriados': sorted(feriados, key=lambda x: x['fecha'])}


def _si_no(v, fila):
    t = (_texto(v) or '').lower()
    if t in ('sí', 'si'):
        return True
    if t in ('no', ''):
        return False
    raise EntradaError('Ejecutó, fila %d: «Requiere nombre» debe ser Sí o No.' % fila)


CLASES = {'foto': 'foto', 'video': 'video', 'documento': 'documento', 'dato': 'dato'}
# «Una», o «Una por <algo>» (equipo, vía, lector, banco…), que admite varias capturas en la misma toma.
REPETICION = re.compile(r'^una(?:\s+por\s+(\S.{0,40}))?$', re.I)
UNIDADES = {'ohm': 'ohm', 'm': 'm', 'unidades': 'unidades', 'texto': 'texto'}
# Condiciones que la app evalúa sola contra el punto del extracto; cualquier otra se muestra y la persona decide.
CONDICIONES = {'con camara termica': {'campo': 'camaras', 'contiene': '1 térmica'}}


def _clave(t):
    import unicodedata
    return ''.join(c for c in unicodedata.normalize('NFD', str(t or '')) if unicodedata.category(c) != 'Mn').lower().strip()


def _tomas(hojas, hecho, archivos):
    """({(tipo, etapa): [toma, …]}, avisos) de la hoja «Tomas»; (None, []) si la versión de las listas no la trae."""
    if 'Tomas' not in hojas:
        return None, []
    etapas = {(h['tipo'], h['etapa']) for h in hecho}
    out, vistos, avisos = {}, set(), []
    for f in tabla(hojas, 'Tomas', ['Tipo de ubicación', 'Etapa', 'N°', 'Toma', 'Clase', 'Archivo', 'Obligatoria', 'Condición',
                                    'Repetición', 'Unidad', 'Nota']):
        n = f['_fila']
        tipo, etapa, toma = _texto(f['Tipo de ubicación']), _texto(f['Etapa']), _texto(f['Toma'])
        if (tipo, etapa) not in etapas:
            raise EntradaError('Tomas, fila %d: %s de %r no está en la hoja «Hecho».' % (n, etapa, tipo))
        numero = f['N°']
        if not isinstance(numero, int) or numero < 1:
            raise EntradaError('Tomas, fila %d: «N°» debe ser un número entero desde 1.' % n)
        if (tipo, etapa, numero) in vistos:
            raise EntradaError('Tomas, fila %d: la toma %d de %s en %r está repetida.' % (n, numero, etapa, tipo))
        vistos.add((tipo, etapa, numero))
        if not toma:
            raise EntradaError('Tomas, fila %d: falta el nombre de la toma.' % n)
        clase = CLASES.get((_texto(f['Clase']) or '').lower())
        if not clase:
            raise EntradaError('Tomas, fila %d: «Clase» debe ser Foto, Video, Documento o Dato.' % n)
        archivo, unidad = _texto(f['Archivo']), _texto(f['Unidad'])
        if clase == 'dato':
            if archivo:
                raise EntradaError('Tomas, fila %d: un dato no lleva «Archivo».' % n)
            unidad = UNIDADES.get((unidad or '').lower())
            if not unidad:
                raise EntradaError('Tomas, fila %d: un dato necesita «Unidad» (ohm, m, unidades o texto).' % n)
        else:
            if archivo not in archivos:
                raise EntradaError('Tomas, fila %d: «Archivo» debe ser un valor de la hoja «Archivo» (%r no está).' % (n, archivo))
            if unidad:
                raise EntradaError('Tomas, fila %d: «Unidad» va solo en los datos.' % n)
        t = (_texto(f['Obligatoria']) or '').lower()
        if t not in ('sí', 'si', 'no'):
            raise EntradaError('Tomas, fila %d: «Obligatoria» debe ser Sí o No.' % n)
        m = REPETICION.match(_texto(f['Repetición']) or 'Una')
        if not m:
            raise EntradaError('Tomas, fila %d: «Repetición» debe ser «Una» o «Una por …» (equipo, vía, lector…).' % n)
        repeticion = 'Una por %s' % m.group(1).strip() if m.group(1) else 'Una'
        condicion = _texto(f['Condición'])
        regla = CONDICIONES.get(_clave(condicion)) if condicion else None
        if condicion and not regla:
            avisos.append('Tomas, fila %d: la condición «%s» no la evalúa la app; la muestra y la persona decide.' % (n, condicion))
        out.setdefault((tipo, etapa), []).append({
            'numero': numero, 'toma': toma, 'clase': clase, 'archivo': archivo, 'obligatoria': t in ('sí', 'si'),
            'condicion': condicion, 'regla': regla, 'repeticion': repeticion, 'varias': repeticion != 'Una',
            'unidad': unidad, 'nota': _texto(f['Nota'])})
    return {k: sorted(v, key=lambda x: x['numero']) for k, v in out.items()}, avisos


def listas(datos, frentes, tipos=None):
    """Hecho (etapas por tipo de ubicación y frente, con sus tomas), Ejecutó y Archivo. tipos: los «Tipo» de Puntos,
    para validar la llave. «avisos»: lo que no impide publicar (falta la hoja «Tomas», etapas sin tomas)."""
    hojas = leer_xlsx(datos)
    hecho, claves = [], set()
    # «Protocolo» es texto para las personas; ya no se exige (las tomas vienen de «Tomas»).
    for f in tabla(hojas, 'Hecho', ['Tipo de ubicación', 'Frente', 'Etapa', 'Nombre', 'Orden']):
        n = f['_fila']
        tipo, frente, etapa, nombre = _texto(f['Tipo de ubicación']), _texto(f['Frente']), _texto(f['Etapa']), _texto(f['Nombre'])
        if tipos is not None and tipo not in tipos:
            raise EntradaError('Hecho, fila %d: el tipo de ubicación %r no está en la hoja «Puntos» del registro maestro.' % (n, tipo))
        if frente not in frentes:
            raise EntradaError('Hecho, fila %d: el frente %r no es uno de %s.' % (n, frente, ', '.join(frentes)))
        if not etapa or not ETAPA.match(etapa):
            raise EntradaError('Hecho, fila %d: la etapa debe ser E00 a E99.' % n)
        if not nombre:
            raise EntradaError('Hecho, fila %d: falta el nombre de la etapa.' % n)
        if (tipo, frente, etapa) in claves:
            raise EntradaError('Hecho, fila %d: %s de %s en %s está repetida.' % (n, etapa, tipo, frente))
        claves.add((tipo, frente, etapa))
        orden = f['Orden']
        if not isinstance(orden, int):
            raise EntradaError('Hecho, fila %d: «Orden» debe ser un número entero.' % n)
        hecho.append({'tipo': tipo, 'zona': frentes[frente], 'etapa': etapa, 'nombre': nombre,
                      'protocolo': _texto(f.get('Protocolo (tomas guiadas mínimas)')), 'orden': orden})
    ejecuto = [{'valor': _texto(f['Valor']), 'requiere_nombre': _si_no(f['Requiere nombre'], f['_fila'])}
               for f in tabla(hojas, 'Ejecutó', ['Valor', 'Requiere nombre']) if _texto(f['Valor'])]
    archivo = [_texto(f['Valor']) for f in tabla(hojas, 'Archivo', ['Valor']) if _texto(f['Valor'])]
    if not hecho or not ejecuto:
        raise EntradaError('Las hojas «Hecho» y «Ejecutó» no pueden estar vacías.')
    tomas, avisos = _tomas(hojas, hecho, archivo)
    if tomas is None:
        avisos.append('Esta versión no trae la hoja «Tomas»: la app muestra una sola toma «Fotos de la etapa» por etapa.')
    else:
        sin = sorted({'%s %s' % (h['tipo'], h['etapa']) for h in hecho if (h['tipo'], h['etapa']) not in tomas})
        if sin:
            avisos.append('Etapas sin tomas en la hoja «Tomas» (la app muestra «Fotos de la etapa»): %s.' % ', '.join(sin))
    for h in hecho:
        h['tomas'] = (tomas or {}).get((h['tipo'], h['etapa']), [])
    return {'hecho': sorted(hecho, key=lambda x: (x['tipo'], x['zona'], x['orden'], x['etapa'])), 'ejecuto': ejecuto, 'archivo': archivo,
            'avisos': avisos}


# --- Dropbox ---------------------------------------------------------------------------------------------------------

def config():
    e = (correo.proyecto() or {}).get('entrada') or {}
    return {'estado': str(e.get('estado') or '').rstrip('/'), 'registro': e.get('registro') or {},
            'listas': e.get('listas') or {}, 'frentes': dict(e.get('frentes') or {})}


def vigente(dbx, carpeta, prefijo, contiene=None):
    """El único archivo vigente de la carpeta con ese prefijo (sin mirar «Reemplazadas»). contiene: además, un texto que
    debe estar en el nombre (cuando el código de tipo del prefijo todavía no está fijado)."""
    try:
        entradas = dbx.listar(carpeta)
    except DropboxError as e:
        if e.es('not_found'):
            raise EntradaError('No existe la carpeta %s.' % carpeta)
        raise
    archivos = [x for x in entradas if x['.tag'] == 'file' and x['name'].startswith(prefijo) and x['name'].lower().endswith('.xlsx')
                and (not contiene or contiene in x['name'])]
    if not archivos:
        raise EntradaError('No hay un archivo «%s…xlsx» en %s.' % (prefijo, carpeta))
    if len(archivos) > 1:
        raise EntradaError('Hay %d archivos vigentes en %s (%s): debe quedar uno y los demás ir a «Reemplazadas».'
                           % (len(archivos), carpeta, ', '.join(x['name'] for x in archivos)))
    return archivos[0]


def _huella(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False).encode('utf-8')).hexdigest()


# La revisión del último archivo leído de cada carpeta: si no cambió, no se vuelve a descargar.
_leidos = {}


def publicar(dbx, conn=None, cfg=None, trabajo=None, siempre=False):
    """Lee Entrada y publica en el Núcleo lo que cambió. Devuelve {'publicado': [...], 'avisos': [...]}."""
    cfg = cfg or config()
    if not cfg['estado'] or not cfg['registro']:
        return {'publicado': [], 'avisos': []}
    publicado, avisos, notas, tipos = [], [], [], None
    for clave, leer in (('registro', None), ('listas', None)):
        c = cfg[clave]
        if not c:
            continue
        try:
            e = vigente(dbx, c['carpeta'], c['prefijo'])
            if not siempre and e.get('rev') and _leidos.get(clave) == e['rev']:
                continue
            datos, _ = dbx.descargar(e['path_display'])
            if clave == 'registro':
                contenido = extracto(datos, cfg['frentes'])
                tipos = {p['tipo'] for p in contenido['puntos']}
                salidas = {'catalogo.json': {'puntos': contenido['puntos']}, 'feriados.json': {'feriados': contenido['feriados']}}
            else:
                if tipos is None:
                    # Sin un extracto bueno en esta vuelta, la llave se valida contra el último catálogo publicado.
                    try:
                        previo = json.loads(dbx.descargar('%s/catalogo.json' % cfg['estado'])[0].decode('utf-8'))
                        tipos = {p['tipo'] for p in previo['puntos']}
                    except (DropboxError, ValueError, KeyError):
                        raise EntradaError('no hay un catálogo de puntos con qué validar los tipos de ubicación; '
                                           'se publican cuando el extracto del registro maestro esté bien.')
                contenido = listas(datos, cfg['frentes'], tipos)
                # Lo que no impide publicar se avisa igual, una vez por versión del archivo.
                notas.extend('Listas del parte diario: %s' % a for a in contenido.pop('avisos'))
                salidas = {'listas.json': contenido}
        except EntradaError as err:
            avisos.append('%s: %s' % ('Registro maestro' if clave == 'registro' else 'Listas del parte diario', err))
            continue
        origen = {'archivo': e['name'], 'rev': e.get('rev'), 'content_hash': e.get('content_hash'),
                  'leido': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()}
        for nombre, cuerpo in salidas.items():
            if trabajo and nombre == 'feriados.json':
                guardar_feriados_locales(trabajo, cuerpo['feriados'])
            ruta = '%s/%s' % (cfg['estado'], nombre)
            huella = _huella(cuerpo)
            try:
                previo = json.loads(dbx.descargar(ruta)[0].decode('utf-8'))
                if previo.get('huella') == huella:
                    continue
            except (DropboxError, ValueError):
                pass
            dbx.subir(ruta, json.dumps({**cuerpo, 'huella': huella, 'origen': origen}, ensure_ascii=False, indent=1).encode('utf-8'),
                      'overwrite', sobrescribir=True)
            publicado.append(nombre)
            log.info('Entrada: %s publicado desde %s.', nombre, e['name'])
        _leidos[clave] = e.get('rev')
    for a in avisos:
        log.warning('Entrada: %s', a)
        if conn is not None:
            correo.avisar_falla(conn, 'ENTRADA', a + '\n\nNo se publicó nada nuevo: sigue valiendo lo último bueno.')
    for a in notas:
        log.warning('Entrada: %s', a)
        if conn is not None:
            correo.avisar_falla(conn, 'ENTRADA', a + '\n\nSe publicó igual.')
    return {'publicado': publicado, 'avisos': avisos, 'notas': notas}


# --- Feriados para el motor de plazos --------------------------------------------------------------------------------

def guardar_feriados_locales(trabajo, feriados):
    with open(os.path.join(trabajo, 'feriados.json'), 'w', encoding='utf-8') as fh:
        json.dump([f['fecha'] for f in feriados], fh)


def feriados_locales(trabajo):
    """Las fechas del último extracto bueno, o None si todavía no se ha leído ninguno."""
    try:
        with open(os.path.join(trabajo or '', 'feriados.json'), encoding='utf-8') as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None
