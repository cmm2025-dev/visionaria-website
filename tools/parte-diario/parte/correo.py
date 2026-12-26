"""Correos del contrato (directriz DIR-P07): el único lugar donde se arma un asunto y se envía un correo.

Todo correo del contrato lleva el asunto [licitación][proyecto][TIPO][TEMA]. El prefijo sale de proyecto.json, no del
código, para que otro proyecto de Operaciones use su propio ID y nombre. Cada envío, enviado o no, queda en la tabla
«correos»: nada se borra.

La app solo escribe al equipo: un correo CL o EXT, o con un destinatario fuera de los dominios internos, no se envía
y queda registrado como rechazado. Sin PARTE_RESEND_API_KEY o sin destinatarios para el rol, no se envía nada y el
servicio sigue igual (queda registrado como «sin_configurar»).

Codificación del asunto: con el bloque «asunto» en proyecto.json (Costa Arauco, CAR-01-ES-003 §3.5) el asunto es
[CONTRATO][proyecto][TIPO][Tema] Descripción · Folio, con el contrato que rige en la fecha (la referencia de la
licitación hasta la firma, el número del contrato desde ella), el tema tomado de un catálogo y el folio del libro al
final. Sin ese bloque, el formato de la DIR-P07 (DPR) no cambia."""
import datetime
import functools
import hashlib
import json
import logging
import os
import re
import unicodedata
import urllib.error
import urllib.request

log = logging.getLogger('parte.correo')
TIPOS = ('INT', 'CL', 'EXT')
# Lo que no puede ir en un correo de la app: montos, RUT y teléfonos. Nombre, rol y comuna sí.
PROHIBIDO = [(re.compile(r'\$\s?\d|\b(?:CLP|UF)\s?\d', re.I), 'montos'),
             (re.compile(r'\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b'), 'RUT'),
             (re.compile(r'(?:\+?56\s?)?9\s?\d{4}\s?\d{4}\b'), 'teléfonos')]


@functools.lru_cache(maxsize=1)
def proyecto():
    """La configuración del proyecto (proyecto.json). None si no existe: los correos quedan desactivados."""
    ruta = os.environ.get('PARTE_PROYECTO') or '/etc/parte-diario/proyecto.json'
    if not os.path.isfile(ruta):
        return None
    with open(ruta, encoding='utf-8') as f:
        p = json.load(f)
    for campo in ('licitacion', 'nombre'):
        if not str(p.get(campo) or '').strip():
            raise ValueError('proyecto.json: falta «%s».' % campo)
    return p


def _requiere_proyecto():
    p = proyecto()
    if p is None:
        raise ValueError('Falta proyecto.json: sin él no se puede armar el asunto de un correo del contrato.')
    return p


def tema_normalizado(tema):
    """Mayúsculas, sin tildes ni corchetes, un solo espacio entre palabras (como «INTEGRACION HANWHA»)."""
    sin_tildes = ''.join(c for c in unicodedata.normalize('NFD', str(tema or '')) if unicodedata.category(c) != 'Mn')
    return re.sub(r'\s+', ' ', sin_tildes.replace('[', ' ').replace(']', ' ')).strip().upper()


def codificacion():
    """El bloque «asunto» de proyecto.json (§3.5 de Costa Arauco), o None para el formato de la DIR-P07."""
    return (proyecto() or {}).get('asunto') or None


def _sin_tildes(t):
    return ''.join(c for c in unicodedata.normalize('NFD', str(t or '')) if unicodedata.category(c) != 'Mn').lower().strip()


def tema_del_catalogo(tema):
    """El tema tal como lo escribe el catálogo («energia» → «Energía»), o None si no está."""
    for t in (codificacion() or {}).get('temas') or []:
        if _sin_tildes(t) == _sin_tildes(tema):
            return t
    return None


def contrato_vigente(fecha=None):
    """La referencia del bloque CONTRATO en una fecha: la de la licitación hasta la firma, la del contrato desde ella."""
    if fecha is None:
        try:
            from zoneinfo import ZoneInfo
            fecha = datetime.datetime.now(ZoneInfo('America/Santiago')).date()
        except Exception:
            fecha = datetime.date.today()
    for c in (codificacion() or {}).get('contrato') or []:
        desde = datetime.date.fromisoformat(c['desde']) if c.get('desde') else datetime.date.min
        hasta = datetime.date.fromisoformat(c['hasta']) if c.get('hasta') else datetime.date.max
        if desde <= fecha <= hasta:
            return c['valor']
    raise ValueError('proyecto.json: ninguna referencia de contrato rige el %s.' % fecha.isoformat())


