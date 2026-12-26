"""Personal habilitado (E3 de Costa Arauco). La lectura y los estados corren sin base; versiones, avisos, asistencia y
F-30-1, contra PostgreSQL real (PARTE_DB_PRUEBA, como test_comunicaciones). Datos ficticios."""
import datetime
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import test_comunicaciones as base  # noqa: E402
from test_entrada import xlsx  # noqa: E402
from parte import personal  # noqa: E402

D = datetime.date
EMPRESAS = {'Visionaria': {'empresa': 'Visionaria'}, 'Dictek': {'empresa': 'Dictek'}}
CFG = {'carpeta': '/CAR/Entrada/Personal habilitado', 'prefijo': 'CAR-12-RG-001_Extracto_habilitados_', 'contiene': None, 'f30': '/CAR/Entrada/Personal habilitado/F30-1',
       'cola': '/CAR/Nucleo/Colas/Asistencia', 'estado': '/CAR/Nucleo/Estado', 'empresas': EMPRESAS, 'zonas': ['R160', 'LPR', 'CPD']}
H = personal.COLS_H
V = personal.COLS_V


def fila(**c):
    d = {'id': 'T-001', 'nombre': 'Persona Uno', 'empresa': 'Dictek', 'cargo': 'Liniero', 'zonas': 'R160', 'tareas_habilitadas': 'Trabajo en altura',
         'vigente_hasta': D(2027, 6, 30), 'estado': 'Habilitado', 'motivo_bloqueo': None, 'actualizado': D(2027, 3, 1)}
    d.update(c)
    return [d[k] for k in H]


def lista(filas=None, vehiculos=None):
    return xlsx({'Habilitados': [H] + (filas if filas is not None else [fila()]),
                 'Vehículos': [V] + (vehiculos or [['ABCD12', 'Camión pluma', 'Dictek', 'R160', D(2027, 5, 1), 'Habilitado', None, D(2027, 3, 1)]]),
                 # Hoja informativa del extracto (traspaso v7, §3.2): el servicio no la lee.
                 'Origen': [['Extracto de', 'CAR-12-RG-001'], ['Hoja', 'Habilitación'], ['RUT', 'no incluido']]})


class Lectura(unittest.TestCase):
    def test_lista_y_estados(self):
        t, v = personal.leer_lista(lista([fila(), fila(id='T-002', empresa='Otra', zonas='R160; CPD', tareas_habilitadas='Excavación, Conducción de vehículos')]), CFG)
        self.assertEqual([x['id'] for x in t], ['T-001', 'T-002'])
        self.assertEqual(t[1]['zonas'], ['R160', 'CPD'])
        self.assertEqual(v[0]['patente'], 'ABCD12')
        hoy = D(2027, 6, 1)
        self.assertEqual(personal.estado_efectivo(t[0], hoy, EMPRESAS), ('Por vencer', None))          # 29 días
        self.assertEqual(personal.estado_efectivo(t[0], D(2027, 5, 1), EMPRESAS), ('Habilitado', None))
        self.assertEqual(personal.estado_efectivo(t[0], D(2027, 7, 1), EMPRESAS), ('Bloqueado', 'Requisito vencido'))
        self.assertEqual(personal.estado_efectivo(t[1], hoy, EMPRESAS), ('Bloqueado', 'Empresa no autorizada'))

    def test_publicable_sin_datos_personales_de_mas(self):
        t, v = personal.leer_lista(lista(), CFG)
        p = personal.publicable(t, v, D(2027, 3, 1), EMPRESAS, {})
        self.assertEqual(set(p['trabajadores'][0]), {'id', 'nombre', 'cargo', 'tareas', 'empresa', 'zonas', 'vigente_hasta', 'estado', 'motivo'})

    def test_errores(self):
        for f, texto in ((fila(id='12.345.678-9'), 'RUT'), (fila(id='12345678K'), 'RUT'), (fila(tareas_habilitadas='Buceo'), 'tareas'),
                         (fila(estado='Bloqueado'), 'motivo'), (fila(zonas='Concepción'), 'zonas'), (fila(estado='Suspendido'), 'estado'),
                         (fila(vigente_hasta=None), 'vigente_hasta')):
            with self.assertRaisesRegex(personal.PersonalError, texto, msg=f):
                personal.leer_lista(lista([f]), CFG)
        with self.assertRaisesRegex(personal.PersonalError, 'repetido'):
            personal.leer_lista(lista([fila(), fila()]), CFG)


class Dbx:
    def __init__(self, archivos):
        self.archivos, self.subidos, self.movidos = archivos, {}, []

    def listar(self, carpeta, recursivo=False):
        return [{'.tag': 'file', 'name': r.rsplit('/', 1)[1], 'path_display': r, 'path_lower': r.lower(), 'id': 'id:' + r[-8:], 'content_hash': 'h-' + r}
                for r in self.archivos if (r.startswith(carpeta + '/') if recursivo else r.rsplit('/', 1)[0] == carpeta)]

    def descargar(self, ruta):
        if ruta in self.archivos:
            return self.archivos[ruta], {}
        if ruta in self.subidos:
            return self.subidos[ruta], {}
        from parte.dropbox import DropboxError
        raise DropboxError(409, 'path/not_found')

    def subir(self, ruta, datos, modo, sobrescribir=False):
        self.subidos[ruta] = datos

    def logica(self, ruta):
        return ruta

    def mover(self, origen, destino):
        self.movidos.append(destino)
        self.archivos.pop(origen, None)


