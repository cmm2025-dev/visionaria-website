"""Expediente por tema e importación del libro llevado fuera del sistema (Costa Arauco, E2.6; ES-002 §3.7).

Expediente: la Intranet lo pide por la cola del libro (solicitud firmada «expediente»), por folio o por tema. El servicio
arma en la carpeta de expedientes de Salida (`libro.expedientes` de proyecto.json):

    <AAAA-MM-DD>_<criterio>_<id>/
        indice.html   folios en orden, con fechas, estados, plazos, origen MOP, historia y documentos con su huella
        indice.pdf    el mismo índice, si LibreOffice está disponible
        huellas.txt   SHA-256 de cada documento y del índice
        documentos/   copia de cada documento del libro que está en Dropbox (los adjuntos de un correo van dentro de él)

Por folio entran el folio, los que lo corrigen o él corrige, y los que comparten su hecho o su instrucción de terreno.
Por tema, todos los del tema (con «desde» y «hasta» opcionales, por fecha del documento o de registro). Nada se mueve
ni se modifica: los documentos se copian dentro de Dropbox.

Importación: el libro llevado antes del sistema se publica en Entrada como planilla (`entrada.libro` de proyecto.json,
un solo archivo vigente). Cada fila es un folio con sus fechas originales; se importa una sola vez (por su folio) y
queda con origen «importado». Columnas (encabezados en la fila 1):

    Folio · Sentido · Tipo · Tema · Descripción · Remitente · Destinatarios · Fecha del documento · Fecha de efecto ·
    Estado · Fecha límite · Base del plazo · Cláusula · Responsable · N° de COAR
"""
import datetime
import hashlib
import html
import json
import logging
import os
import re
import subprocess
import tempfile

from psycopg.types.json import Jsonb

from . import comunicaciones, correo, entrada
from .dropbox import DropboxError

log = logging.getLogger('parte.expediente')
SEGURO = re.compile(r'[^A-Za-z0-9._-]+')


class ExpedienteError(ValueError):
    pass


def config():
    p = correo.proyecto() or {}
    libro = p.get('libro') or {}
    e = (p.get('entrada') or {}).get('libro') or {}
    return {'expedientes': str(libro.get('expedientes') or '').rstrip('/'), 'importar': e}


# --- Expediente ------------------------------------------------------------------------------------------------------

def folios_del_criterio(conn, criterio):
    """Los folios del expediente, en orden de fecha (del documento o de registro)."""
    if criterio.get('folio'):
        inicio = criterio['folio']
        if not conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (inicio,)).fetchone():
            raise ExpedienteError('No existe el folio %s.' % inicio)
        incluidos, pendientes = set(), [inicio]
        while pendientes:
            f = pendientes.pop()
            if f in incluidos:
                continue
            incluidos.add(f)
            c = conn.execute('SELECT corrige, relaciones FROM comunicaciones WHERE folio=%s', (f,)).fetchone()
            vecinos = [c['corrige']] if c['corrige'] else []
            vecinos += [r['folio'] for r in conn.execute('SELECT folio FROM comunicaciones WHERE corrige=%s', (f,)).fetchall()]
            rel = c['relaciones'] or {}
            for clave in ('hecho', 'instruccion'):
                if rel.get(clave):
                    vecinos += [r['folio'] for r in conn.execute("SELECT folio FROM comunicaciones WHERE relaciones->>%s = %s", (clave, rel[clave])).fetchall()]
            pendientes += [v for v in vecinos if v not in incluidos]
        filas = conn.execute('SELECT * FROM comunicaciones WHERE folio = ANY(%s)', (list(incluidos),)).fetchall()
    elif criterio.get('tema'):
        filas = conn.execute('SELECT * FROM comunicaciones WHERE tema=%s', (criterio['tema'],)).fetchall()
        desde = criterio.get('desde') and datetime.date.fromisoformat(criterio['desde'])
        hasta = criterio.get('hasta') and datetime.date.fromisoformat(criterio['hasta'])
        def fecha(f):
            return (f['fecha_documento'] or f['registrado_en']).astimezone(comunicaciones.CHILE).date()
        filas = [f for f in filas if (not desde or fecha(f) >= desde) and (not hasta or fecha(f) <= hasta)]
    else:
        raise ExpedienteError('El expediente se pide por folio o por tema.')
    if not filas:
        raise ExpedienteError('No hay folios con ese criterio.')
    return sorted(filas, key=lambda f: (f['fecha_documento'] or f['registrado_en'], f['folio']))


