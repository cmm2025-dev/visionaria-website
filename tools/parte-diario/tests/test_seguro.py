"""Lo que corrigió la auditoría del 26-12-2026: adjuntos fuera de su carpeta, autoría de los registros (constancia firmada
del servidor), archivos que detenían una cola, rol de la base sin permisos sobre el esquema, correos que se perdían,
el día de Chile en los plazos y el retiro que cerraba un plan sin instalación."""
import datetime
import hashlib
import hmac
import json
import os
import sys
import unittest
import uuid

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import test_comunicaciones as base  # noqa: E402
from parte import comunicaciones as L, correo, db, hechos, plazos, seguro, senalizacion as S, sso  # noqa: E402
from parte.dropbox import Dropbox, DropboxError, RutaProhibida  # noqa: E402

CLAVE = b'k' * 40
CONST = {'carpeta': '/CAR/Nucleo/Constancias', 'exigir': True}


def constancia(datos, por, empresa=None, externo=False, clave=CLAVE):
    c = {'version': 1, 'ruta': '/x', 'hash': seguro.huella_dropbox(datos), 'por': por, 'empresa': empresa, 'externo': externo, 'emitido': '2027-04-05T12:00:00.000Z'}
    c['firma'] = hmac.new(clave, ('constancia:' + L.canonico(c)).encode(), hashlib.sha256).hexdigest()
    return json.dumps(c).encode()


class Dbx:
    def __init__(self, archivos=None):
        self.archivos, self.subidos, self.movidos = dict(archivos or {}), {}, []

    def listar(self, carpeta, recursivo=False):
        hijos = {}
        for r, d in self.archivos.items():
            if r.startswith(carpeta + '/'):
                resto = r[len(carpeta) + 1:].split('/')
                hijos[resto[0]] = {'.tag': 'file' if len(resto) == 1 else 'folder', 'name': resto[0], 'path_display': carpeta + '/' + resto[0],
                                   'path_lower': (carpeta + '/' + resto[0]).lower(), 'size': len(d)}
        return list(hijos.values())

    def descargar(self, ruta):
        if ruta not in self.archivos:
            raise DropboxError(409, 'path/not_found/')
        return self.archivos[ruta], {}

    def metadata(self, ruta):
        self.descargar(ruta)
        return {'.tag': 'file'}

    def subir(self, ruta, datos, modo, sobrescribir=False):
        self.subidos[ruta] = datos

    def mover(self, origen, destino):
        self.movidos.append(destino)
        self.archivos.pop(origen, None)

    def logica(self, ruta):
        return ruta


