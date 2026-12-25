"""Correspondencia (E2.3 de Costa Arauco): los correos que el Administrador deja en Entrada/Correspondencia.

Los correos de prueba se arman aquí con la forma del correo real de COAR del 24-12-2026 (una respuesta sin la
codificación del asunto, con la carta GGCA-072.26 en PDF y las imágenes de la firma), con nombres y direcciones
ficticias. El .msg se prueba con un archivo compuesto simulado con la interfaz de olefile.

La parte que registra en el libro corre contra PostgreSQL real (PARTE_DB_PRUEBA, como test_comunicaciones).
"""
import datetime
import email.message
import email.utils
import os
import struct
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import test_comunicaciones as base  # noqa: E402
from parte import correspondencia  # noqa: E402

CFG = {'carpeta': '/CAR/Entrada/Correspondencia', 'propios': ['visionaria.cl'],
       'cl': ['costarauco.cl', 'globalvia.com', 'mop.gov.cl', 'applus.com'], 'carta_coar': correspondencia.CARTA_COAR}
PDF = b'%PDF-1.7 carta de prueba'


def eml(de, para, asunto, fecha, adjuntos=(), copia=(), firma=True):
    m = email.message.EmailMessage()
    m['From'], m['To'], m['Subject'] = de, ', '.join(para), asunto
    if copia:
        m['Cc'] = ', '.join(copia)
    m['Date'] = email.utils.format_datetime(fecha)
    m['Message-ID'] = email.utils.make_msgid(domain='prueba.invalid')
    m.set_content('Cuerpo de prueba. No se guarda.')
    m.add_alternative('<p>Cuerpo de prueba.</p><img src="cid:image001">', subtype='html')
    if firma:
        m.get_payload()[1].add_related(b'\x89PNG firma', maintype='image', subtype='png', cid='<image001>', filename='image001.png')
    for nombre, contenido in adjuntos or ():
        m.add_attachment(contenido, maintype='application', subtype='pdf', filename=nombre)
    return m.as_bytes()


ENVIO = datetime.datetime(2026, 12, 24, 14, 41, 11, tzinfo=datetime.timezone.utc)
REAL = eml('Persona COAR <persona.coar@costarauco.cl>', ['admin.prueba@visionaria.cl'],
           'RE: [Suscripción del contrato · autorización de subcontratistas]', ENVIO,
           [('FD GGCA-072.26_CCTV Suscripción del contrato  autorización de subcontratistas._.pdf', PDF)],
           copia=['otra.persona@globalvia.com', 'jp.prueba@visionaria.cl'])