def _fecha(v):
    if not v:
        return '—'
    if isinstance(v, str):
        v = datetime.date.fromisoformat(v[:10]) if len(v) <= 10 else datetime.datetime.fromisoformat(v)
    if isinstance(v, datetime.datetime):
        return v.astimezone(comunicaciones.CHILE).strftime('%d-%m-%Y %H:%M')
    return v.strftime('%d-%m-%Y')


def indice_html(conn, filas, titulo, generado):
    e = html.escape
    partes = ['<!DOCTYPE html><html lang="es-CL"><head><meta charset="utf-8"><title>%s</title><style>'
              'body{font-family:DejaVu Sans,Arial,sans-serif;font-size:10pt;margin:24px;color:#1e1b18}h1{font-size:15pt}'
              'h2{font-size:11pt;margin:18px 0 4px;border-top:1px solid #999;padding-top:8px}table{border-collapse:collapse;width:100%%}'
              'td,th{border:1px solid #bbb;padding:3px 5px;vertical-align:top;text-align:left}.c{color:#555;font-size:9pt}'
              '</style></head><body>' % e(titulo),
              '<h1>%s</h1><p class="c">Generado por el servicio de oficina el %s. Libro de comunicaciones de solo agregar: '
              'cada folio y cada evento llevan la hora del servidor y una huella SHA-256 encadenada.</p>' % (e(titulo), e(_fecha(generado))),
              '<table><tr><th>Folio</th><th>Fecha</th><th>Sentido · tipo · tema</th><th>Asunto</th><th>Estado</th><th>Fecha límite</th></tr>']
    for f in filas:
        estado, vencida = comunicaciones.estado_actual(conn, f['folio'])
        limite, _ = comunicaciones.limite_vigente(conn, f['folio'], f['limite'], f['limite_hora'])
        partes.append('<tr><td>%s</td><td>%s</td><td>%s · %s · %s</td><td>%s</td><td>%s%s</td><td>%s</td></tr>' % (
            e(f['folio']), e(_fecha(f['fecha_documento'] or f['registrado_en'])), e(f['sentido']), e(f['tipo']), e(f['tema']),
            e(f['asunto']), e(estado or ''), ' · Vencida' if vencida else '', e(_fecha(limite))))
    partes.append('</table>')
    for f in filas:
        rel = f['relaciones'] or {}
        partes.append('<h2>%s · %s</h2><p>%s</p><p class="c">Registrado por %s el %s (%s) · huella %s</p>' % (
            e(f['folio']), e(f['tema']), e(f['asunto']), e(f['registrado_por']), e(_fecha(f['registrado_en'])), e(f['origen']), e(f['huella'])))
        datos = [('Remitente', f['remitente']), ('Destinatarios', ', '.join(f['destinatarios'] or [])), ('Cláusula', f['clausula']),
                 ('Responsable', f['responsable']), ('Corrige a', f['corrige']), ('Plazo', (f['plazo'] or {}).get('base')),
                 ('Notas del plazo', ' '.join(f['plazo_notas'] or []))]
        if rel.get('origen_mop'):
            o = rel['origen_mop']
            datos.append(('Origen MOP', '%s %s del %s; comunicado por COAR el %s (%s); el plazo corre desde el %s; copia: %s' % (
                o['tipo'], o.get('numero') or '', _fecha(o['fecha_acto']), _fecha(o['fecha_comunicacion_coar']), o['medio'], _fecha(o['efecto']), o['copia'])))
        if (rel.get('correspondencia') or {}).get('fecha_efecto'):
            datos.append(('Fecha de efecto (cl. 36.1)', _fecha(rel['correspondencia']['fecha_efecto'])))
        if rel.get('importado'):
            datos.append(('Importado', 'Del libro llevado fuera del sistema; fechas originales.'))
        partes.append('<table>%s</table>' % ''.join('<tr><th>%s</th><td>%s</td></tr>' % (e(k), e(str(v))) for k, v in datos if v))
        eventos = conn.execute('SELECT clase, estado, detalle, por, registrado_en FROM com_eventos WHERE folio=%s ORDER BY id', (f['folio'],)).fetchall()
        def detalle(ev):
            d = ', '.join('%s: %s' % (k, v) for k, v in (ev['detalle'] or {}).items() if k in comunicaciones.DETALLE_VISIBLE)
            return ' · ' + d if d else ''
        partes.append('<p><strong>Historia</strong></p><ul>%s</ul>' % ''.join('<li>%s · %s%s · %s</li>' % (
            e(_fecha(ev['registrado_en'])), e(ev['estado'] or ev['clase']), e(detalle(ev)), e(ev['por'])) for ev in eventos))
        docs = conn.execute('SELECT nombre, sha256, ruta FROM com_documentos WHERE folio=%s ORDER BY id', (f['folio'],)).fetchall()
        if docs:
            partes.append('<p><strong>Documentos</strong></p><ul>%s</ul>' % ''.join('<li>%s · SHA-256 %s%s</li>' % (
                e(d['nombre']), e(d['sha256']), '' if d['ruta'] else ' · adjunto del correo') for d in docs))
    partes.append('</body></html>')
    return ''.join(partes)


