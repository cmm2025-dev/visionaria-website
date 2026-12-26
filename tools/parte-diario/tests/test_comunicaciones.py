"""Libro de comunicaciones (E2.2 de Costa Arauco) contra PostgreSQL real.

Necesita una base de prueba donde pueda crear y borrar bases (no la del servicio):

    PARTE_DB_PRUEBA=postgresql://parte@/postgres?host=/var/run/postgresql python3 -m unittest tests.test_comunicaciones

Sin PARTE_DB_PRUEBA estas pruebas se saltan. Cada clase crea su propia base, porque el libro no se puede vaciar.
"""
import datetime
import json
import os
import sys
import tempfile
import unittest
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
URL = os.environ.get('PARTE_DB_PRUEBA')

PROYECTO = {
    'licitacion': 'SCCA 04-DS150', 'nombre': 'Costa Arauco', 'codigo': 'CAR', 'asunto_max': 120,
    'dominios_internos': ['visionaria.cl'], 'correo': {'remitente': 'reportes@visionaria.cl'},
    'destinatarios': {'plazos': ['admin.prueba@visionaria.cl'], 'fallas': []},
    'libro': {'cola': '/CAR/_Colas/Comunicaciones', 'direccion': ['director.prueba@visionaria.cl'],
              'administrador': ['admin.prueba@visionaria.cl']},
    # Datos de prueba, no la tabla oficial.
    'feriados': ['2027-05-21'],
}
with open(os.path.join(os.path.dirname(__file__), '..', 'ejemplos', 'costa-arauco', 'proyecto.json'), encoding='utf-8') as _fh:
    PROYECTO['asunto'] = json.load(_fh)['asunto']          # codificación del asunto de CAR (ES-003 §3.5)
    PROYECTO['asunto_max'] = 160
ADMIN, DIRECTOR, JP = 'admin.prueba@visionaria.cl', 'director.prueba@visionaria.cl', 'jp.prueba@visionaria.cl'
CLAVE = b'k' * 40


def _base_nueva():
    import psycopg
    nombre = 'libro_%s' % uuid.uuid4().hex[:10]
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute('CREATE DATABASE %s' % nombre)
    return nombre, URL.replace('/postgres', '/' + nombre, 1)


# Las pruebas usan fechas fijas de 2027: el reloj con que se juzga si la hora de un registro es creíble va después.
from parte import seguro as _seguro  # noqa: E402
_seguro.RELOJ = lambda: datetime.datetime(2028, 1, 1, tzinfo=datetime.timezone.utc)


@unittest.skipUnless(URL, 'Sin PARTE_DB_PRUEBA: pruebas del libro contra PostgreSQL saltadas.')
class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False)
        json.dump(PROYECTO, cls.tmp)
        cls.tmp.close()
        os.environ['PARTE_PROYECTO'] = cls.tmp.name
        os.environ.pop('PARTE_RESEND_API_KEY', None)
        from parte import correo, db, comunicaciones
        correo.proyecto.cache_clear()
        cls.L, cls.db = comunicaciones, db
        cls.nombre, url = _base_nueva()
        os.environ['PARTE_DB'] = url
        cls.conn = db.conectar()
        db.migrar(cls.conn)

    @classmethod
    def tearDownClass(cls):
        import psycopg
        cls.conn.close()
        with psycopg.connect(URL, autocommit=True) as c:
            c.execute('DROP DATABASE %s' % cls.nombre)
        os.unlink(cls.tmp.name)

    def reg(self, **s):
        base = {'sentido': 'saliente', 'tipo': 'CL', 'tema': 'Prueba'}
        folio = self.L.registrar(self.conn, {**base, **s}, JP)
        self.conn.commit()
        return folio


