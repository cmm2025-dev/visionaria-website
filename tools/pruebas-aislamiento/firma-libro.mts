// The Intranet signs the libro's requests exactly as the office service checks them (same vector as
// tools/parte-diario/tests/test_comunicaciones.py, test_firma_igual_que_la_intranet). Run: npx tsx tools/pruebas-aislamiento/firma-libro.mts
import assert from 'node:assert/strict';
import { canonico, cuerpoSolicitud, firmaSolicitud } from '../../src/lib/libroSolicitudes';
import { resumenLibroPanel } from '../../src/lib/libroPanel';
import type { LibroFolio } from '../../src/lib/panelStore';

const v = {
  version: 1, id: 'prueba-0001', por: 'jp.prueba@visionaria.cl', accion: 'registrar',
  datos: { sentido: 'saliente', tipo: 'CL', tema: 'Subcontratos', descripcion: 'Respuesta, Ref. GGCA-072/26 · señal «ñ»', decision_mayor: true,
    destinatarios: [], plazo: { id: 'CTAIMA', gatillo: '2026-12-28T12:00:00-03:00' } },
};
assert.equal(firmaSolicitud(v, 'k'.repeat(40)), 'da52167f3fbb02582caf469fd05a54446faed904207cd3203ee2fdd1fac4e1f5');
assert.equal(canonico({ b: 1, a: [true, null, 'x\n"'] }), '{"a":[true,null,"x\\n\\""],"b":1}');
assert.throws(() => cuerpoSolicitud({ accion: 'borrar' }), /desconocida/);
assert.throws(() => cuerpoSolicitud({ accion: 'registrar', datos: { sentido: 'saliente', tipo: 'XX', tema: 'a' } }), /tipo/);
assert.throws(() => cuerpoSolicitud({ accion: 'registrar', datos: { sentido: 'saliente', tipo: 'CL', tema: 'a', destinatarios: 'no-es-correo' } }), /correos/);
assert.deepEqual(cuerpoSolicitud({ accion: 'nota', folio: 'CAR-CL-0001', texto: ' hola ' }), { accion: 'nota', folio: 'CAR-CL-0001', texto: 'hola' });
const r = cuerpoSolicitud({ accion: 'registrar', datos: { sentido: 'entrante', tipo: 'CL', tema: 'Contrato', folio_coar: 'GGCA-080/27', plazo: { limite: '2027-02-01', base: 'cl. 13' }, extra: 'x' } });
assert.deepEqual(r, { accion: 'registrar', datos: { sentido: 'entrante', tipo: 'CL', tema: 'Contrato', folio_coar: 'GGCA-080/27', destinatarios: [], copias: [], decision_mayor: false, plazo: { limite: '2027-02-01', base: 'cl. 13' } } });
assert.throws(() => cuerpoSolicitud({ accion: 'registrar', datos: { sentido: 'saliente', tipo: 'CL', tema: 'a', origen_mop: { tipo: 'Oficio' } } }), /entrantes de COAR/);
assert.throws(() => cuerpoSolicitud({ accion: 'registrar', datos: { sentido: 'entrante', tipo: 'CL', tema: 'a', origen_mop: { tipo: 'Oficio', numero: '1', fecha_acto: '2027-01-04', medio: 'En mano' } } }), /comunicación de COAR/);
assert.deepEqual(cuerpoSolicitud({ accion: 'expediente', criterio: { tema: 'Multa', desde: '2027-01-01' } }), { accion: 'expediente', criterio: { tema: 'Multa', desde: '2027-01-01' } });
assert.throws(() => cuerpoSolicitud({ accion: 'expediente', criterio: { tema: 'Multa', folio: 'CAR-CL-0001' } }), /un folio o por un tema/);
assert.deepEqual(cuerpoSolicitud({ accion: 'sso_medida', evento: 'sso-1', descripcion: 'A', responsable: 'B', plazo: '2027-04-10' }), { accion: 'sso_medida', evento: 'sso-1', descripcion: 'A', responsable: 'B', plazo: '2027-04-10' });
assert.throws(() => cuerpoSolicitud({ accion: 'sso_medida', evento: 'sso-1', descripcion: 'A', responsable: 'B', plazo: 'mañana' }), /plazo/);
assert.throws(() => cuerpoSolicitud({ accion: 'sso_verificar', medida: 'M-1' }), /verificó/);
// E5: signage requests.
const pssPlan = { accion: 'pss_plan', ubicacion: 'R160-17', zona: 'R160', tipologias: ['SG-07', 'SG-01', 'SG-01'], elementos: '20 conos', banderilleros: 1, empresa: 'Dictek', responsable: 'Supervisor', ventana: { desde: '2027-04-01', hasta: '2027-04-30', horario: '09 a 17' } };
assert.deepEqual((cuerpoSolicitud(pssPlan) as { tipologias: string[] }).tipologias, ['SG-01', 'SG-07']);
assert.throws(() => cuerpoSolicitud({ ...pssPlan, tipologias: ['SG-10'] }), /tipología/);
assert.throws(() => cuerpoSolicitud({ ...pssPlan, plan: 'PSS-R160-17-1' }), /motivo/);
assert.throws(() => cuerpoSolicitud({ ...pssPlan, ventana: { desde: '2027-04-10', hasta: '2027-04-01', horario: 'x' } }), /ventana/);
assert.throws(() => cuerpoSolicitud({ accion: 'pss_anular_atr', atr: 'ATR-1' }), /motivo/);
assert.deepEqual(cuerpoSolicitud({ accion: 'pss_atr', plan: 'PSS-R160-17-1', version: 2, numero: 'A-1', desde: '2027-04-01', hasta: '2027-04-02', folio: '' }),
  { accion: 'pss_atr', plan: 'PSS-R160-17-1', version: 2, numero: 'A-1', desde: '2027-04-01', hasta: '2027-04-02' });