def _texto_asunto(t):
    return re.sub(r'\s+', ' ', str(t or '').replace('[', '(').replace(']', ')')).strip()


def _asunto_codificado(p, tipo, tema, descripcion, folio, fecha):
    maximo = int(p.get('asunto_max') or 160)
    canon = tema_del_catalogo(tema)
    if canon is None:
        # Un tema fuera del catálogo va como «Otro» y su texto pasa a la descripción (queda para revisión).
        canon, descripcion = 'Otro', ' '.join(x for x in (_texto_asunto(tema), _texto_asunto(descripcion)) if x)
    prefijo = '[%s][%s][%s][%s]' % (contrato_vigente(fecha), p['nombre'], tipo, canon)
    final = ' · %s' % folio if folio else ''
    texto = _texto_asunto(descripcion)
    cabe = maximo - len(prefijo) - len(final) - 1
    if len(texto) > cabe:
        texto = texto[:max(cabe, 0)].rstrip()
    return (prefijo + (' ' + texto if texto else '') + final).strip()


def leer_asunto(asunto_recibido):
    """Lee un asunto con la codificación del proyecto, sin los prefijos de respuesta y reenvío. None si no la sigue.
    Devuelve {contrato, tipo, tema, tema_valido, descripcion, folio}."""
    c = codificacion()
    if not c:
        return None
    prefijos = [x.lower() for x in c.get('prefijos_respuesta') or ['RE:', 'RV:', 'FW:', 'FWD:', 'TR:']]
    t = str(asunto_recibido or '').strip()
    cambio = True
    while cambio:
        cambio = False
        for x in prefijos:
            if t.lower().startswith(x):
                t, cambio = t[len(x):].strip(), True
    m = re.match(c['regex_asunto'], t)
    if not m:
        return None
    tema = tema_del_catalogo(m.group(3))
    return {'contrato': m.group(1), 'tipo': m.group(2), 'tema': tema or 'Otro', 'tema_valido': tema is not None,
            'descripcion': m.group(4) or '', 'folio': m.group(5)}


def asunto(tipo, tema, descripcion=None, folio=None, fecha=None):
    """[licitación][proyecto][TIPO][TEMA]. Si no cabe en el máximo, se recorta el tema; el prefijo, nunca.
    Con la codificación del proyecto (§3.5): [CONTRATO][proyecto][TIPO][Tema] Descripción · Folio."""
    if tipo not in TIPOS:
        raise ValueError('Tipo de correo «%s» no válido: debe ser INT, CL o EXT.' % tipo)
    p = _requiere_proyecto()
    if codificacion():
        return _asunto_codificado(p, tipo, tema, descripcion, folio, fecha)
    maximo = int(p.get('asunto_max') or 120)
    prefijo = '[%s][%s][%s]' % (p['licitacion'], p['nombre'], tipo)
    t = tema_normalizado(tema)
    if not t:
        raise ValueError('El tema del correo no puede quedar vacío.')
    cabe = maximo - len(prefijo) - 2
    if cabe < 10:
        raise ValueError('proyecto.json: el prefijo «%s» no deja espacio para el tema con asunto_max=%d.' % (prefijo, maximo))
    if len(t) > cabe:
        t = t[:cabe].rstrip()
    return '%s[%s]' % (prefijo, t)


def destinatarios(rol):
    """Los correos configurados para un rol (Administrador de Contrato, Directores, …) en proyecto.json."""
    p = proyecto() or {}
    return list((p.get('destinatarios') or {}).get(rol) or [])


