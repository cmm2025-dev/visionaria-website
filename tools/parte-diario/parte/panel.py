"""Resumen para el panel ejecutivo de la Intranet: el servicio lo envía; la base de datos nunca se publica.

Se manda en cada ciclo si algo cambió y, aunque no cambie nada, cada PARTE_PANEL_LATIDO_MIN minutos, para que el
panel sepa que el servicio sigue vivo. Sin PARTE_PANEL_URL y PARTE_PANEL_TOKEN no se envía nada."""
import datetime
import hashlib
import json
import logging
import os
import time
import urllib.error
import urllib.request

log = logging.getLogger('parte')


def resumen(conn):
    comunas = conn.execute('SELECT comuna, prefijo, planilla, generada_en, ultimo_aviso FROM comunas ORDER BY comuna').fetchall()
    registros = conn.execute('''
        SELECT r.id_planilla AS id, r.comuna, r.fecha, r.punto, r.hecho, r.tipo, r.ejecuto,
               CASE WHEN r.origen = 'manual' THEN r.detalle_manual ELSE r.observacion END AS detalle,
               r.foto = 'Sí' AS foto, f.ruta AS foto_ruta, r.control, r.anulado_en IS NOT NULL AS anulado,
               r.registrado_por, r.gps_lat AS lat, r.gps_lon AS lon, r.origen, r.recibido_en, r.guardado_en
        FROM registros r
        LEFT JOIN LATERAL (SELECT ruta FROM fotos WHERE registro_id = r.id AND ruta <> '' ORDER BY id LIMIT 1) f ON true
        ORDER BY r.comuna, r.fila''').fetchall()
    for c in comunas:
        c['generada_en'] = c['generada_en'].isoformat() if c['generada_en'] else None
    for r in registros:
        r['fecha'] = r['fecha'].isoformat()
        for k in ('recibido_en', 'guardado_en'):
            r[k] = r[k].isoformat() if r[k] else None
    # Estado de cada punto del levantamiento, para el tablero de la app: sin valores ni fotos, solo cómo va.
    levantamientos = conn.execute('''
        SELECT codigo, formulario, comuna, control, tramite, anulado, valores->>'Levantó' AS levanto, registrado_por, guardado_en
        FROM levantamientos ORDER BY codigo''').fetchall()
    for r in levantamientos:
        r['guardado_en'] = r['guardado_en'].isoformat() if r['guardado_en'] else None
    # Fibra: el código con que quedó cada registro (un NC puede haberse reasignado) y lo que calculó la planilla.
    fibra = conn.execute('''
        SELECT comuna, hoja, codigo, registro_id, calculado, valores->>'Tramo levantado' AS tramo, guardado_en
        FROM fibra_registros ORDER BY clave''').fetchall()
    for r in fibra:
        r['guardado_en'] = r['guardado_en'].isoformat() if r['guardado_en'] else None
    out = {'comunas': comunas, 'registros': registros, 'levantamientos': levantamientos, 'fibra': fibra}
    # El libro de comunicaciones (Costa Arauco): solo si el proyecto lo lleva. La Intranet lo muestra solo a gestión.
    from . import comunicaciones
    try:
        libro = comunicaciones.resumen_libro(conn)
    except Exception:
        conn.rollback()
        log.exception('No se pudo armar el libro para la Intranet; el resto del resumen se envía igual.')
        libro = None
    if libro is not None:
        out['libro'] = libro
    # Personal habilitado (E3): solo cuentas por empresa y por frente, y el último cruce del F-30-1.
    from . import personal
    try:
        p = personal.resumen_panel(conn)
    except Exception:
        conn.rollback()
        log.exception('No se pudo armar el resumen del personal; el resto se envía igual.')
        p = None
    if p is not None:
        out['personal'] = p
    # Prevención e incidentes (E4): eventos, medidas y cifras del mes, para «Prevención» de la Intranet y el panel.
    from . import sso
    try:
        x = sso.resumen(conn)
    except Exception:
        conn.rollback()
        log.exception('No se pudo armar el resumen de prevención; el resto se envía igual.')
        x = None
    if x is not None:
        out['sso'] = x
    # Señalización y segregación (E5): planes con su ATR, instalación y observaciones.
    from . import senalizacion
    try:
        g = senalizacion.resumen(conn)
    except Exception:
        conn.rollback()
        log.exception('No se pudo armar el resumen de señalización; el resto se envía igual.')
        g = None
    if g is not None:
        out['senalizacion'] = g
    return out


class Publicador:
    def __init__(self):
        self.url = os.environ.get('PARTE_PANEL_URL') or ''
        self.token = os.environ.get('PARTE_PANEL_TOKEN') or ''
        self.latido = int(os.environ.get('PARTE_PANEL_LATIDO_MIN') or 5) * 60
        self.huella, self.enviado = None, 0.0
        if not (self.url and self.token):
            log.info('Sin PARTE_PANEL_URL/PARTE_PANEL_TOKEN: no se envía el resumen al panel.')

    def publicar(self, conn):
        if not (self.url and self.token):
            return
        datos = resumen(conn)
        conn.rollback()  # solo lectura: no deja la transacción abierta durante la espera del ciclo
        huella = hashlib.sha256(json.dumps(datos, sort_keys=True, default=str).encode()).hexdigest()
        if huella == self.huella and time.time() - self.enviado < self.latido:
            return
        datos['generado'] = datetime.datetime.now().astimezone().isoformat(timespec='seconds')
        cuerpo = json.dumps(datos, ensure_ascii=False, default=str).encode('utf-8')
        req = urllib.request.Request(self.url, data=cuerpo, method='POST', headers={
            'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json; charset=utf-8'})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                resp.read()
            self.huella, self.enviado = huella, time.time()
        except (urllib.error.URLError, OSError) as e:
            detalle = e.read().decode('utf-8', 'replace')[:200] if isinstance(e, urllib.error.HTTPError) else ''
            log.error('No se pudo enviar el resumen al panel: %s %s', e, detalle)
