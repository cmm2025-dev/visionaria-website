"""Hechos e instrucciones (E2.5 de Costa Arauco), contra PostgreSQL real (PARTE_DB_PRUEBA, como test_comunicaciones)."""
import datetime
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import test_comunicaciones as base  # noqa: E402
from parte import hechos  # noqa: E402

CFG = {'cola': '/CAR/Nucleo/Colas/Hechos', 'tipos': ['Falla energética', 'Clima', 'Caso fortuito o fuerza mayor', 'Otro']}
FOTO = b'\xff\xd8 foto de prueba'


def registro(**cambios):
    r = {'version': 1, 'id': 'hecho-0000-0001', 'clase': 'hecho', 'registrado_por': base.JP, 'registrado_en': '2027-03-01T10:15:00-03:00',
         'zona': 'R160', 'ubicaciones': ['R160-05', 'R160-06'], 'piloto': True,
         'archivos': [{'nombre': 'CAR-HECHO-0001-1.jpg', 'ruta': '/CAR/Nucleo/Hechos/_PILOTO/2027-03/hecho-0000-0001/CAR-HECHO-0001-1.jpg'}],
         'hecho': {'tipo': 'Falla energética', 'efecto': 'plazo', 'inicio': '2027-03-01T08:00:00-03:00', 'termino': None,
                   'dias_estimados': 3, 'actividades': 'E07 Energía', 'testigos': 'Jefe de cuadrilla', 'descripcion': 'Corte de la distribuidora'}}
    r.update(cambios)
    return r


class Dbx:
    def __init__(self, archivos=None):
        self.archivos, self.subidos, self.movidos = archivos or {}, {}, []

    def listar(self, carpeta):
        return [{'.tag': 'file', 'name': n.rsplit('/', 1)[1], 'path_display': n} for n in self.archivos if n.rsplit('/', 1)[0] == carpeta]

    def descargar(self, ruta):
        if ruta in self.archivos:
            return self.archivos[ruta], {}
        return FOTO, {}

    def subir(self, ruta, datos, modo, sobrescribir=False):
        self.subidos[ruta] = json.loads(datos)

    def mover(self, origen, destino):
        self.movidos.append(destino)


class Validacion(unittest.TestCase):
    def test_hecho_e_instruccion(self):
        r = hechos.validar(registro(), CFG)
        self.assertEqual((r['clase'], r['hecho']['efecto'], r['hecho']['inicio'].hour), ('hecho', 'plazo', 8))
        i = hechos.validar(registro(id='inst-0000-0001', clase='instruccion', hecho=None, instruccion={
            'quien': 'COAR', 'forma': 'verbal', 'pide': 'Retirar el andamio', 'plazo': '2027-03-05', 'recibida': '2027-03-01T11:00:00-03:00'}), CFG)
        self.assertEqual((i['instruccion']['forma'], i['instruccion']['plazo']), ('verbal', '2027-03-05'))

    def test_errores(self):
        for cambio, texto in (({'version': 2}, 'Versión'), ({'id': 'x'}, 'identificador'), ({'clase': 'otra'}, 'hecho o una instrucción'),
                              ({'hecho': {**registro()['hecho'], 'tipo': 'Inventado'}}, 'lista'),
                              ({'hecho': {**registro()['hecho'], 'efecto': 'nada'}}, 'efecto'),
                              ({'hecho': {**registro()['hecho'], 'termino': '2027-02-01T00:00:00-03:00'}}, 'anterior'),
                              ({'archivos': [{'nombre': 'x.exe', 'ruta': '/CAR/x.exe'}]}, 'archivo'),
                              ({'ubicaciones': ['../etc']}, 'ubicaciones')):
            with self.assertRaisesRegex(hechos.HechoError, texto, msg=cambio):
                hechos.validar(registro(**cambio), CFG)


