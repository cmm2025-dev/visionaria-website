import { createHmac, randomUUID } from 'crypto';

/**
 * Requests from the Intranet's «Comunicaciones» to the office service's libro (Costa Arauco, E2.4). The Intranet never
 * writes the libro: it leaves one signed JSON per request in the project's queue, and the service checks the signature
 * (HMAC-SHA256 with the project's panel token, the same as tools/parte-diario/parte/comunicaciones.py), applies it and
 * reports the result in the panel summary. Nobody can leave a request in Dropbox in someone else's name.
 */

/** JSON with sorted keys and no spaces, as Python's json.dumps(sort_keys=True, ensure_ascii=False, separators=(',', ':')). */
export function canonico(valor: unknown): string {
  if (valor === null || typeof valor !== 'object') {
    if (typeof valor === 'number' && !Number.isInteger(valor)) throw new Error('Las solicitudes no llevan números con decimales.');
    return JSON.stringify(valor);
  }
  if (Array.isArray(valor)) return `[${valor.map(canonico).join(',')}]`;
  const o = valor as Record<string, unknown>;
  return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonico(o[k])}`).join(',')}}`;
}

export function firmaSolicitud(solicitud: Record<string, unknown>, clave: string): string {
  const { firma: _firma, ...cuerpo } = solicitud;
  void _firma;
  return createHmac('sha256', clave).update(`libro:${canonico(cuerpo)}`, 'utf8').digest('hex');
}

/**
 * The server's signed statement of who asked for the upload link of one queue record: the record's path, its content
 * hash, the session's e-mail and (for an external account) its company. A phone writes the record itself, so
 * «registrado_por» inside it proves nothing; the office service checks it against this.
 */
export function constanciaFirmada(c: { ruta: string; hash: string; por: string; empresa: string | null; externo: boolean }, clave: string): Record<string, unknown> {
  const cuerpo: Record<string, unknown> = { version: 1, ruta: c.ruta, hash: c.hash, por: c.por.trim().toLowerCase(), empresa: c.empresa, externo: c.externo, emitido: new Date().toISOString() };
  return { ...cuerpo, firma: createHmac('sha256', clave).update(`constancia:${canonico(cuerpo)}`, 'utf8').digest('hex') };
}

export type Accion = 'registrar' | 'estado' | 'nota' | 'expediente' | 'sso_medida' | 'sso_verificar' | 'sso_investigacion' | 'sso_cerrar';

const SENTIDOS = ['entrante', 'saliente', 'interno'];
const TIPOS = ['INT', 'CL', 'EXT'];

