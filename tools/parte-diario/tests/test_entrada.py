"""Lectura de Entrada (E1.8 de Costa Arauco): extracto del registro maestro y listas del parte diario.

Los .xlsx de prueba se arman aquí con la misma estructura que los publicados (hojas, encabezados en la fila 1, datos
desde la 2, textos compartidos, fechas como número de Excel), con filas tomadas del extracto real del 25-12-2026.
"""
import datetime
import io
import json
import os
import sys
import unittest
import zipfile
from xml.sax.saxutils import escape

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from parte import entrada  # noqa: E402

FRENTES = {'Ruta 160': 'R160', 'Peajes LPR': 'LPR', 'CPD y centros de monitoreo': 'CPD'}
COLS_PUNTOS = ['Código', 'Frente', 'Tipo', 'N° en las EETT', 'Sector o ubicación (EETT)', 'Latitud', 'Longitud', 'Comuna',
               'Km (EETT)', 'Cámaras (EETT)', 'Observaciones']
PUNTOS = [
    ['R160-01', 'Ruta 160', 'Punto de cámara', 1, 'Coronel Norte', None, None, 'Coronel', '14+400 a 14+660', '1 PTZ · 0 térmica', 'Provincia de Concepción'],
    ['R160-17', 'Ruta 160', 'Punto de cámara', 17, 'Enlace Villa Alegre', None, None, 'Curanilahue', '81+785 a 82+300', '1 PTZ · 1 térmica', 'Provincia de Arauco'],
    ['LPR-CHI', 'Peajes LPR', 'Plaza de peaje LPR', 'Tabla N°1', 'Plaza de peaje Chivilingo · troncal · 9 vías', None, None, 'Lota', '42+000', '10 LPR', 'Sentido de cobro: ambos'],
    ['CPD-CHI', 'CPD y centros de monitoreo', 'CPD principal', None, 'Plaza de peaje Chivilingo, km 42', None, None, 'Lota', '42+000', None, None],
    ['CEN-ARA', 'CPD y centros de monitoreo', 'CENCO', None, '1ra Comisaría de Carabineros Arauco, Cienfuegos N°303', None, None, 'Arauco', None, None, None],
    ['WEB-LEB', 'CPD y centros de monitoreo', 'Acceso web', None, 'CENCO de Arauco, Saavedra N°780', None, None, 'Lebu', None, None, 'Acceso web: sin obra, solo habilitación'],
]
FERIADOS = ['2026-12-08', '2026-12-25', '2027-01-01', '2027-03-26', '2027-03-27', '2027-05-01', '2027-05-21', '2027-06-21',
            '2027-06-28', '2027-07-16', '2027-08-15', '2027-09-17', '2027-09-18', '2027-09-19', '2027-10-11', '2027-10-31',
            '2027-11-01', '2027-12-08', '2027-12-25', '2028-01-01', '2028-04-14', '2028-04-15', '2028-05-01', '2028-05-21',
            '2028-06-20', '2028-06-26', '2028-07-16', '2028-08-15', '2028-09-18', '2028-09-19', '2028-10-09', '2028-10-27',
            '2028-11-01', '2028-12-08', '2028-12-25']
EXCEL = datetime.date(1899, 12, 30)


