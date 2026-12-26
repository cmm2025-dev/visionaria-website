'use client';

import { useEffect, useMemo, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, AlertTriangle, CheckCircle2, ExternalLink, Table2, BarChart3 } from 'lucide-react';
import type { PanelPersonal, PanelRegistro, PanelSenalizacion, PanelSnapshot, PanelSso } from '@/lib/panelStore';
import type { Latido } from '@/lib/latidos';
import type { ResumenLibroPanel } from '@/lib/libroPanel';

// The executive panel is internal and Spanish-only, like the Evidencias app it reports on.

interface Punto { code: string; comuna: string; tipo: string; direccion: string }
type Status = 'loading' | 'unauthenticated' | 'forbidden' | 'error' | 'ready';
type Periodo = 'hoy' | '7' | '30' | 'todo';

// Categorical slots 1-3 of the validated palette, dark steps, checked all-pairs against --card-bg. Given to the project's
// comunas in order; a project with more than three repeats them.
const PALETA = ['#3987e5', '#d95926', '#199e70'];
const colores = (comunas: string[]): Record<string, string> => Object.fromEntries(comunas.map((c, i) => [c, PALETA[i % PALETA.length]]));
const CRITICAL = '#d03b3b';
const GOOD = '#0ca30c';
const POLL_MS = 60_000;
const STALE_MIN = 10;
// A record waiting on a phone longer than this is flagged, in the panel and in the app.
const PENDIENTE_ALERTA_MIN = 24 * 60;

const chileDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(d);
const shortDate = (iso: string) => iso.slice(8, 10) + '-' + iso.slice(5, 7);
const fullDate = (iso: string) => iso.split('-').reverse().join('-');
const dateTime = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '—';
const minutesSince = (iso: string, now: number) => Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
const ago = (min: number) => (min < 1 ? 'hace menos de un minuto' : min < 60 ? `hace ${min} min` : `hace ${Math.round(min / 60)} h`);
const fotoDirecta = (ruta: string) => {
  const i = ruta.lastIndexOf('/');
  return `https://www.dropbox.com/home${encodeURI(ruta.slice(0, i))}?preview=${encodeURIComponent(ruta.slice(i + 1))}`;
};
const esNovedad = (r: PanelRegistro, etapas: string[]) => (r.tipo ?? (etapas.includes(r.hecho) ? 'Etapa' : 'Novedad')) === 'Novedad';
const porCorregir = (r: PanelRegistro) => !r.anulado && !!r.control && r.control !== 'OK';

