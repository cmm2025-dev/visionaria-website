"""Motor de plazos del contrato (CAR-01-ES-002 §3.4, `plazos_contrato.json`).

Calcula la fecha límite de una comunicación a partir de su tipo de plazo y del hecho que la gatilla, con la tabla de
feriados del proyecto, y dice en qué estado está (semáforo) y qué alertas corresponden. No guarda nada ni envía nada:
lo usan el libro de comunicaciones, los hechos e instrucciones y el panel.

- Día hábil: lunes a viernes sin feriados (Bases). Días corridos: todos.
- El día del hecho no se cuenta: 3 días hábiles desde un jueves vencen el martes siguiente.
- La fecha límite sigue siempre al contrato y al DS: días corridos o hábiles según diga cada cláusula.
- Semáforo y alertas (ES-002 §3.8) son un criterio interno operativo, y cuentan **días hábiles** que faltan (decisión
  de la Dirección, 25-12-2026): verde con más de 5, amarillo entre 5 y 2, rojo con menos de 2, vencido si ya pasó.
  Alertas a 5 y a 2 días hábiles, y al vencer.
- Si la fecha límite cae en un año sin feriados cargados (hoy, 2028), el resultado lo dice: el plazo en días hábiles
  puede estar adelantado.

Feriados: los del último extracto bueno del registro maestro CAR-01-RG-001 (hoja «Feriados», que publica el equipo
en Entrada; ver entrada.py) o, mientras no haya uno, la lista «feriados» de proyecto.json. La tabla cubre los años que
trae, desde el mes de su primer feriado.
"""
import calendar
import datetime
import json
import os

AQUI = os.path.dirname(os.path.abspath(__file__))
UNIDADES = ('dias_habiles', 'dias_corridos', 'antes_de', 'inmediato', 'mismo_dia', 'fijado_por_documento', 'mensual',
            'estado_de_pago_siguiente')
UMBRAL_AMARILLO, UMBRAL_ROJO = 5, 2


def _zona_chile():
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo('America/Santiago')
    except Exception:  # sin tzdata en la máquina: hora de verano fija, como antes
        return datetime.timezone(datetime.timedelta(hours=-3))


CHILE = _zona_chile()


class PlazoError(ValueError):
    pass


def contrato():
    """{id: definición} de los plazos del contrato."""
    with open(os.path.join(AQUI, 'plazos_contrato.json'), encoding='utf-8') as fh:
        return {p['id']: p for p in json.load(fh)['plazos']}


class Feriados:
    def __init__(self, fechas=()):
        self.dias = set()
        for f in fechas:
            self.dias.add(f if isinstance(f, datetime.date) else datetime.date.fromisoformat(str(f)))
        self.anios = {d.year for d in self.dias}
        # La tabla rige desde el mes de su primer feriado (el extracto del registro maestro parte en dic-2026).
        self.desde = min(self.dias).replace(day=1) if self.dias else None

    @classmethod
    def del_proyecto(cls, proyecto):
        return cls((proyecto or {}).get('feriados') or [])

    def habil(self, d):
        return d.weekday() < 5 and d not in self.dias

    def cubre(self, d):
        return d.year in self.anios and d >= self.desde

    def huella(self):
        import hashlib
        return hashlib.sha256(','.join(sorted(x.isoformat() for x in self.dias)).encode()).hexdigest()[:16]


def sumar_habiles(desde, n, feriados):
    """El n-ésimo día hábil después de «desde» (n > 0), o antes (n < 0). n = 0: el mismo día si es hábil, si no el siguiente."""
    d, paso = desde, (1 if n >= 0 else -1)
    if n == 0:
        while not feriados.habil(d):
            d += datetime.timedelta(days=1)
        return d
    restantes = abs(n)
    while restantes:
        d += datetime.timedelta(days=paso)
        if feriados.habil(d):
            restantes -= 1
    return d


def enesimo_habil_del_mes(anio, mes, n, feriados):
    d = sumar_habiles(datetime.date(anio, mes, 1), 0, feriados)
    return sumar_habiles(d, n - 1, feriados) if n > 1 else d


def ultimo_habil_del_mes(anio, mes, feriados):
    d = datetime.date(anio, mes, calendar.monthrange(anio, mes)[1])
    while not feriados.habil(d):
        d -= datetime.timedelta(days=1)
    return d


def _mes_siguiente(d):
    return (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)


def _fecha(v, campo):
    if v is None:
        raise PlazoError('Este plazo necesita «%s».' % campo)
    if isinstance(v, datetime.datetime):
        # El día es el de Chile: un hecho a las 21:30 con la hora en UTC («…Z») no cae en el día siguiente.
        return (v.astimezone(CHILE) if v.tzinfo else v).date()
    if isinstance(v, datetime.date):
        return v
    return datetime.date.fromisoformat(str(v))


MEDIOS_COAR = ('En mano', 'Carta certificada', 'Correo electrónico')


def efecto_comunicacion(fecha, medio):
    """Desde cuándo corre un plazo comunicado por COAR (cl. 36.1; plazos_contrato.json → «computo»): en mano, la fecha
    de entrega; por carta certificada, dos días corridos después del envío; por correo, la constancia de envío."""
    if medio not in MEDIOS_COAR:
        raise PlazoError('Medio de la comunicación desconocido: %s.' % medio)
    if medio == 'Carta certificada':
        dias = int(((_computo().get('carta_certificada') or {}).get('valor')) or 2)
        return fecha + datetime.timedelta(days=dias)
    return fecha


def _computo():
    with open(os.path.join(AQUI, 'plazos_contrato.json'), encoding='utf-8') as fh:
        return json.load(fh).get('computo') or {}


