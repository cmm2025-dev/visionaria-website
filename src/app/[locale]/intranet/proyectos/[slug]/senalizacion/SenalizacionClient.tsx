'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import IntranetLogin from '@/components/IntranetLogin';
import { useTranslations } from 'next-intl';
import type { LibroSolicitud, PanelSenalizacion, PssPlan } from '@/lib/panelStore';

// «Señalización» is internal and Spanish-only, like the panel.

type Status = 'loading' | 'unauthenticated' | 'forbidden' | 'error' | 'ready';
type Ubicacion = { codigo: string; zona: string; nombre: string };
type Enviar = (c: Record<string, unknown>) => Promise<boolean>;
const POLL_MS = 60_000;
const campo = 'rounded-lg px-3 py-2 border text-sm w-full';
const estiloCampo = { background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--foreground)' };
const tarjeta = { background: 'var(--card-bg)', borderColor: 'var(--border)' };
const boton = 'self-start rounded-full px-4 py-2 border text-sm';
const fecha = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('-') : '—');
const fechaHora = (iso: string | null) => (iso ? new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '—');
const CLASE: Record<string, string> = { instalacion: 'Instalación', inspeccion: 'Inspección', incidencia: 'Incidencia', retiro: 'Retiro' };
const colorEstado = (e: string) => e === 'Habilitada' ? '#0c8a0c' : e === 'Cerrado' ? '#64748b' : e === 'ATR vencida' || e === 'Instalación incompleta' ? '#d03b3b' : '#b7791f';

function Etiqueta({ children }: { children: ReactNode }) {
  return <label className="text-xs text-slate-400 flex flex-col gap-1">{children}</label>;
}

const PLAN_VACIO = { ubicacion: '', tipologias: [] as string[], km: '', sentido: '', pista: '', elementos: '', banderilleros: 0, vehiculo_proteccion: false,
  ventana: { desde: '', hasta: '', horario: '' }, empresa: '', responsable: '', evaluacion: '', procedimiento: '', croquis: '', motivo: '', afecta_via: false };
type FichaPlan = typeof PLAN_VACIO;