// E2.7: the panel gets dates and kinds, never the subject or the content.
const base: Omit<LibroFolio, 'folio'> = { sentido: 'interno', tipo: 'INT', tema: 'Clima', asunto: 'ASUNTO SECRETO', remitente: 'x@y.cl', destinatarios: [], clausula: null, decision_mayor: false,
  responsable: null, origen: 'hecho', estado: 'Registrada', vencida: false, limite: null, limite_hora: null, plazo: null, plazo_notas: [], semaforo: 'sin_plazo',
  habiles_restantes: null, fecha_documento: null, registrado_por: 'a@b.cl', registrado_en: '2027-01-01T00:00:00Z', corrige: null, corregido_por: null,
  revisar: false, fecha_efecto: null, eventos: [], documentos: [] };
const rp = resumenLibroPanel({ solicitudes: [], meta: { temas: [], plazos: [], estados: { entrante: [], saliente: [], interno: [] }, direccion: [], administrador: [], hoy: '2027-02-10' },
  folios: [
    { ...base, folio: 'CAR-INT-0001', limite: '2027-02-11', semaforo: 'rojo', habiles_restantes: 1,
      registro: { id: 'h', clase: 'hecho', registrado_por: 'a@b.cl', zona: 'R160', ubicaciones: [], hecho: { tipo: 'Clima', efecto: 'plazo', inicio: '2027-01-15T10:00:00-03:00', termino: null, dias_estimados: null, actividades: null, testigos: null, descripcion: 'x' } } },
    { ...base, folio: 'COAR-GGCA-100/27', sentido: 'entrante', tipo: 'CL', tema: 'Multa', plazo_notas: ['Falta el vencimiento para COAR.'],
      origen_mop: { tipo: 'Resolución', numero: '1', fecha_acto: '2027-02-01', fecha_comunicacion_coar: '2027-02-05', medio: 'En mano', copia: 'Adjunta', efecto: '2027-02-05' } },
    { ...base, folio: 'CAR-INT-0002', semaforo: 'cerrado' },
  ] });
assert.deepEqual(rp.cuenta, { vencido: 0, rojo: 1, amarillo: 0, verde: 0 });
assert.deepEqual(rp.plazos.map(p => p.folio), ['CAR-INT-0001', 'COAR-GGCA-100/27']);
assert.deepEqual(rp.hechos, [{ folio: 'CAR-INT-0001', tipo: 'Clima', inicio: '2027-01-15', dias: 26, vence: '2027-02-14', abierto: true }]);
assert.equal(rp.actosMop[0].falta_vencimiento, true);
assert.ok(!JSON.stringify(rp).includes('ASUNTO SECRETO') && !JSON.stringify(rp).includes('x@y.cl'));
console.log('firma del libro: igual que el servicio; validación del formulario: ok');