class Lectura(unittest.TestCase):
    def test_eml_como_el_real(self):
        c = correspondencia.leer('correo.eml', REAL)
        self.assertEqual((c['de'], c['enviado']), ('persona.coar@costarauco.cl', ENVIO))
        self.assertEqual([a['nombre'] for a in c['adjuntos']], ['FD GGCA-072.26_CCTV Suscripción del contrato  autorización de subcontratistas._.pdf'])
        self.assertIn('otra.persona@globalvia.com', c['copia'])

    def test_clasifica_la_entrante_de_coar(self):
        k = correspondencia.clasificar(correspondencia.leer('c.eml', REAL), CFG)
        self.assertEqual((k['sentido'], k['tipo'], k['carta_coar'], k['tema'], k['revisar']), ('entrante', 'CL', 'GGCA-072/26', 'Otro', True))
        self.assertEqual(k['descripcion'], 'Suscripción del contrato · autorización de subcontratistas')

    def test_sentido_y_tipo_por_las_direcciones(self):
        def k(de, para):
            return correspondencia.clasificar(correspondencia.leer('c.eml', eml(de, para, 'X', ENVIO, firma=False)), CFG)
        self.assertEqual((k('a@visionaria.cl', ['b@visionaria.cl'])['sentido'], k('a@visionaria.cl', ['b@visionaria.cl'])['tipo']), ('interno', 'INT'))
        self.assertEqual(k('a@visionaria.cl', ['ifiscal@mop.gov.cl'])['tipo'], 'CL')      # al Inspector Fiscal también es CL
        self.assertEqual(k('a@visionaria.cl', ['ventas@proveedor.cl'])['tipo'], 'EXT')
        self.assertEqual(k('ventas@proveedor.cl', ['a@visionaria.cl'])['sentido'], 'entrante')

    def test_msg_de_outlook(self):
        class Ole:
            def __init__(self, flujos):
                self.f = flujos

            def exists(self, ruta):
                return ruta in self.f

            def openstream(self, ruta):
                import io
                return io.BytesIO(self.f['/'.join(ruta) if isinstance(ruta, list) else ruta])

            def listdir(self, streams=True, storages=False):
                return sorted({tuple(k.split('/')[:1]) for k in self.f if '/' in k})

        u = lambda t: t.encode('utf-16-le')  # noqa: E731
        enviado = int((ENVIO - datetime.datetime(1601, 1, 1, tzinfo=datetime.timezone.utc)).total_seconds() * 10_000_000)
        props = b'\x00' * 32 + struct.pack('<IIQ', 0x00390040, 0, enviado)
        att = '__attach_version1.0_#00000000'
        fir = '__attach_version1.0_#00000001'
        ole = Ole({
            '__substg1.0_0037001F': u('RE: [Suscripción del contrato · autorización de subcontratistas]'),
            '__substg1.0_5D01001F': u('persona.coar@costarauco.cl'),
            '__properties_version1.0': props,
            '__recip_version1.0_#00000000/__substg1.0_39FE001F': u('admin.prueba@visionaria.cl'),
            '__recip_version1.0_#00000000/__properties_version1.0': b'\x00' * 8 + struct.pack('<IIQ', 0x0C150003, 0, 1),
            '__recip_version1.0_#00000001/__substg1.0_39FE001F': u('otra.persona@globalvia.com'),
            '__recip_version1.0_#00000001/__properties_version1.0': b'\x00' * 8 + struct.pack('<IIQ', 0x0C150003, 0, 2),
            att + '/__substg1.0_3707001F': u('FD GGCA-072.26_CCTV autorización.pdf'),
            att + '/__substg1.0_37010102': PDF,
            fir + '/__substg1.0_3707001F': u('image001.jpg'),
            fir + '/__substg1.0_3712001F': u('image001.jpg@01DB'),
            fir + '/__substg1.0_37010102': b'firma',
        })
        c = correspondencia.leer_msg(b'', ole_desde=ole)
        self.assertEqual((c['de'], c['para'], c['copia'], c['enviado']),
                         ('persona.coar@costarauco.cl', ['admin.prueba@visionaria.cl'], ['otra.persona@globalvia.com'], ENVIO))
        self.assertEqual([a['nombre'] for a in c['adjuntos']], ['FD GGCA-072.26_CCTV autorización.pdf'])   # sin la firma

    def test_no_es_un_correo(self):
        with self.assertRaises(correspondencia.CorreoIlegible):
            correspondencia.leer('x.msg', b'no es un msg')


