'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, Plus, Search, X, FileText, Clock, AlertTriangle } from 'lucide-react';
import IntranetLogin from '@/components/IntranetLogin';
import { useTranslations } from 'next-intl';
import type { LibroFolio, LibroMeta, LibroSolicitud, PanelLibro } from '@/lib/panelStore';

// «Comunicaciones» is internal and Spanish-only, like the panel.

type Status = 'loading' | 'unauthenticated' | 'forbidden' | 'error' | 'ready';
type Semaforo = LibroFolio['semaforo'];
const POLL_MS = 60_000;
const CERRADO = 'Respondida o cerrada';
const SEMAFORO: Record<Semaforo, { label: string; color: string }> = {
  vencido: { label: 'Vencido', color: '#9f1d1d' },
  rojo: { label: 'Menos de 2 días hábiles', color: '#d03b3b' },
  amarillo: { label: 'Entre 5 y 2 días hábiles', color: '#b7791f' },
  verde: { label: 'Más de 5 días hábiles', color: '#0c8a0c' },
  cerrado: { label: 'Cerrada', color: '#64748b' },
  sin_plazo: { label: 'Sin plazo', color: '#64748b' },
};
const SENTIDO: Record<string, string> = { entrante: 'Entrante', saliente: 'Saliente', interno: 'Interna' };
const fecha = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('-') : '—');
const fechaHora = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '—';
const sinTildes = (t: string) => t.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const ENVIADAS_KEY = (slug: string) => `visionaria-libro-enviadas-${slug}`;

interface Enviada { id: string; resumen: string; enviada: string }

const campo = 'rounded-lg px-3 py-2 border text-sm w-full';
const estiloCampo = { background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--foreground)' };
const tarjeta = { background: 'var(--card-bg)', borderColor: 'var(--border)' };

function Etiqueta({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <label className={`text-xs text-slate-400 flex flex-col gap-1 ${className}`}>{children}</label>;
}

function Luz({ f }: { f: LibroFolio }) {
  const s = SEMAFORO[f.semaforo];
  const dias = f.habiles_restantes;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold" style={{ color: s.color }} title={s.label}>
      <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: s.color }} aria-hidden />
      {f.semaforo === 'vencido' ? 'Vencido' : f.semaforo === 'cerrado' ? 'Cerrada' : f.semaforo === 'sin_plazo' ? 'Sin plazo'
        : dias === 0 ? 'Vence hoy' : `${dias} día${dias === 1 ? '' : 's'} hábil${dias === 1 ? '' : 'es'}`}
    </span>
  );
}