def _pdf(html_texto):
    """El índice en PDF con LibreOffice, o None si no está disponible."""
    from .office import soffice_por_defecto
    try:
        with tempfile.TemporaryDirectory() as tmp:
            origen = os.path.join(tmp, 'indice.html')
            with open(origen, 'w', encoding='utf-8') as fh:
                fh.write(html_texto)
            subprocess.run([soffice_por_defecto(), '--headless', '--convert-to', 'pdf:writer_web_pdf_Export', '--outdir', tmp, origen],
                           check=True, timeout=120, capture_output=True)
            with open(os.path.join(tmp, 'indice.pdf'), 'rb') as fh:
                return fh.read()
    except (OSError, subprocess.SubprocessError):
        log.warning('No se pudo generar el PDF del expediente; queda el índice HTML.')
        return None


def generar(conn, dbx, criterio, solicitud_id, cfg=None):
    """Arma el expediente. Devuelve {'carpeta', 'folios', 'documentos'}."""
    cfg = cfg or config()
    if not cfg['expedientes']:
        raise ExpedienteError('Falta «libro.expedientes» en proyecto.json.')
    filas = folios_del_criterio(conn, criterio)
    ahora = comunicaciones.ahora()
    nombre = criterio.get('folio') or criterio.get('tema')
    carpeta = '%s/%s_%s_%s' % (cfg['expedientes'], ahora.astimezone(comunicaciones.CHILE).strftime('%Y-%m-%d'),
                               SEGURO.sub('-', nombre).strip('-')[:40], solicitud_id[:8])
    titulo = 'Expediente %s %s' % ('del folio' if criterio.get('folio') else 'del tema', nombre)
    indice = indice_html(conn, filas, titulo, ahora).encode('utf-8')
    huellas = ['%s  indice.html' % hashlib.sha256(indice).hexdigest()]
    dbx.subir(carpeta + '/indice.html', indice, 'add')
    pdf = _pdf(indice.decode('utf-8'))
    if pdf:
        dbx.subir(carpeta + '/indice.pdf', pdf, 'add')
        huellas.append('%s  indice.pdf' % hashlib.sha256(pdf).hexdigest())
    copiados = 0
    for f in filas:
        for d in conn.execute('SELECT nombre, sha256, ruta FROM com_documentos WHERE folio=%s AND ruta IS NOT NULL ORDER BY id', (f['folio'],)).fetchall():
            destino = '%s/documentos/%s__%s' % (carpeta, SEGURO.sub('-', f['folio']), SEGURO.sub('-', d['nombre']))
            try:
                dbx.copiar(d['ruta'], destino)
                copiados += 1
                huellas.append('%s  documentos/%s' % (d['sha256'], destino.rsplit('/', 1)[1]))
            except DropboxError as e:
                huellas.append('NO COPIADO  %s (%s)' % (d['nombre'], str(e)[:120]))
    dbx.subir(carpeta + '/huellas.txt', ('\n'.join(huellas) + '\n').encode('utf-8'), 'add')
    return {'carpeta': carpeta, 'folios': len(filas), 'documentos': copiados}