export default function SenalizacionClient({ locale, slug, nombre }: { locale: string; slug: string; nombre: string }) {
  const t = useTranslations('intranet');
  const [status, setStatus] = useState<Status>('loading');
  const [datos, setDatos] = useState<PanelSenalizacion | null>(null);
  const [ubicaciones, setUbicaciones] = useState<Ubicacion[]>([]);
  const [tipologias, setTipologias] = useState<Record<string, string>>({});
  const [zonas, setZonas] = useState<string[]>([]);
  const [solicitudes, setSolicitudes] = useState<LibroSolicitud[]>([]);
  const [verCerrados, setVerCerrados] = useState(false);
  const [nuevo, setNuevo] = useState(false);
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);

  const cargar = useCallback(async () => {
    try {
      const res = await fetch(`/api/intranet/proyectos/${slug}/senalizacion`, { cache: 'no-store' });
      if (res.status === 401) return setStatus('unauthenticated');
      if (res.status === 403) return setStatus('forbidden');
      if (!res.ok) return setStatus('error');
      const data = await res.json();
      setDatos(data.senalizacion);
      setUbicaciones(data.ubicaciones ?? []);
      setTipologias(data.tipologias ?? {});
      setZonas(data.zonas ?? []);
      setSolicitudes(data.solicitudes ?? []);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, [slug]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void cargar();
    const id = setInterval(cargar, POLL_MS);
    return () => clearInterval(id);
  }, [cargar]);

  const enviar: Enviar = async cuerpo => {
    setMensaje(null);
    try {
      const res = await fetch(`/api/intranet/proyectos/${slug}/senalizacion`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
      const data = await res.json();
      if (!res.ok) { setMensaje({ ok: false, texto: data.error ?? 'No se pudo enviar.' }); return false; }
      setMensaje({ ok: true, texto: 'Enviado al servicio. Se aplica en su próximo ciclo (uno o dos minutos).' });
      return true;
    } catch {
      setMensaje({ ok: false, texto: 'No se pudo enviar. Revisa tu conexión.' });
      return false;
    }
  };

  const planes = (datos?.planes ?? []).filter(p => verCerrados || !p.cerrado);
  const rechazos = solicitudes.filter(s => s.estado === 'rechazado');
  return (
    <div>
      <div className="text-white py-14 px-4" style={{ background: '#1E1B18' }}>
        <div className="max-w-6xl mx-auto">
          <Link href={`/${locale}/intranet/proyectos/${slug}`} className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white transition-colors mb-4">
            <ArrowLeft size={14} /> Volver al proyecto
          </Link>
          <p className="text-xs font-bold tracking-[0.3em] uppercase mb-2" style={{ color: '#F09422' }}>{nombre}</p>
          <h1 className="text-3xl font-extrabold">Señalización</h1>
          <p className="mt-3 text-slate-300 max-w-3xl">
            Un plan por faena, con la tipología del Plan de Gestión de Tránsito. Todo cambio de pista, horario o tipología es una versión nueva,
            y cada versión necesita su Autorización de Trabajo en Ruta y una instalación nueva: pide de una vez las variantes previsibles de una
            ubicación, porque cada autorización puede tardar hasta tres días hábiles. La app no deja guardar tomas de terreno de una ubicación
            sin una faena habilitada: plan abierto, ATR vigente e instalación con su lista de verificación y fotos.
          </p>
        </div>
      </div>
      <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        {status === 'loading' && <p className="text-slate-400 text-center py-16">{t('loading')}</p>}
        {status === 'unauthenticated' && (
          <div className="rounded-2xl p-10 border text-center" style={tarjeta}>
            <IntranetLogin locale={locale} labels={{ description: t('login_desc'), placeholder: t('login_placeholder'), submit: t('login_cta'),
              submitting: t('login_submitting'), sentTitle: t('login_sent_title'), sentDesc: t('login_sent_desc') }} />
          </div>
        )}
        {status === 'forbidden' && <p className="rounded-2xl p-10 border text-center" style={{ ...tarjeta, color: '#ef4444' }}>Señalización es para Gestión y control del proyecto.</p>}
        {status === 'error' && <p className="text-center py-16" style={{ color: '#ef4444' }}>{t('error_generic')}</p>}
        {status === 'ready' && !datos && <p className="rounded-2xl p-10 border text-center text-slate-400" style={tarjeta}>El servicio de oficina todavía no ha enviado los datos de señalización.</p>}
        {status === 'ready' && datos && (
          <div className="flex flex-col gap-6">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {([['Faenas activas', datos.activos, undefined], ['Habilitadas hoy', datos.habilitadas, datos.habilitadas ? '#0c8a0c' : undefined],
                ['Con observaciones', datos.con_observaciones, datos.con_observaciones ? '#d03b3b' : undefined],
                ['ATR por vencer', datos.atr_por_vencer.length, datos.atr_por_vencer.length ? '#b7791f' : undefined],
                ['Partes sin faena habilitada', datos.partes_sin_faena.length, datos.partes_sin_faena.length ? '#d03b3b' : undefined]] as [string, number, string | undefined][]).map(([k, v, c]) => (
                <div key={k} className="rounded-xl border p-4" style={tarjeta}>
                  <p className="text-2xl font-extrabold" style={{ color: c }}>{v}</p>
                  <p className="text-xs text-slate-400">{k}</p>
                </div>
              ))}
            </div>
            {datos.partes_sin_faena.length > 0 && (
              <p className="text-sm" style={{ color: '#d03b3b' }}>Parte diario sin faena habilitada: {datos.partes_sin_faena.map(p => `${p.ubicacion} el ${fecha(p.fecha)}`).join(' · ')}.</p>
            )}
            <div className="flex flex-wrap items-center gap-4">
              <button type="button" className="rounded-full px-4 py-2 text-sm font-semibold" style={{ background: '#F09422', color: '#1E1B18' }} onClick={() => setNuevo(!nuevo)}>{nuevo ? 'Cancelar' : 'Nuevo plan'}</button>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={verCerrados} onChange={e => setVerCerrados(e.target.checked)} /> Mostrar también los cerrados</label>
            </div>
            {mensaje && <p className="text-sm" role="status" style={{ color: mensaje.ok ? '#22c55e' : '#ef4444' }}>{mensaje.texto}</p>}
            {rechazos.slice(0, 5).map(r => <p key={r.id} className="text-sm" style={{ color: '#ef4444' }}>Rechazada ({r.accion}): {r.motivo}</p>)}
            {nuevo && (
              <div className="rounded-xl border p-6" style={tarjeta}>
                <h2 className="text-lg font-bold mb-4">Nuevo plan de señalización</h2>
                <FormPlan ubicaciones={ubicaciones} tipologias={tipologias} zonas={zonas} inicial={PLAN_VACIO}
                  enviar={async f => { const ok = await enviar({ accion: 'pss_plan', ...f, motivo: undefined }); if (ok) setNuevo(false); return ok; }} />
              </div>
            )}
            {planes.length === 0 && <p className="text-slate-400">No hay planes {verCerrados ? '' : 'abiertos'}.</p>}
            {planes.map(p => <Plan key={p.plan} p={p} slug={slug} tipologias={tipologias} ubicaciones={ubicaciones} enviar={enviar} />)}
          </div>
        )}
      </section>
    </div>
  );
}

function FormPlan({ ubicaciones, tipologias, zonas, inicial, version, enviar }: { ubicaciones: Ubicacion[]; tipologias: Record<string, string>; zonas: string[]; inicial: FichaPlan; version?: number; enviar: (f: FichaPlan) => Promise<boolean> }) {
  const [f, setF] = useState<FichaPlan>(inicial);
  const set = (k: keyof FichaPlan, v: unknown) => setF({ ...f, [k]: v });
  // A front without plans (CPD, indoors): only a worksite that affects the road takes one.
  const fueraDeVia = !version && !!f.ubicacion && !zonas.includes(ubicaciones.find(u => u.codigo === f.ubicacion)?.zona ?? '');
  return (
    <form className="flex flex-col gap-3" onSubmit={async ev => { ev.preventDefault(); if (await enviar(f) && !version) setF(PLAN_VACIO); }}>
      {!version && (
        <Etiqueta>Ubicación del catálogo
          <select required className={campo} style={estiloCampo} value={f.ubicacion} onChange={e => set('ubicacion', e.target.value)}>
            <option value="">Elige la ubicación</option>
            {ubicaciones.map(u => <option key={u.codigo} value={u.codigo}>{u.codigo} · {u.nombre}</option>)}
          </select>
        </Etiqueta>
      )}
      {fueraDeVia && (
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.afecta_via} onChange={e => set('afecta_via', e.target.checked)} />
          <span>Esta faena afecta la vía (recinto dentro de una plaza de peaje, o ingreso de camiones o maquinaria). Este frente no lleva plan por defecto: al marcarla, sus tomas de terreno quedan bloqueadas sin plan, autorización e instalación.</span></label>
      )}
      <fieldset className="text-xs text-slate-400">
        <legend className="mb-1">Tipología (Plan de Gestión de Tránsito)</legend>
        <div className="grid sm:grid-cols-3 gap-1 text-sm" style={{ color: 'var(--foreground)' }}>
          {Object.entries(tipologias).map(([c, n]) => (
            <label key={c} className="flex items-center gap-2"><input type="checkbox" checked={f.tipologias.includes(c)}
              onChange={e => set('tipologias', e.target.checked ? [...f.tipologias, c] : f.tipologias.filter(x => x !== c))} />{c} · {n}</label>
          ))}
        </div>
      </fieldset>
      <div className="grid sm:grid-cols-3 gap-2">
        <Etiqueta>Km<input maxLength={40} className={campo} style={estiloCampo} value={f.km} onChange={e => set('km', e.target.value)} /></Etiqueta>
        <Etiqueta>Sentido<input maxLength={60} className={campo} style={estiloCampo} value={f.sentido} onChange={e => set('sentido', e.target.value)} /></Etiqueta>
        <Etiqueta>Pista<input maxLength={60} className={campo} style={estiloCampo} value={f.pista} onChange={e => set('pista', e.target.value)} /></Etiqueta>
      </div>
      <Etiqueta>Elementos y cantidades<textarea required rows={2} maxLength={1500} className={campo} style={estiloCampo} value={f.elementos} onChange={e => set('elementos', e.target.value)} /></Etiqueta>
      <div className="grid sm:grid-cols-3 gap-2 items-end">
        <Etiqueta>Banderilleros<input type="number" min={0} max={20} className={campo} style={estiloCampo} value={f.banderilleros} onChange={e => set('banderilleros', Number(e.target.value))} /></Etiqueta>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.vehiculo_proteccion} onChange={e => set('vehiculo_proteccion', e.target.checked)} /> Vehículo de protección</label>
      </div>
      <div className="grid sm:grid-cols-3 gap-2">
        <Etiqueta>Ventana desde<input required type="date" className={campo} style={estiloCampo} value={f.ventana.desde} onChange={e => set('ventana', { ...f.ventana, desde: e.target.value })} /></Etiqueta>
        <Etiqueta>Ventana hasta<input required type="date" className={campo} style={estiloCampo} value={f.ventana.hasta} onChange={e => set('ventana', { ...f.ventana, hasta: e.target.value })} /></Etiqueta>
        <Etiqueta>Horario<input required maxLength={80} placeholder="Ej. 09:00 a 17:00" className={campo} style={estiloCampo} value={f.ventana.horario} onChange={e => set('ventana', { ...f.ventana, horario: e.target.value })} /></Etiqueta>
      </div>
      <div className="grid sm:grid-cols-2 gap-2">
        <Etiqueta>Empresa que ejecuta<input required maxLength={80} className={campo} style={estiloCampo} value={f.empresa} onChange={e => set('empresa', e.target.value)} /></Etiqueta>
        <Etiqueta>Responsable en terreno<input required maxLength={120} className={campo} style={estiloCampo} value={f.responsable} onChange={e => set('responsable', e.target.value)} /></Etiqueta>
      </div>
      <div className="grid sm:grid-cols-3 gap-2">
        <Etiqueta>Evaluación de riesgos<input maxLength={200} className={campo} style={estiloCampo} value={f.evaluacion} onChange={e => set('evaluacion', e.target.value)} /></Etiqueta>
        <Etiqueta>Procedimiento<input maxLength={200} className={campo} style={estiloCampo} value={f.procedimiento} onChange={e => set('procedimiento', e.target.value)} /></Etiqueta>
        <Etiqueta>Esquema o croquis (archivo)<input maxLength={300} className={campo} style={estiloCampo} value={f.croquis} onChange={e => set('croquis', e.target.value)} /></Etiqueta>
      </div>
      {version !== undefined && <Etiqueta>Motivo del cambio<input required maxLength={500} className={campo} style={estiloCampo} value={f.motivo} onChange={e => set('motivo', e.target.value)} /></Etiqueta>}
      <button type="submit" disabled={!f.tipologias.length || (fueraDeVia && !f.afecta_via)} className={boton} style={{ borderColor: 'var(--border)', opacity: f.tipologias.length && !(fueraDeVia && !f.afecta_via) ? 1 : 0.5 }}>
        {version !== undefined ? `Registrar la versión ${version + 1}` : 'Registrar el plan'}
      </button>
    </form>
  );
}