def xlsx(hojas):
    """Un .xlsx mínimo, como lo guarda Excel: textos en sharedStrings, números y fechas como número."""
    textos, indice = [], {}

    def celda(ref, v):
        if v is None:
            return ''
        if isinstance(v, datetime.date):
            return '<c r="%s"><v>%d</v></c>' % (ref, (v - EXCEL).days)
        if isinstance(v, (int, float)):
            return '<c r="%s"><v>%s</v></c>' % (ref, v)
        if v not in indice:
            indice[v] = len(textos)
            textos.append(v)
        return '<c r="%s" t="s"><v>%d</v></c>' % (ref, indice[v])

    hojas_xml = []
    for filas in hojas.values():
        cuerpo = ''.join('<row r="%d">%s</row>' % (i + 1, ''.join(celda('%s%d' % (chr(65 + j), i + 1), v) for j, v in enumerate(f)))
                         for i, f in enumerate(filas))
        hojas_xml.append('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>%s</sheetData></worksheet>' % cuerpo)
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w') as z:
        z.writestr('xl/workbook.xml', '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>%s</sheets></workbook>'
                   % ''.join('<sheet name="%s" sheetId="%d" r:id="rId%d"/>' % (escape(n), i + 1, i + 1) for i, n in enumerate(hojas)))
        z.writestr('xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">%s</Relationships>'
                   % ''.join('<Relationship Id="rId%d" Target="worksheets/sheet%d.xml" Type="x"/>' % (i + 1, i + 1) for i in range(len(hojas))))
        for i, h in enumerate(hojas_xml):
            z.writestr('xl/worksheets/sheet%d.xml' % (i + 1), h)
        z.writestr('xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">%s</sst>'
                   % ''.join('<si><t>%s</t></si>' % escape(t) for t in textos))
    return b.getvalue()


def extracto_xlsx(puntos=PUNTOS, feriados=FERIADOS):
    return xlsx({'Puntos': [COLS_PUNTOS] + puntos,
                 'Feriados': [['Fecha', 'Feriado', 'Nota']] + [[datetime.date.fromisoformat(f), 'Feriado', None] for f in feriados],
                 'Origen': [['Documento', 'Extracto'], ['Regla', 'No se edita']]})


COLS_TOMAS = ['Tipo de ubicación', 'Etapa', 'N°', 'Toma', 'Clase', 'Archivo', 'Obligatoria', 'Condición', 'Repetición', 'Unidad', 'Nota']
# Filas de la versión 2 real del 25-12-2026.
TOMAS = [
    ['Punto de cámara', 'E00', 7, 'Daños preexistentes', 'Foto', 'Foto', 'No', None, 'Una', None, 'Solo si hay daños'],
    ['Punto de cámara', 'E04', 1, 'Malla antes de tapar', 'Foto', 'Foto', 'Sí', None, 'Una', None, None],
    ['Punto de cámara', 'E04', 2, 'Instrumento con la lectura', 'Foto', 'Medición de puesta a tierra', 'Sí', None, 'Una', None, None],
    ['Punto de cámara', 'E04', 3, 'Resistencia de puesta a tierra', 'Dato', None, 'Sí', None, 'Una', 'ohm', 'Debe ser menor que 5 ohm'],
    ['Punto de cámara', 'E00', 1, 'Orientación norte', 'Foto', 'Foto', 'Sí', None, 'Una', None, None],
    ['Acceso web', 'E02', 1, 'Plataforma vista desde el recinto', 'Foto', 'Foto', 'Sí', None, 'Una', None, 'Captura de pantalla'],
    ['Acceso web', 'E02', 2, 'Acta de habilitación', 'Documento', 'Acta', 'Sí', None, 'Una', None, None],
    ['Acceso web', 'E01', 1, 'Habilitación del acceso', 'Foto', 'Foto', 'Sí', 'Con cámara térmica', 'Una por equipo', None, None],
]
ARCHIVO = ['Foto', 'Video', 'Protocolo (PDF)', 'Medición OTDR', 'Medición de puesta a tierra', 'Certificado', 'Guía de despacho', 'Acta',
           'Autorización de trabajo en ruta', 'Plano as-built']