class Registro(base.Base):
    def archivo(self, nombre, hash_):
        return {'name': nombre, 'ruta': '/CAR/Entrada/Correspondencia/' + nombre, 'id': 'id:' + hash_[:10], 'content_hash': hash_}

    def test_entrante_de_coar_con_el_numero_de_su_carta(self):
        folio, hecho = correspondencia.registrar_correo(self.conn, self.archivo('real.eml', 'h1' * 32), REAL, CFG)
        self.conn.commit()
        self.assertEqual((folio, hecho), ('COAR-GGCA-072/26', 'registrado'))
        c = self.conn.execute('SELECT sentido, tipo, tema, remitente, relaciones, fecha_documento FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()
        self.assertEqual((c['sentido'], c['tipo'], c['tema'], c['remitente']), ('entrante', 'CL', 'Otro', 'persona.coar@costarauco.cl'))
        self.assertEqual(c['relaciones']['correspondencia']['fecha_efecto'], ENVIO.isoformat())          # cl. 36.1
        self.assertTrue(c['relaciones']['correspondencia']['revisar'])
        docs = [d['nombre'] for d in self.conn.execute('SELECT nombre FROM com_documentos WHERE folio=%s ORDER BY id', (folio,)).fetchall()]
        self.assertEqual(len(docs), 2)                                                                    # el correo y la carta, sin la firma
        self.assertEqual(self.L.estado_actual(self.conn, folio), ('Recibida', False))
        # La misma copia con otro nombre: no abre otro folio.
        self.assertEqual(correspondencia.registrar_correo(self.conn, self.archivo('copia.eml', 'h2' * 32), REAL, CFG), (folio, 'repetido'))
        self.conn.commit()
        self.assertEqual(self.L.verificar(self.conn), [])

    def test_saliente_con_folio_en_el_asunto_pasa_a_enviada(self):
        from unittest import mock
        with mock.patch.object(self.L, 'hoy_chile', return_value=datetime.date(2027, 1, 5)):
            f = self.reg(tema='Subcontratos', descripcion='Respuesta, Ref. GGCA-072/26')
        self.L.cambiar_estado(self.conn, f, 'Firma del Administrador', base.ADMIN)
        self.conn.commit()
        asunto = self.conn.execute('SELECT asunto FROM comunicaciones WHERE folio=%s', (f,)).fetchone()['asunto']
        enviado = eml('Admin <admin.prueba@visionaria.cl>', ['persona.coar@costarauco.cl'], asunto, datetime.datetime(2027, 1, 5, 15, 0, tzinfo=datetime.timezone.utc),
                      [('CAR-09-CS-004.pdf', b'%PDF carta nuestra')], firma=False)
        self.assertEqual(correspondencia.registrar_correo(self.conn, self.archivo('enviado.eml', 'h3' * 32), enviado, CFG), (f, 'enviada'))
        self.conn.commit()
        ev = self.conn.execute("SELECT detalle FROM com_eventos WHERE folio=%s AND estado='Enviada'", (f,)).fetchone()['detalle']
        self.assertEqual(ev['fecha_efecto'], '2027-01-05T15:00:00+00:00')

    def test_saliente_nueva_entra_enviada_y_la_interna_registrada(self):
        s = eml('admin.prueba@visionaria.cl', ['ventas@proveedor.cl'], 'Cotización de postes', ENVIO, firma=False)
        f, _ = correspondencia.registrar_correo(self.conn, self.archivo('s.eml', 'h4' * 32), s, CFG)
        i = eml('admin.prueba@visionaria.cl', ['jp.prueba@visionaria.cl'], 'Coordinación interna', ENVIO, firma=False)
        g, _ = correspondencia.registrar_correo(self.conn, self.archivo('i.eml', 'h5' * 32), i, CFG)
        self.conn.commit()
        self.assertTrue(f.startswith('CAR-EXT-') and g.startswith('CAR-INT-'), (f, g))
        self.assertEqual(self.L.estado_actual(self.conn, f), ('Enviada', False))
        self.assertEqual(self.L.estado_actual(self.conn, g), ('Registrada', False))

    def test_pasada_lee_sin_mover_e_ignora_lo_visto(self):
        conn = self.conn

        class Dbx:
            movidos = []

            def listar(self, carpeta, recursivo=False):
                return [{'.tag': 'file', 'name': 'otro.eml', 'path_display': carpeta + '/otro.eml', 'path_lower': carpeta.lower() + '/otro.eml', 'id': 'id:x1', 'content_hash': 'h6' * 32},
                        {'.tag': 'file', 'name': 'viejo.eml', 'path_display': carpeta + '/Reemplazadas/viejo.eml', 'path_lower': carpeta.lower() + '/reemplazadas/viejo.eml', 'id': 'id:x2', 'content_hash': 'h7' * 32},
                        {'.tag': 'file', 'name': 'nota.txt', 'path_display': carpeta + '/nota.txt', 'path_lower': carpeta.lower() + '/nota.txt', 'id': 'id:x3', 'content_hash': 'h8' * 32}]

            def descargar(self, ruta):
                return eml('ventas@proveedor.cl', ['admin.prueba@visionaria.cl'], 'Despacho', ENVIO, firma=False), {}

            def logica(self, ruta):
                return ruta

            def mover(self, *a):
                self.movidos.append(a)

        r = correspondencia.pasada(Dbx(), conn, CFG)
        self.assertEqual([x[0] for x in r], ['otro.eml'])
        self.assertEqual(correspondencia.pasada(Dbx(), conn, CFG), [])                 # ya visto: no se descarga de nuevo
        self.assertEqual(Dbx.movidos, [])
        for sql in ("UPDATE com_correspondencia SET folio=NULL", 'DELETE FROM com_correspondencia'):
            with self.assertRaises(Exception):
                conn.execute(sql)
            conn.rollback()


if __name__ == '__main__':
    unittest.main()
