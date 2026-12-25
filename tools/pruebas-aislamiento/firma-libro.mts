// The Intranet signs the libro's requests exactly as the office service checks them (same vector as
// tools/parte-diario/tests/test_comunicaciones.py, test_firma_igual_que_la_intranet). Run: npx tsx tools/pruebas-aislamiento/firma-libro.mts
import assert from 'node:assert/strict';
import { canonico, cuerpoSolicitud, firmaSolicitud } from '../../src/lib/libroSolicitudes';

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
console.log('firma del libro: igual que el servicio; validación del formulario: ok');