def listas_xlsx(hecho=None, ejecuto=None, tomas=TOMAS):
    hecho = hecho or [
        # Filas del archivo de listas real del 25-12-2026.
        ['Punto de cámara', 'Ruta 160', 'E00', 'Condición inicial', '4 orientaciones, empalme o luminaria existente, calzada y berma, daños preexistentes', 1],
        ['Punto de cámara', 'Ruta 160', 'E04', 'Malla de puesta a tierra', 'Malla antes de tapar; instrumento con la lectura (menos de 5 ohm)', 5],
        ['CPD principal', 'CPD y centros de monitoreo', 'E00', 'Condición inicial', 'Condición inicial y acta de disponibilidad del recinto', 1],
        ['Acceso web', 'CPD y centros de monitoreo', 'E01', 'Habilitación del acceso web', 'Captura de la habilitación (sin contraseñas)', 1],
        ['Acceso web', 'CPD y centros de monitoreo', 'E02', 'Prueba de acceso y acta', 'Captura o video de la plataforma vista desde el recinto; acta firmada', 2],
    ]
    ejecuto = ejecuto or [['Visionaria', 'No'], ['Dictek', 'No'], ['Santander Import', 'No'], ['Distribuidora eléctrica', 'No'],
                          ['COAR', 'No'], ['Otro', 'Sí']]
    return xlsx({'Hecho': [['Tipo de ubicación', 'Frente', 'Etapa', 'Nombre', 'Protocolo (tomas guiadas mínimas)', 'Orden']] + hecho,
                 **({'Tomas': [COLS_TOMAS] + tomas} if tomas is not None else {}),
                 'Ejecutó': [['Valor', 'Requiere nombre']] + ejecuto,
                 'Archivo': [['Valor']] + [[x] for x in ARCHIVO],
                 'Origen': [['Documento', 'Listas']]})


class Lector(unittest.TestCase):
    def test_conserva_las_celdas_vacias_en_su_columna(self):
        filas = entrada.leer_xlsx(extracto_xlsx())['Puntos']
        self.assertEqual(filas[0][:3], ['Código', 'Frente', 'Tipo'])
        self.assertEqual(filas[4][7], 'Lota')          # Comuna sigue en su columna aunque latitud y longitud estén vacías

    def test_no_es_un_xlsx(self):
        with self.assertRaises(entrada.EntradaError):
            entrada.leer_xlsx(b'no es un xlsx')


class Extracto(unittest.TestCase):
    def test_puntos(self):
        r = entrada.extracto(extracto_xlsx(), FRENTES)
        p = {x['codigo']: x for x in r['puntos']}
        self.assertEqual(len(p), 6)
        self.assertEqual((p['R160-17']['zona'], p['R160-17']['tipo'], p['R160-17']['numero_eett'], p['R160-17']['km']),
                         ('R160', 'Punto de cámara', '17', '81+785 a 82+300'))
        self.assertEqual((p['LPR-CHI']['zona'], p['LPR-CHI']['numero_eett']), ('LPR', 'Tabla N°1'))
        self.assertEqual((p['WEB-LEB']['zona'], p['WEB-LEB']['tipo'], p['WEB-LEB']['km']), ('CPD', 'Acceso web', None))
        self.assertIsNone(p['R160-01']['lat'])

    def test_feriados_desde_fechas_de_excel(self):
        r = entrada.extracto(extracto_xlsx(), FRENTES)
        self.assertEqual([f['fecha'] for f in r['feriados']], FERIADOS)
        self.assertEqual(len(r['feriados']), 35)

    def test_coordenadas(self):
        fila = list(PUNTOS[0])
        fila[5], fila[6] = -37.0215, -73.1529
        p = entrada.extracto(extracto_xlsx([fila]), FRENTES)['puntos'][0]
        self.assertEqual((p['lat'], p['lon']), (-37.0215, -73.1529))
        fila[6] = None
        with self.assertRaises(entrada.EntradaError):
            entrada.extracto(extracto_xlsx([fila]), FRENTES)
        fila[5], fila[6] = 40.4, -3.7                  # Madrid
        with self.assertRaises(entrada.EntradaError):
            entrada.extracto(extracto_xlsx([fila]), FRENTES)

    def test_errores(self):
        for malo in ([PUNTOS[0], PUNTOS[0]],                                              # código repetido
                     [['R160-99', 'Ruta 1600', 'Punto de cámara'] + [None] * 8],           # frente desconocido
                     [['r160 x', 'Ruta 160', 'Punto de cámara'] + [None] * 8]):            # código mal formado
            with self.assertRaises(entrada.EntradaError):
                entrada.extracto(extracto_xlsx(malo), FRENTES)

    def test_falta_una_columna(self):
        datos = xlsx({'Puntos': [COLS_PUNTOS[:-1]], 'Feriados': [['Fecha', 'Feriado', 'Nota']]})
        with self.assertRaisesRegex(entrada.EntradaError, 'Observaciones'):
            entrada.extracto(datos, FRENTES)