export default function ComunicacionesClient({ locale, slug, nombre }: { locale: string; slug: string; nombre: string }) {
  const t = useTranslations('intranet');
  const [status, setStatus] = useState<Status>('loading');
  const [libro, setLibro] = useState<PanelLibro | null>(null);
  const [generado, setGenerado] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [buscar, setBuscar] = useState('');
  const [filtroSentido, setFiltroSentido] = useState('todos');
  const [filtroTipo, setFiltroTipo] = useState('todos');
  const [filtroEstado, setFiltroEstado] = useState<'abiertos' | 'todos' | 'cerrados' | 'revisar'>('abiertos');
  const [abierto, setAbierto] = useState<string | null>(null);
  const [alta, setAlta] = useState(false);
  const [enviadas, setEnviadas] = useState<Enviada[]>([]);
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);

  const cargar = useCallback(async () => {
    try {
      const res = await fetch(`/api/intranet/proyectos/${slug}/comunicaciones`, { cache: 'no-store' });
      if (res.status === 401) return setStatus('unauthenticated');
      if (res.status === 403) return setStatus('forbidden');
      if (!res.ok) return setStatus('error');
      const data = await res.json();
      setLibro(data.libro);
      setGenerado(data.generado);
      setEmail(data.email);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, [slug]);

  useEffect(() => {
    // Loading on mount and polling: a request comes back applied (or refused) after the service's next cycle.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void cargar();
    const id = setInterval(cargar, POLL_MS);
    try { setEnviadas(JSON.parse(localStorage.getItem(ENVIADAS_KEY(slug)) ?? '[]')); } catch { /* sin historial */ }
    return () => clearInterval(id);
  }, [cargar, slug]);

  const enviar = async (cuerpo: Record<string, unknown>, resumen: string) => {
    setMensaje(null);
    try {
      const res = await fetch(`/api/intranet/proyectos/${slug}/comunicaciones`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
      });
      const data = await res.json();
      if (!res.ok) {
        setMensaje({ ok: false, texto: data.error ?? 'No se pudo enviar.' });
        return false;
      }
      const nueva = [{ id: data.id as string, resumen, enviada: new Date().toISOString() }, ...enviadas].slice(0, 30);
      setEnviadas(nueva);
      try { localStorage.setItem(ENVIADAS_KEY(slug), JSON.stringify(nueva)); } catch { /* sin historial */ }
      setMensaje({ ok: true, texto: 'Enviada al servicio. Se aplica en su próximo ciclo (en uno o dos minutos) y el resultado aparece abajo.' });
      return true;
    } catch {
      setMensaje({ ok: false, texto: 'No se pudo enviar. Revisa tu conexión y vuelve a intentar.' });
      return false;
    }
  };

  const folios = useMemo(() => libro?.folios ?? [], [libro]);
  const visibles = useMemo(() => {
    const q = sinTildes(buscar.trim());
    return folios.filter(f =>
      (filtroSentido === 'todos' || f.sentido === filtroSentido)
      && (filtroTipo === 'todos' || f.tipo === filtroTipo)
      && (filtroEstado === 'todos' || (filtroEstado === 'revisar' ? f.revisar
        : (filtroEstado === 'cerrados') === (f.semaforo === 'cerrado')))
      && (!q || sinTildes([f.folio, f.asunto, f.tema, f.remitente ?? '', f.responsable ?? '', ...f.destinatarios].join(' ')).includes(q)))
      .sort((a, b) => {
        const orden: Semaforo[] = ['vencido', 'rojo', 'amarillo', 'verde', 'sin_plazo', 'cerrado'];
        return orden.indexOf(a.semaforo) - orden.indexOf(b.semaforo) || (a.limite ?? '9').localeCompare(b.limite ?? '9') || b.registrado_en.localeCompare(a.registrado_en);
      });
  }, [folios, buscar, filtroSentido, filtroTipo, filtroEstado]);
  const cuenta = (s: Semaforo) => folios.filter(f => f.semaforo === s).length;
  const seleccionado = folios.find(f => f.folio === abierto) ?? null;

  return (
    <div>
      <div className="text-white py-14 px-4" style={{ background: '#1E1B18' }}>
        <div className="max-w-6xl mx-auto">
          <Link href={`/${locale}/intranet/proyectos/${slug}`} className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white transition-colors mb-4">
            <ArrowLeft size={14} /> Volver al proyecto
          </Link>
          <p className="text-xs font-bold tracking-[0.3em] uppercase mb-2" style={{ color: '#F09422' }}>{nombre}</p>
          <h1 className="text-3xl font-extrabold">Comunicaciones</h1>
          <p className="mt-3 text-slate-300 max-w-3xl">
            Libro de comunicaciones del contrato: cada comunicación formal, entrante o saliente, y cada decisión interna, con su
            folio, su plazo y su estado. Nada se borra ni se modifica: una corrección es un folio nuevo que cita al anterior.
            El sistema no envía nada a COAR ni al Inspector Fiscal; lo formal lo envía el Administrador de Contrato desde su correo.
          </p>
          {generado && <p className="mt-2 text-xs text-slate-400">Datos del servicio de oficina: {fechaHora(generado)}</p>}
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
        {status === 'forbidden' && (
          <p className="rounded-2xl p-10 border text-center" style={{ ...tarjeta, color: '#ef4444' }}>El libro de comunicaciones es solo para Gestión y control del proyecto.</p>
        )}
        {status === 'error' && <p className="text-center py-16" style={{ color: '#ef4444' }}>{t('error_generic')}</p>}
        {status === 'ready' && !libro && (
          <p className="rounded-2xl p-10 border text-center text-slate-400" style={tarjeta}>
            El servicio de oficina todavía no ha enviado el libro. Aparece aquí en su primer ciclo con el libro activo.
          </p>
        )}

        {status === 'ready' && libro && (
          <div className="flex flex-col gap-6">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {(['vencido', 'rojo', 'amarillo', 'verde'] as Semaforo[]).map(s => (
                <div key={s} className="rounded-xl border p-4" style={tarjeta}>
                  <p className="text-2xl font-extrabold" style={{ color: SEMAFORO[s].color }}>{cuenta(s)}</p>
                  <p className="text-xs text-slate-400">{SEMAFORO[s].label}</p>
                </div>
              ))}
              <button type="button" onClick={() => setFiltroEstado('revisar')} className="rounded-xl border p-4 text-left" style={tarjeta}>
                <p className="text-2xl font-extrabold">{folios.filter(f => f.revisar).length}</p>
                <p className="text-xs text-slate-400">Por revisar (tipo o tema)</p>
              </button>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <Etiqueta className="flex-1 min-w-[220px]">Buscar
                <span className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input className={`${campo} pl-8`} style={estiloCampo} value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Folio, asunto, tema, remitente…" />
                </span>
              </Etiqueta>
              <Etiqueta>Sentido
                <select className={campo} style={estiloCampo} value={filtroSentido} onChange={e => setFiltroSentido(e.target.value)}>
                  <option value="todos">Todos</option><option value="entrante">Entrantes</option><option value="saliente">Salientes</option><option value="interno">Internas</option>
                </select>
              </Etiqueta>
              <Etiqueta>Tipo
                <select className={campo} style={estiloCampo} value={filtroTipo} onChange={e => setFiltroTipo(e.target.value)}>
                  <option value="todos">Todos</option><option>CL</option><option>EXT</option><option>INT</option>
                </select>
              </Etiqueta>
              <Etiqueta>Estado
                <select className={campo} style={estiloCampo} value={filtroEstado} onChange={e => setFiltroEstado(e.target.value as typeof filtroEstado)}>
                  <option value="abiertos">Abiertas</option><option value="cerrados">Cerradas</option><option value="revisar">Por revisar</option><option value="todos">Todas</option>
                </select>
              </Etiqueta>
              <button type="button" onClick={() => { setAlta(true); setAbierto(null); }} className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold" style={{ background: '#F09422', color: '#1E1B18' }}>
                <Plus size={14} /> Registrar comunicación
              </button>
            </div>

            {mensaje && <p className="text-sm" role="status" style={{ color: mensaje.ok ? '#22c55e' : '#ef4444' }}>{mensaje.texto}</p>}

            {alta && <Alta meta={libro.meta} folios={folios} onCerrar={() => setAlta(false)} onEnviar={async c => {
              const ok = await enviar({ accion: 'registrar', datos: c }, `Registrar: ${String(c.tema)}${c.descripcion ? ` · ${String(c.descripcion)}` : ''}`);
              if (ok) setAlta(false);
            }} />}

            <div className="rounded-xl border overflow-x-auto" style={tarjeta}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-400 border-b" style={{ borderColor: 'var(--border)' }}>
                    <th className="px-4 py-3 font-medium">Folio</th>
                    <th className="px-4 py-3 font-medium">Asunto</th>
                    <th className="px-4 py-3 font-medium">Estado</th>
                    <th className="px-4 py-3 font-medium">Fecha límite</th>
                    <th className="px-4 py-3 font-medium">Plazo</th>
                  </tr>
                </thead>
                <tbody>
                  {visibles.map(f => (
                    <tr key={f.folio} onClick={() => { setAbierto(f.folio === abierto ? null : f.folio); setAlta(false); }}
                      className="border-b cursor-pointer hover:bg-black/5" style={{ borderColor: 'var(--border)', background: f.folio === abierto ? 'rgba(240,148,34,0.08)' : undefined }}>
                      <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">{f.folio}{f.revisar && <AlertTriangle size={12} className="inline ml-1" style={{ color: '#b7791f' }} aria-label="Por revisar" />}</td>
                      <td className="px-4 py-3">
                        <span className="block">{f.asunto}</span>
                        <span className="text-xs text-slate-400">{SENTIDO[f.sentido]} · {f.tipo} · {f.tema}{f.remitente ? ` · ${f.remitente}` : ''}
                          {f.origen_mop && <> · <strong>Origen MOP</strong>: acto del {fecha(f.origen_mop.fecha_acto)}, comunicado por COAR el {fecha(f.origen_mop.fecha_comunicacion_coar)}</>}</span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">{f.estado}{f.vencida && f.semaforo !== 'cerrado' ? ' · Vencida' : ''}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{fecha(f.limite)}</td>
                      <td className="px-4 py-3 whitespace-nowrap"><Luz f={f} /></td>
                    </tr>
                  ))}
                  {!visibles.length && <tr><td colSpan={5} className="px-4 py-10 text-center text-slate-400">No hay comunicaciones con estos filtros.</td></tr>}
                </tbody>
              </table>
            </div>

            {seleccionado && <Ficha f={seleccionado} meta={libro.meta} email={email} slug={slug} onCerrar={() => setAbierto(null)} enviar={enviar} />}

            <ExpedienteTema temas={libro.meta.temas.length ? libro.meta.temas : [...new Set(folios.map(f => f.tema))]}
              enviar={(c, r) => enviar({ accion: 'expediente', criterio: c }, r)} />

            <Enviadas enviadas={enviadas} solicitudes={libro.solicitudes} />
          </div>
        )}
      </section>
    </div>
  );
}