def calcular(definicion, gatillo, feriados, evento=None, fijada=None):
    """Fecha límite de una comunicación.

    definicion: una entrada de plazos_contrato.json. gatillo: fecha (o fecha y hora) del hecho que la gatilla.
    evento: la fecha del vencimiento o del suceso para los plazos «antes de». fijada: la fecha que fija el documento.

    Devuelve {'limite': date, 'limite_hora': datetime|None, 'interno': {...}, 'notas': [...]}. «interno» trae las reglas
    internas más exigentes (aviso en 24 o 48 horas, antecedentes en 15 días, alerta 2 días antes)."""
    p = definicion['plazo']
    unidad = p.get('unidad')
    if unidad not in UNIDADES:
        raise PlazoError('Unidad de plazo desconocida: %s' % unidad)
    gatillo_hora = gatillo if isinstance(gatillo, datetime.datetime) else None
    base = _fecha(gatillo, 'gatillo') if unidad not in ('antes_de', 'fijado_por_documento') else None
    valor = int(p.get('valor') or 0)
    notas, limite, limite_hora = [], None, None

    if unidad == 'dias_habiles':
        if p.get('antes_de'):
            limite = sumar_habiles(_fecha(evento, 'evento (%s)' % p['antes_de']), -valor, feriados)
        elif p.get('desde') == 'inicio del mes':
            limite = enesimo_habil_del_mes(base.year, base.month, valor, feriados)
        else:
            limite = sumar_habiles(base, valor, feriados)
    elif unidad == 'dias_corridos':
        if p.get('antes_de'):
            limite = _fecha(evento, 'evento (%s)' % p['antes_de']) - datetime.timedelta(days=valor)
        else:
            limite = base + datetime.timedelta(days=valor)
    elif unidad == 'antes_de':
        limite = _fecha(evento, 'evento (%s)' % p.get('evento', 'el suceso'))
        notas.append('Antes de %s.' % p.get('evento', 'el suceso'))
    elif unidad == 'inmediato':
        limite = base
        limite_hora = gatillo_hora
        notas.append('De inmediato.')
    elif unidad == 'mismo_dia':
        limite = base
        notas.append('El mismo día.')
    elif unidad == 'fijado_por_documento':
        limite = _fecha(fijada, 'la fecha que fija el documento')
        if abs((limite - datetime.date.today()).days) > 3660:
            raise PlazoError('La fecha que fija el documento está a más de diez años.')
    elif unidad == 'mensual':
        limite = ultimo_habil_del_mes(base.year, base.month, feriados)
    elif unidad == 'estado_de_pago_siguiente':
        # El estado de pago se presenta en los primeros días hábiles de cada mes (EP_MENSUAL).
        ep = contrato().get('EP_MENSUAL', {}).get('plazo', {})
        anio, mes = _mes_siguiente(base)
        limite = enesimo_habil_del_mes(anio, mes, int(ep.get('valor') or 3), feriados)
        notas.append('En el estado de pago de %02d-%d.' % (mes, anio))

    if p.get('condicion'):
        notas.append(p['condicion'][0].upper() + p['condicion'][1:] + '.')
    interno = {}
    regla = definicion.get('regla_interna') or {}
    if regla.get('aviso_horas') and gatillo_hora:
        interno['aviso'] = gatillo_hora + datetime.timedelta(hours=int(regla['aviso_horas']))
    elif regla.get('aviso_horas'):
        notas.append('Regla interna: aviso en %s horas.' % regla['aviso_horas'])
    if regla.get('antecedentes_dias') and base:
        interno['antecedentes'] = base + datetime.timedelta(days=int(regla['antecedentes_dias']))
    if regla.get('aviso_dias_antes') and limite:
        interno['alerta'] = limite - datetime.timedelta(days=int(regla['aviso_dias_antes']))
    if limite and unidad in ('dias_habiles', 'mensual', 'estado_de_pago_siguiente') and not feriados.cubre(limite):
        notas.append('Sin feriados cargados para %d: la fecha puede estar adelantada.' % limite.year)
    return {'limite': limite, 'limite_hora': limite_hora, 'interno': interno, 'notas': notas}


def habiles_restantes(hoy, limite, feriados):
    """Días hábiles que faltan: los que hay después de hoy hasta la fecha límite, ella incluida. Vence hoy: 0. Ya pasó: -1."""
    if limite < hoy:
        return -1
    n, d = 0, hoy
    while d < limite:
        d += datetime.timedelta(days=1)
        if feriados.habil(d):
            n += 1
    return n


def semaforo(limite, hoy, feriados, cerrado=False):
    """'cerrado', 'vencido', 'rojo' (menos de 2 días hábiles), 'amarillo' (entre 5 y 2), o 'verde' (más de 5)."""
    if cerrado:
        return 'cerrado'
    if limite is None:
        return 'sin_plazo'
    dias = habiles_restantes(hoy, limite, feriados)
    if dias < 0:
        return 'vencido'
    if dias < UMBRAL_ROJO:
        return 'rojo'
    if dias <= UMBRAL_AMARILLO:
        return 'amarillo'
    return 'verde'


def alertas_debidas(limite, hoy, feriados, enviadas=()):
    """Las alertas que corresponde enviar hoy y no se han enviado: '5_dias', '2_dias' (hábiles), 'vencida'.

    Se envía cada una una sola vez; si el servicio estuvo detenido, al volver envía solo la más urgente que falte."""
    if limite is None:
        return []
    dias = habiles_restantes(hoy, limite, feriados)
    pendientes = []
    if dias < 0:
        pendientes.append('vencida')
    elif dias <= UMBRAL_ROJO:
        pendientes.append('2_dias')
    elif dias <= UMBRAL_AMARILLO:
        pendientes.append('5_dias')
    return [a for a in pendientes if a not in enviadas]
