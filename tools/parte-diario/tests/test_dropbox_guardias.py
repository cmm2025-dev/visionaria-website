"""Candados del cliente de Dropbox (E0.5 de Costa Arauco): la app solo trabaja en su carpeta, nunca en la Sala ni en
Operaciones, y nunca modifica lo que el equipo publica en Entrada. Sin red: las respuestas de Dropbox son simuladas.
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from parte import dropbox as m  # noqa: E402

REAL = '/Proyectos/COAR-Gestion'       # donde está hoy la carpeta de la app; puede cambiar de nombre o de lugar
ENTORNO = {
    'DROPBOX_APP_KEY': 'k', 'DROPBOX_APP_SECRET': 's', 'DROPBOX_REFRESH_TOKEN': 'r',
    'PARTE_DROPBOX_ALIAS': '/CAR=id:raizcar0000',
    'PARTE_RUTAS_PROHIBIDAS': '/Proyectos/2026-Sala_CostaArauco;/Proyectos/2026-CAR_OPERACIONES',
    'PARTE_SOLO_DENTRO': '/CAR',
    'PARTE_SOLO_LECTURA': '/CAR/Entrada',
}


class Guardias(unittest.TestCase):
    def setUp(self):
        self.previo = {k: os.environ.get(k) for k in ENTORNO}
        os.environ.update(ENTORNO)
        self.d = m.Dropbox()
        self.enviados = []

        def falso(url, datos, cabeceras):
            if 'files/upload' in url:
                self.enviados.append(('subir', json.loads(cabeceras['Dropbox-API-Arg'])['path']))
                return b'{}', {}
            if 'files/download' in url:
                self.enviados.append(('bajar', json.loads(cabeceras['Dropbox-API-Arg'])['path']))
                return b'x', {'Dropbox-API-Result': '{}'}
            cuerpo = json.loads(datos)
            self.enviados.append((url.rsplit('/2/', 1)[1], cuerpo.get('path') or cuerpo.get('from_path')))
            return json.dumps({'path_display': REAL, 'entries': []}).encode(), {}
        self.d._pedir = falso
        self.d._cabeceras = lambda extra: extra

    def tearDown(self):
        for k, v in self.previo.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def bloquea(self, fn, *a, **k):
        with self.assertRaises(m.RutaProhibida):
            fn(*a, **k)

    def test_trabaja_en_su_carpeta_por_la_etiqueta(self):
        self.d.listar('/CAR/Nucleo/Colas/Parte diario/CPD')
        self.d.subir('/CAR/Salida/Planillas de terreno/CAR-04-PL-003.xlsx', b'x', 'overwrite', sobrescribir=True)
        self.assertIn(('files/list_folder', 'id:raizcar0000/Nucleo/Colas/Parte diario/CPD'), self.enviados)
        self.assertIn(('subir', 'id:raizcar0000/Salida/Planillas de terreno/CAR-04-PL-003.xlsx'), self.enviados)

    def test_lee_entrada_pero_no_la_modifica(self):
        # Una ruta tal como la devuelve Dropbox al listar, con el nombre real de la carpeta.
        self.d.descargar(REAL + '/Entrada/Registro maestro/CAR-01-RG-001_Extracto_app_2027-01-04.xlsx')
        self.bloquea(self.d.subir, '/CAR/Entrada/Correspondencia/x.json', b'x')
        self.bloquea(self.d.mover, REAL + '/Entrada/Correspondencia/carta.eml', '/CAR/Nucleo/Estado/carta.eml')
        self.bloquea(self.d.mover, '/CAR/Nucleo/Estado/x', '/CAR/Entrada/x')

    def test_nunca_la_sala_ni_operaciones_ni_fuera_de_su_carpeta(self):
        self.bloquea(self.d.listar, '/Proyectos/2026-Sala_CostaArauco/12')
        self.bloquea(self.d.descargar, '/Proyectos/2026-CAR_OPERACIONES/Común/Registro/CAR-01-RG-001.xlsx')
        self.bloquea(self.d.listar, '/Otra carpeta')
        self.bloquea(self.d.listar, '/CARPETA-PARECIDA')
        self.assertFalse([e for e in self.enviados if 'Sala' in str(e[1]) or 'OPERACIONES' in str(e[1]) or 'Otra' in str(e[1])])

    def test_sin_estas_variables_todo_sigue_igual(self):
        for k in ('PARTE_SOLO_DENTRO', 'PARTE_SOLO_LECTURA', 'PARTE_RUTAS_PROHIBIDAS', 'PARTE_DROPBOX_ALIAS'):
            os.environ.pop(k)
        d = m.Dropbox()
        d._pedir, d._cabeceras = self.d._pedir, self.d._cabeceras
        d.listar('/Proyectos/2026-DPR-ANF_OPERACIONES/Común')
        d.subir('/Proyectos/2026-DPR-ANF_OPERACIONES/Común/x', b'x')


if __name__ == '__main__':
    unittest.main()
