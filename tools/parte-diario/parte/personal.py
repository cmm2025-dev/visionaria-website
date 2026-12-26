"""Personal habilitado (Costa Arauco, E3; CAR-01-ES-002 §4 y CAR-01-ES-003 §3.2).

Nadie trabaja en faena sin estar habilitado, y la app no deja anotarlo. Prevención de Riesgos de Visionaria mantiene la
matriz de habilitación en la Sala (con los datos personales) y publica en Entrada/Personal habilitado/ una lista sin
datos personales: una planilla con las hojas «Habilitados» (id · nombre · empresa · cargo · zonas · tareas_habilitadas ·
vigente_hasta · estado · motivo_bloqueo · actualizado) y «Vehículos» (patente · tipo · empresa · zonas · vigente_hasta ·
estado · motivo_bloqueo · actualizado). El id es interno: nunca un RUT.

El servicio:
- lee la lista vigente, la valida y guarda cada versión (de solo agregar: `personal_versiones`, `habilitaciones`,
  `vehiculos`; `trabajadores` es la vista de la última versión);
- calcula el estado de cada uno: «Bloqueado» si la lista lo bloquea, si venció su vigencia o si su empresa no está
  autorizada (con un motivo genérico); «Por vencer» con 30 días o menos; si no, «Habilitado»;
- publica en el Núcleo `habilitados.json`, lo único que llega a la app: nombre, empresa, cargo, zonas, tareas, vigencia y
  estado (el motivo genérico solo para el personal propio; la Intranet y la app lo filtran por rol);
- avisa por correo INT a «personal» (gestión y personas, nunca externos): vencimientos a 30, 15 y 7 días, bloqueos, y
  la lista sin publicar por más de 7 días;
- recibe la asistencia en faena que deja la app (cola `asistencia`): solo con habilitados de la empresa del registro;
- cruza cada mes a quien estuvo en faena con el F-30-1 de su empresa (lista por empresa y mes en
  Entrada/Personal habilitado/F30-1/, con el mismo id interno y sin RUT).
"""
import datetime
import hashlib
import json
import logging
import re

from psycopg.types.json import Jsonb

from . import comunicaciones, correo, entrada, seguro
from .dropbox import DropboxError

log = logging.getLogger('parte.personal')
TAREAS = ['Trabajo en altura', 'Trabajo eléctrico (licencia SEC)', 'Operador de camión pluma', 'Operador de plataforma o canastillo',
          'Señalero o banderillero', 'Conducción de vehículos', 'Excavación', 'Espacio confinado']
MOTIVOS = ['Documentación pendiente', 'Requisito vencido', 'Empresa no autorizada', 'Retirado del contrato']
UMBRALES = (30, 15, 7)
RUT = re.compile(r'^\d{1,2}\.?\d{3}\.?\d{3}-?[\dkK]$')
RUT_EN_TEXTO = re.compile(r'\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b')
ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{1,30}$')
PATENTE = re.compile(r'^[A-Z0-9]{4,8}(-[A-Z0-9]{1,2})?$')
COLS_H = ['id', 'nombre', 'empresa', 'cargo', 'zonas', 'tareas_habilitadas', 'vigente_hasta', 'estado', 'motivo_bloqueo', 'actualizado']
COLS_V = ['patente', 'tipo', 'empresa', 'zonas', 'vigente_hasta', 'estado', 'motivo_bloqueo', 'actualizado']


class PersonalError(ValueError):
    pass


def config():
    p = correo.proyecto() or {}
    c = p.get('personal') or {}
    return {'carpeta': str(c.get('carpeta') or '').rstrip('/'), 'prefijo': c.get('prefijo') or 'CAR-12-RG-001_Extracto_habilitados_',
            # Nombre resuelto en el traspaso v7 (§3.2): extracto sin RUT del registro de personal CAR-12-RG-001.
            'contiene': c.get('contiene') or None, 'f30': str(c.get('f30') or '').rstrip('/'),
            'cola': str(c.get('cola_asistencia') or '').rstrip('/'), 'estado': str((p.get('entrada') or {}).get('estado') or '').rstrip('/'),
            # Empresas autorizadas por COAR (cl. 27.1; GGCA-072/26), con su alcance. Una empresa sin autorización no aparece.
            'empresas': {e['empresa']: e for e in c.get('empresas') or []}, 'zonas': list(c.get('zonas') or [])}