function Ficha({ f, meta, email, slug, onCerrar, enviar }: {
  f: LibroFolio; meta: LibroMeta; email: string; slug: string; onCerrar: () => void;
  enviar: (c: Record<string, unknown>, resumen: string) => Promise<boolean>;
}) {
  const orden = meta.estados[f.sentido] ?? [];
  const siguientes = f.estado === CERRADO || f.corregido_por ? [] : orden.slice(orden.indexOf(f.estado ?? '') + 1).filter(e =>
    (e !== 'Aprobación de la Dirección' || (f.decision_mayor && meta.direccion.includes(email)))
    && (e !== 'Firma del Administrador' || meta.administrador.includes(email)));
  const [nuevo, setNuevo] = useState('');
  const [acuse, setAcuse] = useState({ fecha: '', medio: '', evidencia: '' });
  const [nota, setNota] = useState('');
  const documento = (ruta: string | null) => (ruta ? `/api/intranet/proyectos/${slug}/foto?ruta=${encodeURIComponent(ruta)}` : null);
  return (
    <div className="rounded-xl border p-6 flex flex-col gap-5" style={tarjeta}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="font-mono text-xs text-slate-400">{f.folio}{f.corrige ? ` · corrige a ${f.corrige}` : ''}{f.corregido_por ? ` · corregido por ${f.corregido_por}` : ''}</p>
          <h2 className="text-lg font-bold mt-1">{f.asunto}</h2>
          <p className="text-sm text-slate-400 mt-1">{SENTIDO[f.sentido]} · {f.tipo} · {f.tema} · registrada por {f.registrado_por} el {fechaHora(f.registrado_en)} ({f.origen})</p>
        </div>
        <button type="button" onClick={onCerrar} aria-label="Cerrar ficha" className="text-slate-400 hover:text-current"><X size={18} /></button>
      </div>
      {f.revisar && <p className="text-sm rounded-lg p-3" style={{ background: 'rgba(183,121,31,0.12)', color: '#b7791f' }}>
        Entró sin la codificación del asunto o con un tema fuera del catálogo: el Administrador debe revisar su tipo y su tema. Si hay que cambiarlos, se registra un folio nuevo que corrige a este.
      </p>}
      <dl className="grid sm:grid-cols-3 gap-4 text-sm">
        <div><dt className="text-xs text-slate-400">Estado</dt><dd>{f.estado}{f.vencida && f.semaforo !== 'cerrado' ? ' · Vencida' : ''}</dd></div>
        <div><dt className="text-xs text-slate-400">Fecha límite</dt><dd>{fecha(f.limite)}{f.limite_hora ? ` ${fechaHora(f.limite_hora).split(' ').pop()}` : ''} <Luz f={f} /></dd></div>
        <div><dt className="text-xs text-slate-400">Base del plazo</dt><dd>{f.plazo?.base ?? f.plazo?.id ?? '—'}</dd></div>
        <div><dt className="text-xs text-slate-400">Remitente</dt><dd className="break-all">{f.remitente ?? '—'}</dd></div>
        <div><dt className="text-xs text-slate-400">Destinatarios</dt><dd className="break-all">{f.destinatarios.join(', ') || '—'}</dd></div>
        <div><dt className="text-xs text-slate-400">Fecha de efecto (cl. 36.1)</dt><dd>{fechaHora(f.fecha_efecto)}</dd></div>
        <div><dt className="text-xs text-slate-400">Cláusula</dt><dd>{f.clausula ?? '—'}</dd></div>
        <div><dt className="text-xs text-slate-400">Responsable</dt><dd>{f.responsable ?? '—'}</dd></div>
        <div><dt className="text-xs text-slate-400">Decisión mayor</dt><dd>{f.decision_mayor ? 'Sí: requiere aprobación de la Dirección' : 'No'}</dd></div>
      </dl>
      {f.plazo_notas.length > 0 && <p className="text-xs" style={{ color: '#b7791f' }}>{f.plazo_notas.join(' ')}</p>}
      {f.origen_mop && (
        <div className="rounded-lg border p-4" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-sm font-semibold mb-2">Origen MOP · acto del MOP o del Inspector Fiscal transmitido por COAR</h3>
          <dl className="grid sm:grid-cols-3 gap-x-6 gap-y-2 text-sm">
            <div><dt className="text-xs text-slate-400">Acto</dt><dd>{f.origen_mop.tipo}{f.origen_mop.numero ? ` N° ${f.origen_mop.numero}` : ''}</dd></div>
            <div><dt className="text-xs text-slate-400">Fecha del acto</dt><dd>{fecha(f.origen_mop.fecha_acto)}</dd></div>
            <div><dt className="text-xs text-slate-400">Comunicación de COAR</dt><dd>{fecha(f.origen_mop.fecha_comunicacion_coar)} · {f.origen_mop.medio}</dd></div>
            <div><dt className="text-xs text-slate-400">El plazo corre desde (cl. 36.1)</dt><dd>{fecha(f.origen_mop.efecto)}</dd></div>
            <div><dt className="text-xs text-slate-400">Copia del acto</dt><dd style={{ color: f.origen_mop.copia === 'Sin copia' ? '#b7791f' : undefined }}>{f.origen_mop.copia === 'Sin copia' ? 'Sin copia: el Administrador la pide a COAR' : 'Adjunta'}</dd></div>
          </dl>
        </div>
      )}
      {f.registro && <Registro r={f.registro} />}

      <div>
        <h3 className="text-sm font-semibold mb-2 flex items-center gap-1.5"><Clock size={14} /> Historia</h3>
        <ol className="flex flex-col gap-1.5 text-sm">
          {f.eventos.map((e, i) => (
            <li key={i} className="flex flex-wrap gap-x-2">
              <span className="text-slate-400 whitespace-nowrap">{fechaHora(e.registrado_en)}</span>
              <span>{e.clase === 'estado' ? e.estado : e.clase === 'nota' ? `Nota: ${e.detalle.texto ?? ''}` : e.clase === 'plazo'
                ? `Plazo recalculado: del ${fecha(e.detalle.limite_anterior)} al ${fecha(e.detalle.limite)}` : e.clase === 'correccion' ? `Corregido por ${e.detalle.folio}` : e.clase}</span>
              {e.detalle.fecha && <span className="text-slate-400">· fecha {fecha(e.detalle.fecha)}</span>}
              {e.detalle.medio && <span className="text-slate-400">· {e.detalle.medio}</span>}
              {e.detalle.fecha_efecto && <span className="text-slate-400">· efecto {fechaHora(e.detalle.fecha_efecto)}</span>}
              <span className="text-slate-400">· {e.por}</span>
            </li>
          ))}
        </ol>
      </div>

      {f.documentos.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold mb-2 flex items-center gap-1.5"><FileText size={14} /> Documentos</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {f.documentos.map(d => (
              <li key={d.sha256}>
                {documento(d.ruta) ? <a className="underline" href={documento(d.ruta)!} target="_blank" rel="noreferrer">{d.nombre}</a> : <span>{d.nombre}</span>}
                <span className="text-xs text-slate-400 font-mono"> · SHA-256 {d.sha256.slice(0, 12)}…</span>
                {!d.ruta && <span className="text-xs text-slate-400"> · adjunto del correo</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <button type="button" onClick={() => enviar({ accion: 'expediente', criterio: { folio: f.folio } }, `Expediente de ${f.folio}`)}
          className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 border text-sm" style={{ borderColor: 'var(--border)' }}>
          <FileText size={14} /> Armar expediente de este folio
        </button>
        <span className="text-xs text-slate-400 ml-3">Con los folios que lo corrigen o que comparten su hecho o instrucción, y copia de sus documentos, en Salida/Expedientes.</span>
      </div>

      <div className="grid sm:grid-cols-2 gap-6">
        <form className="flex flex-col gap-2" onSubmit={async e => {
          e.preventDefault();
          if (!nuevo) return;
          const detalle = nuevo === 'Acuse' ? acuse : {};
          if (await enviar({ accion: 'estado', folio: f.folio, nuevo, detalle }, `${f.folio}: ${nuevo}`)) setNuevo('');
        }}>
          <h3 className="text-sm font-semibold">Cambiar estado</h3>
          {siguientes.length ? (
            <>
              <select className={campo} style={estiloCampo} value={nuevo} onChange={e => setNuevo(e.target.value)}>
                <option value="">Elige el estado siguiente</option>
                {siguientes.map(s => <option key={s}>{s}</option>)}
              </select>
              {nuevo === 'Acuse' && (
                <div className="grid grid-cols-3 gap-2">
                  <input type="date" required className={campo} style={estiloCampo} value={acuse.fecha} onChange={e => setAcuse({ ...acuse, fecha: e.target.value })} aria-label="Fecha del acuse" />
                  <input required className={campo} style={estiloCampo} value={acuse.medio} onChange={e => setAcuse({ ...acuse, medio: e.target.value })} placeholder="Medio (correo, mano…)" />
                  <input className={campo} style={estiloCampo} value={acuse.evidencia} onChange={e => setAcuse({ ...acuse, evidencia: e.target.value })} placeholder="Evidencia (archivo)" />
                </div>
              )}
              <button type="submit" disabled={!nuevo} className="self-start rounded-full px-4 py-2 text-sm font-semibold" style={{ background: '#F09422', color: '#1E1B18', opacity: nuevo ? 1 : 0.5 }}>Enviar</button>
              <p className="text-xs text-slate-400">Los estados solo avanzan. La aprobación de la Dirección y la firma del Administrador solo las registran ellos.</p>
            </>
          ) : <p className="text-sm text-slate-400">{f.estado === CERRADO || f.corregido_por ? 'Este folio está cerrado.' : 'No tienes un estado siguiente que registrar en este folio.'}</p>}
        </form>
        <form className="flex flex-col gap-2" onSubmit={async e => {
          e.preventDefault();
          if (nota.trim() && await enviar({ accion: 'nota', folio: f.folio, texto: nota }, `${f.folio}: nota`)) setNota('');
        }}>
          <h3 className="text-sm font-semibold">Agregar nota</h3>
          <textarea className={campo} style={estiloCampo} rows={3} maxLength={2000} value={nota} onChange={e => setNota(e.target.value)} placeholder="Sin montos ni datos personales." />
          <button type="submit" disabled={!nota.trim()} className="self-start rounded-full px-4 py-2 border text-sm" style={{ borderColor: 'var(--border)', opacity: nota.trim() ? 1 : 0.5 }}>Agregar nota</button>
        </form>
      </div>
    </div>
  );
}

/** The hecho or instruction registered in the field (E2.5) that opened this folio. */
function Registro({ r }: { r: NonNullable<LibroFolio['registro']> }) {
  const filas: [string, string | null | undefined][] = r.hecho ? [
    ['Tipo', r.hecho.tipo], ['Efecto', `en ${r.hecho.efecto === 'ambos' ? 'plazo y costo' : r.hecho.efecto}`], ['Inicio', fechaHora(r.hecho.inicio)],
    ['Término', r.hecho.termino ? fechaHora(r.hecho.termino) : 'Sigue abierto'], ['Días estimados', r.hecho.dias_estimados?.toString()],
    ['Actividades afectadas', r.hecho.actividades], ['Testigos', r.hecho.testigos], ['Qué pasó', r.hecho.descripcion],
  ] : r.instruccion ? [
    ['De quién', r.instruccion.quien], ['Cómo', r.instruccion.forma === 'verbal' ? 'Verbal: pedirla por escrito' : 'Escrita'], ['N° de la orden', r.instruccion.numero],
    ['Quién la dio', r.instruccion.nombre], ['Recibida', fechaHora(r.instruccion.recibida)], ['Plazo que fija', fecha(r.instruccion.plazo)], ['Qué pide', r.instruccion.pide],
  ] : [];
  return (
    <div className="rounded-lg border p-4" style={{ borderColor: 'var(--border)' }}>
      <h3 className="text-sm font-semibold mb-2">{r.clase === 'hecho' ? 'Hecho registrado en terreno' : 'Instrucción registrada en terreno'} · {r.registrado_por}</h3>
      <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
        <div><dt className="text-xs text-slate-400">Ubicaciones</dt><dd>{[r.zona, ...r.ubicaciones].filter(Boolean).join(' · ') || '—'}</dd></div>
        {filas.filter(([, v]) => v).map(([k, v]) => <div key={k} className={k === 'Qué pasó' || k === 'Qué pide' ? 'sm:col-span-2' : ''}><dt className="text-xs text-slate-400">{k}</dt><dd className="whitespace-pre-wrap">{v}</dd></div>)}
      </dl>
    </div>
  );
}

function Alta({ meta, folios, onCerrar, onEnviar }: { meta: LibroMeta; folios: LibroFolio[]; onCerrar: () => void; onEnviar: (c: Record<string, unknown>) => Promise<void> }) {
  const [d, setD] = useState({
    sentido: 'saliente', tipo: 'CL', tema: meta.temas[0] ?? '', descripcion: '', folio_coar: '', remitente: '', destinatarios: '', copias: '',
    clausula: '', responsable: '', decision_mayor: false, fecha_documento: '', corrige: '',
  });
  const [plazo, setPlazo] = useState<{ modo: 'ninguno' | 'contrato' | 'manual'; id: string; gatillo: string; evento: string; fijada: string; limite: string; base: string }>(
    { modo: 'ninguno', id: meta.plazos[0]?.id ?? '', gatillo: '', evento: '', fijada: '', limite: '', base: '' });
  const [enviando, setEnviando] = useState(false);
  const om = meta.origen_mop ?? { tipos: [], medios: [], copia: [] };
  const [mop, setMop] = useState({ activo: false, tipo: om.tipos[0] ?? '', numero: '', fecha_acto: '', fecha_comunicacion_coar: '', medio: om.medios[0] ?? '', copia: 'Sin copia' });
  const conMop = mop.activo && d.sentido === 'entrante' && d.tipo === 'CL';
  const cambiar = (c: Partial<typeof d>) => setD(prev => {
    const n = { ...prev, ...c };
    if (n.sentido === 'interno') n.tipo = 'INT';
    else if (n.tipo === 'INT') n.tipo = 'CL';
    return n;
  });
  const definicion = meta.plazos.find(p => p.id === plazo.id);
  const conZona = (v: string) => (v && v.length === 16 ? `${v}:00` : v);
  return (
    <form className="rounded-xl border p-6 grid sm:grid-cols-2 gap-4" style={tarjeta} onSubmit={async e => {
      e.preventDefault();
      setEnviando(true);
      const datos: Record<string, unknown> = { ...d, folio_coar: d.sentido === 'entrante' && d.tipo === 'CL' ? d.folio_coar : undefined, corrige: d.corrige || undefined };
      if (conMop) { const { activo: _a, ...origen } = mop; void _a; datos.origen_mop = origen; }
      if (plazo.modo === 'contrato') datos.plazo = { id: plazo.id, gatillo: conMop ? undefined : conZona(plazo.gatillo) || undefined, evento: plazo.evento || undefined, fijada: plazo.fijada || undefined };
      if (plazo.modo === 'manual') datos.plazo = { limite: plazo.limite, base: plazo.base };
      await onEnviar(datos);
      setEnviando(false);
    }}>
      <div className="sm:col-span-2 flex items-center justify-between">
        <h2 className="text-lg font-bold">Registrar comunicación</h2>
        <button type="button" onClick={onCerrar} aria-label="Cerrar" className="text-slate-400"><X size={18} /></button>
      </div>
      <Etiqueta>Sentido
        <select className={campo} style={estiloCampo} value={d.sentido} onChange={e => cambiar({ sentido: e.target.value })}>
          <option value="saliente">Saliente</option><option value="entrante">Entrante</option><option value="interno">Interna (decisión o instrucción)</option>
        </select>
      </Etiqueta>
      <Etiqueta>Tipo
        <select className={campo} style={estiloCampo} value={d.tipo} onChange={e => cambiar({ tipo: e.target.value })} disabled={d.sentido === 'interno'}>
          {d.sentido === 'interno' ? <option>INT</option> : <><option value="CL">CL · COAR o Inspector Fiscal</option><option value="EXT">EXT · terceros</option></>}
        </select>
      </Etiqueta>
      <Etiqueta>Tema
        {meta.temas.length ? (
          <select className={campo} style={estiloCampo} value={d.tema} onChange={e => cambiar({ tema: e.target.value })}>
            {meta.temas.map(t => <option key={t}>{t}</option>)}
          </select>
        ) : <input required className={campo} style={estiloCampo} value={d.tema} onChange={e => cambiar({ tema: e.target.value })} />}
      </Etiqueta>
      <Etiqueta>Descripción breve (va en el asunto; sin costos ni datos personales)
        <input maxLength={200} className={campo} style={estiloCampo} value={d.descripcion} onChange={e => cambiar({ descripcion: e.target.value })} placeholder="Ej. Entrega de pólizas, cl. 19.2" />
      </Etiqueta>
      {d.sentido === 'entrante' && d.tipo === 'CL' && (
        <Etiqueta>Número de la carta de COAR
          <input required className={campo} style={estiloCampo} value={d.folio_coar} onChange={e => cambiar({ folio_coar: e.target.value })} placeholder="GGCA-072/26" />
        </Etiqueta>
      )}
      {d.sentido === 'entrante' && d.tipo === 'CL' && (
        <fieldset className="sm:col-span-2 rounded-lg border p-4 grid sm:grid-cols-3 gap-3" style={{ borderColor: 'var(--border)' }}>
          <legend className="text-xs text-slate-400 px-1">Origen MOP</legend>
          <label className="flex items-center gap-2 text-sm sm:col-span-3">
            <input type="checkbox" checked={mop.activo} onChange={e => setMop({ ...mop, activo: e.target.checked })} /> Transmite un acto del MOP o del Inspector Fiscal (anotación en el libro de explotación, oficio o resolución)
          </label>
          {mop.activo && (
            <>
              <Etiqueta>Tipo de acto
                <select className={campo} style={estiloCampo} value={mop.tipo} onChange={e => setMop({ ...mop, tipo: e.target.value })}>{om.tipos.map(t => <option key={t}>{t}</option>)}</select>
              </Etiqueta>
              <Etiqueta>Número del acto
                <input required maxLength={60} className={campo} style={estiloCampo} value={mop.numero} onChange={e => setMop({ ...mop, numero: e.target.value })} placeholder="Folio de la anotación u oficio" />
              </Etiqueta>
              <Etiqueta>Fecha del acto
                <input type="date" required className={campo} style={estiloCampo} value={mop.fecha_acto} onChange={e => setMop({ ...mop, fecha_acto: e.target.value })} />
              </Etiqueta>
              <Etiqueta>Fecha de la comunicación de COAR
                <input type="date" required className={campo} style={estiloCampo} value={mop.fecha_comunicacion_coar} onChange={e => setMop({ ...mop, fecha_comunicacion_coar: e.target.value })} />
              </Etiqueta>
              <Etiqueta>Medio
                <select className={campo} style={estiloCampo} value={mop.medio} onChange={e => setMop({ ...mop, medio: e.target.value })}>{om.medios.map(t => <option key={t}>{t}</option>)}</select>
              </Etiqueta>
              <Etiqueta>Copia del acto
                <select className={campo} style={estiloCampo} value={mop.copia} onChange={e => setMop({ ...mop, copia: e.target.value })}>{om.copia.map(t => <option key={t}>{t}</option>)}</select>
              </Etiqueta>
              <p className="text-xs text-slate-400 sm:col-span-3">El plazo corre desde la comunicación de COAR (cl. 36.1): en mano, desde la entrega; por carta certificada, dos días corridos después del envío; por correo, desde la constancia de envío. La Dirección recibe el aviso el mismo día.</p>
            </>
          )}
        </fieldset>
      )}
      <Etiqueta>Remitente
        <input className={campo} style={estiloCampo} value={d.remitente} onChange={e => cambiar({ remitente: e.target.value })} />
      </Etiqueta>
      <Etiqueta>Destinatarios (correos, separados por coma)
        <input className={campo} style={estiloCampo} value={d.destinatarios} onChange={e => cambiar({ destinatarios: e.target.value })} />
      </Etiqueta>
      <Etiqueta>Con copia
        <input className={campo} style={estiloCampo} value={d.copias} onChange={e => cambiar({ copias: e.target.value })} />
      </Etiqueta>
      <Etiqueta>Cláusula o norma
        <input className={campo} style={estiloCampo} value={d.clausula} onChange={e => cambiar({ clausula: e.target.value })} placeholder="cl. 19.2" />
      </Etiqueta>
      <Etiqueta>Responsable
        <input className={campo} style={estiloCampo} value={d.responsable} onChange={e => cambiar({ responsable: e.target.value })} />
      </Etiqueta>
      <Etiqueta>Fecha del documento
        <input type="date" className={campo} style={estiloCampo} value={d.fecha_documento} onChange={e => cambiar({ fecha_documento: e.target.value })} />
      </Etiqueta>
      <Etiqueta>Corrige a (opcional)
        <select className={campo} style={estiloCampo} value={d.corrige} onChange={e => cambiar({ corrige: e.target.value })}>
          <option value="">— Ninguno —</option>
          {folios.filter(f => !f.corregido_por).map(f => <option key={f.folio} value={f.folio}>{f.folio} · {f.tema}</option>)}
        </select>
      </Etiqueta>
      {d.sentido === 'saliente' && (
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={d.decision_mayor} onChange={e => cambiar({ decision_mayor: e.target.checked })} /> Decisión mayor: requiere la aprobación de la Dirección antes de la firma
        </label>
      )}
      <fieldset className="sm:col-span-2 rounded-lg border p-4 grid sm:grid-cols-3 gap-3" style={{ borderColor: 'var(--border)' }}>
        <legend className="text-xs text-slate-400 px-1">Plazo</legend>
        <Etiqueta>Cómo se fija
          <select className={campo} style={estiloCampo} value={plazo.modo} onChange={e => setPlazo({ ...plazo, modo: e.target.value as typeof plazo.modo })}>
            <option value="ninguno">Sin plazo</option><option value="contrato">Plazo del contrato</option><option value="manual">Fecha indicada por el documento</option>
          </select>
        </Etiqueta>
        {plazo.modo === 'contrato' && (
          <>
            <Etiqueta>Plazo
              <select className={campo} style={estiloCampo} value={plazo.id} onChange={e => setPlazo({ ...plazo, id: e.target.value })}>
                {meta.plazos.filter(p => !p.interno).map(p => <option key={p.id} value={p.id}>{p.id}{p.base ? ` · ${p.base}` : ''}</option>)}
              </select>
            </Etiqueta>
            {definicion?.requiere_origen_mop && !conMop && (
              <p className="text-xs sm:col-span-3" style={{ color: '#ef4444' }}>Este plazo es de un acto del MOP o del Inspector Fiscal: marca y completa el origen MOP.</p>
            )}
            {definicion?.antes_de?.includes('COAR') ? (
              <Etiqueta>Vencimiento para COAR (si COAR lo informó)
                <input type="date" className={campo} style={estiloCampo} value={plazo.evento} onChange={e => setPlazo({ ...plazo, evento: e.target.value })} />
                <span>Sin él, el folio queda marcado «Falta el vencimiento para COAR» y se le pide.</span>
              </Etiqueta>
            ) : conMop && definicion && !['antes_de', 'fijado_por_documento'].includes(definicion.unidad) && !definicion.antes_de ? (
              <p className="text-sm sm:col-span-2 self-end">Corre desde la comunicación de COAR (cl. 36.1).</p>
            ) : definicion?.unidad === 'antes_de' ? (
              <Etiqueta>Fecha del evento
                <input type="date" required className={campo} style={estiloCampo} value={plazo.evento} onChange={e => setPlazo({ ...plazo, evento: e.target.value })} />
              </Etiqueta>
            ) : definicion?.unidad === 'fijado_por_documento' ? (
              <Etiqueta>Fecha fijada por el documento
                <input type="date" required className={campo} style={estiloCampo} value={plazo.fijada} onChange={e => setPlazo({ ...plazo, fijada: e.target.value })} />
              </Etiqueta>
            ) : (
              <Etiqueta>Fecha y hora del hecho que lo gatilla{definicion?.gatillo ? ` (${definicion.gatillo})` : ''}
                <input type="datetime-local" required className={campo} style={estiloCampo} value={plazo.gatillo} onChange={e => setPlazo({ ...plazo, gatillo: e.target.value })} />
              </Etiqueta>
            )}
            {definicion?.comunica && <p className="text-xs text-slate-400 sm:col-span-3">{definicion.comunica}</p>}
          </>
        )}
        {plazo.modo === 'manual' && (
          <>
            <Etiqueta>Fecha límite
              <input type="date" required className={campo} style={estiloCampo} value={plazo.limite} onChange={e => setPlazo({ ...plazo, limite: e.target.value })} />
            </Etiqueta>
            <Etiqueta>Base (qué la fija)
              <input required maxLength={200} className={campo} style={estiloCampo} value={plazo.base} onChange={e => setPlazo({ ...plazo, base: e.target.value })} placeholder="Orden escrita de COAR GGCA-080/27" />
            </Etiqueta>
          </>
        )}
      </fieldset>
      <div className="sm:col-span-2 flex items-center gap-3">
        <button type="submit" disabled={enviando} className="rounded-full px-5 py-2 text-sm font-semibold" style={{ background: '#F09422', color: '#1E1B18' }}>
          {enviando ? 'Enviando…' : 'Enviar al libro'}
        </button>
        <p className="text-xs text-slate-400">El folio lo asigna el servicio, correlativo y sin huecos. La fecha límite la calcula con el contrato y los feriados del registro maestro.</p>
      </div>
    </form>
  );
}

function ExpedienteTema({ temas, enviar }: { temas: string[]; enviar: (c: Record<string, unknown>, resumen: string) => Promise<boolean> }) {
  const [tema, setTema] = useState(temas[0] ?? '');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  return (
    <form className="rounded-xl border p-5 flex flex-wrap items-end gap-3" style={tarjeta} onSubmit={e => {
      e.preventDefault();
      if (tema) void enviar({ tema, desde: desde || undefined, hasta: hasta || undefined }, `Expediente del tema ${tema}${desde || hasta ? ` (${fecha(desde || null)} a ${fecha(hasta || null)})` : ''}`);
    }}>
      <div className="w-full">
        <h3 className="text-sm font-semibold">Expediente por tema</h3>
        <p className="text-xs text-slate-400">Para un hecho, una multa o un reclamo: el servicio arma en Salida/Expedientes un índice (HTML y PDF), las huellas y la copia de los documentos, sin mover nada.</p>
      </div>
      <Etiqueta>Tema
        <select className={campo} style={estiloCampo} value={tema} onChange={e => setTema(e.target.value)}>{temas.map(t => <option key={t}>{t}</option>)}</select>
      </Etiqueta>
      <Etiqueta>Desde
        <input type="date" className={campo} style={estiloCampo} value={desde} onChange={e => setDesde(e.target.value)} />
      </Etiqueta>
      <Etiqueta>Hasta
        <input type="date" className={campo} style={estiloCampo} value={hasta} onChange={e => setHasta(e.target.value)} />
      </Etiqueta>
      <button type="submit" className="rounded-full px-4 py-2 border text-sm" style={{ borderColor: 'var(--border)' }}>Armar expediente</button>
    </form>
  );
}

function Enviadas({ enviadas, solicitudes }: { enviadas: Enviada[]; solicitudes: LibroSolicitud[] }) {
  if (!enviadas.length) return null;
  const resultado = (id: string) => solicitudes.find(s => s.id === id);
  return (
    <div className="rounded-xl border p-5" style={tarjeta}>
      <h3 className="text-sm font-semibold mb-3">Tus solicitudes desde este navegador</h3>
      <ul className="flex flex-col gap-2 text-sm">
        {enviadas.map(e => {
          const r = resultado(e.id);
          return (
            <li key={e.id} className="flex flex-wrap gap-x-2">
              <span className="text-slate-400 whitespace-nowrap">{fechaHora(e.enviada)}</span>
              <span>{e.resumen}</span>
              <span style={{ color: !r ? '#64748b' : r.estado === 'rechazado' ? '#ef4444' : '#22c55e' }}>
                · {!r ? 'En cola: el servicio la aplica en su próximo ciclo' : r.estado === 'rechazado' ? `Rechazada: ${r.motivo ?? ''}` : r.estado === 'registrado' ? `Registrada como ${r.folio}`
                  : r.estado === 'expediente' ? `Listo en ${r.detalle?.carpeta ?? 'Salida/Expedientes'} (${r.detalle?.folios ?? 0} folios, ${r.detalle?.documentos ?? 0} documentos)` : 'Aplicada'}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
