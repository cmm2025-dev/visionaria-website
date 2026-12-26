"""Señalización y segregación (E5 de Costa Arauco), contra PostgreSQL real (PARTE_DB_PRUEBA, como test_comunicaciones)."""
import datetime
import json
import os
import sys
import unittest
import uuid

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import test_comunicaciones as base  # noqa: E402
from parte import comunicaciones as L, senalizacion as S  # noqa: E402

D = datetime.date
CFG = {'cola': '/CAR/Nucleo/Colas/Senalizacion', 'estado': '/CAR/Nucleo/Estado', 'zonas': ['R160', 'LPR'], 'avisar_dias': [1, 3],
       'fotos_min': {'instalacion': 2, 'retiro': 2}}
ITEMS = [{'item': 'Zona de advertencia', 'estado': 'cumple'}, {'item': 'Banderilleros', 'estado': 'no_aplica'}]
FOTOS = [{'nombre': 'PSS-1.jpg', 'ruta': '/CAR/Nucleo/Senalizacion/2027-04/x/PSS-1.jpg'}, {'nombre': 'PSS-2.jpg', 'ruta': '/CAR/Nucleo/Senalizacion/2027-04/x/PSS-2.jpg'}]
GPS = {'lat': -37.0, 'lon': -73.1, 'accuracy': 8}


def plan(**c):
    s = {'accion': 'pss_plan', 'ubicacion': 'R160-05', 'zona': 'R160', 'tipologias': ['SG-01'], 'km': '20+100', 'sentido': 'Norte', 'pista': 'Berma',
         'elementos': '20 conos, 4 señales', 'banderilleros': 1, 'vehiculo_proteccion': True, 'empresa': 'Dictek', 'responsable': 'Supervisor Dictek',
         'ventana': {'desde': '2027-04-01', 'hasta': '2027-04-30', 'horario': '09:00 a 17:00'}}
    s.update(c)
    return s


class Dbx:
    def __init__(self, archivos=None):
        self.archivos, self.subidos, self.movidos = archivos or {}, {}, []

    def listar(self, carpeta):
        hijos = {}
        for r in self.archivos:
            if r.startswith(carpeta + '/'):
                resto = r[len(carpeta) + 1:].split('/')
                hijos[resto[0]] = {'.tag': 'file' if len(resto) == 1 else 'folder', 'name': resto[0], 'path_display': carpeta + '/' + resto[0]}
        return list(hijos.values())

    def descargar(self, ruta):
        if ruta not in self.archivos:
            from parte.dropbox import DropboxError
            raise DropboxError(409, 'path/not_found/')
        return self.archivos[ruta], {}

    def subir(self, ruta, datos, modo, sobrescribir=False):
        self.subidos[ruta] = json.loads(datos)

    def mover(self, origen, destino):
        self.movidos.append(destino)
        self.archivos.pop(origen, None)

    def metadata(self, ruta):
        if ruta in self.archivos:
            return {'.tag': 'file'}
        from parte.dropbox import DropboxError
        raise DropboxError(409, 'path/not_found/')