def empresa_carpeta(empresa):
    """La empresa como nombre de carpeta (igual que en la Intranet): sin tildes, letras, dígitos y guiones."""
    import unicodedata
    t = ''.join(c for c in unicodedata.normalize('NFD', str(empresa)) if unicodedata.category(c) != 'Mn')
    return re.sub(r'[^A-Za-z0-9]+', '-', t).strip('-')


def _lista(v):
    return [x.strip() for x in re.split(r'[;,]', entrada._texto(v) or '') if x.strip()]


def _fecha(v, campo, fila, hoja):
    if v in (None, ''):
        raise PersonalError('%s, fila %d: falta «%s».' % (hoja, fila, campo))
    try:
        return entrada._fecha_excel(v)
    except entrada.EntradaError:
        raise PersonalError('%s, fila %d: «%s» no es una fecha válida.' % (hoja, fila, campo))


def _comun(f, n, hoja, cfg):
    empresa = entrada._texto(f['empresa'])
    if not empresa:
        raise PersonalError('%s, fila %d: falta la empresa.' % (hoja, n))
    zonas = _lista(f['zonas'])
    if not zonas or (cfg['zonas'] and any(z not in cfg['zonas'] for z in zonas)):
        raise PersonalError('%s, fila %d: las zonas deben ser de %s.' % (hoja, n, ', '.join(cfg['zonas'])))
    estado = entrada._texto(f['estado'])
    if estado not in ('Habilitado', 'Bloqueado'):
        raise PersonalError('%s, fila %d: «estado» es Habilitado o Bloqueado.' % (hoja, n))
    motivo = entrada._texto(f['motivo_bloqueo'])
    if estado == 'Bloqueado' and motivo not in MOTIVOS:
        raise PersonalError('%s, fila %d: un bloqueo lleva un motivo genérico (%s).' % (hoja, n, ', '.join(MOTIVOS)))
    return {'empresa': empresa, 'zonas': zonas, 'estado_lista': estado, 'motivo_lista': motivo if estado == 'Bloqueado' else None,
            'vigente_hasta': _fecha(f['vigente_hasta'], 'vigente_hasta', n, hoja).isoformat(),
            'actualizado': _fecha(f['actualizado'], 'actualizado', n, hoja).isoformat()}


def leer_lista(datos, cfg):
    """(habilitados, vehículos) de la planilla, validados."""
    hojas = entrada.leer_xlsx(datos)
    nombre_v = 'Vehículos' if 'Vehículos' in hojas else 'Vehiculos'
    trabajadores, vistos = [], set()
    for f in entrada.tabla(hojas, 'Habilitados', COLS_H):
        n = f['_fila']
        ident = entrada._texto(f['id'])
        if not ident or RUT.match(ident) or not ID.match(ident):
            raise PersonalError('Habilitados, fila %d: el id debe ser interno, nunca un RUT.' % n)
        if ident in vistos:
            raise PersonalError('Habilitados, fila %d: el id %s está repetido.' % (n, ident))
        vistos.add(ident)
        nombre = entrada._texto(f['nombre'])
        if not nombre:
            raise PersonalError('Habilitados, fila %d: falta el nombre.' % n)
        if RUT_EN_TEXTO.search(nombre) or RUT_EN_TEXTO.search(entrada._texto(f['cargo']) or ''):
            raise PersonalError('Habilitados, fila %d: el nombre o el cargo traen un RUT; la lista publicada no lleva RUT.' % n)
        tareas = _lista(f['tareas_habilitadas'])
        malas = [t for t in tareas if t not in TAREAS]
        if malas:
            raise PersonalError('Habilitados, fila %d: tareas que no están en la lista: %s.' % (n, ', '.join(malas)))
        trabajadores.append({'id': ident, 'nombre': nombre[:120], 'cargo': (entrada._texto(f['cargo']) or '')[:120], 'tareas': tareas,
                             **_comun(f, n, 'Habilitados', cfg)})
    vehiculos, patentes = [], set()
    if nombre_v in hojas:
        for f in entrada.tabla(hojas, nombre_v, COLS_V):
            n = f['_fila']
            patente = (entrada._texto(f['patente']) or '').upper().replace(' ', '')
            if not PATENTE.match(patente) or patente in patentes:
                raise PersonalError('Vehículos, fila %d: la patente %r no es válida o está repetida.' % (n, patente))
            patentes.add(patente)
            vehiculos.append({'patente': patente, 'tipo': (entrada._texto(f['tipo']) or '')[:80], **_comun(f, n, 'Vehículos', cfg)})
    return trabajadores, vehiculos


