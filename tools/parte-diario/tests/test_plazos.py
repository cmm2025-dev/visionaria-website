"""Motor de plazos (E2.1 de Costa Arauco): cada tipo de plazo de plazos_contrato.json, feriados, semáforo y alertas.

Los feriados de estas pruebas son datos de prueba, no la tabla oficial (que se lee del registro maestro CAR-01-RG-001).
"""
import datetime
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from parte import plazos  # noqa: E402

D = datetime.date
H = datetime.datetime
# Datos de prueba: jueves 31-12-2026 y viernes 01-01-2027 como feriados, y algo de 2027.
FERIADOS = plazos.Feriados(['2026-12-31', '2027-01-01', '2027-04-02', '2027-05-21'])
C = plazos.contrato()


class Calendario(unittest.TestCase):
    def test_habil(self):
        self.assertTrue(FERIADOS.habil(D(2026, 12, 30)))       # miércoles
        self.assertFalse(FERIADOS.habil(D(2027, 1, 1)))        # feriado
        self.assertFalse(FERIADOS.habil(D(2027, 1, 2)))        # sábado

    def test_sumar_habiles_salta_fin_de_semana_y_feriados(self):
        # Desde el lunes 28-12-2026: martes 29, miércoles 30, (31 y 01 feriados, 02-03 fin de semana), lunes 04-01.
        self.assertEqual(plazos.sumar_habiles(D(2026, 12, 28), 3, FERIADOS), D(2027, 1, 4))
        self.assertEqual(plazos.sumar_habiles(D(2027, 1, 4), -3, FERIADOS), D(2026, 12, 28))
        self.assertEqual(plazos.sumar_habiles(D(2027, 1, 1), 0, FERIADOS), D(2027, 1, 4))