class Listas(unittest.TestCase):
    TIPOS = {'Punto de cámara', 'Plaza de peaje LPR', 'CPD principal', 'CPD secundario', 'CENCO', 'Sala espejo', 'Acceso web'}

    def test_hecho_ejecuto_archivo(self):
        r = entrada.listas(listas_xlsx(), FRENTES, self.TIPOS)
        self.assertEqual([(h['tipo'], h['zona'], h['etapa']) for h in r['hecho']],
                         [('Acceso web', 'CPD', 'E01'), ('Acceso web', 'CPD', 'E02'), ('CPD principal', 'CPD', 'E00'),
                      ('Punto de cámara', 'R160', 'E00'), ('Punto de cámara', 'R160', 'E04')])
        self.assertEqual(r['ejecuto'][-1], {'valor': 'Otro', 'requiere_nombre': True})
        self.assertEqual(r['archivo'], ARCHIVO)

    def test_tomas_de_la_hoja(self):
        r = entrada.listas(listas_xlsx(), FRENTES, self.TIPOS)
        e04 = next(h for h in r['hecho'] if h['tipo'] == 'Punto de cámara' and h['etapa'] == 'E04')
        self.assertEqual([(t['numero'], t['clase'], t['archivo'], t['unidad']) for t in e04['tomas']],
                         [(1, 'foto', 'Foto', None), (2, 'foto', 'Medición de puesta a tierra', None), (3, 'dato', None, 'ohm')])
        self.assertEqual(e04['tomas'][2]['nota'], 'Debe ser menor que 5 ohm')
        e00 = next(h for h in r['hecho'] if h['tipo'] == 'Punto de cámara' and h['etapa'] == 'E00')
        self.assertEqual([(t['numero'], t['obligatoria']) for t in e00['tomas']], [(1, True), (7, False)])     # N° da el orden
        web = next(h for h in r['hecho'] if h['tipo'] == 'Acceso web' and h['etapa'] == 'E01')['tomas'][0]
        self.assertEqual((web['regla'], web['repeticion'], web['varias']), ({'campo': 'camaras', 'contiene': '1 térmica'}, 'Una por equipo', True))
        self.assertFalse(e04['tomas'][0]['varias'])
        fila = ['Punto de cámara', 'E04', 9, 'Banco de baterías', 'Foto', 'Foto', 'Sí', None, 'Una por banco', None, None]   # de la v2 real
        t = next(h for h in entrada.listas(listas_xlsx(tomas=TOMAS + [fila]), FRENTES, self.TIPOS)['hecho'] if h['etapa'] == 'E04' and h['tipo'] == 'Punto de cámara')['tomas'][-1]
        self.assertEqual((t['repeticion'], t['varias']), ('Una por banco', True))
        self.assertTrue(any('sin tomas' in a and 'CPD principal E00' in a for a in r['avisos']), r['avisos'])

    def test_condicion_desconocida_se_publica_con_aviso(self):
        fila = ['Punto de cámara', 'E04', 9, 'Otra', 'Foto', 'Foto', 'No', 'Si llueve', 'Una', None, None]
        r = entrada.listas(listas_xlsx(tomas=TOMAS + [fila]), FRENTES, self.TIPOS)
        t = next(h for h in r['hecho'] if h['etapa'] == 'E04' and h['tipo'] == 'Punto de cámara')['tomas'][-1]
        self.assertEqual((t['condicion'], t['regla']), ('Si llueve', None))
        self.assertTrue(any('Si llueve' in a for a in r['avisos']))

    def test_sin_hoja_tomas_avisa_y_no_deduce(self):
        r = entrada.listas(listas_xlsx(tomas=None), FRENTES, self.TIPOS)
        self.assertTrue(all(h['tomas'] == [] for h in r['hecho']))
        self.assertTrue(any('«Tomas»' in a for a in r['avisos']))

    def test_errores_de_tomas(self):
        P = ['Punto de cámara', 'E04']
        for fila, texto in ((['Punto de cámara', 'E09', 1, 'X', 'Foto', 'Foto', 'Sí', None, 'Una', None, None], 'Hecho'),
                            (P + [1, 'Otra', 'Foto', 'Foto', 'No', None, 'Una', None, None], 'repetida'),
                            (P + [0, 'X', 'Foto', 'Foto', 'No', None, 'Una', None, None], 'N°'),
                            (P + [9, 'X', 'Audio', 'Foto', 'No', None, 'Una', None, None], 'Clase'),
                            (P + [9, 'X', 'Foto', 'Foto', 'Quizás', None, 'Una', None, None], 'Obligatoria'),
                            (P + [9, 'X', 'Foto', 'Fotografía', 'No', None, 'Una', None, None], 'Archivo'),        # no está en «Archivo»
                            (P + [9, 'X', 'Dato', 'Foto', 'No', None, 'Una', 'm', None], 'no lleva'),
                            (P + [9, 'X', 'Dato', None, 'No', None, 'Una', None, None], 'Unidad'),
                            (P + [9, 'X', 'Dato', None, 'No', None, 'Una', 'kg', None], 'Unidad'),
                            (P + [9, 'X', 'Foto', 'Foto', 'No', None, 'Una', 'm', None], 'solo en los datos'),
                            (P + [9, 'X', 'Foto', 'Foto', 'No', None, 'Dos', None, None], 'Repetición')):
            with self.assertRaisesRegex(entrada.EntradaError, texto, msg=fila):
                entrada.listas(listas_xlsx(tomas=TOMAS + [fila]), FRENTES, self.TIPOS)

    def test_el_tipo_debe_existir_en_puntos(self):
        malo = [['Recinto', 'CPD y centros de monitoreo', 'E00', 'Algo', None, 1]]
        with self.assertRaisesRegex(entrada.EntradaError, 'Puntos'):
            entrada.listas(listas_xlsx(hecho=malo), FRENTES, self.TIPOS)

    def test_errores(self):
        for hecho in ([['Punto de cámara', 'Ruta 160', 'E4', 'X', None, 1]],                                  # etapa mal escrita
                      [['Punto de cámara', 'Ruta 160', 'E04', 'X', None, 1], ['Punto de cámara', 'Ruta 160', 'E04', 'Y', None, 2]],
                      [['Punto de cámara', 'Ruta 160', 'E04', 'X', None, 'primero']]):                         # orden no entero
            with self.assertRaises(entrada.EntradaError):
                entrada.listas(listas_xlsx(hecho=hecho), FRENTES, self.TIPOS)
        with self.assertRaises(entrada.EntradaError):
            entrada.listas(listas_xlsx(ejecuto=[['Visionaria', 'Quizás']]), FRENTES, self.TIPOS)