def motivo_rechazo(tipo, para, cuerpo):
    """Por qué la app no puede enviar este correo, o None."""
    p = _requiere_proyecto()
    if tipo != 'INT':
        return 'La app solo envía correos internos (INT); un correo %s lo revisa y lo envía una persona.' % tipo
    dominios = [d.lower() for d in (p.get('dominios_internos') or [])]
    fuera = [x for x in para if not dominios or x.rsplit('@', 1)[-1].lower() not in dominios]
    if fuera:
        return 'Destinatarios fuera de los dominios internos: %s.' % ', '.join(fuera)
    for patron, que in PROHIBIDO:
        if patron.search(cuerpo):
            return 'El cuerpo trae %s, y los correos de la app no llevan montos ni datos personales.' % que
    return None


def transaccion_rota(conn):
    """Si la transacción de la conexión quedó abortada (un error de SQL): hay que deshacerla."""
    try:
        import psycopg
        return conn.info.transaction_status == psycopg.pq.TransactionStatus.INERROR
    except Exception:
        return False


def _omitir(texto):
    """El texto sin lo que un correo de la app no puede llevar (montos, RUT, teléfonos), y qué se omitió."""
    omitido = []
    for patron, que in PROHIBIDO:
        if patron.search(texto):
            omitido.append(que)
            # El monto completo, no solo su primer dígito.
            ancho = re.compile('(?:%s)[\\d.,]*' % patron.pattern, patron.flags) if que == 'montos' else patron
            texto = ancho.sub('[omitido]', texto)
    return texto, omitido


def _message_id(evento):
    dominio = (_requiere_proyecto().get('correo') or {}).get('remitente', 'visionaria.cl').rsplit('@', 1)[-1]
    return '<%s@%s>' % (hashlib.sha256(evento.encode('utf-8')).hexdigest()[:32], dominio)


def registrar(conn, evento, tipo, tema, asunto_final, para, estado, detalle=None, proveedor_id=None, texto=None):
    """texto: el cuerpo, solo cuando el envío falló, para reintentarlo (ver reintentar)."""
    conn.execute('''INSERT INTO correos (en_chile, evento, tipo, tema, asunto, para, estado, detalle, proveedor_id, texto)
                    VALUES (to_char(clock_timestamp() AT TIME ZONE 'America/Santiago', 'DD-MM-YYYY HH24:MI:SS'),
                            %s,%s,%s,%s,%s,%s,%s,%s,%s)''',
                 (evento, tipo, tema, asunto_final, list(para), estado, detalle, proveedor_id, texto))
    conn.commit()


