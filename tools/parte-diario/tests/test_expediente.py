"""Expediente por tema e importación del libro llevado fuera del sistema (E2.6), y la lista de hechos para el estado de
pago (E2.7). Contra PostgreSQL real (PARTE_DB_PRUEBA, como test_comunicaciones)."""
import datetime
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import test_comunicaciones as base  # noqa: E402
from test_entrada import xlsx  # noqa: E402
from parte import expediente, hechos  # noqa: E402


class Dbx:
    def __init__(self):
        self.subidos, self.copiados = {}, []

    def subir(self, ruta, datos, modo, sobrescribir=False):
        self.subidos[ruta] = datos

    def copiar(self, origen, destino):
        self.copiados.append((origen, destino))

    def descargar(self, ruta):
        return b'\xff\xd8 foto', {}


CFG = {'expedientes': '/CAR/Salida/Expedientes', 'importar': {}}
COLS = expediente.COLUMNAS


def planilla(filas):
    return xlsx({'Libro': [COLS] + filas})


class Expediente(base.Base):
    def test_por_folio_trae_correcciones_y_documentos(self):
        f = self.reg(sentido='interno', tipo='INT', tema='Contrato', descripcion='Original')
        g = self.reg(sentido='interno', tipo='INT', tema='Contrato', descripcion='Corrección', corrige=f)
        otro = self.reg(sentido='interno', tipo='INT', tema='Contrato', descripcion='Sin relación')
        self.L.agregar_documento(self.conn, g, 'acta.pdf', 'a' * 64, base.JP, ruta='/CAR/Nucleo/Hechos/acta.pdf')
        self.conn.commit()
        dbx = Dbx()
        with mock.patch.object(expediente, '_pdf', return_value=b'%PDF'):
            r = expediente.generar(self.conn, dbx, {'folio': f}, 'sol-12345678', CFG)
        self.assertEqual((r['folios'], r['documentos']), (2, 1))
        indice = dbx.subidos[r['carpeta'] + '/indice.html'].decode()
        self.assertIn(f, indice)
        self.assertIn(g, indice)
        self.assertNotIn(otro, indice)
        self.assertTrue(r['carpeta'].startswith('/CAR/Salida/Expedientes/') and r['carpeta'].endswith('_sol-1234'))
        self.assertEqual(dbx.copiados, [('/CAR/Nucleo/Hechos/acta.pdf', r['carpeta'] + '/documentos/%s__acta.pdf' % g)])
        self.assertIn('a' * 64, dbx.subidos[r['carpeta'] + '/huellas.txt'].decode())
        self.assertIn(r['carpeta'] + '/indice.pdf', dbx.subidos)

    def test_por_tema_con_fechas_y_hecho_relacionado(self):
        h = hechos.validar({'version': 1, 'id': 'hecho-exp-0001', 'clase': 'hecho', 'registrado_por': base.JP, 'registrado_en': '2027-05-02T10:00:00-04:00',
                            'zona': 'R160', 'ubicaciones': [], 'archivos': [], 'hecho': {'tipo': 'Clima', 'efecto': 'plazo', 'inicio': '2027-05-02T08:00:00-04:00',
                                                                                         'descripcion': 'Viento'}}, {'cola': '', 'tipos': []})
        folio = hechos.registrar(self.conn, Dbx(), h)
        self.conn.commit()
        with mock.patch.object(expediente, '_pdf', return_value=None):
            r = expediente.generar(self.conn, Dbx(), {'tema': 'Clima', 'desde': '2027-05-01', 'hasta': '2027-05-31'}, 'sol-abcdefgh', CFG)
        self.assertEqual(r['folios'], 1)
        with self.assertRaisesRegex(expediente.ExpedienteError, 'No hay folios'):
            expediente.generar(self.conn, Dbx(), {'tema': 'Clima', 'hasta': '2027-04-30'}, 'sol-x', CFG)
        self.assertTrue(folio.startswith('CAR-INT-'))

    def test_solicitud_firmada_de_expediente(self):
        f = self.reg(sentido='interno', tipo='INT', tema='Multa', descripcion='Para el expediente')
        self.conn.commit()
        s = {'version': 1, 'id': 'exp-0000-0001', 'por': base.ADMIN, 'accion': 'expediente', 'criterio': {'folio': f}}
        s['firma'] = self.L.firma(s, base.CLAVE)
        self.assertIsNone(self.L.validar_solicitud(s, base.CLAVE))
        with mock.patch.object(expediente, 'config', return_value=CFG), mock.patch.object(expediente, '_pdf', return_value=None):
            r = self.L.aplicar(self.conn, s, dbx=Dbx())
        self.assertEqual((r['estado'], r['folios']), ('expediente', 1))