function Plan({ p, slug, tipologias, ubicaciones, enviar }: { p: PssPlan; slug: string; tipologias: Record<string, string>; ubicaciones: Ubicacion[]; enviar: Enviar }) {
  const [atr, setAtr] = useState({ numero: '', desde: '', hasta: '', folio: '' });
  const [anular, setAnular] = useState<Record<string, string>>({});
  const [cerrar, setCerrar] = useState('');
  const [editar, setEditar] = useState(false);
  const d = p.datos;
  const inicial: FichaPlan = { ...PLAN_VACIO, ...Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v ?? ''])), ventana: d.ventana, motivo: '', afecta_via: !!d.afecta_via } as FichaPlan;
  return (
    <article className="rounded-xl border p-6 flex flex-col gap-4" style={tarjeta}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">{p.plan} <span className="text-slate-400 font-normal">versión {p.version}</span></h2>
          <p className="text-sm text-slate-400">{p.ubicacion} · {p.zona}{d.afecta_via ? ' (afecta la vía)' : ''}{d.km ? ` · km ${d.km}` : ''}{d.sentido ? ` · ${d.sentido}` : ''}{d.pista ? ` · ${d.pista}` : ''} · {d.empresa} · responsable {d.responsable}</p>
        </div>
        <span className="text-xs font-semibold rounded-full px-3 py-1" style={{ background: 'rgba(100,116,139,.12)', color: colorEstado(p.estado) }}>{p.estado}</span>
      </div>
      <div className="text-sm grid sm:grid-cols-2 gap-x-6 gap-y-1">
        <span>Tipología: {d.tipologias.map(c => `${c} ${tipologias[c] ?? ''}`).join(' · ')}</span>
        <span>Ventana: {fecha(d.ventana.desde)} a {fecha(d.ventana.hasta)}, {d.ventana.horario}</span>
        <span>Elementos: {d.elementos}</span>
        <span>Banderilleros: {d.banderilleros}{d.vehiculo_proteccion ? ' · con vehículo de protección' : ''}</span>
        {(d.evaluacion || d.procedimiento || d.croquis) && <span>Documentos: {[d.evaluacion, d.procedimiento, d.croquis].filter(Boolean).join(' · ')}</span>}
        {p.versiones.length > 1 && <span>Versiones: {p.versiones.map(v => `v${v.version}${v.motivo ? ` (${v.motivo})` : ''}`).join(' · ')}</span>}
        {p.cierre && <span>Cerrado: {p.cierre.motivo} · {p.cierre.por}</span>}
      </div>
      {p.observaciones.length > 0 && (
        <ul className="text-sm flex flex-col gap-1" style={{ color: '#d03b3b' }}>
          {p.observaciones.map((o, i) => <li key={i}>{o.momento ? `${fechaHora(o.momento)} · ` : ''}{CLASE[o.clase] ?? 'ATR'}: {o.texto}</li>)}
        </ul>
      )}
      <div>
        <h3 className="text-sm font-semibold mb-2">Autorizaciones de Trabajo en Ruta</h3>
        {p.atr.length === 0 && <p className="text-sm text-slate-400">Sin autorizaciones.</p>}
        <ul className="flex flex-col gap-2 text-sm">
          {p.atr.map(a => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{a.numero}</span><span className="text-slate-400">versión {a.version} · {fecha(a.desde)} a {fecha(a.hasta)}{a.folio ? ` · ${a.folio}` : ''}</span>
              {a.anulada ? <span style={{ color: '#64748b' }}>· anulada: {a.anulada}</span> : !p.cerrado && <>
                {p.atr_vigente?.id === a.id && <span style={{ color: '#0c8a0c' }}>· vigente</span>}
                <input className={`${campo} max-w-xs`} style={estiloCampo} placeholder="Motivo para anular" value={anular[a.id] ?? ''} onChange={e => setAnular({ ...anular, [a.id]: e.target.value })} />
                <button type="button" className="rounded-full px-3 py-1 border text-xs" style={{ borderColor: 'var(--border)' }} disabled={!anular[a.id]?.trim()}
                  onClick={() => enviar({ accion: 'pss_anular_atr', atr: a.id, motivo: anular[a.id] })}>Anular</button>
              </>}
            </li>
          ))}
        </ul>
      </div>
      {!p.cerrado && (
        <div className="grid lg:grid-cols-2 gap-6">
          <form className="flex flex-col gap-2" onSubmit={async ev => { ev.preventDefault(); if (await enviar({ accion: 'pss_atr', plan: p.plan, version: p.version, ...atr })) setAtr({ numero: '', desde: '', hasta: '', folio: '' }); }}>
            <h3 className="text-sm font-semibold">Registrar la ATR de la versión {p.version}</h3>
            <div className="grid grid-cols-2 gap-2">
              <Etiqueta>Número de COAR<input required maxLength={60} className={campo} style={estiloCampo} value={atr.numero} onChange={e => setAtr({ ...atr, numero: e.target.value })} /></Etiqueta>
              <Etiqueta>Folio del libro (opcional)<input maxLength={60} placeholder="CAR-CL-0000" className={campo} style={estiloCampo} value={atr.folio} onChange={e => setAtr({ ...atr, folio: e.target.value })} /></Etiqueta>
              <Etiqueta>Vigente desde<input required type="date" className={campo} style={estiloCampo} value={atr.desde} onChange={e => setAtr({ ...atr, desde: e.target.value })} /></Etiqueta>
              <Etiqueta>Vigente hasta<input required type="date" className={campo} style={estiloCampo} value={atr.hasta} onChange={e => setAtr({ ...atr, hasta: e.target.value })} /></Etiqueta>
            </div>
            <button type="submit" className={boton} style={{ borderColor: 'var(--border)' }}>Registrar ATR</button>
          </form>
          <div className="flex flex-col gap-3">
            <button type="button" className={boton} style={{ borderColor: 'var(--border)' }} onClick={() => setEditar(!editar)}>{editar ? 'Cancelar la versión nueva' : 'Versión nueva del plan'}</button>
            {!p.instalada && (
              <form className="flex flex-col gap-2" onSubmit={async ev => { ev.preventDefault(); await enviar({ accion: 'pss_cerrar', plan: p.plan, motivo: cerrar }); }}>
                <Etiqueta>Cerrar sin retiro (la faena no se hizo)<input required maxLength={500} className={campo} style={estiloCampo} value={cerrar} onChange={e => setCerrar(e.target.value)} placeholder="Motivo" /></Etiqueta>
                <button type="submit" className={boton} style={{ borderColor: 'var(--border)' }}>Cerrar el plan</button>
              </form>
            )}
            {p.instalada && <p className="text-xs text-slate-400">Con la señalización instalada, el plan se cierra con el retiro y sus fotos desde la app.</p>}
          </div>
        </div>
      )}
      {editar && !p.cerrado && (
        <div className="rounded-xl border p-4" style={{ borderColor: 'var(--border)' }}>
          <FormPlan ubicaciones={ubicaciones} tipologias={tipologias} zonas={[]} inicial={inicial} version={p.version}
            enviar={async f => { const { ubicacion: _u, ...resto } = f; void _u; const ok = await enviar({ accion: 'pss_plan', plan: p.plan, ...resto }); if (ok) setEditar(false); return ok; }} />
        </div>
      )}
      {p.registros.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold mb-2">Registros de terreno</h3>
          <ul className="flex flex-col gap-2 text-sm">
            {[...p.registros].reverse().map(r => (
              <li key={r.id}>
                <span className="font-semibold">{CLASE[r.clase]}</span> · {fechaHora(r.momento)} · v{r.version_plan} · {r.registrado_por}
                {r.clase === 'instalacion' && <span style={{ color: r.completa ? '#0c8a0c' : '#d03b3b' }}> · {r.completa ? 'completa' : 'incompleta'}</span>}
                {!r.gps && (r.clase === 'instalacion' || r.clase === 'retiro') && <span style={{ color: '#b7791f' }}> · sin GPS</span>}
                {r.observacion && <span> · {r.observacion}</span>}
                {r.archivos.length > 0 && <span> · fotos: {r.archivos.map((a, i) => <a key={a.ruta} className="underline mr-1" target="_blank" rel="noreferrer" href={`/api/intranet/proyectos/${slug}/foto?ruta=${encodeURIComponent(a.ruta)}`}>{i + 1}</a>)}</span>}
                {r.items.some(i => i.estado === 'no_cumple') && <span style={{ color: '#d03b3b' }}> · no cumple: {r.items.filter(i => i.estado === 'no_cumple').map(i => i.item).join(', ')}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}