class SinBase(unittest.TestCase):
    def test_adjunto_solo_en_su_carpeta(self):
        ok = '/CAR/Nucleo/SSO/2027-04/abc/PREV-1.jpg'
        self.assertEqual(seguro.ruta_adjunto(ok, 'PREV-1.jpg', '/CAR/Nucleo/SSO'), ok)
        for ruta in ('/CAR/Nucleo/Respaldos/parte_diario.sql.gz', '/CAR/Nucleo/SSO/../Respaldos/PREV-1.jpg', '/CAR/Entrada/F30-1/PREV-1.jpg',
                     'id:abc/PREV-1.jpg', '/id:abc/PREV-1.jpg', '/CAR/Nucleo/SSO//PREV-1.jpg', '/CAR/Nucleo/SSO/otro.jpg', None, 5):
            with self.assertRaises(seguro.RegistroInseguro, msg=ruta):
                seguro.ruta_adjunto(ruta, 'PREV-1.jpg', '/CAR/Nucleo/SSO')
        # El respaldo ya no se puede colgar de un incidente, un hecho ni una instalación.
        with self.assertRaises(seguro.RegistroInseguro):
            sso.validar({'version': 1, 'id': 'sso-inc-9999', 'clase': 'incidente', 'registrado_por': base.JP, 'zona': 'R160', 'momento': '2027-04-05T10:30:00-04:00',
                         'tipo': 'Condición insegura', 'descripcion': 'x', 'archivos': [{'nombre': 'r.pdf', 'ruta': '/CAR/Nucleo/Respaldos/r.pdf'}]}, None, '/CAR/Nucleo/SSO')

    def test_huella_de_dropbox(self):
        # Vector de la documentación de Dropbox para un contenido vacío y uno chico.
        self.assertEqual(seguro.huella_dropbox(b''), hashlib.sha256(hashlib.sha256(b'').digest()).hexdigest())
        self.assertEqual(seguro.huella_dropbox(b'hola'), hashlib.sha256(hashlib.sha256(b'hola').digest()).hexdigest())

    def test_constancia_de_autoria(self):
        datos = b'{"id": "abc"}'
        ruta = '%s/%s.json' % (CONST['carpeta'], seguro.huella_dropbox(datos))
        dbx = Dbx({ruta: constancia(datos, 'sup@dictek.cl', 'Dictek', True)})
        self.assertEqual(seguro.autor(dbx, datos, 'SUP@dictek.cl', 'Dictek', CONST, CLAVE)['por'], 'sup@dictek.cl')
        with self.assertRaisesRegex(seguro.RegistroInseguro, 'lo subió sup@dictek.cl'):
            seguro.autor(dbx, datos, 'director@visionaria.cl', None, CONST, CLAVE)          # dice ser otro
        with self.assertRaisesRegex(seguro.RegistroInseguro, 'es de Dictek'):
            seguro.autor(dbx, datos, 'sup@dictek.cl', 'Visionaria', CONST, CLAVE)           # dice ser de otra empresa
        with self.assertRaisesRegex(seguro.RegistroInseguro, 'No hay constancia'):
            seguro.autor(dbx, b'{"id": "otro"}', 'sup@dictek.cl', None, CONST, CLAVE)       # sin constancia
        self.assertIsNone(seguro.autor(dbx, b'{"id": "otro"}', 'sup@dictek.cl', None, {**CONST, 'exigir': False}, CLAVE))
        falsa = Dbx({ruta: constancia(datos, 'director@visionaria.cl', clave=b'x' * 40)})   # firmada con otra clave
        with self.assertRaisesRegex(seguro.RegistroInseguro, 'No hay constancia'):
            seguro.autor(falsa, datos, 'director@visionaria.cl', None, CONST, CLAVE)
        self.assertIsNone(seguro.autor(dbx, datos, 'cualquiera@x.cl', None, {'carpeta': '', 'exigir': False}))  # proyecto sin constancias

    def test_registro_enorme_no_se_descarga(self):
        with self.assertRaisesRegex(seguro.RegistroInseguro, 'pesa más'):
            seguro.descargar_json(Dbx(), {'path_display': '/x.json', 'size': 5_000_000})

    def test_el_dia_del_plazo_es_el_de_chile(self):
        # 21:30 de Chile del 5 de abril, escrito en UTC (ya es día 6 en UTC): el plazo parte el 5.
        self.assertEqual(plazos._fecha(datetime.datetime(2027, 4, 6, 1, 30, tzinfo=datetime.timezone.utc), 'gatillo'), datetime.date(2027, 4, 5))
        # Invierno (UTC-4) y verano (UTC-3) con la zona real, no con una diferencia fija.
        self.assertEqual(datetime.datetime(2027, 7, 1, 12, tzinfo=L.CHILE).utcoffset(), datetime.timedelta(hours=-4))
        self.assertEqual(datetime.datetime(2027, 1, 1, 12, tzinfo=L.CHILE).utcoffset(), datetime.timedelta(hours=-3))

    def test_candado_de_rutas_no_se_salta_con_puntos(self):
        os.environ.update({'DROPBOX_APP_KEY': 'k', 'DROPBOX_APP_SECRET': 's', 'DROPBOX_REFRESH_TOKEN': 'r', 'PARTE_SOLO_DENTRO': '/CAR'})
        try:
            d = Dropbox()
            with self.assertRaises(RutaProhibida):
                d.vigilar('/CAR/Nucleo/../../Proyectos/2026-Sala_CostaArauco/x.pdf')
        finally:
            os.environ.pop('PARTE_SOLO_DENTRO')

    def test_firma_rara_no_revienta(self):
        self.assertIn('firma', L.validar_solicitud({'version': 1, 'firma': 'ñ', 'accion': 'nota', 'id': 'x' * 10, 'por': 'a@b.cl'}, CLAVE))