def _post_resend(cuerpo_json, clave):
    req = urllib.request.Request('https://api.resend.com/emails', data=json.dumps(cuerpo_json).encode('utf-8'), method='POST',
                                 headers={'Authorization': 'Bearer ' + clave, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read() or b'{}')


def enviar(conn, tipo, tema, para, texto, evento, envio=_post_resend, descripcion=None, folio=None):
    """Arma el asunto, revisa el correo, lo envía y lo registra. Devuelve el estado: enviado, rechazado, sin_configurar o error.

    evento: clave estable del hecho (por ejemplo «falla-planilla:Tocopilla»). Los avisos del mismo hecho conservan el
    asunto y el hilo (Message-ID del primero, In-Reply-To/References en los siguientes)."""
    asunto_final = asunto(tipo, tema, descripcion, folio)
    para = [x.strip() for x in para if x and x.strip()]
    clave = os.environ.get('PARTE_RESEND_API_KEY') or ''
    remitente = (_requiere_proyecto().get('correo') or {}).get('remitente') or ''
    if not para or not clave or not remitente:
        falta = 'destinatarios' if not para else 'PARTE_RESEND_API_KEY' if not clave else 'remitente en proyecto.json'
        registrar(conn, evento, tipo, tema, asunto_final, para, 'sin_configurar', 'Falta ' + falta + '.')
        return 'sin_configurar'
    # Un aviso interno no se pierde por traer un monto, un RUT o un teléfono (por ejemplo, en el asunto de una carta): sale
    # sin ese dato y lo dice. Los correos de la app siguen sin llevarlos.
    if tipo == 'INT':
        texto, omitido = _omitir(texto)
        asunto_final, omitido_asunto = _omitir(asunto_final)
        if omitido or omitido_asunto:
            texto += '\n\nSe omitieron %s: los correos de la app no los llevan. El dato completo está en la Intranet.' % ', '.join(dict.fromkeys(omitido + omitido_asunto))
    motivo = motivo_rechazo(tipo, para, texto)
    if motivo:
        registrar(conn, evento, tipo, tema, asunto_final, para, 'rechazado', motivo)
        log.warning('Correo rechazado (%s): %s', asunto_final, motivo)
        return 'rechazado'
    raiz = _message_id(evento)
    previo = conn.execute("SELECT 1 FROM correos WHERE evento=%s AND estado='enviado' LIMIT 1", (evento,)).fetchone()
    cabeceras = {'In-Reply-To': raiz, 'References': raiz} if previo else {'Message-ID': raiz}
    try:
        r = envio({'from': remitente, 'to': para, 'subject': asunto_final, 'text': texto, 'headers': cabeceras}, clave)
    except (urllib.error.URLError, OSError, ValueError) as e:
        detalle = e.read().decode('utf-8', 'replace')[:300] if isinstance(e, urllib.error.HTTPError) else str(e)
        registrar(conn, evento, tipo, tema, asunto_final, para, 'error', detalle, texto=texto)
        log.error('No se pudo enviar el correo «%s»: %s', asunto_final, detalle)
        return 'error'
    registrar(conn, evento, tipo, tema, asunto_final, para, 'enviado', None, (r or {}).get('id'))
    log.info('Correo enviado: %s → %s', asunto_final, ', '.join(para))
    return 'enviado'


def reintentar(conn, envio=_post_resend, espera_min=15, dias=3, maximo=20):
    """Vuelve a enviar los avisos cuyo último intento falló (el proveedor de correo no respondió). Quien avisa anota el
    aviso como hecho aunque el envío falle, para no repetirlo; sin esto, un corte del correo lo perdía para siempre.
    Un intento cada `espera_min` minutos, durante `dias` días. Devuelve cuántos salieron."""
    clave = os.environ.get('PARTE_RESEND_API_KEY') or ''
    remitente = ((proyecto() or {}).get('correo') or {}).get('remitente') or ''
    if not clave or not remitente:
        return 0
    filas = conn.execute('''SELECT * FROM (SELECT DISTINCT ON (evento, asunto) * FROM correos WHERE en > now() - make_interval(days => %s)
                                           ORDER BY evento, asunto, id DESC) u
                            WHERE estado = 'error' AND texto IS NOT NULL AND en < now() - make_interval(mins => %s) ORDER BY id LIMIT %s''',
                         (dias, espera_min, maximo)).fetchall()
    conn.rollback()
    enviados = 0
    for f in filas:
        if motivo_rechazo(f['tipo'], f['para'], f['texto']):
            continue
        raiz = _message_id(f['evento'])
        previo = conn.execute("SELECT 1 FROM correos WHERE evento=%s AND estado='enviado' LIMIT 1", (f['evento'],)).fetchone()
        try:
            r = envio({'from': remitente, 'to': f['para'], 'subject': f['asunto'], 'text': f['texto'],
                       'headers': {'In-Reply-To': raiz, 'References': raiz} if previo else {'Message-ID': raiz}}, clave)
        except (urllib.error.URLError, OSError, ValueError) as e:
            detalle = e.read().decode('utf-8', 'replace')[:300] if isinstance(e, urllib.error.HTTPError) else str(e)
            registrar(conn, f['evento'], f['tipo'], f['tema'], f['asunto'], f['para'], 'error', 'Reintento: ' + detalle, texto=f['texto'])
            continue
        registrar(conn, f['evento'], f['tipo'], f['tema'], f['asunto'], f['para'], 'enviado', 'Reintento', (r or {}).get('id'))
        log.info('Correo enviado en el reintento: %s', f['asunto'])
        enviados += 1
    return enviados


def avisar_falla(conn, que, texto):
    """Correo 7 del inventario: una falla de sincronización o de escritura en una planilla, al rol «fallas»."""
    if proyecto() is None:
        return None
    try:
        return enviar(conn, 'INT', 'FALLA ' + que, destinatarios('fallas'),
                      texto + '\n\nAviso automático del servicio del parte diario. El detalle queda también en la carpeta AVISOS de la cola.',
                      'falla:' + tema_normalizado(que))
    except Exception:
        conn.rollback()
        log.exception('No se pudo procesar el correo de la falla.')
        return 'error'