class TiposDePlazo(unittest.TestCase):
    def test_todos_los_plazos_del_contrato_tienen_unidad_conocida(self):
        self.assertEqual(len(C), 25)                                 # v6 del traspaso agrega ORIGEN_MOP
        for p in C.values():
            self.assertIn(p['plazo']['unidad'], plazos.UNIDADES, p['id'])

    def test_dias_habiles_desde_la_firma(self):
        # Firma el lunes 28-12-2026: CTAIMA en 3 días hábiles, pólizas en 5.
        self.assertEqual(plazos.calcular(C['CTAIMA'], D(2026, 12, 28), FERIADOS)['limite'], D(2027, 1, 4))
        self.assertEqual(plazos.calcular(C['POLIZAS'], D(2026, 12, 28), FERIADOS)['limite'], D(2027, 1, 6))

    def test_estado_de_pago_primeros_3_habiles_del_mes(self):
        # Enero de 2027: 01 feriado, 02-03 fin de semana → lunes 04, martes 05, miércoles 06.
        self.assertEqual(plazos.calcular(C['EP_MENSUAL'], D(2027, 1, 1), FERIADOS)['limite'], D(2027, 1, 6))

    def test_dias_corridos(self):
        r = plazos.calcular(C['COBRO'], D(2027, 3, 10), FERIADOS)                     # 20 días corridos (cl. 35.6)
        self.assertEqual(r['limite'], D(2027, 3, 30))
        self.assertEqual(plazos.calcular(C['ACCION_LEGAL'], D(2027, 3, 10), FERIADOS)['limite'], D(2027, 3, 13))

    def test_corridos_antes_de_un_evento(self):
        # Renovación de la boleta 30 días antes de su vencimiento.
        r = plazos.calcular(C['BOLETA_RENOVACION'], D(2027, 1, 5), FERIADOS, evento=D(2027, 6, 30))
        self.assertEqual(r['limite'], D(2027, 5, 31))

    def test_habiles_antes_de_un_evento(self):
        # Multa: 15 días hábiles antes del vencimiento para COAR (viernes 28-05-2027, con el 21-05 feriado).
        r = plazos.calcular(C['MULTA_MOP'], D(2027, 4, 1), FERIADOS, evento=D(2027, 5, 28))
        self.assertEqual(r['limite'], D(2027, 5, 6))

    def test_antes_de_sin_evento_es_un_error(self):
        with self.assertRaises(plazos.PlazoError):
            plazos.calcular(C['SUBCONTRATO'], D(2027, 1, 5), FERIADOS)
        r = plazos.calcular(C['SUBCONTRATO'], D(2027, 1, 5), FERIADOS, evento=D(2027, 2, 1))
        self.assertEqual(r['limite'], D(2027, 2, 1))

    def test_inmediato_conserva_la_hora(self):
        r = plazos.calcular(C['ACCIDENTE'], H(2027, 3, 2, 10, 15), FERIADOS)
        self.assertEqual((r['limite'], r['limite_hora']), (D(2027, 3, 2), H(2027, 3, 2, 10, 15)))

    def test_fijado_por_el_documento(self):
        with self.assertRaises(plazos.PlazoError):
            plazos.calcular(C['ORDEN_ESCRITA'], D(2027, 3, 1), FERIADOS)
        r = plazos.calcular(C['ORDEN_ESCRITA'], D(2027, 3, 1), FERIADOS, fijada=D(2027, 3, 12))
        self.assertEqual(r['limite'], D(2027, 3, 12))
        self.assertEqual(r['interno']['alerta'], D(2027, 3, 10))      # regla interna: aviso 2 días antes

    def test_mensual_es_el_ultimo_habil_del_mes(self):
        self.assertEqual(plazos.calcular(C['ACTA_PREVENCION'], D(2027, 7, 3), FERIADOS)['limite'], D(2027, 7, 30))

    def test_reclamo_en_el_estado_de_pago_siguiente(self):
        r = plazos.calcular(C['RECLAMO_EP'], D(2026, 12, 15), FERIADOS)
        self.assertEqual(r['limite'], D(2027, 1, 6))

    def test_ampliacion_de_plazo_con_regla_interna(self):
        r = plazos.calcular(C['AMPLIACION_PLAZO'], H(2027, 6, 1, 8, 0), FERIADOS)
        self.assertEqual(r['limite'], D(2027, 7, 1))                                 # 30 días corridos (DS 150 4.3.4)
        self.assertEqual(r['interno']['aviso'], H(2027, 6, 3, 8, 0))                 # aviso en 48 horas
        self.assertEqual(r['interno']['antecedentes'], D(2027, 6, 16))               # antecedentes en 15 días
        self.assertTrue(any('fase' in n for n in r['notas']))

    def test_avisa_si_faltan_feriados_del_anio(self):
        r = plazos.calcular(C['CTAIMA'], D(2028, 3, 1), FERIADOS)
        self.assertTrue(any('2028' in n for n in r['notas']), r['notas'])
        self.assertFalse(plazos.calcular(C['CTAIMA'], D(2027, 3, 1), FERIADOS)['notas'])


class Feriados2028(unittest.TestCase):
    """Los feriados de 2028 cargados en el ejemplo de Costa Arauco (calculados con las leyes vigentes, 25-12-2026)."""
    @classmethod
    def setUpClass(cls):
        import json
        ruta = os.path.join(os.path.dirname(__file__), '..', 'ejemplos', 'costa-arauco', 'proyecto.json')
        with open(ruta, encoding='utf-8') as fh:
            cls.F = plazos.Feriados.del_proyecto(json.load(fh))

    def test_estan_los_16_y_12_descuentan(self):
        self.assertEqual(len([d for d in self.F.dias if d.year == 2028]), 16)
        self.assertEqual(len([d for d in self.F.dias if d.year == 2028 and d.weekday() < 5]), 12)

    def test_fiestas_patrias(self):
        # Desde el viernes 15-09-2028: lunes 18 y martes 19 son feriados → miércoles 20, jueves 21, viernes 22.
        self.assertEqual(plazos.sumar_habiles(D(2028, 9, 15), 3, self.F), D(2028, 9, 22))

    def test_traslados(self):
        for d in (D(2028, 6, 26), D(2028, 10, 9), D(2028, 10, 27)):        # San Pedro y San Pablo, 12 de octubre, 31 de octubre
            self.assertFalse(self.F.habil(d), d)
        for d in (D(2028, 6, 29), D(2028, 10, 12), D(2028, 10, 31)):        # sus fechas originales son hábiles
            self.assertTrue(self.F.habil(d), d)

    def test_sin_aviso_en_2028(self):
        self.assertFalse(plazos.calcular(C['CTAIMA'], D(2028, 3, 1), self.F)['notas'])