class ConBase(base.Base):
    def test_un_archivo_malo_no_detiene_la_cola(self):
        cola = '/CAR/Nucleo/Colas/SSO'
        bueno = {'version': 1, 'id': 'sso-ok-%s' % uuid.uuid4().hex[:8], 'clase': 'verificacion', 'registrado_por': base.JP, 'zona': 'R160',
                 'momento': '2027-04-05T08:00:00-04:00', 'tipo': 'EPP', 'items': [{'item': 'Casco', 'estado': 'cumple'}]}
        malos = {'a-nulo.json': json.dumps({**bueno, 'id': 'sso-nulo-0001', 'zona': 'R1\u000060'}), 'b-tipo.json': json.dumps({**bueno, 'id': 'sso-tipo-0001', 'archivos': 5}),
                 'c-hondo.json': '[' * 100000 + ']' * 100000, 'd-fecha.json': json.dumps({**bueno, 'id': 'sso-fecha-001', 'momento': '9999-12-31T23:59:59+00:00'}),
                 'e-basura.json': '\xff\xfe no es json'}
        dbx = Dbx({**{'%s/%s' % (cola, n): (c.encode('utf-8', 'replace') if isinstance(c, str) else c) for n, c in malos.items()},
                   '%s/z-bueno.json' % cola: json.dumps(bueno).encode()})
        n = sso.ingestar(dbx, self.conn, {'cola': cola, 'carpeta': '/CAR/Nucleo/SSO'})
        self.assertEqual(n, 1)                                                        # el bueno, que iba al final, se registró
        self.assertTrue(any(m.endswith('/procesados/z-bueno.json') for m in dbx.movidos))
        self.assertEqual(sum(1 for m in dbx.movidos if '/rechazados/' in m), len(malos), dbx.movidos)
        self.assertEqual(dbx.listar(cola), [x for x in dbx.listar(cola) if x['.tag'] == 'folder'])  # la cola quedó vacía

    def test_hecho_con_adjunto_ajeno_se_rechaza(self):
        with self.assertRaises(seguro.RegistroInseguro):
            hechos.validar({'version': hechos.VERSION, 'id': 'hecho-malo-0001', 'clase': 'hecho', 'registrado_por': base.JP, 'registrado_en': '2027-04-05T10:00:00-04:00',
                            'archivos': [{'nombre': 'x.pdf', 'ruta': '/CAR/Entrada/Personal habilitado/F30-1/x.pdf'}]},
                           {'cola': '/CAR/Nucleo/Colas/Hechos', 'carpeta': '/CAR/Nucleo/Hechos', 'tipos': []})

    def test_retiro_sin_instalacion_no_cierra_el_plan(self):
        cfg = {'cola': '/c', 'estado': '', 'zonas': ['R160'], 'avisar_dias': [1, 3], 'fotos_min': {'instalacion': 2, 'retiro': 2}}
        p = S.aplicar(self.conn, {'id': str(uuid.uuid4()), 'por': base.JP, 'accion': 'pss_plan', 'ubicacion': 'R160-20', 'zona': 'R160', 'tipologias': ['SG-01'],
                                  'elementos': 'conos', 'empresa': 'Dictek', 'responsable': 'S', 'ventana': {'desde': '2027-04-01', 'hasta': '2027-04-30', 'horario': '9 a 17'}}, cfg)['plan']
        self.conn.commit()
        r = S.validar({'version': 1, 'id': 'pss-ret-%s' % uuid.uuid4().hex[:8], 'clase': 'retiro', 'plan': p, 'version_plan': 1, 'momento': '2027-04-05T09:00:00-04:00',
                       'items': [{'item': 'Vía despejada', 'estado': 'cumple'}], 'registrado_por': 'cualquiera@x.cl'})
        with self.assertRaisesRegex(S.SenalizacionError, 'no tiene una instalación'):
            S.registrar(self.conn, r, cfg)
        self.conn.rollback()
        self.assertFalse(S.estado_plan(self.conn, p, datetime.date(2027, 4, 5))['cerrado'])
        # Y una instalación con fotos que no existen en Dropbox no habilita la faena.
        S.aplicar(self.conn, {'id': str(uuid.uuid4()), 'por': base.JP, 'accion': 'pss_atr', 'plan': p, 'version': 1, 'numero': 'A-1', 'desde': '2027-04-01', 'hasta': '2027-04-30'}, cfg)
        i = S.validar({'version': 1, 'id': 'pss-ins-%s' % uuid.uuid4().hex[:8], 'clase': 'instalacion', 'plan': p, 'version_plan': 1, 'momento': '2027-04-05T09:00:00-04:00',
                       'items': [{'item': 'Conos', 'estado': 'cumple'}], 'registrado_por': base.JP, 'gps': {'lat': -37, 'lon': -73, 'accuracy': 5},
                       'archivos': [{'nombre': 'a.jpg', 'ruta': '/s/a.jpg'}, {'nombre': 'b.jpg', 'ruta': '/s/b.jpg'}]})
        obs = S.registrar(self.conn, i, cfg, Dbx({'/s/a.jpg': b'x'}))
        self.conn.commit()
        self.assertTrue(any('no están en Dropbox' in o for o in obs))
        self.assertFalse(S.estado_plan(self.conn, p, datetime.date(2027, 4, 5))['habilitada'])

    def test_rol_de_servicio_no_puede_quitar_los_candados(self):
        import psycopg
        from psycopg.rows import dict_row
        self.assertTrue(db.rol_de_servicio(self.conn, 'clave-de-prueba-123'))
        os.environ['PARTE_DB_SERVICIO_PASSWORD'] = 'clave-de-prueba-123'
        try:
            dsn = db.dsn(servicio=True)
        finally:
            os.environ.pop('PARTE_DB_SERVICIO_PASSWORD')
        self.assertIn('parte_servicio', dsn)
        try:
            c = psycopg.connect(dsn, row_factory=dict_row)
        except psycopg.OperationalError as e:
            self.skipTest('La base de prueba no admite entrar con clave: %s' % e)
        try:
            self.assertEqual(c.execute('SELECT current_user AS u').fetchone()['u'], 'parte_servicio')
            c.execute("INSERT INTO pss_avisos (clave) VALUES (%s)", ('rol:%s' % uuid.uuid4().hex,))      # trabaja normal
            c.commit()
            for orden in ('ALTER TABLE comunicaciones DISABLE TRIGGER comunicaciones_solo_agregar', 'DROP TRIGGER comunicaciones_solo_agregar ON comunicaciones',
                          'TRUNCATE comunicaciones CASCADE', 'TRUNCATE eventos_sso CASCADE', 'TRUNCATE pss_registros', "SET session_replication_role = 'replica'",
                          'DROP TABLE com_eventos CASCADE', 'CREATE TABLE x (a int)', 'ALTER TABLE atr ADD COLUMN x int'):
                with self.assertRaises(psycopg.Error, msg=orden):
                    c.execute(orden)
                c.rollback()
        finally:
            c.close()

    def test_ninguna_tabla_de_solo_agregar_se_vacia(self):
        for tabla in ('eventos_sso', 'sso_acciones', 'charlas', 'permisos', 'pss_versiones', 'atr', 'pss_registros', 'pss_acciones', 'asistencias', 'habilitaciones',
                      'com_solicitudes', 'com_importaciones'):
            with self.assertRaises(Exception, msg=tabla):
                self.conn.execute('TRUNCATE %s CASCADE' % tabla)
            self.conn.rollback()

    def test_un_correo_que_fallo_se_reintenta(self):
        os.environ['PARTE_RESEND_API_KEY'] = 're_prueba'
        evento = 'prueba:%s' % uuid.uuid4().hex
        try:
            def caido(cuerpo, clave):
                raise OSError('sin red')
            para = correo.destinatarios('plazos') or ['cmejias@visionaria.cl']
            self.assertEqual(correo.enviar(self.conn, 'INT', 'Prueba', para, 'Vence mañana.', evento, caido, descripcion='Alerta de plazo'), 'error')
            enviados = []
            ok = lambda cuerpo, clave: (enviados.append(cuerpo), {'id': 'r-1'})[1]  # noqa: E731
            self.assertEqual(correo.reintentar(self.conn, ok, espera_min=15), 0)             # todavía no pasan los 15 minutos
            self.assertEqual(correo.reintentar(self.conn, ok, espera_min=0), 1)
            self.assertEqual(enviados[0]['text'], 'Vence mañana.')
            self.assertEqual(correo.reintentar(self.conn, ok, espera_min=0), 0)             # ya salió: no se repite
        finally:
            os.environ.pop('PARTE_RESEND_API_KEY', None)
            self.conn.rollback()


if __name__ == '__main__':
    unittest.main()