class Servicio(base.Base):
    def sol(self, **s):
        r = S.aplicar(self.conn, {'id': str(uuid.uuid4()), 'por': base.JP, **s}, CFG)
        self.conn.commit()
        return r

    def reg(self, clase, p, version=1, **c):
        r = {'version': 1, 'id': 'pss-%s' % uuid.uuid4().hex[:12], 'clase': clase, 'plan': p, 'version_plan': version, 'momento': '2027-04-05T09:00:00-03:00',
             'items': ITEMS if clase != 'incidencia' else [], 'archivos': FOTOS, 'gps': GPS, 'registrado_por': base.JP, 'empresa': 'Dictek'}
        r.update(c)
        obs = S.registrar(self.conn, S.validar(r), CFG)
        self.conn.commit()
        return obs

    def test_plan_versiones_atr_instalacion_y_retiro(self):
        p = self.sol(**plan(ubicacion='R160-07'))['plan']
        self.assertEqual(p, 'PSS-R160-07-1')
        hoy = D(2027, 4, 5)
        self.assertEqual(S.estado_plan(self.conn, p, hoy)['estado'], 'Sin ATR')
        self.sol(accion='pss_atr', plan=p, version=1, numero='ATR-COAR-15', desde='2027-04-01', hasta='2027-04-10')
        e = S.estado_plan(self.conn, p, hoy)
        self.assertEqual((e['estado'], e['habilitada']), ('Por instalar', False))
        # Instalación incompleta (una foto): no habilita y avisa.
        obs = self.reg('instalacion', p, archivos=FOTOS[:1])
        self.assertTrue(any('foto' in o for o in obs))
        self.assertEqual(S.estado_plan(self.conn, p, hoy)['estado'], 'Instalación incompleta')
        self.reg('instalacion', p)
        e = S.estado_plan(self.conn, p, hoy)
        self.assertEqual((e['estado'], e['habilitada']), ('Habilitada', True))
        # Una versión nueva (cambio de tipología) necesita su propia ATR y una instalación nueva.
        r = self.sol(**plan(plan=p, tipologias=['SG-01', 'SG-07'], motivo='COAR dispone trabajo nocturno', ubicacion=None, zona=None))
        self.assertEqual(r['version'], 2)
        e = S.estado_plan(self.conn, p, hoy)
        self.assertEqual((e['estado'], e['habilitada'], e['datos']['tipologias']), ('Sin ATR', False, ['SG-01', 'SG-07']))
        with self.assertRaisesRegex(L.LibroError, 'motivo'):
            self.sol(**plan(plan=p, ubicacion=None))
        self.conn.rollback()
        self.sol(accion='pss_atr', plan=p, version=2, numero='ATR-COAR-16', desde='2027-04-05', hasta='2027-04-20')
        self.assertEqual(S.estado_plan(self.conn, p, hoy)['estado'], 'Por instalar')
        obs = self.reg('instalacion', p, version=1)                                        # versión vieja: observación, no habilita
        self.assertTrue(any('versión 1' in o for o in obs))
        self.assertFalse(S.estado_plan(self.conn, p, hoy)['habilitada'])
        self.reg('instalacion', p, version=2)
        self.assertTrue(S.estado_plan(self.conn, p, hoy)['habilitada'])
        # Con la señalización instalada no se cierra desde la Intranet: se cierra con el retiro.
        with self.assertRaisesRegex(Exception, 'retiro'):
            self.sol(accion='pss_cerrar', plan=p, motivo='x')
        self.conn.rollback()
        self.reg('retiro', p, version=2)
        e = S.estado_plan(self.conn, p, hoy)
        self.assertEqual((e['estado'], e['cerrado'], e['habilitada']), ('Cerrado', True, False))
        with self.assertRaisesRegex(S.SenalizacionError, 'cerrado'):
            self.reg('inspeccion', p, version=2)
        self.conn.rollback()
        self.assertEqual(self.sol(**plan(ubicacion='R160-07'))['plan'], 'PSS-R160-07-2')

    def test_validaciones(self):
        with self.assertRaisesRegex(Exception, 'tipología'):
            self.sol(**plan(tipologias=['SG-99']))
        self.conn.rollback()
        with self.assertRaisesRegex(Exception, 'no lleva plan'):
            self.sol(**plan(ubicacion='CPD-01', zona='CPD'))
        self.conn.rollback()
        with self.assertRaisesRegex(Exception, 'ventana'):
            self.sol(**plan(ventana={'desde': '2027-04-10', 'hasta': '2027-04-01', 'horario': 'x'}))
        self.conn.rollback()
        p = self.sol(**plan(ubicacion='R160-08'))['plan']
        with self.assertRaisesRegex(Exception, 'vence antes'):
            self.sol(accion='pss_atr', plan=p, version=1, numero='A', desde='2027-04-10', hasta='2027-04-01')
        self.conn.rollback()
        with self.assertRaisesRegex(Exception, 'versión 3'):
            self.sol(accion='pss_atr', plan=p, version=3, numero='A', desde='2027-04-01', hasta='2027-04-02')
        self.conn.rollback()
        with self.assertRaisesRegex(S.SenalizacionError, 'observación'):
            S.validar({'version': 1, 'id': 'pss-abcdefgh', 'clase': 'inspeccion', 'plan': p, 'version_plan': 1, 'momento': '2027-04-05T09:00:00-03:00',
                       'items': [{'item': 'Conos', 'estado': 'no_cumple'}], 'registrado_por': base.JP})
        with self.assertRaisesRegex(S.SenalizacionError, 'incidencia'):
            S.validar({'version': 1, 'id': 'pss-abcdefgi', 'clase': 'incidencia', 'plan': p, 'version_plan': 1, 'momento': '2027-04-05T09:00:00-03:00',
                       'registrado_por': base.JP})
        # Anular una ATR exige el motivo y deja el plan sin autorización.
        a = self.sol(accion='pss_atr', plan=p, version=1, numero='ATR-1', desde='2027-04-01', hasta='2027-04-30')['atr']
        with self.assertRaisesRegex(Exception, 'motivo'):
            self.sol(accion='pss_anular_atr', atr=a)
        self.conn.rollback()
        self.sol(accion='pss_anular_atr', atr=a, motivo='COAR la reemplazó')
        self.assertEqual(S.estado_plan(self.conn, p, D(2027, 4, 5))['estado'], 'Sin ATR')
        self.sol(accion='pss_cerrar', plan=p, motivo='La faena no se hizo')
        self.assertTrue(S.estado_plan(self.conn, p, D(2027, 4, 5))['cerrado'])

    def test_solo_agregar(self):
        p = self.sol(**plan(ubicacion='R160-09'))['plan']
        with self.assertRaises(Exception):
            self.conn.execute("UPDATE pss_versiones SET zona='LPR' WHERE plan=%s", (p,))
        self.conn.rollback()

    def test_avisos_faenas_json_y_parte_sin_faena(self):
        p = self.sol(**plan(ubicacion='R160-10'))['plan']
        self.sol(accion='pss_atr', plan=p, version=1, numero='ATR-COAR-20', desde='2027-04-01', hasta='2027-04-08')
        self.reg('instalacion', p, momento='2027-04-02T08:00:00-03:00')
        # Faltan 6 días: nada. Faltan 3: aviso de 3. Falta 1: aviso de 1. Una vez cada uno.
        self.assertFalse([a for a in S.avisos(self.conn, CFG, D(2027, 4, 2)) if a.startswith('vence')])
        self.assertEqual([a.split(':')[0] for a in S.avisos(self.conn, CFG, D(2027, 4, 5)) if a.startswith('vence')], ['vence3'])
        self.assertFalse([a for a in S.avisos(self.conn, CFG, D(2027, 4, 6)) if a.startswith('vence')])
        self.assertEqual([a.split(':')[0] for a in S.avisos(self.conn, CFG, D(2027, 4, 7)) if a.startswith('vence')], ['vence1'])
        # Vencida con la señalización instalada: aviso una vez y la faena deja de estar habilitada.
        avisos = S.avisos(self.conn, CFG, D(2027, 4, 9))
        self.assertTrue(any(a.startswith('sin_atr:' + p) for a in avisos))
        self.assertFalse(any(a.startswith('sin_atr:' + p) for a in S.avisos(self.conn, CFG, D(2027, 4, 9))))
        e = S.estado_plan(self.conn, p, D(2027, 4, 9))
        self.assertEqual((e['estado'], e['habilitada']), ('ATR vencida', False))
        self.assertTrue(any('sin ATR vigente' in o['texto'] for o in e['observaciones']))
        # faenas.json: lo justo para la app.
        dbx = Dbx()
        cuerpo = S.publicar(dbx, self.conn, CFG, D(2027, 4, 5))
        f = next(x for x in cuerpo['faenas'] if x['plan'] == p)
        self.assertEqual((f['habilitada'], f['atr']['numero'], f['empresa']), (True, 'ATR-COAR-20', 'Dictek'))
        self.assertNotIn('registros', f)
        self.assertIn('/CAR/Nucleo/Estado/faenas.json', dbx.subidos)
        # Parte diario de R160-10: el 05-04 estaba habilitada; el 10-04, no (ATR vencida). R160-11 nunca tuvo plan.
        self.conn.execute("INSERT INTO comunas (comuna, prefijo) VALUES ('R160', 'CAR') ON CONFLICT DO NOTHING")
        for i, (fecha, punto) in enumerate(((D(2027, 4, 5), 'R160-10'), (D(2027, 4, 10), 'R160-10'), (D(2027, 4, 10), 'R160-11'))):
            self.conn.execute('''INSERT INTO registros (id, comuna, fila, id_planilla, fecha, punto, hecho, registrado_por, origen)
                                 VALUES (%s,'R160',%s,%s,%s,%s,'E01',%s,'app')''', ('app-%s' % uuid.uuid4().hex[:10], 900 + i, 'CAR-P%04d' % (900 + i), fecha, punto, base.JP))
        self.conn.commit()
        partes = S.partes_sin_faena(self.conn, CFG, D(2027, 4, 11))
        self.assertEqual(sorted(partes), ['parte:2027-04-10:R160-10', 'parte:2027-04-10:R160-11'])
        self.assertEqual(S.partes_sin_faena(self.conn, CFG, D(2027, 4, 11)), [])

    def test_decisiones_de_la_direccion(self):
        # 2. CPD no lleva plan, salvo una faena marcada «afecta la vía»; entonces su parte diario se revisa.
        with self.assertRaisesRegex(L.LibroError, 'afecta la vía'):
            self.sol(**plan(ubicacion='CPD-CHI', zona='CPD'))
        self.conn.rollback()
        p = self.sol(**plan(ubicacion='CPD-CHI', zona='CPD', tipologias=['SG-06'], afecta_via=True))['plan']
        self.assertTrue(S.estado_plan(self.conn, p, D(2027, 4, 5))['datos']['afecta_via'])
        self.assertTrue(next(f for f in S.publicable(self.conn, CFG, D(2027, 4, 5))['faenas'] if f['plan'] == p)['afecta_via'])
        # 3. Carga diferida: un parte de una fecha sin faena habilitada, recibido 4 días hábiles después, avisa también al Administrador.
        self.conn.execute("INSERT INTO comunas (comuna, prefijo) VALUES ('CPD', 'CAR') ON CONFLICT DO NOTHING")
        self.conn.execute('''INSERT INTO registros (id, comuna, fila, id_planilla, fecha, punto, hecho, registrado_por, origen, recibido_en)
                             VALUES (%s,'CPD',950,'CAR-P0950','2027-04-05','CPD-CHI','E01',%s,'app','2027-04-09T12:00:00-03:00')''', ('app-dif-' + uuid.uuid4().hex[:8], base.JP))
        self.conn.commit()
        enviados = []
        orig = S._avisar
        S._avisar = lambda conn, clave, d, t, administrador=False: (enviados.append((clave, administrador, t)), orig(conn, clave, d, t, administrador))[1]
        try:
            S.partes_sin_faena(self.conn, CFG, D(2027, 4, 10))
        finally:
            S._avisar = orig
        clave, admin, texto = next(e for e in enviados if e[0] == 'parte:2027-04-05:CPD-CHI')
        self.assertTrue(admin)
        self.assertIn('Carga diferida', texto)
        self.assertIn('4 días hábiles', texto)
        # 4. Sin GPS: la tercera instalación o retiro sin GPS en 30 días avisa (una vez al mes).
        q = self.sol(**plan(ubicacion='R160-14'))['plan']
        por = 'sin.gps@visionaria.cl'
        for i in range(3):
            self.reg('instalacion', q, gps=None, registrado_por=por, momento='2027-04-0%dT09:00:00-03:00' % (i + 2))
        self.assertTrue(self.conn.execute('SELECT 1 FROM pss_avisos WHERE clave=%s', ('sin_gps:%s:2027-04' % por,)).fetchone())

    def test_ingesta_de_la_cola(self):
        p = self.sol(**plan(ubicacion='R160-12'))['plan']
        bueno = {'version': 1, 'id': 'pss-cola-0001', 'clase': 'inspeccion', 'plan': p, 'version_plan': 1, 'momento': '2027-04-05T11:00:00-03:00',
                 'items': [{'item': 'Conos', 'estado': 'no_cumple', 'observacion': 'Dos conos caídos'}], 'registrado_por': base.JP}
        otro = dict(bueno, id='pss-cola-0002', plan='PSS-R160-99-1')
        dbx = Dbx({'%s/%s/a.json' % (CFG['cola'], p): json.dumps(bueno).encode(), '%s/%s/b.json' % (CFG['cola'], p): json.dumps(otro).encode()})
        self.assertEqual(S.ingestar(dbx, self.conn, CFG), 1)
        self.assertTrue(any(m.endswith('/procesados/a.json') for m in dbx.movidos))
        self.assertTrue(any(m.endswith('/rechazados/b.json') for m in dbx.movidos))
        e = S.estado_plan(self.conn, p, D(2027, 4, 5))
        self.assertTrue(any('Dos conos caídos' in o['texto'] for o in e['observaciones']))
        self.assertTrue(self.conn.execute("SELECT 1 FROM pss_avisos WHERE clave='registro:pss-cola-0001'").fetchone())
        r = S.resumen(self.conn, CFG, D(2027, 4, 5))
        self.assertGreaterEqual(r['con_observaciones'], 1)

    def test_solicitud_firmada_llega_al_modulo(self):
        s = {'version': 1, 'id': str(uuid.uuid4()), 'por': base.JP, **plan(ubicacion='R160-13')}
        s['firma'] = L.firma(s, b'x' * 40)
        self.assertIsNone(L.validar_solicitud(s, b'x' * 40))
        r = L.aplicar(self.conn, s)
        self.conn.commit()
        self.assertEqual(r['plan'], 'PSS-R160-13-1')


if __name__ == '__main__':
    unittest.main()