class FeriadosDelExtracto(unittest.TestCase):
    """La hoja «Feriados» del extracto real del registro maestro (25-12-2026): dic-2026 a 2028."""
    def setUp(self):
        sys.path.insert(0, os.path.dirname(__file__))
        from test_entrada import FERIADOS as EXTRACTO
        import json
        self.F = plazos.Feriados(EXTRACTO)
        with open(os.path.join(os.path.dirname(__file__), '..', 'ejemplos', 'costa-arauco', 'proyecto.json'), encoding='utf-8') as fh:
            self.P = plazos.Feriados.del_proyecto(json.load(fh))

    def test_coincide_con_la_configuracion(self):
        self.assertEqual(self.F.dias, self.P.dias)
        self.assertEqual(len(self.F.dias), 35)

    def test_cubre_desde_diciembre_de_2026(self):
        self.assertTrue(self.F.cubre(D(2026, 12, 1)))
        self.assertFalse(self.F.cubre(D(2026, 11, 30)))           # antes de la tabla: avisa
        self.assertFalse(self.F.cubre(D(2029, 1, 2)))

    def test_ctaima_desde_la_firma_sin_aviso(self):
        # Firma el lunes 28-12-2026: 3 días hábiles → jueves 31-12-2026 (el 25 ya pasó y el 01-01 cae después).
        r = plazos.calcular(C['CTAIMA'], D(2026, 12, 28), self.F)
        self.assertEqual((r['limite'], r['notas']), (D(2026, 12, 31), []))
        # Firma el miércoles 23-12-2026: el viernes 25 es Navidad → lunes 28.
        self.assertEqual(plazos.calcular(C['CTAIMA'], D(2026, 12, 23), self.F)['limite'], D(2026, 12, 29))


class Feriados2027(Feriados2028):
    """Los feriados de 2027 del ejemplo de Costa Arauco (contrastados con los calendarios publicados)."""
    def test_estan_los_16_y_12_descuentan(self):
        self.assertEqual(len([d for d in self.F.dias if d.year == 2027]), 17)
        self.assertEqual(len([d for d in self.F.dias if d.year == 2027 and d.weekday() < 5]), 10)

    def test_fiestas_patrias(self):
        # Viernes 17-09-2027 es feriado adicional: desde el jueves 16, 1 día hábil vence el lunes 20.
        self.assertEqual(plazos.sumar_habiles(D(2027, 9, 16), 1, self.F), D(2027, 9, 20))

    def test_traslados(self):
        self.assertFalse(self.F.habil(D(2027, 6, 28)))     # San Pedro y San Pablo, desde el martes 29
        self.assertTrue(self.F.habil(D(2027, 6, 29)))
        self.assertFalse(self.F.habil(D(2027, 10, 11)))    # 12 de octubre, desde el martes 12
        self.assertTrue(self.F.habil(D(2027, 10, 12)))
        self.assertFalse(self.F.habil(D(2027, 6, 21)))     # Pueblos Indígenas: solsticio el lunes 21

    def test_sin_aviso_en_2028(self):
        self.assertFalse(plazos.calcular(C['CTAIMA'], D(2027, 3, 1), self.F)['notas'])

    def test_estado_de_pago_de_enero(self):
        # 01-01-2027 feriado (viernes): los 3 primeros hábiles son 04, 05 y 06 de enero.
        self.assertEqual(plazos.calcular(C['EP_MENSUAL'], D(2027, 1, 1), self.F)['limite'], D(2027, 1, 6))


