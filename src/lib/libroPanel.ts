import type { LibroFolio, PanelLibro } from '@/lib/panelStore';

/**
 * What the executive panel shows of the libro de comunicaciones (Costa Arauco, E2.7): deadlines about to expire and
 * expired, open facts against their 30-day limit, instructions about to expire and acts of the MOP with both dates.
 * Only folio, kind, theme and dates: never the subject, the sender or the content (those stay in «Comunicaciones»).
 */

export interface PanelPlazo { folio: string; tipo: string; tema: string; limite: string | null; semaforo: LibroFolio['semaforo']; habiles: number | null; nota: string | null }
export interface PanelHecho { folio: string; tipo: string; inicio: string; dias: number; vence: string; abierto: boolean }
export interface PanelInstruccion { folio: string; quien: string; forma: string; limite: string | null; semaforo: LibroFolio['semaforo']; habiles: number | null }
export interface PanelActoMop { folio: string; tipo: string; fecha_acto: string; fecha_comunicacion: string; limite: string | null; semaforo: LibroFolio['semaforo']; falta_vencimiento: boolean }

export interface ResumenLibroPanel {
  cuenta: Record<'vencido' | 'rojo' | 'amarillo' | 'verde', number>;
  plazos: PanelPlazo[];
  hechos: PanelHecho[];
  instrucciones: PanelInstruccion[];
  actosMop: PanelActoMop[];
  hoy: string;
}

const ORDEN: LibroFolio['semaforo'][] = ['vencido', 'rojo', 'amarillo', 'verde', 'sin_plazo', 'cerrado'];
const dias = (desde: string, hasta: string) => Math.floor((Date.parse(hasta.slice(0, 10) + 'T12:00:00Z') - Date.parse(desde.slice(0, 10) + 'T12:00:00Z')) / 86_400_000);
const mas = (fecha: string, n: number) => new Date(Date.parse(fecha.slice(0, 10) + 'T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const FALTA = 'Falta el vencimiento para COAR.';

/** The day in Chile of an instant (an ISO date-time with offset). */
export function diaChile(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(iso));
}

export function resumenLibroPanel(libro: PanelLibro): ResumenLibroPanel {
  const hoy = libro.meta.hoy;
  const abiertos = libro.folios.filter(f => f.semaforo !== 'cerrado');
  const cuenta = { vencido: 0, rojo: 0, amarillo: 0, verde: 0 };
  for (const f of abiertos) if (f.semaforo in cuenta) cuenta[f.semaforo as keyof typeof cuenta]++;
  const porUrgencia = <T extends { semaforo: LibroFolio['semaforo']; limite: string | null }>(a: T, b: T) =>
    ORDEN.indexOf(a.semaforo) - ORDEN.indexOf(b.semaforo) || (a.limite ?? '9').localeCompare(b.limite ?? '9');
  return {
    cuenta,
    plazos: abiertos
      .filter(f => ['vencido', 'rojo', 'amarillo'].includes(f.semaforo) || f.plazo_notas.includes(FALTA))
      .map(f => ({ folio: f.folio, tipo: f.tipo, tema: f.tema, limite: f.limite, semaforo: f.semaforo, habiles: f.habiles_restantes,
        nota: f.plazo_notas.includes(FALTA) ? 'Falta el vencimiento para COAR' : null }))
      .sort(porUrgencia),
    hechos: libro.folios
      .filter(f => f.registro?.clase === 'hecho' && f.registro.hecho)
      .map(f => {
        const inicio = diaChile(f.registro!.hecho!.inicio);
        return { folio: f.folio, tipo: f.registro!.hecho!.tipo, inicio, dias: dias(inicio, hoy), vence: mas(inicio, 30), abierto: f.semaforo !== 'cerrado' };
      })
      .filter(h => h.abierto)
      .sort((a, b) => b.dias - a.dias),
    instrucciones: abiertos
      .filter(f => f.registro?.clase === 'instruccion' && f.registro.instruccion)
      .map(f => ({ folio: f.folio, quien: f.registro!.instruccion!.quien, forma: f.registro!.instruccion!.forma, limite: f.limite, semaforo: f.semaforo, habiles: f.habiles_restantes }))
      .sort(porUrgencia),
    actosMop: abiertos
      .filter(f => f.origen_mop)
      .map(f => ({ folio: f.folio, tipo: f.origen_mop!.tipo, fecha_acto: f.origen_mop!.fecha_acto, fecha_comunicacion: f.origen_mop!.fecha_comunicacion_coar,
        limite: f.limite, semaforo: f.semaforo, falta_vencimiento: f.plazo_notas.includes(FALTA) }))
      .sort(porUrgencia),
    hoy,
  };
}