# --- Importación del libro llevado fuera del sistema -----------------------------------------------------------------

COLUMNAS = ['Folio', 'Sentido', 'Tipo', 'Tema', 'Descripción', 'Remitente', 'Destinatarios', 'Fecha del documento',
            'Fecha de efecto', 'Estado', 'Fecha límite', 'Base del plazo', 'Cláusula', 'Responsable', 'N° de COAR']
FOLIO_PROPIO = re.compile(r'^([A-Z]{2,5})-(CL|INT|EXT)-(\d{4})$')
SENTIDOS = {'entrante': 'entrante', 'saliente': 'saliente', 'interno': 'interno', 'interna': 'interno'}


def _fecha_celda(v, campo, fila, obligatoria=False):
    if v in (None, ''):
        if obligatoria:
            raise ExpedienteError('Fila %d: falta «%s».' % (fila, campo))
        return None
    try:
        return entrada._fecha_excel(v)
    except entrada.EntradaError:
        raise ExpedienteError('Fila %d: «%s» no es una fecha válida.' % (fila, campo))


def importar_filas(conn, datos, cfg=None):
    """Importa las filas nuevas de la planilla. Devuelve (importados, ya_estaban). No hace commit por fila: o entra la
    planilla completa, o nada (quien llama hace commit o rollback)."""
    lcfg = cfg or comunicaciones.config()
    hojas = entrada.leer_xlsx(datos)
    nombre_hoja = 'Libro' if 'Libro' in hojas else next(iter(hojas))
    importados, ya = [], []
    for f in entrada.tabla(hojas, nombre_hoja, COLUMNAS):
        n = f['_fila']
        folio = entrada._texto(f['Folio'])
        sentido = SENTIDOS.get((entrada._texto(f['Sentido']) or '').lower())
        tipo = (entrada._texto(f['Tipo']) or '').upper()
        if not folio or not sentido or tipo not in ('INT', 'CL', 'EXT'):
            raise ExpedienteError('Fila %d: faltan folio, sentido (entrante, saliente o interno) o tipo (INT, CL o EXT).' % n)
        if conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', (folio,)).fetchone():
            ya.append(folio)
            continue
        documento = _fecha_celda(f['Fecha del documento'], 'Fecha del documento', n, True)
        efecto = _fecha_celda(f['Fecha de efecto'], 'Fecha de efecto', n)
        limite = _fecha_celda(f['Fecha límite'], 'Fecha límite', n)
        estado = entrada._texto(f['Estado']) or comunicaciones.ESTADOS[sentido][0]
        if estado not in comunicaciones.ESTADOS[sentido]:
            raise ExpedienteError('Fila %d: el estado «%s» no es de una comunicación %s.' % (n, estado, sentido))
        s = {'sentido': sentido, 'tipo': tipo, 'tema': entrada._texto(f['Tema']) or 'Otro', 'descripcion': entrada._texto(f['Descripción']),
             'remitente': entrada._texto(f['Remitente']),
             'destinatarios': [x.strip() for x in re.split(r'[;,]', entrada._texto(f['Destinatarios']) or '') if x.strip()],
             'clausula': entrada._texto(f['Cláusula']), 'responsable': entrada._texto(f['Responsable']),
             'fecha_documento': documento.isoformat(),
             'relaciones': {'importado': {'folio_original': folio, 'fecha_efecto': efecto.isoformat() if efecto else None}},
             'id': 'importado:' + folio}
        if limite:
            s['plazo'] = {'limite': limite.isoformat(), 'base': entrada._texto(f['Base del plazo']) or 'Libro llevado fuera del sistema'}
        m = FOLIO_PROPIO.match(folio)
        if sentido == 'entrante' and tipo == 'CL':
            if not folio.startswith('COAR-'):
                raise ExpedienteError('Fila %d: un entrante de COAR se folia COAR-<número de COAR>.' % n)
            s['folio_coar'] = folio[5:]
        elif not m or m.group(1) != lcfg['codigo'] or m.group(2) != comunicaciones.SERIE_DE_TIPO[tipo]:
            raise ExpedienteError('Fila %d: el folio %s no es de la serie %s-%s-0000.' % (n, folio, lcfg['codigo'], comunicaciones.SERIE_DE_TIPO[tipo]))
        comunicaciones.registrar(conn, s, 'importado', origen='importado', cfg=lcfg,
                                 estado_inicial=(estado, {'importado': True, 'fecha': (efecto or documento).isoformat()}),
                                 folio_fijo=folio if m else None)
        importados.append(folio)
    return importados, ya