class Folios(Base):
    def ultimo(self, serie):
        r = self.conn.execute('SELECT ultimo FROM com_series WHERE serie=%s', (serie,)).fetchone()
        return r['ultimo'] if r else 0

    def test_correlativos_por_serie_y_sin_huecos(self):
        cl, it, ex = self.ultimo('CL'), self.ultimo('INT'), self.ultimo('EXT')
        self.assertEqual([self.reg() for _ in range(3)], ['CAR-CL-%04d' % (cl + i) for i in (1, 2, 3)])
        self.assertEqual(self.reg(sentido='interno', tipo='INT'), 'CAR-INT-%04d' % (it + 1))
        self.assertEqual(self.reg(sentido='saliente', tipo='EXT'), 'CAR-EXT-%04d' % (ex + 1))
        # Una solicitud que falla después de tomar número no deja hueco: la transacción completa se deshace.
        with self.assertRaises(self.L.LibroError):
            self.L.registrar(self.conn, {'sentido': 'saliente', 'tipo': 'CL', 'tema': 'X', 'plazo': {'id': 'NO_EXISTE'}}, JP)
        self.conn.rollback()
        self.assertEqual(self.reg(), 'CAR-CL-%04d' % (cl + 4))
        self.assertEqual(self.L.verificar(self.conn), [])

    def test_entrante_de_coar_con_su_numero(self):
        self.assertEqual(self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-072/26'), 'COAR-GGCA-072/26')
        with self.assertRaises(self.L.LibroError):
            self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-072/26')
        self.conn.rollback()

    def test_asunto_con_la_codificacion_del_proyecto(self):
        from unittest import mock
        with mock.patch.object(self.L, 'hoy_chile', return_value=datetime.date(2027, 1, 5)):
            f = self.reg(tema='subcontratos', descripcion='Respuesta, Ref. GGCA-072/26')
            g = self.reg(tema='Aviso de hecho', descripcion='Lluvia en R160-05')          # fuera del catálogo
        c = self.conn.execute('SELECT asunto, tema FROM comunicaciones WHERE folio=%s', (f,)).fetchone()
        self.assertEqual((c['asunto'], c['tema']), ('[SCCA 04-DS150][Costa Arauco][CL][Subcontratos] Respuesta, Ref. GGCA-072/26 · %s' % f, 'Subcontratos'))
        c = self.conn.execute('SELECT asunto, tema, relaciones FROM comunicaciones WHERE folio=%s', (g,)).fetchone()
        self.assertEqual(c['asunto'], '[SCCA 04-DS150][Costa Arauco][CL][Otro] Lluvia en R160-05 · %s' % g)   # el tema original queda en relaciones
        self.assertEqual((c['tema'], c['relaciones']['revisar_tema']), ('Otro', 'Aviso de hecho'))
        with mock.patch.object(self.L, 'hoy_chile', return_value=datetime.date(2026, 12, 26)):
            h = self.reg(tema='Contrato', descripcion='Antes de la firma')
        self.assertTrue(self.conn.execute('SELECT asunto FROM comunicaciones WHERE folio=%s', (h,)).fetchone()['asunto'].startswith('[GGCA-037/26]'))

    def test_la_misma_solicitud_no_crea_dos_folios(self):
        s = {'sentido': 'interno', 'tipo': 'INT', 'tema': 'Una vez', 'id': 'sol-00000001'}
        a = self.L.registrar(self.conn, s, JP)
        self.conn.commit()
        self.assertEqual(self.L.registrar(self.conn, s, JP), a)


class SoloAgregar(Base):
    def test_no_se_modifica_ni_se_borra(self):
        f = self.reg()
        for sql in ("UPDATE comunicaciones SET tema='OTRO' WHERE folio=%s", 'DELETE FROM comunicaciones WHERE folio=%s',
                    "UPDATE com_eventos SET estado='Enviada' WHERE folio=%s", 'DELETE FROM com_eventos WHERE folio=%s'):
            with self.assertRaises(Exception, msg=sql):
                self.conn.execute(sql, (f,))
            self.conn.rollback()
        for tabla in ('comunicaciones', 'com_eventos', 'com_documentos'):
            with self.assertRaises(Exception, msg=tabla):
                self.conn.execute('TRUNCATE %s CASCADE' % tabla)
            self.conn.rollback()

    def test_verificar_detecta_una_alteracion(self):
        f = self.reg()
        self.L.cambiar_estado(self.conn, f, 'Revisión técnica', JP)
        self.conn.commit()
        self.assertEqual(self.L.verificar(self.conn), [])
        # Alguien con acceso de administrador a la base desactiva el disparador y cambia el tema.
        self.conn.execute('ALTER TABLE comunicaciones DISABLE TRIGGER comunicaciones_solo_agregar')
        self.conn.execute("UPDATE comunicaciones SET tema='ALTERADO' WHERE folio=%s", (f,))
        self.conn.execute('ALTER TABLE comunicaciones ENABLE TRIGGER comunicaciones_solo_agregar')
        self.conn.commit()
        self.assertTrue(any(f in p and 'huella del folio' in p for p in self.L.verificar(self.conn)))


class Estados(Base):
    def test_flujo_completo_de_una_saliente(self):
        f = self.reg()
        for estado, por in (('Revisión técnica', JP), ('Firma del Administrador', ADMIN), ('Enviada', ADMIN)):
            self.L.cambiar_estado(self.conn, f, estado, por)
        with self.assertRaises(self.L.LibroError):
            self.L.cambiar_estado(self.conn, f, 'Acuse', ADMIN)                       # sin fecha ni medio
        self.L.cambiar_estado(self.conn, f, 'Acuse', ADMIN, {'fecha': '2027-03-02', 'medio': 'correo', 'evidencia': 'acuse.eml'})
        self.L.cambiar_estado(self.conn, f, self.L.CERRADO, ADMIN)
        self.conn.commit()
        self.assertEqual(self.L.estado_actual(self.conn, f), (self.L.CERRADO, False))
        with self.assertRaises(self.L.LibroError):
            self.L.cambiar_estado(self.conn, f, 'Enviada', ADMIN)                     # cerrada
        self.conn.rollback()
        self.assertEqual(self.L.verificar(self.conn), [])

    def test_no_se_envia_sin_la_firma_del_administrador(self):
        f = self.reg()
        with self.assertRaises(self.L.LibroError):
            self.L.cambiar_estado(self.conn, f, 'Enviada', JP)
        with self.assertRaises(self.L.LibroError):
            self.L.cambiar_estado(self.conn, f, 'Firma del Administrador', JP)       # solo el Administrador
        self.conn.rollback()

    def test_decision_mayor_necesita_a_la_direccion(self):
        f = self.reg(decision_mayor=True)
        with self.assertRaises(self.L.LibroError):
            self.L.cambiar_estado(self.conn, f, 'Firma del Administrador', ADMIN)
        with self.assertRaises(self.L.LibroError):
            self.L.cambiar_estado(self.conn, f, 'Aprobación de la Dirección', ADMIN)  # solo la Dirección
        self.L.cambiar_estado(self.conn, f, 'Aprobación de la Dirección', DIRECTOR)
        self.L.cambiar_estado(self.conn, f, 'Firma del Administrador', ADMIN)
        self.conn.commit()

    def test_los_estados_no_retroceden(self):
        f = self.reg()
        self.L.cambiar_estado(self.conn, f, 'Firma del Administrador', ADMIN)
        with self.assertRaises(self.L.LibroError):
            self.L.cambiar_estado(self.conn, f, 'Revisión técnica', JP)
        self.conn.rollback()

    def test_correccion_es_un_folio_nuevo_que_cita_al_anterior(self):
        f = self.reg(sentido='interno', tipo='INT', tema='Original')
        g = self.reg(sentido='interno', tipo='INT', tema='Corregido', corrige=f)
        self.assertNotEqual(f, g)
        ev = self.conn.execute("SELECT detalle FROM com_eventos WHERE folio=%s AND clase='correccion'", (f,)).fetchone()
        self.assertEqual(ev['detalle'], {'folio': g})
        self.assertEqual(self.L.verificar(self.conn), [])


class Plazos(Base):
    def test_limite_con_el_motor_y_vencida_automatica(self):
        f = self.reg(plazo={'id': 'COBRO', 'gatillo': '2027-03-10T09:00:00-03:00'})
        c = self.conn.execute('SELECT limite, plazo FROM comunicaciones WHERE folio=%s', (f,)).fetchone()
        self.assertEqual(c['limite'], datetime.date(2027, 3, 30))                   # 20 días corridos (cl. 35.6)
        self.assertEqual(c['plazo']['base'], 'cl. 35.6')
        self.assertEqual(self.L.marcar_vencidas(self.conn, datetime.date(2027, 3, 30)), [])
        self.assertEqual(self.L.marcar_vencidas(self.conn, datetime.date(2027, 3, 31)), [f])
        self.assertEqual(self.L.marcar_vencidas(self.conn, datetime.date(2027, 4, 1)), [])   # una sola vez
        self.conn.commit()
        self.assertEqual(self.L.estado_actual(self.conn, f), ('Borrador', True))
        self.L.cambiar_estado(self.conn, f, 'Firma del Administrador', ADMIN)        # vencida, se puede enviar igual
        self.conn.commit()
        self.assertEqual(self.L.verificar(self.conn), [])

    def test_alertas_a_5_y_2_dias_habiles_solo_internas_y_una_vez(self):
        f = self.reg(plazo={'limite': '2027-05-28', 'base': 'Orden escrita de COAR'})
        cfg = self.L.config()
        self.assertEqual(self.L.alertas(self.conn, datetime.date(2027, 5, 19), cfg), [])
        self.assertEqual([a[:2] for a in self.L.alertas(self.conn, datetime.date(2027, 5, 20), cfg)], [(f, '5_dias')])
        self.assertEqual(self.L.alertas(self.conn, datetime.date(2027, 5, 24), cfg), [])
        self.assertEqual([a[:2] for a in self.L.alertas(self.conn, datetime.date(2027, 5, 26), cfg)], [(f, '2_dias')])
        correos = self.conn.execute("SELECT tipo, asunto, para, estado FROM correos WHERE evento=%s ORDER BY id", ('plazo:' + f,)).fetchall()
        self.assertEqual(len(correos), 2)
        self.assertTrue(all(c['tipo'] == 'INT' and c['para'] == ['admin.prueba@visionaria.cl'] for c in correos))
        self.assertTrue(correos[0]['asunto'].endswith('[Costa Arauco][INT][Otro] Aviso de plazo: vence en 5 días hábiles · %s' % f), correos[0]['asunto'])


    def test_cambio_de_feriados_recalcula_con_un_evento_sin_tocar_el_folio(self):
        from parte import plazos
        f = self.reg(plazo={'id': 'POLIZAS', 'gatillo': '2027-05-17T10:00:00-04:00'})   # 5 días hábiles; el 21 es feriado
        self.assertEqual(self.conn.execute('SELECT limite FROM comunicaciones WHERE folio=%s', (f,)).fetchone()['limite'],
                         datetime.date(2027, 5, 25))
        cfg = self.L.config()
        self.assertEqual([c for c in self.L.recalcular_plazos(self.conn, cfg) if c[0] == f], [])   # misma tabla: nada
        # Llega un extracto nuevo del registro maestro con un feriado más (el lunes 24).
        cfg['feriados'] = plazos.Feriados(['2027-05-21', '2027-05-24'])
        cambios = [c for c in self.L.recalcular_plazos(self.conn, cfg) if c[0] == f]
        self.conn.commit()
        self.assertEqual(cambios, [(f, datetime.date(2027, 5, 25), datetime.date(2027, 5, 26))])
        self.assertEqual([c for c in self.L.recalcular_plazos(self.conn, cfg) if c[0] == f], [])   # una sola vez
        # El folio guarda la fecha original; vale la del último evento «plazo».
        self.assertEqual(self.conn.execute('SELECT limite FROM comunicaciones WHERE folio=%s', (f,)).fetchone()['limite'],
                         datetime.date(2027, 5, 25))
        self.assertEqual(next(x for x in self.L.abiertos_con_plazo(self.conn) if x['folio'] == f)['limite'], datetime.date(2027, 5, 26))
        self.assertEqual(self.L.marcar_vencidas(self.conn, datetime.date(2027, 5, 26)), [])
        ev = self.conn.execute("SELECT detalle FROM com_eventos WHERE folio=%s AND clase='plazo'", (f,)).fetchone()['detalle']
        self.assertEqual((ev['limite_anterior'], ev['limite']), ('2027-05-25', '2027-05-26'))
        self.assertEqual(self.L.verificar(self.conn), [])


class OrigenMop(Base):
    """Actos del MOP o del Inspector Fiscal que llegan por COAR (traspaso v6: ES-002 §3.2, ES-003 §3.6)."""
    def acto(self, **o):
        base = {'tipo': 'Oficio', 'numero': 'ORD-123', 'fecha_acto': '2027-04-05', 'fecha_comunicacion_coar': '2027-04-08', 'medio': 'Carta certificada'}
        base.update(o)
        return base

    def test_plazo_desde_la_comunicacion_de_coar(self):
        f = self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-090/27', tema='Contrato', origen_mop=self.acto(),
                     plazo={'id': 'REQUERIMIENTO_IF', 'fijada': '2027-04-20'})
        c = self.conn.execute('SELECT relaciones, limite FROM comunicaciones WHERE folio=%s', (f,)).fetchone()
        o = c['relaciones']['origen_mop']
        self.assertEqual((o['efecto'], o['copia']), ('2027-04-10', 'Sin copia'))       # carta certificada: 2 días corridos después
        self.assertEqual(c['limite'], datetime.date(2027, 4, 20))
        g = self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-091/27', tema='Contrato', origen_mop=self.acto(medio='En mano', fecha_comunicacion_coar='2027-04-09'),
                     plazo={'id': 'COBRO'})
        self.assertEqual(self.conn.execute('SELECT limite FROM comunicaciones WHERE folio=%s', (g,)).fetchone()['limite'],
                         datetime.date(2027, 4, 29))                                     # 20 días corridos desde la entrega en mano

    def test_obligatorios_y_solo_en_entrantes_de_coar(self):
        for o in ({'tipo': 'Circular'}, {'medio': 'Fax'}, {'fecha_acto': ''}, {'fecha_comunicacion_coar': '2027-04-01'}):
            with self.assertRaises(self.L.LibroError, msg=o):
                self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-092/27', tema='Contrato', origen_mop=self.acto(**o))
            self.conn.rollback()
        with self.assertRaisesRegex(self.L.LibroError, 'entrantes de COAR'):
            self.reg(sentido='saliente', tipo='CL', tema='Contrato', origen_mop=self.acto())
        self.conn.rollback()
        with self.assertRaisesRegex(self.L.LibroError, 'origen MOP'):                         # requiere_origen_mop
            self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-093/27', tema='Multa', plazo={'id': 'MULTA_MOP', 'evento': '2027-06-30'})
        self.conn.rollback()

    def test_multa_sin_vencimiento_para_coar_queda_marcada_y_avisa_a_la_direccion(self):
        f = self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-094/27', tema='Multa', origen_mop=self.acto(tipo='Resolución'),
                     plazo={'id': 'MULTA_MOP'})
        c = self.conn.execute('SELECT limite, plazo_notas FROM comunicaciones WHERE folio=%s', (f,)).fetchone()
        self.assertEqual((c['limite'], c['plazo_notas']), (None, [self.L.FALTA_VENCIMIENTO]))
        g = self.reg(sentido='entrante', tipo='CL', folio_coar='GGCA-095/27', tema='Multa', origen_mop=self.acto(tipo='Resolución'),
                     plazo={'id': 'MULTA_MOP', 'evento': '2027-06-30'})
        self.assertEqual(self.conn.execute('SELECT limite FROM comunicaciones WHERE folio=%s', (g,)).fetchone()['limite'],
                         datetime.date(2027, 6, 9))                                       # 15 días hábiles antes del 30-06
        avisados = [x[0] for x in self.L.avisos_origen_mop(self.conn)]
        self.assertIn(f, avisados)
        self.assertNotIn(f, [x[0] for x in self.L.avisos_origen_mop(self.conn)])           # una vez
        k = self.conn.execute("SELECT para, asunto FROM correos WHERE evento=%s", ('origen_mop:' + f,)).fetchone()
        self.assertEqual(k['para'], [DIRECTOR])
        self.assertIn('Acto del MOP: Resolución', k['asunto'])
        r = self.L.resumen_libro(self.conn)
        self.assertEqual(next(x for x in r['folios'] if x['folio'] == f)['origen_mop']['tipo'], 'Resolución')
        self.assertIn('Oficio', r['meta']['origen_mop']['tipos'])