function texto(v: unknown, campo: string, max: number, obligatorio = false): string | undefined {
  // Lone surrogates would sign differently in Python: they are dropped.
  const t = typeof v === 'string' ? v.replace(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').trim() : '';
  if (obligatorio && !t) throw new Error(`Falta «${campo}».`);
  if (t.length > max) throw new Error(`«${campo}» supera los ${max} caracteres.`);
  return t || undefined;
}

function correos(v: unknown, campo: string): string[] {
  if (v === undefined || v === null || v === '') return [];
  const lista = Array.isArray(v) ? v : String(v).split(/[;,\s]+/);
  const out = lista.map(x => String(x).trim().toLowerCase()).filter(Boolean);
  if (out.length > 50 || out.some(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) throw new Error(`«${campo}»: escribe correos válidos.`);
  return out;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const FECHA_HORA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?$/;
const PLAN_PSS = /^PSS-[A-Za-z0-9-]{2,20}-\d{1,3}$/;

/**
 * The request's body from what the form sent, checked for shape and size. The service checks everything again (states,
 * who approves and signs, deadlines) and is the one that decides.
 */
export function cuerpoSolicitud(entrada: Record<string, unknown>): Record<string, unknown> {
  const accion = entrada.accion;
  if (accion === 'registrar') {
    const d = (entrada.datos ?? {}) as Record<string, unknown>;
    if (!SENTIDOS.includes(String(d.sentido))) throw new Error('Elige si es entrante, saliente o interna.');
    if (!TIPOS.includes(String(d.tipo))) throw new Error('Elige el tipo: INT, CL o EXT.');
    const datos: Record<string, unknown> = {
      sentido: d.sentido, tipo: d.tipo,
      tema: texto(d.tema, 'tema', 120, true),
      descripcion: texto(d.descripcion, 'descripción', 200),
      remitente: texto(d.remitente, 'remitente', 200),
      destinatarios: correos(d.destinatarios, 'destinatarios'),
      copias: correos(d.copias, 'copias'),
      clausula: texto(d.clausula, 'cláusula', 200),
      responsable: texto(d.responsable, 'responsable', 200),
      decision_mayor: d.decision_mayor === true,
      corrige: texto(d.corrige, 'folio que corrige', 60),
      folio_coar: texto(d.folio_coar, 'número de COAR', 41),
    };
    const fecha = texto(d.fecha_documento, 'fecha del documento', 30);
    if (fecha) {
      if (!FECHA.test(fecha) && !FECHA_HORA.test(fecha)) throw new Error('La fecha del documento no es válida.');
      datos.fecha_documento = fecha;
    }
    const o = d.origen_mop as Record<string, unknown> | undefined;
    if (o && Object.keys(o).length) {
      if (d.sentido !== 'entrante' || d.tipo !== 'CL') throw new Error('El origen MOP va solo en entrantes de COAR.');
      const origen: Record<string, unknown> = {
        tipo: texto(o.tipo, 'tipo de acto', 60, true), numero: texto(o.numero, 'número del acto', 60, true),
        fecha_acto: texto(o.fecha_acto, 'fecha del acto', 10, true), fecha_comunicacion_coar: texto(o.fecha_comunicacion_coar, 'fecha de la comunicación de COAR', 10, true),
        medio: texto(o.medio, 'medio de la comunicación de COAR', 40, true), copia: texto(o.copia, 'copia del acto', 20),
      };
      if (!FECHA.test(String(origen.fecha_acto)) || !FECHA.test(String(origen.fecha_comunicacion_coar))) throw new Error('Origen MOP: las fechas no son válidas.');
      for (const k of Object.keys(origen)) if (origen[k] === undefined) delete origen[k];
      datos.origen_mop = origen;
    }
    const p = d.plazo as Record<string, unknown> | undefined;
    if (p && (p.id || p.limite)) {
      if (p.id) {
        const plazo: Record<string, unknown> = { id: texto(p.id, 'plazo', 40, true) };
        for (const k of ['gatillo', 'evento', 'fijada'] as const) {
          const v = texto(p[k], k, 30);
          if (v && !FECHA.test(v) && !FECHA_HORA.test(v)) throw new Error(`La fecha «${k}» del plazo no es válida.`);
          if (v) plazo[k] = v;
        }
        datos.plazo = plazo;
      } else {
        const limite = texto(p.limite, 'fecha límite', 10, true)!;
        if (!FECHA.test(limite)) throw new Error('La fecha límite no es válida.');
        datos.plazo = { limite, base: texto(p.base, 'base del plazo', 200, true) };
      }
    }
    for (const k of Object.keys(datos)) if (datos[k] === undefined) delete datos[k];
    return { accion, datos };
  }
  if (accion === 'estado') {
    const detalle = (entrada.detalle ?? {}) as Record<string, unknown>;
    const d: Record<string, unknown> = {};
    const fecha = texto(detalle.fecha, 'fecha', 30);
    if (fecha) {
      if (!FECHA.test(fecha) && !FECHA_HORA.test(fecha)) throw new Error('La fecha no es válida.');
      d.fecha = fecha;
    }
    for (const [k, max] of [['medio', 60], ['evidencia', 200], ['folio', 60]] as const) {
      const v = texto(detalle[k], k, max);
      if (v) d[k] = v;
    }
    return { accion, folio: texto(entrada.folio, 'folio', 60, true), nuevo: texto(entrada.nuevo, 'estado', 60, true), detalle: d };
  }
  if (accion === 'expediente') {
    const c = (entrada.criterio ?? {}) as Record<string, unknown>;
    const criterio: Record<string, unknown> = {};
    const folio = texto(c.folio, 'folio', 60), tema = texto(c.tema, 'tema', 120);
    if (!folio === !tema) throw new Error('El expediente se pide por un folio o por un tema.');
    if (folio) criterio.folio = folio;
    if (tema) criterio.tema = tema;
    for (const k of ['desde', 'hasta'] as const) {
      const v = texto(c[k], k, 10);
      if (v && !FECHA.test(v)) throw new Error(`La fecha «${k}» no es válida.`);
      if (v) criterio[k] = v;
    }
    return { accion, criterio };
  }
  if (accion === 'sso_medida') {
    const plazo = texto(entrada.plazo, 'plazo', 10, true)!;
    if (!FECHA.test(plazo)) throw new Error('El plazo de la medida no es válido.');
    return { accion, evento: texto(entrada.evento, 'evento', 64, true), descripcion: texto(entrada.descripcion, 'medida', 500, true), responsable: texto(entrada.responsable, 'responsable', 200, true), plazo };
  }
  if (accion === 'sso_verificar') return { accion, medida: texto(entrada.medida, 'medida', 20, true), evidencia: texto(entrada.evidencia, 'cómo se verificó', 500, true) };
  if (accion === 'sso_investigacion') {
    const informe = texto(entrada.informe, 'informe PP09-F01', 200);
    return { accion, evento: texto(entrada.evento, 'evento', 64, true), hechos: texto(entrada.hechos, 'hechos', 3000, true), causas: texto(entrada.causas, 'causas', 3000, true), ...(informe ? { informe } : {}) };
  }
  if (accion === 'sso_cerrar') {
    const difusion = texto(entrada.difusion, 'difusión', 300);
    return { accion, evento: texto(entrada.evento, 'evento', 64, true), ...(difusion ? { difusion } : {}) };
  }
  if (accion === 'pss_plan') {
    // A new plan (ubicación and zona, the server takes them from the catalogue) or a new version (plan and motivo).
    const plan = texto(entrada.plan, 'plan', 40);
    if (plan && !PLAN_PSS.test(plan)) throw new Error('El plan no es válido.');
    const t = entrada.tipologias;
    if (!Array.isArray(t) || !t.length || t.some(x => typeof x !== 'string' || !/^SG-0[1-9]$/.test(x))) throw new Error('Indica la tipología (SG-01 a SG-09).');
    const v = (entrada.ventana ?? {}) as Record<string, unknown>;
    const desde = texto(v.desde, 'ventana desde', 10, true)!, hasta = texto(v.hasta, 'ventana hasta', 10, true)!;
    if (!FECHA.test(desde) || !FECHA.test(hasta)) throw new Error('La ventana no es válida.');
    if (hasta < desde) throw new Error('La ventana termina antes de empezar.');
    const b = Number(entrada.banderilleros ?? 0);
    if (!Number.isInteger(b) || b < 0 || b > 20) throw new Error('Los banderilleros van de 0 a 20.');
    const c: Record<string, unknown> = {
      accion, tipologias: [...new Set(t as string[])].sort(), ventana: { desde, hasta, horario: texto(v.horario, 'horario', 80, true) },
      elementos: texto(entrada.elementos, 'elementos y cantidades', 1500, true), banderilleros: b, vehiculo_proteccion: !!entrada.vehiculo_proteccion,
      empresa: texto(entrada.empresa, 'empresa', 80, true), responsable: texto(entrada.responsable, 'responsable en terreno', 120, true),
    };
    for (const [k, n, m] of [['km', 'km', 40], ['sentido', 'sentido', 60], ['pista', 'pista', 60], ['evaluacion', 'evaluación de riesgos', 200],
      ['procedimiento', 'procedimiento', 200], ['croquis', 'esquema o croquis', 300]] as const) {
      const x = texto(entrada[k], n, m);
      if (x) c[k] = x;
    }
    if (entrada.afecta_via === true) c.afecta_via = true;
    if (plan) return { ...c, plan, motivo: texto(entrada.motivo, 'motivo del cambio', 500, true) };
    const ubicacion = texto(entrada.ubicacion, 'ubicación', 20, true)!;
    if (!/^[A-Za-z0-9-]{2,20}$/.test(ubicacion)) throw new Error('La ubicación no es válida.');
    return { ...c, ubicacion, zona: texto(entrada.zona, 'frente', 20, true) };
  }
  if (accion === 'pss_atr') {
    const plan = texto(entrada.plan, 'plan', 40, true)!, version = Number(entrada.version);
    if (!PLAN_PSS.test(plan) || !Number.isInteger(version) || version < 1) throw new Error('Indica el plan y su versión.');
    const desde = texto(entrada.desde, 'vigente desde', 10, true)!, hasta = texto(entrada.hasta, 'vigente hasta', 10, true)!;
    if (!FECHA.test(desde) || !FECHA.test(hasta)) throw new Error('La vigencia no es válida.');
    if (hasta < desde) throw new Error('La autorización vence antes de empezar.');
    const folio = texto(entrada.folio, 'folio del libro', 60);
    return { accion, plan, version, numero: texto(entrada.numero, 'número de la autorización', 60, true), desde, hasta, ...(folio ? { folio } : {}) };
  }
  if (accion === 'pss_anular_atr') return { accion, atr: texto(entrada.atr, 'autorización', 20, true), motivo: texto(entrada.motivo, 'motivo', 500, true) };
  if (accion === 'pss_cerrar') {
    const plan = texto(entrada.plan, 'plan', 40, true)!;
    if (!PLAN_PSS.test(plan)) throw new Error('El plan no es válido.');
    return { accion, plan, motivo: texto(entrada.motivo, 'motivo', 500, true) };
  }
  if (accion === 'nota') {
    return { accion, folio: texto(entrada.folio, 'folio', 60, true), texto: texto(entrada.texto, 'nota', 2000, true) };
  }
  throw new Error('Acción desconocida.');
}

/** The complete, signed request (version 1 of the libro's queue). */
export function solicitudFirmada(entrada: Record<string, unknown>, por: string, clave: string): Record<string, unknown> {
  const s: Record<string, unknown> = { version: 1, id: randomUUID(), por: por.trim().toLowerCase(), ...cuerpoSolicitud(entrada) };
  s.firma = firmaSolicitud(s, clave);
  return s;
}