def importar(dbx, conn, cfg=None):
    """Lee la planilla vigente del libro importado en Entrada e importa lo nuevo. Avisa si algo falla."""
    cfg = cfg or config()
    c = cfg['importar']
    if not c:
        return None
    try:
        e = entrada.vigente(dbx, c['carpeta'], c['prefijo'])
    except entrada.EntradaError:
        return None                                          # sin planilla publicada: nada que importar
    if conn.execute('SELECT 1 FROM com_importaciones WHERE content_hash=%s', (e.get('content_hash') or e['id'],)).fetchone():
        return None
    datos, _ = dbx.descargar(e['path_display'])
    try:
        importados, ya = importar_filas(conn, datos)
        resultado = 'importados %d, ya estaban %d' % (len(importados), len(ya))
    except (ExpedienteError, entrada.EntradaError, comunicaciones.LibroError) as err:
        conn.rollback()
        importados, resultado = [], 'error: %s' % str(err)[:300]
        correo.avisar_falla(conn, 'LIBRO IMPORTADO', '%s no se importó: %s\n\nNo entró ninguna fila: corrige la planilla y publica una versión nueva.' % (e['name'], err))
    conn.execute('INSERT INTO com_importaciones (content_hash, nombre, resultado, folios) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING',
                 (e.get('content_hash') or e['id'], e['name'], resultado, Jsonb(importados)))
    conn.commit()
    log.info('Libro importado (%s): %s.', e['name'], resultado)
    return resultado


# --- Hechos del mes para el estado de pago ---------------------------------------------------------------------------

def aviso_estado_de_pago(conn, hoy=None):
    """El primer día hábil de cada mes, la lista de hechos del mes anterior para declararlos en el estado de pago
    (ES-001 §7.1; cl. 8.11.1 g). Una vez por mes. Devuelve el mes avisado o None."""
    from . import plazos
    lcfg = comunicaciones.config()
    hoy = hoy or comunicaciones.hoy_chile()
    if hoy != plazos.sumar_habiles(hoy.replace(day=1), 0, lcfg['feriados']):
        return None
    anterior = (hoy.replace(day=1) - datetime.timedelta(days=1))
    mes = anterior.strftime('%Y-%m')
    evento = 'ep_hechos:' + mes
    if conn.execute('SELECT 1 FROM correos WHERE evento=%s', (evento,)).fetchone():
        return None
    filas = conn.execute("SELECT id, folio, datos FROM hechos WHERE clase='hecho' ORDER BY recibido_en").fetchall()
    del_mes = [f for f in filas if f['datos']['hecho']['inicio'][:7] == mes]
    if not del_mes:
        return None
    lineas = ['- %s · %s · inicio %s%s' % (f['folio'], f['datos']['hecho']['tipo'], _fecha(f['datos']['hecho']['inicio']),
                                           ' · sigue abierto' if not f['datos']['hecho'].get('termino') else '') for f in del_mes]
    texto = ('Hechos de %s para declarar en el estado de pago (cl. 8.11.1 g; ES-001 §7.1):\n%s\n\nEl detalle está en '
             '«Comunicaciones» de la Intranet.' % (anterior.strftime('%m-%Y'), '\n'.join(lineas)))
    if correo.proyecto() is not None:
        destinatarios = correo.destinatarios('hechos') or correo.destinatarios('plazos')
        try:
            if correo.codificacion():
                correo.enviar(conn, 'INT', 'Estado de pago', destinatarios, texto, evento, descripcion='Hechos de %s para declarar' % anterior.strftime('%m-%Y'))
            else:
                correo.enviar(conn, 'INT', 'HECHOS PARA EL ESTADO DE PAGO %s' % mes, destinatarios, texto, evento)
        except Exception:
            conn.rollback()
            log.exception('No se pudo enviar la lista de hechos del mes.')
    conn.commit()
    return mes