class Registro(base.Base):
    def test_hecho_abre_folio_con_plazo_y_avisa(self):
        r = hechos.validar(registro(), CFG)
        with mock.patch.object(self.L, 'hoy_chile', return_value=datetime.date(2027, 3, 1)):
            folio = hechos.registrar(self.conn, Dbx(), r)
        self.conn.commit()
        c = self.conn.execute('SELECT sentido, tipo, tema, limite, plazo, relaciones, origen FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()
        self.assertEqual((c['sentido'], c['tipo'], c['tema'], c['origen']), ('interno', 'INT', 'Energía', 'hecho'))
        self.assertEqual((c['plazo']['id'], c['limite']), ('AMPLIACION_PLAZO', datetime.date(2027, 3, 31)))      # 30 días corridos
        self.assertEqual(c['relaciones']['hecho'], r['id'])
        docs = self.conn.execute('SELECT nombre, sha256 FROM com_documentos WHERE folio=%s', (folio,)).fetchall()
        self.assertEqual([d['nombre'] for d in docs], ['CAR-HECHO-0001-1.jpg'])
        correo = self.conn.execute("SELECT tipo, asunto, para, detalle FROM correos WHERE evento=%s", ('hecho:' + r['id'],)).fetchone()
        self.assertEqual((correo['tipo'], correo['para']), ('INT', ['admin.prueba@visionaria.cl']))
        self.assertIn('[INT][Energía] Nuevo hecho en terreno: Falla energética · ' + folio, correo['asunto'])
        self.assertEqual(hechos.registrar(self.conn, Dbx(), r), folio)                                  # una sola vez
        self.assertEqual(self.L.verificar(self.conn), [])

    def test_costo_usa_el_plazo_de_cobro(self):
        r = hechos.validar(registro(id='hecho-0000-0002', hecho={**registro()['hecho'], 'efecto': 'costo'}), CFG)
        folio = hechos.registrar(self.conn, Dbx(), r)
        self.conn.commit()
        c = self.conn.execute('SELECT plazo, limite FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()
        self.assertEqual((c['plazo']['id'], c['limite']), ('COBRO', datetime.date(2027, 3, 21)))       # 20 días corridos (cl. 35.6)

    def test_instruccion_verbal_entra_como_coar_con_su_plazo(self):
        r = hechos.validar(registro(id='inst-0000-0002', clase='instruccion', hecho=None, archivos=[], instruccion={
            'quien': 'COAR', 'forma': 'verbal', 'nombre': 'Supervisor de COAR', 'pide': 'Retirar el andamio',
            'plazo': '2027-03-05', 'recibida': '2027-03-01T11:00:00-03:00'}), CFG)
        folio = hechos.registrar(self.conn, Dbx(), r)
        self.conn.commit()
        self.assertEqual(folio, 'COAR-SN-20270301-inst-0')
        c = self.conn.execute('SELECT sentido, tipo, limite, plazo FROM comunicaciones WHERE folio=%s', (folio,)).fetchone()
        self.assertEqual((c['sentido'], c['tipo'], c['limite'], c['plazo']['id']), ('entrante', 'CL', datetime.date(2027, 3, 5), 'ORDEN_ESCRITA'))
        texto = self.conn.execute("SELECT asunto FROM correos WHERE evento=%s", ('hecho:' + r['id'],)).fetchone()['asunto']
        self.assertIn('Instrucción verbal de COAR', texto)

    def test_aviso_a_los_20_dias_una_vez_y_no_si_cerro(self):
        r = hechos.validar(registro(id='hecho-0000-0003'), CFG)
        folio = hechos.registrar(self.conn, Dbx(), r)
        self.conn.commit()
        self.assertEqual(hechos.avisos_20_dias(self.conn, datetime.date(2027, 3, 20)), [])
        self.assertEqual(hechos.avisos_20_dias(self.conn, datetime.date(2027, 3, 21)), [r['id']])
        self.assertEqual(hechos.avisos_20_dias(self.conn, datetime.date(2027, 3, 22)), [])
        asunto = self.conn.execute("SELECT asunto FROM correos WHERE evento=%s", ('hecho20:' + r['id'],)).fetchone()['asunto']
        self.assertIn('Ampliación de plazo: vence el 31-03-2027', asunto)
        s = hechos.validar(registro(id='hecho-0000-0004'), CFG)
        g = hechos.registrar(self.conn, Dbx(), s)
        self.L.cambiar_estado(self.conn, g, self.L.CERRADO, base.ADMIN)
        self.conn.commit()
        self.assertNotIn(s['id'], hechos.avisos_20_dias(self.conn, datetime.date(2027, 3, 25)))

    def test_cola_registra_y_rechaza_sin_borrar(self):
        buena = registro(id='hecho-0000-0005')
        mala = registro(id='hecho-0000-0006', hecho={**registro()['hecho'], 'tipo': 'Inventado'})
        dbx = Dbx({CFG['cola'] + '/_PILOTO/a.json': json.dumps(buena).encode(), CFG['cola'] + '/b.json': json.dumps(mala).encode()})
        self.assertEqual(hechos.ingestar(dbx, self.conn, CFG), 1)
        self.assertEqual(dbx.subidos[CFG['cola'] + '/_PILOTO/procesados/a.resultado.json']['estado'], 'registrado')
        self.assertIn('lista', dbx.subidos[CFG['cola'] + '/rechazados/b.resultado.json']['motivo'])
        self.assertEqual(sorted(dbx.movidos), [CFG['cola'] + '/_PILOTO/procesados/a.json', CFG['cola'] + '/rechazados/b.json'])
        for sql in ("UPDATE hechos SET folio=folio", 'DELETE FROM hechos'):
            with self.assertRaises(Exception):
                self.conn.execute(sql)
            self.conn.rollback()
        r = self.L.resumen_libro(self.conn)
        x = next(f for f in r['folios'] if f['registro'] and f['registro']['id'] == 'hecho-0000-0005')
        self.assertEqual(x['registro']['hecho']['tipo'], 'Falla energética')


if __name__ == '__main__':
    unittest.main()