def estado_efectivo(r, hoy, empresas):
    """(estado, motivo genérico) de un trabajador o vehículo, hoy."""
    if empresas and r['empresa'] not in empresas:
        return 'Bloqueado', 'Empresa no autorizada'
    if r['estado_lista'] == 'Bloqueado':
        return 'Bloqueado', r['motivo_lista']
    vence = datetime.date.fromisoformat(r['vigente_hasta'])
    if vence < hoy:
        return 'Bloqueado', 'Requisito vencido'
    if (vence - hoy).days <= 30:
        return 'Por vencer', None
    return 'Habilitado', None


def publicable(trabajadores, vehiculos, hoy, empresas, origen):
    """Lo que llega al Núcleo (y de ahí a la app): sin datos personales más allá de nombre, empresa, cargo, tareas y
    vigencia (ES-002 §4.6)."""
    def uno(r, extra):
        estado, motivo = estado_efectivo(r, hoy, empresas)
        return {**extra, 'empresa': r['empresa'], 'zonas': r['zonas'], 'vigente_hasta': r['vigente_hasta'], 'estado': estado, 'motivo': motivo}
    return {'trabajadores': [uno(t, {'id': t['id'], 'nombre': t['nombre'], 'cargo': t['cargo'], 'tareas': t['tareas']}) for t in trabajadores],
            'vehiculos': [uno(v, {'patente': v['patente'], 'tipo': v['tipo']}) for v in vehiculos],
            'empresas': sorted(empresas), 'calculado': hoy.isoformat(), 'origen': origen}


def guardar_version(conn, archivo, contenido_hash, trabajadores, vehiculos):
    """Guarda la versión si es nueva. Devuelve su id, o None si ya estaba. No hace commit."""
    if conn.execute('SELECT 1 FROM personal_versiones WHERE content_hash=%s', (contenido_hash,)).fetchone():
        return None
    m = re.search(r'_(\d{4}-\d{2}-\d{2})\.xlsx$', archivo)
    v = conn.execute('INSERT INTO personal_versiones (content_hash, archivo, publicada) VALUES (%s,%s,%s) RETURNING id',
                     (contenido_hash, archivo, m.group(1) if m else None)).fetchone()['id']
    for t in trabajadores:
        conn.execute('''INSERT INTO habilitaciones (version_id, trabajador_id, nombre, empresa, cargo, zonas, tareas, vigente_hasta, estado, motivo, actualizado)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)''',
                     (v, t['id'], t['nombre'], t['empresa'], t['cargo'], Jsonb(t['zonas']), Jsonb(t['tareas']), t['vigente_hasta'],
                      t['estado_lista'], t['motivo_lista'], t['actualizado']))
    for x in vehiculos:
        conn.execute('''INSERT INTO vehiculos (version_id, patente, tipo, empresa, zonas, vigente_hasta, estado, motivo, actualizado)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)''',
                     (v, x['patente'], x['tipo'], x['empresa'], Jsonb(x['zonas']), x['vigente_hasta'], x['estado_lista'], x['motivo_lista'], x['actualizado']))
    return v


