'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import IntranetLogin from '@/components/IntranetLogin';
import { useTranslations } from 'next-intl';
import type { LibroSolicitud, PanelSso, SsoEvento } from '@/lib/panelStore';

// «Prevención» is internal and Spanish-only, like the panel.

type Status = 'loading' | 'unauthenticated' | 'forbidden' | 'error' | 'ready';
const POLL_MS = 60_000;
const campo = 'rounded-lg px-3 py-2 border text-sm w-full';
const estiloCampo = { background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--foreground)' };
const tarjeta = { background: 'var(--card-bg)', borderColor: 'var(--border)' };
const fechaHora = (iso: string | null) => (iso ? new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '—');
const fecha = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('-') : '—');
const ACCIDENTE = /^Accidente/;

function Etiqueta({ children }: { children: ReactNode }) {
  return <label className="text-xs text-slate-400 flex flex-col gap-1">{children}</label>;
}

export default function PrevencionClient({ locale, slug, nombre }: { locale: string; slug: string; nombre: string }) {
  const t = useTranslations('intranet');
  const [status, setStatus] = useState<Status>('loading');
  const [sso, setSso] = useState<PanelSso | null>(null);
  const [solicitudes, setSolicitudes] = useState<LibroSolicitud[]>([]);
  const [verCerrados, setVerCerrados] = useState(false);
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());

  const cargar = useCallback(async () => {
    try {
      const res = await fetch(`/api/intranet/proyectos/${slug}/prevencion`, { cache: 'no-store' });
      if (res.status === 401) return setStatus('unauthenticated');
      if (res.status === 403) return setStatus('forbidden');
      if (!res.ok) return setStatus('error');
      const data = await res.json();
      setSso(data.sso);
      setSolicitudes(data.solicitudes ?? []);
      setAhora(Date.now());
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

  const enviar = async (cuerpo: Record<string, unknown>) => {
    setMensaje(null);
    try {
      const res = await fetch(`/api/intranet/proyectos/${slug}/prevencion`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
      const data = await res.json();
      if (!res.ok) { setMensaje({ ok: false, texto: data.error ?? 'No se pudo enviar.' }); return false; }
      setMensaje({ ok: true, texto: 'Enviado al servicio. Se aplica en su próximo ciclo (uno o dos minutos).' });
      return true;
    } catch {
      setMensaje({ ok: false, texto: 'No se pudo enviar. Revisa tu conexión.' });
      return false;
    }
  };

  const eventos = (sso?.eventos ?? []).filter(e => verCerrados || !e.cerrado);
  return (
    <div>
      <div className="text-white py-14 px-4" style={{ background: '#1E1B18' }}>
        <div className="max-w-6xl mx-auto">
          <Link href={`/${locale}/intranet/proyectos/${slug}`} className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white transition-colors mb-4">
            <ArrowLeft size={14} /> Volver al proyecto
          </Link>
          <p className="text-xs font-bold tracking-[0.3em] uppercase mb-2" style={{ color: '#F09422' }}>{nombre}</p>
          <h1 className="text-3xl font-extrabold">Prevención</h1>
          <p className="mt-3 text-slate-300 max-w-3xl">
            Incidentes registrados en terreno, con sus medidas, la investigación y el cierre. Un evento se cierra solo con su investigación
            registrada y todas sus medidas verificadas. El aviso a COAR lo envía el Administrador desde su correo, con el folio que queda preparado en el libro.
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
        {status === 'forbidden' && <p className="rounded-2xl p-10 border text-center" style={{ ...tarjeta, color: '#ef4444' }}>Prevención es para Gestión y control y la administración de personas del proyecto.</p>}
        {status === 'error' && <p className="text-center py-16" style={{ color: '#ef4444' }}>{t('error_generic')}</p>}
        {status === 'ready' && !sso && <p className="rounded-2xl p-10 border text-center text-slate-400" style={tarjeta}>El servicio de oficina todavía no ha enviado los datos de prevención.</p>}
        {status === 'ready' && sso && (
          <div className="flex flex-col gap-6">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {[['Días sin accidentes', sso.dias_sin_accidentes ?? '—', '#0c8a0c'], ['Eventos abiertos', sso.abiertos, sso.abiertos ? '#b7791f' : undefined],
                ['Medidas vencidas', sso.medidas_vencidas, sso.medidas_vencidas ? '#d03b3b' : undefined], ['Charlas del mes', sso.charlas_mes, undefined],
                ['Verificaciones del mes', `${sso.verificaciones_mes}${sso.no_cumple_mes ? ` · ${sso.no_cumple_mes} no cumplen` : ''}`, sso.no_cumple_mes ? '#d03b3b' : undefined]].map(([k, v, c]) => (
                <div key={String(k)} className="rounded-xl border p-4" style={tarjeta}>
                  <p className="text-2xl font-extrabold" style={{ color: c as string | undefined }}>{v}</p>
                  <p className="text-xs text-slate-400">{k}</p>
                </div>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={verCerrados} onChange={e => setVerCerrados(e.target.checked)} /> Mostrar también los cerrados</label>
            {mensaje && <p className="text-sm" role="status" style={{ color: mensaje.ok ? '#22c55e' : '#ef4444' }}>{mensaje.texto}</p>}
            {eventos.length === 0 && <p className="text-slate-400">No hay eventos {verCerrados ? '' : 'abiertos'}.</p>}
            {eventos.map(e => <Evento key={e.id} e={e} slug={slug} locale={locale} enviar={enviar} solicitudes={solicitudes} ahora={ahora} />)}
          </div>
        )}
      </section>
    </div>
  );
}

function Evento({ e, slug, locale, enviar, solicitudes, ahora }: { e: SsoEvento; slug: string; locale: string; enviar: (c: Record<string, unknown>) => Promise<boolean>; solicitudes: LibroSolicitud[]; ahora: number }) {
  const [medida, setMedida] = useState({ descripcion: '', responsable: '', plazo: '' });
  const [inv, setInv] = useState({ hechos: '', causas: '', informe: '' });
  const [evidencia, setEvidencia] = useState<Record<string, string>>({});
  const [difusion, setDifusion] = useState('');
  const informeVencido = !e.investigado && new Date(e.informe_limite).getTime() < ahora;
  const rechazos = solicitudes.filter(s => s.estado === 'rechazado' && (s.detalle as { evento?: string } | null | undefined)?.evento === e.id);
  const puedeCerrar = e.investigado && !e.medidas_pendientes.length && !e.cerrado;
  return (
    <article className="rounded-xl border p-6 flex flex-col gap-4" style={tarjeta}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold flex items-center gap-2">{ACCIDENTE.test(e.tipo) && <ShieldAlert size={18} style={{ color: '#d03b3b' }} />}{e.tipo}</h2>
          <p className="text-sm text-slate-400">{fechaHora(e.momento)} · {[e.zona, e.ubicacion].filter(Boolean).join(' · ')}{e.empresa ? ` · ${e.empresa}` : ''} · registró {e.registrado_por}</p>
        </div>
        <span className="text-xs font-semibold rounded-full px-3 py-1" style={{ background: e.cerrado ? 'rgba(100,116,139,.15)' : 'rgba(183,121,31,.15)', color: e.cerrado ? '#64748b' : '#b7791f' }}>{e.cerrado ? 'Cerrado' : 'Abierto'}</span>
      </div>
      <p className="text-sm whitespace-pre-wrap">{e.descripcion}</p>
      <div className="text-sm flex flex-wrap gap-x-6 gap-y-1">
        {e.testigos && <span>Testigos: {e.testigos}</span>}
        {e.usuarios_via && <span style={{ color: '#d03b3b' }}>Con usuarios de la vía: aviso también al Centro de Operaciones de Tráfico</span>}
        {e.folio && <Link className="underline" href={`/${locale}/intranet/proyectos/${slug}/comunicaciones`}>Aviso a COAR: {e.folio}</Link>}
        <span style={{ color: informeVencido ? '#d03b3b' : undefined }}>Informe PP09-F01: {e.investigado ? 'registrado' : `antes del ${fechaHora(e.informe_limite)}${informeVencido ? ' (vencido)' : ''}`}</span>
      </div>
      {e.archivos.length > 0 && (
        <p className="text-sm">Fotos: {e.archivos.map((a, i) => <a key={a.ruta} className="underline mr-2" target="_blank" rel="noreferrer" href={`/api/intranet/proyectos/${slug}/foto?ruta=${encodeURIComponent(a.ruta)}`}>{i + 1}</a>)}</p>
      )}
      <div>
        <h3 className="text-sm font-semibold mb-2">Medidas</h3>
        {e.medidas.length === 0 && <p className="text-sm text-slate-400">Sin medidas.</p>}
        <ul className="flex flex-col gap-2 text-sm">
          {e.medidas.map(m => (
            <li key={m.medida} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{m.medida}</span><span>{m.descripcion}</span><span className="text-slate-400">· {m.responsable} · plazo {fecha(m.plazo)}</span>
              {m.verificada ? <span style={{ color: '#0c8a0c' }}>· verificada</span> : (
                <>
                  {m.vencida && <span style={{ color: '#d03b3b' }}>· vencida</span>}
                  {!e.cerrado && <>
                    <input className={`${campo} max-w-xs`} style={estiloCampo} placeholder="Cómo se verificó" value={evidencia[m.medida] ?? ''} onChange={ev => setEvidencia({ ...evidencia, [m.medida]: ev.target.value })} />
                    <button type="button" className="rounded-full px-3 py-1 border text-xs" style={{ borderColor: 'var(--border)' }} disabled={!evidencia[m.medida]?.trim()}
                      onClick={() => enviar({ accion: 'sso_verificar', medida: m.medida, evidencia: evidencia[m.medida] })}>Verificar</button>
                  </>}
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      {!e.cerrado && (
        <div className="grid lg:grid-cols-2 gap-6">
          <form className="flex flex-col gap-2" onSubmit={async ev => { ev.preventDefault(); if (await enviar({ accion: 'sso_medida', evento: e.id, ...medida })) setMedida({ descripcion: '', responsable: '', plazo: '' }); }}>
            <h3 className="text-sm font-semibold">Agregar medida</h3>
            <Etiqueta>Medida<input required maxLength={500} className={campo} style={estiloCampo} value={medida.descripcion} onChange={ev => setMedida({ ...medida, descripcion: ev.target.value })} /></Etiqueta>
            <div className="grid grid-cols-2 gap-2">
              <Etiqueta>Responsable<input required maxLength={200} className={campo} style={estiloCampo} value={medida.responsable} onChange={ev => setMedida({ ...medida, responsable: ev.target.value })} /></Etiqueta>
              <Etiqueta>Plazo<input required type="date" className={campo} style={estiloCampo} value={medida.plazo} onChange={ev => setMedida({ ...medida, plazo: ev.target.value })} /></Etiqueta>
            </div>
            <button type="submit" className="self-start rounded-full px-4 py-2 border text-sm" style={{ borderColor: 'var(--border)' }}>Agregar</button>
          </form>
          {!e.investigado ? (
            <form className="flex flex-col gap-2" onSubmit={async ev => { ev.preventDefault(); await enviar({ accion: 'sso_investigacion', evento: e.id, ...inv }); }}>
              <h3 className="text-sm font-semibold">Investigación</h3>
              <Etiqueta>Hechos<textarea required rows={2} maxLength={3000} className={campo} style={estiloCampo} value={inv.hechos} onChange={ev => setInv({ ...inv, hechos: ev.target.value })} /></Etiqueta>
              <Etiqueta>Causas<textarea required rows={2} maxLength={3000} className={campo} style={estiloCampo} value={inv.causas} onChange={ev => setInv({ ...inv, causas: ev.target.value })} /></Etiqueta>
              <Etiqueta>Informe PP09-F01 (nombre del archivo o folio)<input maxLength={200} className={campo} style={estiloCampo} value={inv.informe} onChange={ev => setInv({ ...inv, informe: ev.target.value })} /></Etiqueta>
              <button type="submit" className="self-start rounded-full px-4 py-2 border text-sm" style={{ borderColor: 'var(--border)' }}>Registrar investigación</button>
            </form>
          ) : (
            <form className="flex flex-col gap-2" onSubmit={async ev => { ev.preventDefault(); await enviar({ accion: 'sso_cerrar', evento: e.id, difusion }); }}>
              <h3 className="text-sm font-semibold">Cerrar el evento</h3>
              {e.medidas_pendientes.length > 0 && <p className="text-sm" style={{ color: '#b7791f' }}>Faltan medidas por verificar: {e.medidas_pendientes.join(', ')}.</p>}
              <Etiqueta>Difusión en la charla<input maxLength={300} className={campo} style={estiloCampo} value={difusion} onChange={ev => setDifusion(ev.target.value)} placeholder="Ej. Charla del 12-04 en R160" /></Etiqueta>
              <button type="submit" disabled={!puedeCerrar} className="self-start rounded-full px-4 py-2 text-sm font-semibold" style={{ background: '#F09422', color: '#1E1B18', opacity: puedeCerrar ? 1 : 0.5 }}>Cerrar evento</button>
            </form>
          )}
        </div>
      )}
      {rechazos.map(r => <p key={r.id} className="text-sm" style={{ color: '#ef4444' }}>Rechazada: {r.motivo}</p>)}
    </article>
  );
}
