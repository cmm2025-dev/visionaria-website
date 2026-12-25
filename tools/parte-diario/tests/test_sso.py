"""Prevención e incidentes (E4 de Costa Arauco), contra PostgreSQL real (PARTE_DB_PRUEBA, como test_comunicaciones)."""
import datetime
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import test_comunicaciones as base  # noqa: E402
from parte import sso  # noqa: E402

CHILE = datetime.timezone(datetime.timedelta(hours=-3))


def incidente(**c):
    r = {'version': 1, 'id': 'sso-inc-0001', 'clase': 'incidente', 'registrado_por': base.JP, 'zona': 'R160', 'ubicacion': 'R160-05',
         'momento': '2027-04-05T10:30:00-03:00', 'tipo': 'Incidente o casi accidente', 'descripcion': 'Cae una herramienta desde el canastillo',
         'testigos': 'Jefe de cuadrilla, Dictek', 'usuarios_via': False, 'archivos': [], 'piloto': False}
    r.update(c)
    return r


class Dbx:
    def __init__(self, archivos=None):
        self.archivos, self.subidos, self.movidos = archivos or {}, {}, []

    def listar(self, carpeta):
        return [{'.tag': 'file', 'name': r.rsplit('/', 1)[1], 'path_display': r} for r in self.archivos if r.rsplit('/', 1)[0] == carpeta]

    def descargar(self, ruta):
        return self.archivos[ruta], {}

    def subir(self, ruta, datos, modo, sobrescribir=False):
        self.subidos[ruta] = json.loads(datos)

    def mover(self, origen, destino):
        self.movidos.append(destino)


class Validacion(unittest.TestCase):
    def test_tres_clases(self):
        self.assertEqual(sso.validar(incidente())['tipo'], 'Incidente o casi accidente')
        c = sso.validar({'version': 1, 'id': 'sso-cha-0001', 'clase': 'charla', 'registrado_por': base.JP, 'zona': 'R160', 'momento': '2027-04-05T08:00:00-03:00',
                         'tema': 'Trabajo en altura', 'empresa': 'Dictek', 'asistentes': ['A-1'],
                         'archivos': [{'nombre': 'firma-A-1.png', 'ruta': '/CAR/Nucleo/SSO/x/firma-A-1.png', 'trabajador': 'A-1'}]})
        self.assertEqual(c['asistentes'], ['A-1'])
        v = sso.validar({'version': 1, 'id': 'sso-ver-0001', 'clase': 'verificacion', 'registrado_por': base.JP, 'zona': 'R160', 'momento': '2027-04-05T08:00:00-03:00',
                         'tipo': 'EPP', 'items': [{'item': 'Casco', 'estado': 'cumple'}, {'item': 'Guantes', 'estado': 'no_cumple', 'observacion': 'Sin guantes'}]})
        self.assertEqual(v['items'][1]['estado'], 'no_cumple')

    def test_errores(self):
        with self.assertRaisesRegex(sso.SsoError, 'tipo'):
            sso.validar(incidente(tipo='Choque'))
        with self.assertRaisesRegex(sso.SsoError, 'firmas'):
            sso.validar({'version': 1, 'id': 'sso-cha-0002', 'clase': 'charla', 'registrado_por': base.JP, 'zona': 'R160', 'momento': '2027-04-05T08:00:00-03:00',
                         'tema': 'X', 'empresa': 'Dictek', 'asistentes': ['A-1', 'A-2'], 'archivos': [{'nombre': 'f.png', 'ruta': '/x/f.png', 'trabajador': 'A-1'}]})
        with self.assertRaisesRegex(sso.SsoError, 'no habilitados'):
            sso.validar({'version': 1, 'id': 'sso-cha-0003', 'clase': 'charla', 'registrado_por': base.JP, 'zona': 'R160', 'momento': '2027-04-05T08:00:00-03:00',
                         'tema': 'X', 'empresa': 'Dictek', 'asistentes': ['A-9'], 'archivos': [{'nombre': 'f.png', 'ruta': '/x/f.png', 'trabajador': 'A-9'}]}, habilitados={})