class Nombre(unittest.TestCase):
    def test_nombre_resuelto_en_el_traspaso_v7(self):
        cfg = personal.config()
        self.assertEqual(cfg['prefijo'], 'CAR-12-RG-001_Extracto_habilitados_')
        self.assertIsNone(cfg['contiene'])


class Servicio(base.Base):
    def test_publicar_guardar_versiones_y_avisar(self):
        ruta = CFG['carpeta'] + '/CAR-12-RG-001_Extracto_habilitados_2027-03-01.xlsx'
        dbx = Dbx({ruta: lista([fila(), fila(id='T-003', vigente_hasta=D(2027, 3, 25)), fila(id='T-004', estado='Bloqueado', motivo_bloqueo='Documentación pendiente')])})
        antes = self.conn.execute('SELECT count(*) AS n FROM personal_versiones').fetchone()['n']
        p = personal.publicar(dbx, self.conn, CFG, hoy=D(2027, 3, 1))
        self.assertEqual({t['id']: t['estado'] for t in p['trabajadores']}, {'T-001': 'Habilitado', 'T-003': 'Por vencer', 'T-004': 'Bloqueado'})
        self.assertIn('/CAR/Nucleo/Estado/habilitados.json', dbx.subidos)
        self.assertEqual(self.conn.execute('SELECT count(*) AS n FROM personal_versiones').fetchone()['n'], antes + 1)
        personal.publicar(dbx, self.conn, CFG, hoy=D(2027, 3, 1))                                       # misma versión: no duplica
        self.assertEqual(self.conn.execute('SELECT count(*) AS n FROM personal_versiones').fetchone()['n'], antes + 1)
        avisadas = personal.avisos(self.conn, hoy=D(2027, 3, 1), cfg=CFG)
        self.assertEqual(sorted(a.split(':')[0] for a in avisadas), ['bloqueo', 'vence30'])
        self.assertEqual(personal.avisos(self.conn, hoy=D(2027, 3, 1), cfg=CFG), [])                    # una vez
        # Diez días después: vence en 14 (umbral de 15) y la lista lleva más de 7 sin publicarse (una vez).
        self.assertEqual(sorted(a.split(':')[0] for a in personal.avisos(self.conn, hoy=D(2027, 3, 11), cfg=CFG)), ['sin_publicar', 'vence15'])
        self.assertEqual([a.split(':')[0] for a in personal.avisos(self.conn, hoy=D(2027, 3, 19), cfg=CFG)], ['vence7'])
        for sql in ('UPDATE habilitaciones SET nombre=nombre', 'DELETE FROM personal_versiones'):
            with self.assertRaises(Exception):
                self.conn.execute(sql)
            self.conn.rollback()
        r = personal.resumen_panel(self.conn, CFG, hoy=D(2027, 3, 1))
        self.assertEqual(r['por_empresa'], [{'empresa': 'Dictek', 'Habilitado': 1, 'Por vencer': 1, 'Bloqueado': 1}])

    def test_asistencia_solo_habilitados_de_su_empresa_y_zona_y_cruce_f30(self):
        ruta = CFG['carpeta'] + '/CAR-12-RG-001_Extracto_habilitados_2027-04-01.xlsx'
        dbx = Dbx({ruta: lista([fila(id='A-1'), fila(id='A-2'), fila(id='A-3', estado='Bloqueado', motivo_bloqueo='Requisito vencido'),
                                 fila(id='V-1', empresa='Visionaria')])})
        personal.publicar(dbx, self.conn, CFG, hoy=D(2027, 4, 1))

        def reg(i, ids, empresa='Dictek', zona='R160'):
            return json.dumps({'version': 1, 'id': 'asist-0000-%04d' % i, 'empresa': empresa, 'zona': zona, 'momento': '2027-04-05T08:10:00-04:00',
                               'trabajadores': ids, 'registrado_por': base.JP, 'gps': {'lat': -37.1, 'lon': -73.1, 'accuracy': 8}}).encode()
        cola = CFG['cola'] + '/R160/Dictek'
        dbx.archivos.update({cola + '/a.json': reg(1, ['A-1', 'A-2']), cola + '/b.json': reg(2, ['A-3']), cola + '/c.json': reg(3, ['V-1']),
                             cola + '/d.json': reg(4, ['A-1'], zona='CPD'),
                             CFG['cola'] + '/R160/Visionaria/e.json': reg(5, ['A-1'])})                       # Dictek en la carpeta de otra empresa
        self.assertEqual(personal.ingestar_asistencia(dbx, self.conn, CFG), 1)
        self.assertEqual(sorted(x.rsplit('/', 2)[1] for x in dbx.movidos), ['procesados', 'rechazados', 'rechazados', 'rechazados', 'rechazados'])
        self.assertEqual(personal.empresa_carpeta('Santander Import'), 'Santander-Import')
        r = personal.cruce_f30(self.conn, '2027-04', {'Dictek': {'A-1'}})
        self.assertEqual(r, {'faltan': {'Dictek': ['A-2']}, 'sin_lista': []})
        self.assertEqual(personal.cruce_f30(self.conn, '2027-04', {}), {'faltan': {}, 'sin_lista': ['Dictek']})


if __name__ == '__main__':
    unittest.main()