class Importacion(base.Base):
    def fila(self, **c):
        d = dict.fromkeys(COLS)
        d.update({'Folio': 'CAR-CL-0001', 'Sentido': 'Saliente', 'Tipo': 'CL', 'Tema': 'Contrato', 'Descripción': 'Consultas para la firma',
                  'Fecha del documento': datetime.date(2026, 12, 11), 'Estado': 'Enviada'})
        d.update(c)
        return [d[k] for k in COLS]

    def test_importa_con_fechas_originales_una_vez(self):
        datos = planilla([
            self.fila(),
            self.fila(**{'Folio': 'CAR-CL-0003', 'Descripción': 'Subcontratistas', 'Fecha del documento': datetime.date(2026, 12, 18)}),
            self.fila(**{'Folio': 'COAR-GGCA-071/26', 'Sentido': 'Entrante', 'Descripción': 'Adjudicación', 'Estado': 'Recibida',
                         'Fecha del documento': datetime.date(2026, 12, 11), 'Fecha límite': datetime.date(2026, 12, 28), 'Base del plazo': 'Suscripción'}),
        ])
        importados, ya = expediente.importar_filas(self.conn, datos)
        self.conn.commit()
        self.assertEqual((importados, ya), (['CAR-CL-0001', 'CAR-CL-0003', 'COAR-GGCA-071/26'], []))
        c = self.conn.execute('SELECT origen, fecha_documento, limite, numero FROM comunicaciones WHERE folio=%s', ('CAR-CL-0003',)).fetchone()
        self.assertEqual((c['origen'], c['fecha_documento'].astimezone(self.L.CHILE).date(), c['numero']), ('importado', datetime.date(2026, 12, 18), 3))
        self.assertEqual(self.L.estado_actual(self.conn, 'CAR-CL-0001'), ('Enviada', False))
        self.assertEqual(self.conn.execute('SELECT limite FROM comunicaciones WHERE folio=%s', ('COAR-GGCA-071/26',)).fetchone()['limite'], datetime.date(2026, 12, 28))
        # El siguiente folio nuevo sigue desde el mayor importado; el hueco de antes (0002) no cuenta como falta.
        self.assertEqual(self.reg(tema='Contrato'), 'CAR-CL-0004')
        self.assertEqual(self.L.verificar(self.conn), [])
        self.assertEqual(expediente.importar_filas(self.conn, datos), ([], ['CAR-CL-0001', 'CAR-CL-0003', 'COAR-GGCA-071/26']))

    def test_una_fila_mala_no_deja_entrar_ninguna(self):
        datos = planilla([self.fila(**{'Folio': 'CAR-CL-0050'}), self.fila(**{'Folio': 'CAR-CL-0051', 'Estado': 'Inventado'})])
        with self.assertRaisesRegex(expediente.ExpedienteError, 'Fila 3'):
            expediente.importar_filas(self.conn, datos)
        self.conn.rollback()
        self.assertIsNone(self.conn.execute('SELECT 1 FROM comunicaciones WHERE folio=%s', ('CAR-CL-0050',)).fetchone())
        for fila, texto in ((self.fila(**{'Folio': 'OTRO-CL-0001'}), 'serie'), (self.fila(**{'Folio': 'CAR-CL-0060', 'Fecha del documento': None}), 'Fecha del documento'),
                            (self.fila(**{'Folio': 'GGCA-071/26', 'Sentido': 'Entrante', 'Estado': 'Recibida'}), 'COAR-')):
            with self.assertRaisesRegex(expediente.ExpedienteError, texto):
                expediente.importar_filas(self.conn, planilla([fila]))
            self.conn.rollback()


class EstadoDePago(base.Base):
    def test_hechos_del_mes_el_primer_dia_habil(self):
        h = hechos.validar({'version': 1, 'id': 'hecho-ep-00001', 'clase': 'hecho', 'registrado_por': base.JP, 'registrado_en': '2027-05-20T10:00:00-04:00',
                            'zona': 'R160', 'ubicaciones': ['R160-05'], 'archivos': [],
                            'hecho': {'tipo': 'Clima', 'efecto': 'plazo', 'inicio': '2027-05-20T08:00:00-04:00', 'descripcion': 'Lluvia'}}, {'cola': '', 'tipos': []})
        folio = hechos.registrar(self.conn, Dbx(), h)
        self.conn.commit()
        self.assertIsNone(expediente.aviso_estado_de_pago(self.conn, datetime.date(2027, 6, 2)))    # no es el primer día hábil
        self.assertEqual(expediente.aviso_estado_de_pago(self.conn, datetime.date(2027, 6, 1)), '2027-05')
        self.assertIsNone(expediente.aviso_estado_de_pago(self.conn, datetime.date(2027, 6, 1)))    # una vez
        k = self.conn.execute("SELECT asunto FROM correos WHERE evento='ep_hechos:2027-05'").fetchone()
        self.assertIn('[INT][Estado de pago] Hechos de 05-2027 para declarar', k['asunto'])
        self.assertTrue(folio)


if __name__ == '__main__':
    unittest.main()