class Registro(base.Base):
    def test_incidente_avisa_y_prepara_el_folio_cl(self):
        r = sso.validar(incidente(tipo='Evento con usuarios de la vía', usuarios_via=True))
        folio = sso.registrar(self.conn, Dbx(), r)
        self.conn.commit()
        c = self.conn.execute('SELECT sentido, tipo, tema, plazo, relaciones FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()
        self.assertEqual((c['sentido'], c['tipo'], c['tema'], c['plazo']['id'], c['relaciones']['evento_sso']), ('saliente', 'CL', 'Incidente', 'ACCIDENTE', r['id']))
        self.assertEqual(self.L.estado_actual(self.conn, folio), ('Borrador', False))                      # lo envía el Administrador
        k = self.conn.execute("SELECT tipo, asunto, para FROM correos WHERE evento=%s", ('sso:' + r['id'],)).fetchone()
        self.assertEqual((k['tipo'], k['para']), ('INT', ['admin.prueba@visionaria.cl']))
        self.assertIn('[INT][Incidente] Evento con usuarios de la vía en R160-05', k['asunto'])
        self.assertIsNone(sso.registrar(self.conn, Dbx(), r))                                              # una vez

    def test_medidas_investigacion_y_cierre(self):
        r = sso.validar(incidente(id='sso-inc-0002', tipo='Accidente sin tiempo perdido'))
        sso.registrar(self.conn, Dbx(), r)
        self.conn.commit()

        def s(accion, **d):
            return {'version': 1, 'id': 'sol-%s-%s' % (accion[-6:], d.get('n', '1')), 'por': base.ADMIN, 'accion': accion, **{k: v for k, v in d.items() if k != 'n'}}
        res = sso.aplicar(self.conn, s('sso_medida', evento=r['id'], descripcion='Amarrar herramientas', responsable='Supervisor', plazo='2027-04-10'))
        medida = res['medida']
        with self.assertRaisesRegex(self.L.LibroError, 'investigación'):
            sso.aplicar(self.conn, s('sso_cerrar', evento=r['id']))
        sso.aplicar(self.conn, s('sso_investigacion', evento=r['id'], hechos='Herramienta suelta', causas='Sin amarre'))
        with self.assertRaisesRegex(self.L.LibroError, 'sin verificar'):
            sso.aplicar(self.conn, s('sso_cerrar', evento=r['id'], n='2'))
        self.assertEqual(sso.estado_evento(self.conn, r['id'], datetime.date(2027, 4, 11))['medidas'][0]['vencida'], True)
        avisos = sso.avisos_vencidos(self.conn, datetime.datetime(2027, 4, 11, 12, tzinfo=CHILE))
        self.assertIn('medida:' + medida, avisos)
        self.assertNotIn('medida:' + medida, sso.avisos_vencidos(self.conn, datetime.datetime(2027, 4, 12, 12, tzinfo=CHILE)))
        sso.aplicar(self.conn, s('sso_verificar', medida=medida, evidencia='Revisado en terreno'))
        self.assertEqual(sso.aplicar(self.conn, s('sso_cerrar', evento=r['id'], n='3'))['estado'], 'aplicado')
        with self.assertRaisesRegex(self.L.LibroError, 'cerrado'):
            sso.aplicar(self.conn, s('sso_medida', evento=r['id'], descripcion='Otra', responsable='X', plazo='2027-05-01', n='4'))
        self.conn.commit()
        for sql in ('UPDATE sso_acciones SET por=por', 'DELETE FROM eventos_sso'):
            with self.assertRaises(Exception):
                self.conn.execute(sql)
            self.conn.rollback()

    def test_informe_a_las_48_horas_y_resumen(self):
        r = sso.validar(incidente(id='sso-inc-0003', tipo='Accidente con tiempo perdido', momento='2027-05-02T09:00:00-03:00'))
        sso.registrar(self.conn, Dbx(), r)
        self.conn.commit()
        self.assertNotIn('informe:' + r['id'], sso.avisos_vencidos(self.conn, datetime.datetime(2027, 5, 4, 8, tzinfo=CHILE)))
        self.assertIn('informe:' + r['id'], sso.avisos_vencidos(self.conn, datetime.datetime(2027, 5, 4, 10, tzinfo=CHILE)))
        with mock.patch.object(sso, 'config', return_value={'cola': '/CAR/Nucleo/Colas/SSO'}):
            x = sso.resumen(self.conn, hoy=datetime.date(2027, 5, 12))
        self.assertEqual(x['dias_sin_accidentes'], 10)
        self.assertGreaterEqual(x['abiertos'], 1)

    def test_cola_y_verificacion_que_no_cumple(self):
        v = {'version': 1, 'id': 'sso-ver-0002', 'clase': 'verificacion', 'registrado_por': base.JP, 'zona': 'R160', 'momento': '2027-04-05T08:00:00-03:00',
             'tipo': 'Trabajo en altura', 'items': [{'item': 'Arnés y línea de vida', 'estado': 'no_cumple'}]}
        dbx = Dbx({'/CAR/Nucleo/Colas/SSO/_PILOTO/a.json': json.dumps(v).encode(), '/CAR/Nucleo/Colas/SSO/b.json': json.dumps(incidente(id='sso-inc-0004', tipo='Choque')).encode()})
        self.assertEqual(sso.ingestar(dbx, self.conn, {'cola': '/CAR/Nucleo/Colas/SSO'}), 1)
        self.assertEqual(sorted(x.rsplit('/', 2)[1] for x in dbx.movidos), ['procesados', 'rechazados'])
        self.assertFalse(self.conn.execute('SELECT cumple FROM permisos WHERE id=%s', ('sso-ver-0002',)).fetchone()['cumple'])
        self.assertIn('no cumple', self.conn.execute("SELECT asunto FROM correos WHERE evento='sso-verif:sso-ver-0002'").fetchone()['asunto'])

    def test_solicitud_firmada_por_la_cola_del_libro(self):
        r = sso.validar(incidente(id='sso-inc-0005'))
        sso.registrar(self.conn, Dbx(), r)
        self.conn.commit()
        s = {'version': 1, 'id': 'sol-sso-00000001', 'por': base.ADMIN, 'accion': 'sso_investigacion', 'evento': r['id'], 'hechos': 'H', 'causas': 'C'}
        s['firma'] = self.L.firma(s, base.CLAVE)
        self.assertIsNone(self.L.validar_solicitud(s, base.CLAVE))
        self.assertEqual(self.L.aplicar(self.conn, s)['estado'], 'aplicado')


if __name__ == '__main__':
    unittest.main()