function daysBack(n: number, today: string): string[] {
  const out: string[] = [];
  const base = new Date(today + 'T12:00:00Z');
  for (let i = n - 1; i >= 0; i--) out.push(new Date(base.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  return out;
}

function Legend({ comunas, color }: { comunas: string[]; color: Record<string, string> }) {
  if (comunas.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-4 text-xs text-slate-300">
      {comunas.map(c => (
        <span key={c} className="inline-flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded-sm" style={{ background: color[c] }} />{c}
        </span>
      ))}
    </div>
  );
}

interface Tip { x: number; y: number; value: string; label: string; color: string }

export default function PanelClient({ locale, slug, nombre, comunas, etapas: ETAPAS, fotoPorServidor }: { locale: string; slug: string; nombre: string; comunas: string[]; etapas: string[]; fotoPorServidor: boolean }) {
  const COLOR = colores(comunas);
  // A project whose root goes by id stores paths without the folder's name: the server finds where the photo is now.
  const fotoUrl = (ruta: string) => (fotoPorServidor ? `/api/intranet/proyectos/${slug}/foto?ruta=${encodeURIComponent(ruta)}` : fotoDirecta(ruta));
  const proyecto = `/${locale}/intranet/proyectos/${slug}`;
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [snapshot, setSnapshot] = useState<PanelSnapshot | null>(null);
  const [puntos, setPuntos] = useState<Punto[]>([]);
  const [telefonos, setTelefonos] = useState<Latido[]>([]);
  const [libro, setLibro] = useState<ResumenLibroPanel | null>(null);
  const [comuna, setComuna] = useState<string>('Todas');
  const [periodo, setPeriodo] = useState<Periodo>('7');
  const [now, setNow] = useState(() => Date.now());
  const [tip, setTip] = useState<Tip | null>(null);
  const [tablaDias, setTablaDias] = useState(false);
  const [tablaEtapas, setTablaEtapas] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`/api/intranet/panel?p=${encodeURIComponent(slug)}`, { cache: 'no-store' })
        .then(async res => {
          if (cancelled) return;
          if (res.status === 401) return setStatus('unauthenticated');
          if (res.status === 403) return setStatus('forbidden');
          const data = await res.json();
          if (!res.ok) {
            setError(data.error ?? '');
            return setStatus('error');
          }
          setSnapshot(data.snapshot);
          setPuntos(data.puntos);
          setTelefonos(data.telefonos ?? []);
          setLibro(data.libro ?? null);
          setNow(Date.now());
          setStatus('ready');
        })
        .catch(() => !cancelled && setStatus('error'));
    load();
    const poll = setInterval(load, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => { cancelled = true; clearInterval(poll); clearInterval(tick); };
  }, [slug]);

  const today = chileDate(new Date(now));
  const comunasSel = comuna === 'Todas' ? comunas : [comuna];

  const view = useMemo(() => {
    const vivos = (snapshot?.registros ?? []).filter(r => !r.anulado && comunasSel.includes(r.comuna));
    const nDias = periodo === 'hoy' ? 1 : periodo === '7' ? 7 : periodo === '30' ? 30 : 0;
    const desde = nDias ? daysBack(nDias, today)[0] : '0000-00-00';
    const enPeriodo = vivos.filter(r => r.fecha >= desde);
    const puntosSel = puntos.filter(p => comunasSel.includes(p.comuna));

    // A point "reached" a stage when any live record of that stage exists for it.
    const alcanzados = new Map<string, Set<string>>();
    for (const r of vivos) if (ETAPAS.includes(r.hecho)) {
      const k = `${r.hecho}|${r.comuna}`;
      if (!alcanzados.has(k)) alcanzados.set(k, new Set());
      alcanzados.get(k)!.add(r.punto);
    }
    const conAvance = new Set(vivos.filter(r => ETAPAS.includes(r.hecho)).map(r => `${r.comuna}|${r.punto}`));

    const chartDays = daysBack(nDias && nDias > 1 ? nDias : 14, today);
    const porDia = chartDays.map(d => ({
      fecha: d,
      valores: comunasSel.map(c => ({ comuna: c, n: vivos.filter(r => r.fecha === d && r.comuna === c).length })),
    }));
    const maxDia = Math.max(1, ...porDia.map(d => d.valores.reduce((s, v) => s + v.n, 0)));

    const etapas = ETAPAS.map(e => ({
      etapa: e,
      valores: comunasSel.map(c => ({ comuna: c, n: alcanzados.get(`${e}|${c}`)?.size ?? 0 })),
    }));

    const ultimo = vivos.reduce<string | null>((m, r) => (r.guardado_en && (!m || r.guardado_en > m) ? r.guardado_en : m), null);
    const resumen = comunasSel.map(c => {
      const de = (r: PanelRegistro) => r.comuna === c;
      return {
        comuna: c,
        hechos: enPeriodo.filter(de).length,
        novedades: enPeriodo.filter(r => de(r) && esNovedad(r, ETAPAS)).length,
        corregir: vivos.filter(r => de(r) && porCorregir(r)).length,
        avance: [...conAvance].filter(k => k.startsWith(c + '|')).length,
        puntos: puntos.filter(p => p.comuna === c).length,
        planilla: snapshot?.comunas.find(x => x.comuna === c)?.generada_en ?? null,
      };
    });
    const orden = (a: PanelRegistro, b: PanelRegistro) => (b.guardado_en ?? b.fecha).localeCompare(a.guardado_en ?? a.fecha);
    return {
      hechos: enPeriodo.length,
      novedades: enPeriodo.filter(r => esNovedad(r, ETAPAS)).length,
      corregir: vivos.filter(porCorregir),
      conAvance: conAvance.size,
      totalPuntos: puntosSel.length,
      ultimo,
      porDia, maxDia, etapas, resumen,
      listaNovedades: enPeriodo.filter(r => esNovedad(r, ETAPAS)).sort(orden).slice(0, 15),
      recientes: [...vivos].sort(orden).slice(0, 20),
    };
  }, [snapshot, puntos, comuna, periodo, today]); // eslint-disable-line react-hooks/exhaustive-deps

  const showTip = (e: PointerEvent<HTMLElement> | FocusEvent<HTMLElement>, value: string, label: string, color: string) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ x: r.left + r.width / 2, y: r.top, value, label, color });
  };
  const hideTip = () => setTip(null);

  const shell = (children: ReactNode) => (
    <div>
      <div className="text-white py-12 px-4" style={{ background: '#1E1B18' }}>
        <div className="max-w-6xl mx-auto">
          <nav className="flex items-center gap-1.5 text-sm text-slate-400" aria-label="Ruta">
            <Link href={`/${locale}/intranet`} className="hover:text-white">Intranet</Link>
            <span className="text-slate-600">/</span>
            <Link href={proyecto} className="inline-flex items-center gap-1.5 hover:text-white"><ArrowLeft size={14} /> {nombre}</Link>
          </nav>
          <p className="text-xs font-bold tracking-[0.3em] uppercase mt-6 mb-2" style={{ color: '#F09422' }}>Panel ejecutivo</p>
          <h1 className="text-3xl sm:text-4xl font-extrabold">Parte diario de terreno</h1>
          <p className="mt-2 text-slate-300">{nombre} · {comunas.length > 1 ? `${comunas.slice(0, -1).join(', ')} y ${comunas[comunas.length - 1]}` : comunas.join('')}</p>
        </div>
      </div>
      <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10">{children}</section>
    </div>
  );

  if (status !== 'ready') {
    const msg = {
      loading: 'Cargando el panel…',
      unauthenticated: 'Inicia sesión para ver el panel.',
      forbidden: 'Tu cuenta no tiene acceso al panel ejecutivo. Pídelo al administrador de la Intranet.',
      error: `No se pudo cargar el panel.${error ? ' ' + error : ''}`,
    }[status];
    return shell(
      <div className="rounded-2xl p-10 border text-center" style={{ background: 'var(--card-bg)', borderColor: 'var(--border)' }}>
        <p className="text-slate-300">{msg}</p>
        {status === 'unauthenticated' && (
          <Link href={proyecto} className="inline-block mt-4 text-sm font-semibold" style={{ color: '#F09422' }}>Iniciar sesión</Link>
        )}
      </div>,
    );
  }

  if (!snapshot) {
    return shell(
      <div className="rounded-2xl p-10 border text-center" style={{ background: 'var(--card-bg)', borderColor: 'var(--border)' }}>
        <p className="text-slate-300">El servicio del parte diario todavía no ha enviado datos al panel.</p>
      </div>,
    );
  }

  const edad = minutesSince(snapshot.generado, now);
  const atrasado = edad > STALE_MIN;
  const card = 'rounded-2xl border p-5 sm:p-6';
  const cardStyle = { background: 'var(--card-bg)', borderColor: 'var(--border)' };
  const chip = (activo: boolean) =>
    `px-3 py-1.5 rounded-full text-sm font-semibold border transition-colors ${activo ? 'text-[#1E1B18]' : 'text-slate-300 hover:text-white'}`;
  const chipStyle = (activo: boolean) => (activo ? { background: '#F09422', borderColor: '#F09422' } : { borderColor: 'var(--border)' });
  const periodos: [Periodo, string][] = [['hoy', 'Hoy'], ['7', '7 días'], ['30', '30 días'], ['todo', 'Todo']];
  const periodoTexto = { hoy: 'hoy', '7': 'últimos 7 días', '30': 'últimos 30 días', todo: 'desde el inicio' }[periodo];

  return shell(
    <div className="flex flex-col gap-6">
      {/* Filters and freshness, one row above everything they control */}
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Comuna">
          {['Todas', ...comunas].map(c => (
            <button key={c} onClick={() => setComuna(c)} aria-pressed={comuna === c} className={chip(comuna === c)} style={chipStyle(comuna === c)}>{c}</button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Período">
          {periodos.map(([p, label]) => (
            <button key={p} onClick={() => setPeriodo(p)} aria-pressed={periodo === p} className={chip(periodo === p)} style={chipStyle(periodo === p)}>{label}</button>
          ))}
        </div>
      </div>
      <p className="text-sm flex items-center gap-2" style={{ color: atrasado ? '#fab219' : '#94a3b8' }}>
        {atrasado ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} style={{ color: GOOD }} />}
        {atrasado
          ? `El servicio de la oficina no envía datos ${ago(edad)}. Revisa que el servidor esté encendido.`
          : `Datos actualizados ${ago(edad)} · se refresca cada minuto`}
      </p>

      {/* Stat tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: `Hechos registrados (${periodoTexto})`, value: view.hechos.toLocaleString('es-CL') },
          { label: `Novedades (${periodoTexto})`, value: view.novedades.toLocaleString('es-CL') },
          { label: 'Puntos con avance', value: `${view.conAvance}`, sub: `de ${view.totalPuntos} puntos` },
          { label: 'Filas por corregir', value: `${view.corregir.length}`, alert: view.corregir.length > 0 },
          { label: 'Último registro', value: view.ultimo ? ago(minutesSince(view.ultimo, now)).replace('hace ', '') : '—', sub: view.ultimo ? dateTime(view.ultimo) : undefined },
        ].map(t => (
          <div key={t.label} className={card} style={cardStyle}>
            <p className="text-xs text-slate-400">{t.label}</p>
            <p className="text-3xl font-bold text-white mt-1 flex items-center gap-2">
              {t.alert && <AlertTriangle size={20} style={{ color: CRITICAL }} aria-label="Requiere atención" />}
              {t.value}
            </p>
            {t.sub && <p className="text-xs text-slate-500 mt-1">{t.sub}</p>}
          </div>
        ))}
      </div>

      {/* Hechos por día: stacked bars, one segment per comuna */}
      <div className={card} style={cardStyle}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="text-white font-semibold">Hechos por día{periodo === 'hoy' || periodo === 'todo' ? ' · últimos 14 días' : ''}</h2>
          <div className="flex items-center gap-4">
            <Legend comunas={comunasSel} color={COLOR} />
            <button onClick={() => setTablaDias(v => !v)} className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1">
              {tablaDias ? <><BarChart3 size={13} /> Ver gráfico</> : <><Table2 size={13} /> Ver tabla</>}
            </button>
          </div>
        </div>
        {tablaDias ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-slate-300">
              <thead><tr className="text-left text-slate-500 text-xs"><th className="py-1 pr-4">Fecha</th>{comunasSel.map(c => <th key={c} className="py-1 pr-4 text-right">{c}</th>)}</tr></thead>
              <tbody>{view.porDia.map(d => (
                <tr key={d.fecha} className="border-t" style={{ borderColor: 'var(--border)' }}>
                  <td className="py-1 pr-4">{fullDate(d.fecha)}</td>
                  {d.valores.map(v => <td key={v.comuna} className="py-1 pr-4 text-right tabular-nums">{v.n}</td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : (
          <div>
            <div className="flex items-end gap-[2px] h-44 border-b" style={{ borderColor: 'rgba(255,255,255,0.15)' }}>
              {view.porDia.map(d => {
                const total = d.valores.reduce((s, v) => s + v.n, 0);
                return (
                  <div key={d.fecha} className="flex-1 h-full flex flex-col justify-end min-w-0">
                    <div className="flex flex-col-reverse gap-[2px]" style={{ height: `${(total / view.maxDia) * 100}%` }}>
                      {d.valores.filter(v => v.n > 0).map((v, i, arr) => (
                        <div
                          key={v.comuna}
                          tabIndex={0}
                          role="img"
                          aria-label={`${fullDate(d.fecha)}, ${v.comuna}: ${v.n} hechos`}
                          onPointerMove={e => showTip(e, `${v.n} ${v.n === 1 ? 'hecho' : 'hechos'}`, `${v.comuna} · ${fullDate(d.fecha)}`, COLOR[v.comuna])}
                          onPointerLeave={hideTip}
                          onFocus={e => showTip(e, `${v.n} ${v.n === 1 ? 'hecho' : 'hechos'}`, `${v.comuna} · ${fullDate(d.fecha)}`, COLOR[v.comuna])}
                          onBlur={hideTip}
                          className="w-full hover:brightness-125 focus:brightness-125 outline-none"
                          style={{ flex: v.n, background: COLOR[v.comuna], borderTopLeftRadius: i === arr.length - 1 ? 4 : 0, borderTopRightRadius: i === arr.length - 1 ? 4 : 0 }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex gap-[2px] mt-1">
              {view.porDia.map((d, i) => (
                <span key={d.fecha} className="flex-1 text-center text-[10px] text-slate-500 min-w-0 truncate">
                  {view.porDia.length <= 14 || i % Math.ceil(view.porDia.length / 10) === 0 ? shortDate(d.fecha) : ''}
                </span>
              ))}
            </div>
            <p className="text-xs text-slate-500 mt-2">Máximo del período: {view.maxDia} {view.maxDia === 1 ? 'hecho' : 'hechos'} en un día · por fecha del hecho</p>
          </div>
        )}
      </div>

      {/* Avance por etapa: points that reached each stage, against the catalogue */}
      <div className={card} style={cardStyle}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-white font-semibold">Avance por etapa</h2>
            <p className="text-xs text-slate-500">Puntos que registran cada etapa, sobre {view.totalPuntos} puntos del catálogo</p>
          </div>
          <div className="flex items-center gap-4">
            <Legend comunas={comunasSel} color={COLOR} />
            <button onClick={() => setTablaEtapas(v => !v)} className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1">
              {tablaEtapas ? <><BarChart3 size={13} /> Ver gráfico</> : <><Table2 size={13} /> Ver tabla</>}
            </button>
          </div>
        </div>
        {tablaEtapas ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-slate-300">
              <thead><tr className="text-left text-slate-500 text-xs"><th className="py-1 pr-4">Etapa</th>{comunasSel.map(c => <th key={c} className="py-1 pr-4 text-right">{c}</th>)}<th className="py-1 text-right">Total</th></tr></thead>
              <tbody>{view.etapas.map(e => {
                const total = e.valores.reduce((s, v) => s + v.n, 0);
                return (
                  <tr key={e.etapa} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="py-1 pr-4">{e.etapa}</td>
                    {e.valores.map(v => <td key={v.comuna} className="py-1 pr-4 text-right tabular-nums">{v.n}</td>)}
                    <td className="py-1 text-right tabular-nums">{total} ({view.totalPuntos ? Math.round((total / view.totalPuntos) * 100) : 0}%)</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {view.etapas.map(e => {
              const total = e.valores.reduce((s, v) => s + v.n, 0);
              const pct = view.totalPuntos ? Math.round((total / view.totalPuntos) * 100) : 0;
              return (
                <div key={e.etapa} className="grid grid-cols-[8.5rem_1fr_5.5rem] sm:grid-cols-[10rem_1fr_6rem] items-center gap-3">
                  <span className="text-sm text-slate-300 truncate">{e.etapa}</span>
                  <div className="h-3 rounded-full overflow-hidden flex gap-[2px]" style={{ background: 'rgba(255,255,255,0.06)' }}>
                    {e.valores.filter(v => v.n > 0).map((v, i, arr) => (
                      <div
                        key={v.comuna}
                        tabIndex={0}
                        role="img"
                        aria-label={`${e.etapa}, ${v.comuna}: ${v.n} puntos`}
                        onPointerMove={ev => showTip(ev, `${v.n} ${v.n === 1 ? 'punto' : 'puntos'}`, `${v.comuna} · ${e.etapa}`, COLOR[v.comuna])}
                        onPointerLeave={hideTip}
                        onFocus={ev => showTip(ev, `${v.n} ${v.n === 1 ? 'punto' : 'puntos'}`, `${v.comuna} · ${e.etapa}`, COLOR[v.comuna])}
                        onBlur={hideTip}
                        className="h-full hover:brightness-125 focus:brightness-125 outline-none"
                        style={{ width: `${(v.n / Math.max(1, view.totalPuntos)) * 100}%`, background: COLOR[v.comuna], borderTopRightRadius: i === arr.length - 1 ? 4 : 0, borderBottomRightRadius: i === arr.length - 1 ? 4 : 0 }}
                      />
                    ))}
                  </div>
                  <span className="text-sm text-slate-300 text-right tabular-nums">{total} · {pct}%</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Per comuna summary */}
      <div className={card} style={cardStyle}>
        <h2 className="text-white font-semibold mb-3">Resumen por comuna <span className="text-xs font-normal text-slate-500">({periodoTexto})</span></h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-slate-300">
            <thead>
              <tr className="text-left text-slate-500 text-xs">
                <th className="py-1.5 pr-4">Comuna</th><th className="py-1.5 pr-4 text-right">Hechos</th><th className="py-1.5 pr-4 text-right">Novedades</th>
                <th className="py-1.5 pr-4 text-right">Por corregir</th><th className="py-1.5 pr-4 text-right">Puntos con avance</th><th className="py-1.5">Planilla actualizada</th>
              </tr>
            </thead>
            <tbody>{view.resumen.map(r => (
              <tr key={r.comuna} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="py-2 pr-4"><span className="inline-flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: COLOR[r.comuna] }} />{r.comuna}</span></td>
                <td className="py-2 pr-4 text-right tabular-nums">{r.hechos}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{r.novedades}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{r.corregir > 0 ? <span className="inline-flex items-center gap-1"><AlertTriangle size={13} style={{ color: CRITICAL }} />{r.corregir}</span> : 0}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{r.avance} de {r.puntos}</td>
                <td className="py-2 text-slate-400">{dateTime(r.planilla)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>

      {/* Teléfonos */}
      <div className={card} style={cardStyle}>
        <h2 className="text-white font-semibold mb-1">Teléfonos</h2>
        <p className="text-xs text-slate-500 mb-3">Registros guardados en cada teléfono que aún no llegan a la oficina. La app los envía sola al tener señal; se marca lo que lleva más de 24 horas.</p>
        {telefonos.length === 0 ? <p className="text-sm text-slate-500">Ningún teléfono ha informado todavía.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-slate-300">
              <thead>
                <tr className="text-left text-slate-500 text-xs">
                  <th className="py-1.5 pr-4">Técnico</th><th className="py-1.5 pr-4">Dispositivo</th><th className="py-1.5 pr-4">Pendientes</th>
                  <th className="py-1.5 pr-4">Más antiguo sin enviar</th><th className="py-1.5">Último contacto</th>
                </tr>
              </thead>
              <tbody>{telefonos.map(t => {
                const n = t.evidencias + t.levantamiento;
                const viejo = n > 0 && !!t.masAntiguo && minutesSince(t.masAntiguo, now) > PENDIENTE_ALERTA_MIN;
                return (
                  <tr key={t.email + t.dispositivo} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="py-2 pr-4 whitespace-nowrap">{t.email.split('@')[0]}</td>
                    <td className="py-2 pr-4 whitespace-nowrap text-slate-400">{t.etiqueta || '—'} · {t.dispositivo.slice(0, 4)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{n === 0 ? <span className="inline-flex items-center gap-1.5"><CheckCircle2 size={13} style={{ color: GOOD }} />Al día</span>
                      : <span className="text-white font-medium">{n} <span className="text-xs font-normal text-slate-400">({[t.evidencias && `${t.evidencias} parte diario`, t.levantamiento && `${t.levantamiento} levantamiento`].filter(Boolean).join(' · ')})</span></span>}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{n === 0 || !t.masAntiguo ? '—' : (
                      <span className={viejo ? 'inline-flex items-center gap-1.5 text-white font-medium' : ''}>{viejo && <AlertTriangle size={13} style={{ color: CRITICAL }} />}{dateTime(t.masAntiguo)}{viejo && ' · más de 24 h'}</span>
                    )}</td>
                    <td className="py-2 whitespace-nowrap text-slate-400">{ago(minutesSince(t.visto, now))}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Novedades */}
        <div className={card} style={cardStyle}>
          <h2 className="text-white font-semibold mb-3">Novedades <span className="text-xs font-normal text-slate-500">({periodoTexto})</span></h2>
          {view.listaNovedades.length === 0 ? <p className="text-sm text-slate-500">Sin novedades en el período.</p> : (
            <ul className="flex flex-col divide-y" style={{ borderColor: 'var(--border)' }}>
              {view.listaNovedades.map(r => (
                <li key={r.id + r.comuna} className="py-2.5 text-sm" style={{ borderColor: 'var(--border)' }}>
                  <p className="text-white font-medium">{r.hecho} · {r.punto}</p>
                  {r.detalle && <p className="text-slate-300 mt-0.5">{r.detalle}</p>}
                  <p className="text-xs text-slate-500 mt-0.5">{r.comuna} · {fullDate(r.fecha)} · {(r.registrado_por ?? '').split('@')[0]}
                    {r.foto_ruta && <> · <a href={fotoUrl(r.foto_ruta)} target="_blank" rel="noopener noreferrer" className="hover:text-white inline-flex items-center gap-0.5">foto <ExternalLink size={10} /></a></>}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Por corregir */}
        <div className={card} style={cardStyle}>
          <h2 className="text-white font-semibold mb-3">Filas por corregir en la planilla</h2>
          {view.corregir.length === 0 ? (
            <p className="text-sm text-slate-400 inline-flex items-center gap-1.5"><CheckCircle2 size={14} style={{ color: GOOD }} /> Todas las filas dicen OK.</p>
          ) : (
            <ul className="flex flex-col divide-y" style={{ borderColor: 'var(--border)' }}>
              {view.corregir.slice(0, 15).map(r => (
                <li key={r.id + r.comuna} className="py-2.5 text-sm" style={{ borderColor: 'var(--border)' }}>
                  <p className="text-white font-medium">{r.id} · {r.punto} · {r.hecho}</p>
                  <p className="mt-0.5 inline-flex items-center gap-1.5 text-slate-300"><AlertTriangle size={13} style={{ color: CRITICAL }} />{r.control}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Últimos registros */}
      <div className={card} style={cardStyle}>
        <h2 className="text-white font-semibold mb-3">Últimos registros</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-slate-300">
            <thead>
              <tr className="text-left text-slate-500 text-xs">
                <th className="py-1.5 pr-4">ID</th><th className="py-1.5 pr-4">Fecha</th><th className="py-1.5 pr-4">Punto</th><th className="py-1.5 pr-4">Hecho</th>
                <th className="py-1.5 pr-4">Ejecutó</th><th className="py-1.5 pr-4">Registró</th><th className="py-1.5">Foto</th>
              </tr>
            </thead>
            <tbody>{view.recientes.map(r => (
              <tr key={r.id + r.comuna} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="py-2 pr-4 whitespace-nowrap">{r.id}</td>
                <td className="py-2 pr-4 whitespace-nowrap">{fullDate(r.fecha)}</td>
                <td className="py-2 pr-4 whitespace-nowrap">{r.punto}</td>
                <td className="py-2 pr-4">{r.hecho}</td>
                <td className="py-2 pr-4">{r.ejecuto ?? '—'}</td>
                <td className="py-2 pr-4">{(r.registrado_por ?? '').split('@')[0] || '—'}</td>
                <td className="py-2">{r.foto_ruta ? <a href={fotoUrl(r.foto_ruta)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-white">Ver <ExternalLink size={11} /></a> : '—'}</td>
              </tr>
            ))}</tbody>
          </table>
          {view.recientes.length === 0 && <p className="text-sm text-slate-500 py-3">Sin registros.</p>}
        </div>
      </div>

      {libro && <PlazosPanel libro={libro} href={`${proyecto}/comunicaciones`} card={card} cardStyle={cardStyle} />}
      {snapshot.sso && <SsoPanel s={snapshot.sso} href={`${proyecto}/prevencion`} card={card} cardStyle={cardStyle} />}
      {snapshot.senalizacion && <SenalizacionPanel s={snapshot.senalizacion} href={`${proyecto}/senalizacion`} card={card} cardStyle={cardStyle} />}
      {snapshot.personal && <PersonalPanel p={snapshot.personal} card={card} cardStyle={cardStyle} />}

      {tip && (
        <div
          role="tooltip"
          className="fixed z-50 pointer-events-none rounded-lg px-3 py-2 text-xs shadow-lg border"
          style={{ left: tip.x, top: tip.y - 8, transform: 'translate(-50%, -100%)', background: '#1E1B18', borderColor: 'rgba(255,255,255,0.15)' }}
        >
          <p className="text-white font-semibold text-sm">{tip.value}</p>
          <p className="text-slate-400 inline-flex items-center gap-1.5"><span className="inline-block w-3 h-0.5" style={{ background: tip.color }} />{tip.label}</p>
        </div>
      )}
    </div>,
  );
}

// E2.7: deadlines, open facts against their 30-day limit, instructions and MOP acts, by folio and date only. The content
// of each communication stays in «Comunicaciones».
const LUZ: Record<string, { label: string; color: string }> = {
  vencido: { label: 'Vencido', color: '#9f1d1d' }, rojo: { label: 'Menos de 2 días hábiles', color: CRITICAL },
  amarillo: { label: 'Entre 5 y 2 días hábiles', color: '#b7791f' }, verde: { label: 'Más de 5 días hábiles', color: GOOD },
  sin_plazo: { label: 'Sin plazo', color: '#64748b' }, cerrado: { label: 'Cerrada', color: '#64748b' },
};

function Luz({ semaforo, habiles }: { semaforo: string; habiles: number | null }) {
  const l = LUZ[semaforo] ?? LUZ.sin_plazo;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap" style={{ color: l.color }}>
      <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: l.color }} aria-hidden />
      {semaforo === 'vencido' ? 'Vencido' : semaforo === 'sin_plazo' ? 'Sin fecha' : habiles === 0 ? 'Vence hoy' : habiles !== null ? `${habiles} día${habiles === 1 ? '' : 's'} hábil${habiles === 1 ? '' : 'es'}` : l.label}
    </span>
  );
}

function PlazosPanel({ libro, href, card, cardStyle }: { libro: ResumenLibroPanel; href: string; card: string; cardStyle: Record<string, string> }) {
  const th = 'py-2 pr-4 font-medium';
  return (
    <div className={`${card} mt-6`} style={cardStyle}>
      <div className="flex flex-wrap items-baseline justify-between gap-3 mb-4">
        <h2 className="text-lg font-bold">Plazos, hechos e instrucciones</h2>
        <Link href={href} className="text-sm font-semibold" style={{ color: '#F09422' }}>Abrir el libro de comunicaciones</Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {(['vencido', 'rojo', 'amarillo', 'verde'] as const).map(k => (
          <div key={k} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
            <p className="text-2xl font-extrabold" style={{ color: LUZ[k].color }}>{libro.cuenta[k]}</p>
            <p className="text-xs text-slate-400">{LUZ[k].label}</p>
          </div>
        ))}
      </div>
      <div className="grid lg:grid-cols-2 gap-6 text-sm">
        <div>
          <h3 className="font-semibold mb-2">Plazos por vencer y vencidos</h3>
          {libro.plazos.length ? (
            <table className="w-full"><thead><tr className="text-left text-xs text-slate-400"><th className={th}>Folio</th><th className={th}>Tema</th><th className={th}>Fecha límite</th><th className="py-2">Plazo</th></tr></thead>
              <tbody>{libro.plazos.map(p => (
                <tr key={p.folio} className="border-t" style={{ borderColor: 'var(--border)' }}>
                  <td className="py-2 pr-4 font-mono text-xs whitespace-nowrap">{p.folio}</td><td className="py-2 pr-4">{p.tipo} · {p.tema}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{p.limite ? fullDate(p.limite) : '—'}</td>
                  <td className="py-2">{p.nota ? <span className="text-xs font-semibold" style={{ color: '#b7791f' }}>{p.nota}</span> : <Luz semaforo={p.semaforo} habiles={p.habiles} />}</td>
                </tr>
              ))}</tbody></table>
          ) : <p className="text-slate-500">Ningún plazo vencido ni por vencer en los próximos 5 días hábiles.</p>}
        </div>
        <div>
          <h3 className="font-semibold mb-2">Hechos abiertos <span className="text-xs text-slate-400 font-normal">· la solicitud de ampliación vence el día 30</span></h3>
          {libro.hechos.length ? (
            <table className="w-full"><thead><tr className="text-left text-xs text-slate-400"><th className={th}>Folio</th><th className={th}>Hecho</th><th className={th}>Inicio</th><th className="py-2">Día</th></tr></thead>
              <tbody>{libro.hechos.map(h => (
                <tr key={h.folio} className="border-t" style={{ borderColor: 'var(--border)' }}>
                  <td className="py-2 pr-4 font-mono text-xs whitespace-nowrap">{h.folio}</td><td className="py-2 pr-4">{h.tipo}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{fullDate(h.inicio)}</td>
                  <td className="py-2 whitespace-nowrap text-xs font-semibold" style={{ color: h.dias >= 30 ? '#9f1d1d' : h.dias >= 20 ? CRITICAL : 'inherit' }}>
                    {h.dias >= 30 ? `Día ${h.dias}: venció el ${fullDate(h.vence)}` : `Día ${h.dias} de 30 · vence el ${fullDate(h.vence)}`}
                  </td>
                </tr>
              ))}</tbody></table>
          ) : <p className="text-slate-500">Sin hechos abiertos.</p>}
        </div>
        <div>
          <h3 className="font-semibold mb-2">Instrucciones de COAR o del Inspector Fiscal</h3>
          {libro.instrucciones.length ? (
            <table className="w-full"><thead><tr className="text-left text-xs text-slate-400"><th className={th}>Folio</th><th className={th}>De</th><th className={th}>Plazo</th><th className="py-2"></th></tr></thead>
              <tbody>{libro.instrucciones.map(i => (
                <tr key={i.folio} className="border-t" style={{ borderColor: 'var(--border)' }}>
                  <td className="py-2 pr-4 font-mono text-xs whitespace-nowrap">{i.folio}</td><td className="py-2 pr-4">{i.quien}{i.forma === 'verbal' ? ' · verbal' : ''}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{i.limite ? fullDate(i.limite) : '—'}</td><td className="py-2"><Luz semaforo={i.semaforo} habiles={i.habiles} /></td>
                </tr>
              ))}</tbody></table>
          ) : <p className="text-slate-500">Sin instrucciones abiertas.</p>}
        </div>
        <div>
          <h3 className="font-semibold mb-2">Actos del MOP o del Inspector Fiscal <span className="text-xs text-slate-400 font-normal">· vía COAR</span></h3>
          {libro.actosMop.length ? (
            <table className="w-full"><thead><tr className="text-left text-xs text-slate-400"><th className={th}>Folio</th><th className={th}>Acto</th><th className={th}>Fecha del acto</th><th className={th}>Comunicación de COAR</th><th className="py-2">Plazo</th></tr></thead>
              <tbody>{libro.actosMop.map(a => (
                <tr key={a.folio} className="border-t" style={{ borderColor: 'var(--border)' }}>
                  <td className="py-2 pr-4 font-mono text-xs whitespace-nowrap">{a.folio}</td><td className="py-2 pr-4">{a.tipo}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{fullDate(a.fecha_acto)}</td><td className="py-2 pr-4 whitespace-nowrap">{fullDate(a.fecha_comunicacion)}</td>
                  <td className="py-2">{a.falta_vencimiento ? <span className="text-xs font-semibold" style={{ color: '#b7791f' }}>Falta el vencimiento para COAR</span> : <Luz semaforo={a.semaforo} habiles={null} />}</td>
                </tr>
              ))}</tbody></table>
          ) : <p className="text-slate-500">Sin actos del MOP abiertos.</p>}
        </div>
      </div>
    </div>
  );
}

// E3: enabled personnel by company and front, vehicles, the age of Prevención's list and the last F-30-1 check. Counts only.
function PersonalPanel({ p, card, cardStyle }: { p: PanelPersonal; card: string; cardStyle: Record<string, string> }) {
  const fila = (nombre: string, c: { Habilitado: number; 'Por vencer': number; Bloqueado: number }) => (
    <tr key={nombre} className="border-t" style={{ borderColor: 'var(--border)' }}>
      <td className="py-2 pr-4">{nombre}</td><td className="py-2 pr-4" style={{ color: GOOD }}>{c.Habilitado}</td>
      <td className="py-2 pr-4" style={{ color: '#b7791f' }}>{c['Por vencer']}</td><td className="py-2" style={{ color: CRITICAL }}>{c.Bloqueado}</td>
    </tr>
  );
  const cabeza = (t: string) => <thead><tr className="text-left text-xs text-slate-400"><th className="py-2 pr-4 font-medium">{t}</th><th className="py-2 pr-4 font-medium">Habilitados</th><th className="py-2 pr-4 font-medium">Por vencer</th><th className="py-2 font-medium">Bloqueados</th></tr></thead>;
  return (
    <div className={`${card} mt-6`} style={cardStyle}>
      <div className="flex flex-wrap items-baseline justify-between gap-3 mb-4">
        <h2 className="text-lg font-bold">Personal habilitado</h2>
        {p.lista ? (
          <span className="text-xs" style={{ color: p.lista.dias > 7 ? CRITICAL : 'inherit' }}>
            Lista de Prevención publicada el {fullDate(p.lista.publicada)}{p.lista.dias > 7 ? ` · hace ${p.lista.dias} días: debe publicarse al menos una vez por semana` : ''}
          </span>
        ) : <span className="text-xs" style={{ color: CRITICAL }}>Prevención todavía no publica la lista de habilitados</span>}
      </div>
      <div className="grid lg:grid-cols-2 gap-6 text-sm">
        <table className="w-full">{cabeza('Empresa')}<tbody>{p.por_empresa.map(e => fila(e.empresa, e))}</tbody></table>
        <table className="w-full">{cabeza('Frente')}<tbody>{p.por_zona.map(z => fila(z.zona, z))}</tbody></table>
      </div>
      <div className="flex flex-wrap gap-6 mt-4 text-sm">
        <p>Vehículos: <span style={{ color: GOOD }}>{p.vehiculos.Habilitado ?? 0} habilitados</span> · <span style={{ color: '#b7791f' }}>{p.vehiculos['Por vencer'] ?? 0} por vencer</span> · <span style={{ color: CRITICAL }}>{p.vehiculos.Bloqueado ?? 0} bloqueados</span></p>
        {p.f30 && (
          <p>F-30-1 de {p.f30.mes.slice(5)}-{p.f30.mes.slice(0, 4)}: {Object.keys(p.f30.faltan).length || p.f30.sin_lista.length
            ? <span style={{ color: CRITICAL }}>{[...Object.entries(p.f30.faltan).map(([e, n]) => `${e}: ${n} en faena sin aparecer`), ...p.f30.sin_lista.map(e => `${e}: falta la lista`)].join(' · ')}</span>
            : <span style={{ color: GOOD }}>sin diferencias</span>}</p>
        )}
      </div>
    </div>
  );
}

// E4: days without accidents, open events and overdue measures; the events themselves are in «Prevención».
function SsoPanel({ s, href, card, cardStyle }: { s: PanelSso; href: string; card: string; cardStyle: Record<string, string> }) {
  const datos: [string, string | number, string | undefined][] = [
    ['Días sin accidentes', s.dias_sin_accidentes ?? 'Sin accidentes registrados', GOOD],
    ['Eventos abiertos', s.abiertos, s.abiertos ? '#b7791f' : undefined],
    ['Medidas vencidas', s.medidas_vencidas, s.medidas_vencidas ? CRITICAL : undefined],
    ['Charlas del mes', s.charlas_mes, undefined],
    ['Verificaciones del mes', s.no_cumple_mes ? `${s.verificaciones_mes} · ${s.no_cumple_mes} no cumplen` : s.verificaciones_mes, s.no_cumple_mes ? CRITICAL : undefined],
  ];
  return (
    <div className={`${card} mt-6`} style={cardStyle}>
      <div className="flex flex-wrap items-baseline justify-between gap-3 mb-4">
        <h2 className="text-lg font-bold">Prevención e incidentes</h2>
        <Link href={href} className="text-sm font-semibold" style={{ color: '#F09422' }}>Abrir Prevención</Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {datos.map(([k, v, c]) => (
          <div key={k} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
            <p className="text-2xl font-extrabold" style={{ color: c }}>{v}</p>
            <p className="text-xs text-slate-400">{k}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

// Signage (E5): open worksites with their plan, authorization in force and installation, and those with observations.
function SenalizacionPanel({ s, href, card, cardStyle }: { s: PanelSenalizacion; href: string; card: string; cardStyle: Record<string, string> }) {
  const color = (e: string) => e === 'Habilitada' ? GOOD : e === 'ATR vencida' || e === 'Instalación incompleta' ? CRITICAL : '#b7791f';
  const datos: [string, number, string | undefined][] = [
    ['Faenas activas', s.activos, undefined],
    ['Habilitadas hoy', s.habilitadas, s.habilitadas ? GOOD : undefined],
    ['Con observaciones', s.con_observaciones, s.con_observaciones ? CRITICAL : undefined],
    ['ATR por vencer', s.atr_por_vencer.length, s.atr_por_vencer.length ? '#b7791f' : undefined],
    ['Partes sin faena habilitada', s.partes_sin_faena.length, s.partes_sin_faena.length ? CRITICAL : undefined],
  ];
  return (
    <div className={`${card} mt-6`} style={cardStyle}>
      <div className="flex flex-wrap items-baseline justify-between gap-3 mb-4">
        <h2 className="text-lg font-bold">Señalización y segregación</h2>
        <Link href={href} className="text-sm font-semibold" style={{ color: '#F09422' }}>Abrir Señalización</Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {datos.map(([k, v, c]) => (
          <div key={k} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
            <p className="text-2xl font-extrabold" style={{ color: c }}>{v}</p>
            <p className="text-xs text-slate-400">{k}</p>
          </div>
        ))}
      </div>
      {s.planes.length > 0 && (
        <table className="w-full text-sm mt-4">
          <thead><tr className="text-left text-slate-400"><th className="py-1">Plan</th><th>Tipología</th><th>ATR</th><th>Estado</th><th>Observaciones</th></tr></thead>
          <tbody>
            {s.planes.map(p => (
              <tr key={p.plan} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="py-1 font-semibold">{p.plan} <span className="text-slate-400">v{p.version}</span></td>
                <td>{p.datos.tipologias.join(', ')}</td>
                <td>{p.atr_vigente ? `${p.atr_vigente.numero} hasta ${p.atr_vigente.hasta.split('-').reverse().join('-')}` : '—'}</td>
                <td style={{ color: color(p.estado) }}>{p.estado}</td>
                <td>{p.observaciones.length || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