class SemaforoYAlertas(unittest.TestCase):
    """Criterio interno: días hábiles que faltan (la fecha límite misma sigue al contrato)."""
    # Viernes 21-05-2027 es feriado en los datos de prueba; límite: viernes 28-05-2027.
    LIM = D(2027, 5, 28)

    def test_habiles_restantes(self):
        self.assertEqual(plazos.habiles_restantes(D(2027, 5, 28), self.LIM, FERIADOS), 0)   # vence hoy
        self.assertEqual(plazos.habiles_restantes(D(2027, 5, 27), self.LIM, FERIADOS), 1)
        self.assertEqual(plazos.habiles_restantes(D(2027, 5, 20), self.LIM, FERIADOS), 5)   # salta el 21 y el fin de semana
        self.assertEqual(plazos.habiles_restantes(D(2027, 5, 29), self.LIM, FERIADOS), -1)

    def test_semaforo(self):
        s = lambda hoy: plazos.semaforo(self.LIM, hoy, FERIADOS)
        self.assertEqual(s(D(2027, 5, 19)), 'verde')      # 6 hábiles
        self.assertEqual(s(D(2027, 5, 20)), 'amarillo')   # 5 hábiles, aunque sean 8 corridos
        self.assertEqual(s(D(2027, 5, 26)), 'amarillo')   # 2
        self.assertEqual(s(D(2027, 5, 27)), 'rojo')       # 1
        self.assertEqual(s(D(2027, 5, 28)), 'rojo')       # vence hoy
        self.assertEqual(s(D(2027, 5, 29)), 'vencido')
        self.assertEqual(plazos.semaforo(self.LIM, D(2027, 5, 29), FERIADOS, cerrado=True), 'cerrado')

    def test_alertas_a_5_y_2_habiles_una_sola_vez(self):
        a = lambda hoy, enviadas=(): plazos.alertas_debidas(self.LIM, hoy, FERIADOS, enviadas)
        self.assertEqual(a(D(2027, 5, 19)), [])
        self.assertEqual(a(D(2027, 5, 20)), ['5_dias'])
        self.assertEqual(a(D(2027, 5, 24), ['5_dias']), [])
        self.assertEqual(a(D(2027, 5, 26), ['5_dias']), ['2_dias'])
        self.assertEqual(a(D(2027, 5, 29), ['5_dias', '2_dias']), ['vencida'])
        self.assertEqual(a(D(2027, 5, 31), ['5_dias', '2_dias', 'vencida']), [])


if __name__ == '__main__':
    unittest.main()


class ComputoCOAR(unittest.TestCase):
    """Desde cuándo corre un plazo comunicado por COAR (cl. 36.1; traspaso v6, plazos.json → «computo»)."""
    def test_por_medio(self):
        self.assertEqual(plazos.efecto_comunicacion(D(2027, 4, 8), 'En mano'), D(2027, 4, 8))
        self.assertEqual(plazos.efecto_comunicacion(D(2027, 4, 8), 'Carta certificada'), D(2027, 4, 10))
        self.assertEqual(plazos.efecto_comunicacion(D(2027, 4, 8), 'Correo electrónico'), D(2027, 4, 8))
        with self.assertRaises(plazos.PlazoError):
            plazos.efecto_comunicacion(D(2027, 4, 8), 'Fax')

    def test_origen_mop_el_mismo_dia(self):
        r = plazos.calcular(C['ORIGEN_MOP'], D(2027, 4, 8), plazos.Feriados([]))
        self.assertEqual(r['limite'], D(2027, 4, 8))