class Cola(Base):
    def solicitud(self, **s):
        base = {'version': 1, 'id': uuid.uuid4().hex[:16], 'por': JP, 'accion': 'registrar',
                'datos': {'sentido': 'interno', 'tipo': 'INT', 'tema': 'Desde la Intranet'}}
        base.update(s)
        base['firma'] = self.L.firma(base, CLAVE)
        return base

    def test_firma_igual_que_la_intranet(self):
        # El mismo vector está en tools/pruebas-aislamiento/firma-libro.mts: la Intranet (TypeScript) firma igual.
        v = {'version': 1, 'id': 'prueba-0001', 'por': 'jp.prueba@visionaria.cl', 'accion': 'registrar',
             'datos': {'sentido': 'saliente', 'tipo': 'CL', 'tema': 'Subcontratos', 'descripcion': 'Respuesta, Ref. GGCA-072/26 · señal «ñ»',
                       'decision_mayor': True, 'destinatarios': [], 'plazo': {'id': 'CTAIMA', 'gatillo': '2026-12-28T12:00:00-03:00'}}}
        self.assertEqual(self.L.firma(v, CLAVE), 'da52167f3fbb02582caf469fd05a54446faed904207cd3203ee2fdd1fac4e1f5')

    def test_firma(self):
        s = self.solicitud()
        self.assertIsNone(self.L.validar_solicitud(s, CLAVE))
        self.assertIn('firma', self.L.validar_solicitud({**s, 'por': ADMIN}, CLAVE))   # cambiar «por» rompe la firma
        self.assertIn('clave', self.L.validar_solicitud(s, b'corta'))

    def test_ingestar_aplica_y_rechaza(self):
        buena = self.solicitud()
        falsa = {**self.solicitud(), 'por': ADMIN}
        archivos = {'a.json': json.dumps(buena).encode(), 'b.json': json.dumps(falsa).encode(), 'c.json': b'no es json'}
        subidos, movidos = {}, []

        class Dbx:
            def listar(self, carpeta):
                return [{'.tag': 'file', 'name': n, 'path_display': carpeta + '/' + n} for n in archivos]

            def descargar(self, ruta):
                return archivos[ruta.rsplit('/', 1)[1]], {}

            def subir(self, ruta, datos, modo, sobrescribir=False):
                subidos[ruta] = json.loads(datos)

            def mover(self, origen, destino):
                movidos.append(destino)

        os.environ['PARTE_PANEL_TOKEN'] = CLAVE.decode()
        try:
            self.assertEqual(self.L.ingestar(Dbx(), self.conn), 1)
        finally:
            os.environ.pop('PARTE_PANEL_TOKEN')
        cola = PROYECTO['libro']['cola']
        self.assertEqual(subidos[cola + '/procesados/a.resultado.json']['estado'], 'registrado')
        self.assertIn('firma', subidos[cola + '/rechazados/b.resultado.json']['motivo'])
        self.assertIn('JSON', subidos[cola + '/rechazados/c.resultado.json']['motivo'])
        self.assertEqual(sorted(movidos), [cola + '/procesados/a.json', cola + '/rechazados/b.json', cola + '/rechazados/c.json'])
        # Los resultados quedan en la base para la Intranet.
        r = {x['id']: x for x in self.conn.execute('SELECT id, estado, motivo, folio FROM com_solicitudes').fetchall()}
        self.assertEqual(r[buena['id']]['estado'], 'registrado')
        self.assertTrue(r[buena['id']]['folio'].startswith('CAR-INT-'))
        self.assertEqual(r['archivo:c.json']['estado'], 'rechazado')

    def test_resumen_para_la_intranet(self):
        from unittest import mock
        with mock.patch.object(self.L, 'hoy_chile', return_value=datetime.date(2027, 5, 20)):
            f = self.reg(tema='Seguros', descripcion='Pólizas', plazo={'limite': '2027-05-28', 'base': 'cl. 19.2'})
            g = self.reg(sentido='interno', tipo='INT', tema='Clima')
            self.L.agregar_nota(self.conn, g, 'Nota de prueba', JP)
            self.conn.commit()
            r = self.L.resumen_libro(self.conn, hoy=datetime.date(2027, 5, 20))
        x = next(y for y in r['folios'] if y['folio'] == f)
        self.assertEqual((x['estado'], x['limite'], x['semaforo'], x['habiles_restantes']), ('Borrador', '2027-05-28', 'amarillo', 5))
        self.assertTrue(x['asunto'].endswith('· ' + f))
        y = next(z for z in r['folios'] if z['folio'] == g)
        self.assertEqual((y['semaforo'], y['eventos'][-1]['clase'], y['eventos'][-1]['detalle']), ('sin_plazo', 'nota', {'texto': 'Nota de prueba'}))
        self.assertIn('Subcontratos', r['meta']['temas'])
        self.assertTrue(any(p['id'] == 'CTAIMA' for p in r['meta']['plazos']))
        self.assertEqual(r['meta']['administrador'], [ADMIN])


if __name__ == '__main__':
    unittest.main()