def registrar_empresas(conn, empresas):
    """Las empresas autorizadas de proyecto.json, con su alcance; una fila nueva solo cuando cambia algo."""
    for nombre, e in empresas.items():
        datos = {k: e.get(k) for k in ('empresa', 'alcance', 'autorizacion', 'desde')}
        huella = hashlib.sha256(json.dumps(datos, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        conn.execute('''INSERT INTO empresas_autorizadas (empresa, datos, huella) VALUES (%s,%s,%s)
                        ON CONFLICT (huella) DO NOTHING''', (nombre, Jsonb(datos), huella))


def _ultima(conn):
    v = conn.execute('SELECT id, archivo, publicada, leido_en FROM personal_versiones ORDER BY id DESC LIMIT 1').fetchone()
    if not v:
        return None, [], []
    h = conn.execute('SELECT * FROM habilitaciones WHERE version_id=%s ORDER BY trabajador_id', (v['id'],)).fetchall()
    x = conn.execute('SELECT * FROM vehiculos WHERE version_id=%s ORDER BY patente', (v['id'],)).fetchall()
    trab = [{'id': r['trabajador_id'], 'nombre': r['nombre'], 'empresa': r['empresa'], 'cargo': r['cargo'], 'zonas': r['zonas'], 'tareas': r['tareas'],
             'vigente_hasta': r['vigente_hasta'].isoformat(), 'estado_lista': r['estado'], 'motivo_lista': r['motivo']} for r in h]
    veh = [{'patente': r['patente'], 'tipo': r['tipo'], 'empresa': r['empresa'], 'zonas': r['zonas'], 'vigente_hasta': r['vigente_hasta'].isoformat(),
            'estado_lista': r['estado'], 'motivo_lista': r['motivo']} for r in x]
    return v, trab, veh


# --- Avisos ----------------------------------------------------------------------------------------------------------

def _enviar(conn, tema, descripcion, texto, evento):
    if correo.proyecto() is None:
        return None
    destinatarios = correo.destinatarios('personal') or correo.destinatarios('fallas')
    try:
        if correo.codificacion():
            return correo.enviar(conn, 'INT', tema, destinatarios, texto, evento, descripcion=descripcion)
        return correo.enviar(conn, 'INT', descripcion.upper(), destinatarios, texto, evento)
    except Exception:
        conn.rollback()
        log.exception('No se pudo enviar el aviso de personal.')
        return 'error'


def avisos(conn, hoy=None, cfg=None):
    """Vencimientos a 30, 15 y 7 días y bloqueos (uno por persona o vehículo, umbral y vigencia), en un solo correo por
    día; y la lista sin publicar por más de 7 días. Devuelve las claves avisadas."""
    cfg = cfg or config()
    hoy = hoy or comunicaciones.hoy_chile()
    v, trab, veh = _ultima(conn)
    if not v:
        return []
    nuevos = []
    for r, quien in [(t, '%s (%s, %s)' % (t['nombre'], t['empresa'], t['id'])) for t in trab] + [(x, 'vehículo %s (%s)' % (x['patente'], x['empresa'])) for x in veh]:
        estado, motivo = estado_efectivo(r, hoy, cfg['empresas'])
        dias = (datetime.date.fromisoformat(r['vigente_hasta']) - hoy).days
        clave_base = '%s:%s' % (r.get('id') or r.get('patente'), r['vigente_hasta'])
        if estado == 'Bloqueado':
            nuevos.append(('bloqueo:%s:%s' % (clave_base, motivo), '%s: bloqueado (%s).' % (quien, motivo)))
        else:
            for u in sorted(UMBRALES):                    # el umbral más cercano que ya se cumple
                if dias <= u:
                    nuevos.append(('vence%d:%s' % (u, clave_base), '%s: vence el %s (en %d días).' % (quien, datetime.date.fromisoformat(r['vigente_hasta']).strftime('%d-%m-%Y'), dias)))
                    break
    pendientes = [(k, t) for k, t in nuevos if not conn.execute('SELECT 1 FROM personal_avisos WHERE clave=%s', (k,)).fetchone()]
    avisadas = []
    if pendientes:
        texto = ('Personal habilitado: novedades de hoy.\n%s\n\nUn trabajador bloqueado no puede elegirse en la asistencia. '
                 'Prevención actualiza la matriz en la Sala y publica la lista de nuevo.' % '\n'.join('- ' + t for _, t in pendientes))
        r = _enviar(conn, 'Personal', 'Habilitación: %d novedades' % len(pendientes), texto, 'personal:%s' % hoy.isoformat())
        for k, _ in pendientes:
            conn.execute('INSERT INTO personal_avisos (clave, resultado) VALUES (%s,%s) ON CONFLICT DO NOTHING', (k, r))
            avisadas.append(k)
    leido = v['publicada'] or v['leido_en'].astimezone(comunicaciones.CHILE).date()
    if (hoy - leido).days > 7:
        k = 'sin_publicar:%s' % v['id']
        if not conn.execute('SELECT 1 FROM personal_avisos WHERE clave=%s', (k,)).fetchone():
            r = _enviar(conn, 'Personal', 'Lista de habilitados sin publicar', 'La lista de habilitados no se publica desde el %s (%s). '
                        'Prevención la publica cada vez que cambia algo y al menos una vez por semana (ES-002 §4.7).' % (leido.strftime('%d-%m-%Y'), v['archivo']),
                        'personal-sin-publicar:%s' % v['id'])
            conn.execute('INSERT INTO personal_avisos (clave, resultado) VALUES (%s,%s) ON CONFLICT DO NOTHING', (k, r))
            avisadas.append(k)
    conn.commit()
    return avisadas


# --- Asistencia en faena ---------------------------------------------------------------------------------------------

def validar_asistencia(r, trab, hoy_lista, cfg):
    """El registro normalizado, o PersonalError. Solo trabajadores habilitados (o por vencer) de la empresa del registro."""
    if not isinstance(r, dict) or r.get('version') != 1 or not isinstance(r.get('id'), str) or not re.match(r'^[A-Za-z0-9-]{8,64}$', r['id']):
        raise PersonalError('Registro de asistencia no reconocido.')
    empresa = str(r.get('empresa') or '')
    if cfg['empresas'] and empresa not in cfg['empresas']:
        raise PersonalError('La empresa %r no está autorizada.' % empresa)
    zona = str(r.get('zona') or '')
    try:
        momento = datetime.datetime.fromisoformat(str(r.get('momento')).replace('Z', '+00:00'))
    except ValueError:
        raise PersonalError('Falta la hora de la asistencia.')
    ids = r.get('trabajadores')
    if not isinstance(ids, list) or not ids or len(ids) > 200:
        raise PersonalError('La asistencia no trae trabajadores.')
    por_id = {t['id']: t for t in trab}
    rechazados = []
    for i in ids:
        t = por_id.get(i)
        estado = estado_efectivo(t, momento.astimezone(comunicaciones.CHILE).date(), cfg['empresas'])[0] if t else 'Desconocido'
        if not t or t['empresa'] != empresa or zona not in t['zonas'] or estado == 'Bloqueado':
            rechazados.append(i)
    if rechazados:
        raise PersonalError('No habilitados para esta empresa y zona: %s.' % ', '.join(map(str, rechazados)))
    gps = r.get('gps') if isinstance(r.get('gps'), dict) else None
    return {'id': r['id'], 'empresa': empresa, 'zona': zona, 'ubicacion': (str(r.get('ubicacion') or '') or None), 'momento': momento,
            'trabajadores': ids, 'registrado_por': str(r.get('registrado_por') or '').lower()[:200],
            'gps': {k: gps.get(k) for k in ('lat', 'lon', 'accuracy')} if gps else None, 'piloto': bool(r.get('piloto'))}


def ingestar_asistencia(dbx, conn, cfg=None):
    cfg = cfg or config()
    if not cfg['cola']:
        return 0
    v, trab, _ = _ultima(conn)
    n = 0
    try:
        entradas = dbx.listar(cfg['cola'], recursivo=True)
    except DropboxError as e:
        if e.es('not_found'):
            return 0
        raise
    for e in sorted((x for x in entradas if x['.tag'] == 'file' and x['name'].endswith('.json')
                     and '/procesados/' not in x['path_lower'] and '/rechazados/' not in x['path_lower']), key=lambda x: x['name']):
        motivo = None
        try:
            datos = seguro.descargar_json(dbx, e)
            if not v:
                raise PersonalError('Todavía no hay una lista de habilitados publicada.')
            r = validar_asistencia(json.loads(datos.decode('utf-8')), trab, None, cfg)
            # La carpeta dice de qué zona y empresa es (el servidor solo deja a un externo escribir en la suya).
            partes = dbx.logica(e['path_display'])[len(cfg['cola']) + 1:].split('/')
            if partes and partes[0] == '_PILOTO':
                partes = partes[1:]
            if len(partes) != 3 or partes[0] != r['zona'] or partes[1] != empresa_carpeta(r['empresa']):
                raise PersonalError('El registro no corresponde a la carpeta de su zona y empresa.')
            seguro.autor(dbx, datos, r['registrado_por'], r['empresa'])
            conn.execute('''INSERT INTO asistencias (id, empresa, zona, ubicacion, momento, trabajadores, registrado_por, gps, piloto, version_id)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING''',
                         (r['id'], r['empresa'], r['zona'], r['ubicacion'], r['momento'], Jsonb(r['trabajadores']), r['registrado_por'],
                          Jsonb(r['gps']) if r['gps'] else None, r['piloto'], v['id']))
            conn.commit()
            n += 1
        except (ValueError, UnicodeDecodeError, RecursionError) as err:
            conn.rollback()
            motivo = str(err) if isinstance(err, (PersonalError, seguro.RegistroInseguro)) else 'El archivo no es un JSON válido.'
            log.warning('Asistencia: %s rechazada: %s', e['name'], motivo)
        except DropboxError:
            conn.rollback()
            raise
        except Exception as err:           # un archivo que no se puede procesar no debe detener la cola para siempre
            conn.rollback()
            log.exception('Asistencia: %s no se pudo procesar.', e['name'])
            motivo = 'El registro no se pudo procesar (%s).' % type(err).__name__
        carpeta = e['path_display'].rsplit('/', 1)[0]
        destino = 'rechazados' if motivo else 'procesados'
        if motivo:
            dbx.subir('%s/%s/%s.resultado.json' % (carpeta, destino, e['name'][:-5]), json.dumps({'estado': 'rechazado', 'motivo': motivo}, ensure_ascii=False).encode(), 'overwrite', sobrescribir=True)
        dbx.mover(e['path_display'], '%s/%s/%s' % (carpeta, destino, e['name']))
    return n


# --- Cruce mensual con el F-30-1 ---------------------------------------------------------------------------------------

def cruce_f30(conn, mes, listas):
    """Quién estuvo en faena en el mes (AAAA-MM) y no aparece en el F-30-1 de su empresa. listas: {empresa: set(ids)};
    una empresa sin lista queda como «falta el F-30-1». Devuelve {'faltan': {empresa: [ids]}, 'sin_lista': [empresas]}."""
    filas = conn.execute("SELECT empresa, trabajadores FROM asistencias WHERE to_char(momento AT TIME ZONE 'America/Santiago', 'YYYY-MM') = %s AND NOT piloto", (mes,)).fetchall()
    en_faena = {}
    for f in filas:
        en_faena.setdefault(f['empresa'], set()).update(f['trabajadores'])
    faltan, sin_lista = {}, []
    for empresa, ids in sorted(en_faena.items()):
        if empresa not in listas:
            sin_lista.append(empresa)
            continue
        fuera = sorted(ids - listas[empresa])
        if fuera:
            faltan[empresa] = fuera
    return {'faltan': faltan, 'sin_lista': sin_lista}


def leer_f30(dbx, cfg, mes):
    """{empresa: set(ids)} de las listas del F-30-1 del mes (un .xlsx por empresa con «_F30-1_<AAAA-MM>» en el nombre,
    hoja con columnas id y nombre)."""
    out = {}
    try:
        entradas = dbx.listar(cfg['f30'])
    except DropboxError as e:
        if e.es('not_found'):
            return out
        raise
    for e in entradas:
        if e['.tag'] != 'file' or ('_F30-1_%s' % mes) not in e['name'] or not e['name'].lower().endswith('.xlsx'):
            continue
        hojas = entrada.leer_xlsx(dbx.descargar(e['path_display'])[0])
        filas = entrada.tabla(hojas, next(iter(hojas)), ['empresa', 'id'])
        for f in filas:
            out.setdefault(entrada._texto(f['empresa']), set()).add(entrada._texto(f['id']))
    return out


def aviso_f30(dbx, conn, hoy=None, cfg=None):
    """Del día 1 al 3 hábil del mes (antes del estado de pago), el cruce del mes anterior. Una vez por mes, cuando ya
    están todas las listas o el último de esos días. Devuelve el resultado o None."""
    from . import plazos
    cfg = cfg or config()
    if not cfg['f30']:
        return None
    hoy = hoy or comunicaciones.hoy_chile()
    feriados = comunicaciones.config()['feriados']
    tercero = plazos.enesimo_habil_del_mes(hoy.year, hoy.month, 3, feriados)
    if hoy > tercero or not feriados.habil(hoy):
        return None
    mes = (hoy.replace(day=1) - datetime.timedelta(days=1)).strftime('%Y-%m')
    clave = 'f30:%s' % mes
    if conn.execute('SELECT 1 FROM personal_avisos WHERE clave=%s', (clave,)).fetchone():
        return None
    r = cruce_f30(conn, mes, leer_f30(dbx, cfg, mes))
    if r['sin_lista'] and hoy < tercero:
        return None                                          # se espera a que Prevención publique todas, hasta el tercer día hábil
    lineas = ['- %s: %s' % (e, ', '.join(ids)) for e, ids in r['faltan'].items()] + ['- %s: falta el F-30-1 de %s' % (e, mes) for e in r['sin_lista']]
    texto = ('Cruce del F-30-1 de %s con la asistencia en faena (ES-002 §4.5; cl. 21.2.1 b: 3 UF por trabajador).\n%s\n\n'
             'Se resuelve antes de presentar el estado de pago.' % (mes, '\n'.join(lineas) if lineas else 'Todos los que estuvieron en faena aparecen en el F-30-1 de su empresa.'))
    resultado = _enviar(conn, 'Estado de pago', 'Cruce F-30-1 de %s: %s' % (mes, 'revisar' if lineas else 'sin diferencias'), texto, clave)
    conn.execute('INSERT INTO personal_avisos (clave, resultado, detalle) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING', (clave, resultado, Jsonb(r)))
    conn.commit()
    return r


# --- Ciclo ----------------------------------------------------------------------------------------------------------------

def publicar(dbx, conn, cfg=None, hoy=None):
    """Lee la lista vigente, guarda la versión si es nueva y publica habilitados.json con los estados de hoy."""
    cfg = cfg or config()
    if not cfg['carpeta'] or not cfg['estado']:
        return None
    hoy = hoy or comunicaciones.hoy_chile()
    registrar_empresas(conn, cfg['empresas'])
    try:
        e = entrada.vigente(dbx, cfg['carpeta'], cfg['prefijo'], cfg['contiene'])
        if not conn.execute('SELECT 1 FROM personal_versiones WHERE content_hash=%s', (e.get('content_hash') or e['id'],)).fetchone():
            trabajadores, vehiculos = leer_lista(dbx.descargar(e['path_display'])[0], cfg)
            guardar_version(conn, e['name'], e.get('content_hash') or e['id'], trabajadores, vehiculos)
        conn.commit()
    except (PersonalError, entrada.EntradaError) as err:
        conn.rollback()
        log.warning('Personal habilitado: %s', err)
        k = 'lista:%s' % hashlib.sha256(str(err).encode()).hexdigest()[:16]
        if not conn.execute('SELECT 1 FROM personal_avisos WHERE clave=%s', (k,)).fetchone():
            correo.avisar_falla(conn, 'PERSONAL HABILITADO', '%s\n\nSigue valiendo la última lista buena.' % err)
            conn.execute('INSERT INTO personal_avisos (clave) VALUES (%s) ON CONFLICT DO NOTHING', (k,))
            conn.commit()
    v, trab, veh = _ultima(conn)
    if not v:
        return None
    cuerpo = publicable(trab, veh, hoy, cfg['empresas'], {'archivo': v['archivo'], 'publicada': (v['publicada'] or v['leido_en'].date()).isoformat()})
    huella = hashlib.sha256(json.dumps(cuerpo, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    ruta = '%s/habilitados.json' % cfg['estado']
    try:
        previo = json.loads(dbx.descargar(ruta)[0].decode('utf-8'))
        if previo.get('huella') == huella:
            return cuerpo
    except (DropboxError, ValueError):
        pass
    dbx.subir(ruta, json.dumps({**cuerpo, 'huella': huella}, ensure_ascii=False, indent=1).encode('utf-8'), 'overwrite', sobrescribir=True)
    return cuerpo


def resumen_panel(conn, cfg=None, hoy=None):
    """Para el panel: habilitados, por vencer y bloqueados por empresa y por frente; vehículos; y el último cruce F-30-1.
    Solo cuentas (sin nombres)."""
    cfg = cfg or config()
    if not cfg['carpeta']:
        return None
    hoy = hoy or comunicaciones.hoy_chile()
    v, trab, veh = _ultima(conn)
    if not v:
        return {'lista': None, 'por_empresa': [], 'por_zona': [], 'vehiculos': {}, 'f30': None}
    cuenta_e, cuenta_z, vehic = {}, {}, {}
    for t in trab:
        estado = estado_efectivo(t, hoy, cfg['empresas'])[0]
        cuenta_e.setdefault(t['empresa'], {'Habilitado': 0, 'Por vencer': 0, 'Bloqueado': 0})[estado] += 1
        for z in t['zonas']:
            cuenta_z.setdefault(z, {'Habilitado': 0, 'Por vencer': 0, 'Bloqueado': 0})[estado] += 1
    for x in veh:
        vehic.setdefault(estado_efectivo(x, hoy, cfg['empresas'])[0], 0)
        vehic[estado_efectivo(x, hoy, cfg['empresas'])[0]] += 1
    f30 = conn.execute("SELECT clave, detalle, enviado_en FROM personal_avisos WHERE clave LIKE 'f30:%%' ORDER BY clave DESC LIMIT 1").fetchone()
    publicada = v['publicada'] or v['leido_en'].astimezone(comunicaciones.CHILE).date()
    return {'lista': {'archivo': v['archivo'], 'publicada': publicada.isoformat(), 'dias': (hoy - publicada).days},
            'por_empresa': [{'empresa': k, **c} for k, c in sorted(cuenta_e.items())],
            'por_zona': [{'zona': k, **c} for k, c in sorted(cuenta_z.items())], 'vehiculos': vehic,
            'f30': {'mes': f30['clave'][4:], 'faltan': {e: len(ids) for e, ids in (f30['detalle'] or {}).get('faltan', {}).items()},
                    'sin_lista': (f30['detalle'] or {}).get('sin_lista', [])} if f30 else None}


def pasada(dbx, conn):
    cfg = config()
    if not cfg['carpeta']:
        return
    publicar(dbx, conn, cfg)
    ingestar_asistencia(dbx, conn, cfg)
    avisos(conn, cfg=cfg)
    aviso_f30(dbx, conn, cfg=cfg)