class Publicar(unittest.TestCase):
    """Con un Dropbox simulado: toma el único vigente, ignora «Reemplazadas», no escribe en Entrada y publica en el Núcleo."""
    CFG = {'estado': '/CAR/Nucleo/Estado', 'frentes': FRENTES,
           'registro': {'carpeta': '/CAR/Entrada/Registro maestro', 'prefijo': 'CAR-01-RG-001_Extracto_app_'},
           'listas': {'carpeta': '/CAR/Entrada/Listas del parte diario', 'prefijo': 'CAR-04-LS-001_Listas_parte_diario_'}}

    def setUp(self):
        entrada._leidos.clear()

    def dbx(self, archivos):
        subidos = {}

        class Dbx:
            def listar(self, carpeta):
                return [{'.tag': 'folder', 'name': 'Reemplazadas'}] + [
                    {'.tag': 'file', 'name': n, 'path_display': carpeta + '/' + n, 'rev': 'r1', 'content_hash': 'h'}
                    for (c, n) in archivos if c == carpeta]

            def descargar(self, ruta):
                if ruta in subidos:
                    return subidos[ruta], {}
                for (c, n), datos in archivos.items():
                    if ruta == c + '/' + n:
                        return datos, {}
                raise entrada.DropboxError(409, 'path/not_found')

            def subir(self, ruta, datos, modo='add', sobrescribir=False):
                assert '/Entrada/' not in ruta, ruta
                subidos[ruta] = datos
        return Dbx(), subidos

    def test_publica_y_no_repite(self):
        archivos = {('/CAR/Entrada/Registro maestro', 'CAR-01-RG-001_Extracto_app_2026-12-25.xlsx'): extracto_xlsx(),
                    ('/CAR/Entrada/Listas del parte diario', 'CAR-04-LS-001_Listas_parte_diario_2026-12-25.xlsx'): listas_xlsx()}
        dbx, subidos = self.dbx(archivos)
        r = entrada.publicar(dbx, cfg=self.CFG)
        self.assertEqual((sorted(r['publicado']), r['avisos']), (['catalogo.json', 'feriados.json', 'listas.json'], []))
        catalogo = json.loads(subidos['/CAR/Nucleo/Estado/catalogo.json'])
        self.assertEqual(catalogo['origen']['archivo'], 'CAR-01-RG-001_Extracto_app_2026-12-25.xlsx')
        self.assertEqual(entrada.publicar(dbx, cfg=self.CFG)['publicado'], [])          # sin cambios no vuelve a escribir

    def test_dos_vigentes_no_publica_y_avisa(self):
        archivos = {('/CAR/Entrada/Registro maestro', 'CAR-01-RG-001_Extracto_app_2026-12-25.xlsx'): extracto_xlsx(),
                    ('/CAR/Entrada/Registro maestro', 'CAR-01-RG-001_Extracto_app_2027-01-04.xlsx'): extracto_xlsx()}
        dbx, subidos = self.dbx(archivos)
        r = entrada.publicar(dbx, cfg={**self.CFG, 'listas': {}})
        self.assertEqual(r['publicado'], [])
        self.assertIn('Reemplazadas', r['avisos'][0])

    def test_sin_extracto_las_listas_se_validan_contra_el_ultimo_catalogo(self):
        listas = {('/CAR/Entrada/Listas del parte diario', 'CAR-04-LS-001_Listas_parte_diario_2026-12-25.xlsx'): listas_xlsx()}
        dbx, subidos = self.dbx(listas)
        r = entrada.publicar(dbx, cfg=self.CFG)                 # nunca hubo catálogo: no se publican
        self.assertEqual(r['publicado'], [])
        self.assertTrue(any('catálogo' in a for a in r['avisos']), r['avisos'])
        subidos['/CAR/Nucleo/Estado/catalogo.json'] = json.dumps({'puntos': [{'tipo': 'Punto de cámara'}, {'tipo': 'CPD principal'}, {'tipo': 'Acceso web'}]}).encode()
        r = entrada.publicar(dbx, cfg=self.CFG)                 # con el último catálogo bueno, sí
        self.assertEqual(r['publicado'], ['listas.json'])


if __name__ == '__main__':
    unittest.main()
