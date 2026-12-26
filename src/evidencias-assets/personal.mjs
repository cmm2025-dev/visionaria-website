// Personal habilitado (Costa Arauco, CAR-01-ES-002 §4): who may work in the field. Nobody works without being enabled,
// and the app does not let anyone write them down: attendance only offers enabled people of the company and zone, and
// a blocked one cannot be chosen (the reason shown is generic, and an external supervisor does not see it at all).
// Only name, company, role, tasks and validity reach the phone. The list is kept for working without signal.
import {randomId,nombreLocal,rutaApi} from './core.mjs';
import * as dropbox from './dropbox-client.mjs';
import {requestFix} from './media.mjs';

const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LISTA=nombreLocal('visionaria-personal-lista-v1'),PENDIENTES=nombreLocal('visionaria-asistencia-v1');
let ctx=null,lista=null,vista='asistencia',enviando=false;
const empresaCarpeta=e=>String(e).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^A-Za-z0-9]+/g,'-').replace(/^-|-$/g,'');
const fecha=iso=>iso?iso.slice(0,10).split('-').reverse().join('-'):'—';
const pendientes=()=>{try{return JSON.parse(localStorage.getItem(PENDIENTES)||'[]');}catch{return [];}};
const guardarPendientes=p=>{try{localStorage.setItem(PENDIENTES,JSON.stringify(p));return true;}catch{return false;}};
/** Attendance records still on the phone (for the app's pending count and the office heartbeat). */
export const pendientesAsistencia=()=>pendientes().filter(r=>!r.enviado).length;
/** Forgets the downloaded list (another account opened the app on this phone). */
export const olvidarLista=()=>{try{localStorage.removeItem(LISTA);}catch{}lista=null;};
const COLOR={Habilitado:'sent','Por vencer':'',Bloqueado:'error'};

export async function setupPersonal(c){
  ctx=c;
  $('personal-root').innerHTML=`
   <div class="mode-switch personal-tabs"><label class="active"><input type="radio" name="personal-vista" value="asistencia" checked>Asistencia en faena</label><label><input type="radio" name="personal-vista" value="lista">Habilitados</label><label><input type="radio" name="personal-vista" value="vehiculos">Vehículos</label></div>
   <p id="personal-origen" class="field-hint"></p>
   <div id="personal-asistencia" class="card">
    <div class="field-row"><label>${esc(ctx.etiquetaZona)}<select id="pa-zona"></select></label><label>Empresa<select id="pa-empresa"></select></label></div>
    <label>Ubicación<span class="field-hint">Opcional</span><select id="pa-ubicacion"><option value="">Sin ubicación específica</option></select></label>
    <div id="pa-trabajadores" class="personal-lista"></div>
    <div id="pa-error" class="form-error" role="alert" hidden></div>
    <div class="submit-row"><div><strong>Se registra con la hora y la ubicación del teléfono.</strong><p>Quien no está habilitado no se puede elegir.</p></div><button type="button" class="btn btn-primary" id="pa-guardar">Registrar asistencia</button></div>
    <div id="pa-pendientes"></div>
   </div>
   <div id="personal-lista" class="card" hidden></div>
   <div id="personal-vehiculos" class="card" hidden></div>`;
  document.querySelectorAll('input[name="personal-vista"]').forEach(r=>r.addEventListener('change',()=>{vista=r.value;document.querySelectorAll('.personal-tabs label').forEach(l=>l.classList.toggle('active',l.querySelector('input').checked));pintar();}));
  for(const id of ['pa-zona','pa-empresa'])$(id).addEventListener('change',pintarAsistencia);
  $('pa-guardar').addEventListener('click',registrar);
  try{lista=JSON.parse(localStorage.getItem(LISTA)||'null');}catch{lista=null;}
  await actualizar();
}

export async function showPersonal(){await actualizar();}

async function actualizar(){
  try{const r=await fetch(rutaApi('personal'),{cache:'no-store'});if(r.ok){const d=await r.json();if(d.lista){lista=d.lista;try{localStorage.setItem(LISTA,JSON.stringify(lista));}catch{}}}}catch{/* sin señal: la última lista guardada */}
  pintar();
}

function pintar(){
  $('personal-asistencia').hidden=vista!=='asistencia';$('personal-lista').hidden=vista!=='lista';$('personal-vehiculos').hidden=vista!=='vehiculos';
  $('personal-origen').textContent=lista?`Lista de Prevención de Riesgos${lista.origen?.publicada?` publicada el ${fecha(lista.origen.publicada)}`:''} · estados al ${fecha(lista.calculado)}.`:'Todavía no hay una lista de habilitados en este teléfono. Conéctate para descargarla.';
  const cfg=ctx.config(),zonas=cfg.zonas?.length?cfg.zonas:ctx.zonas;
  if(!$('pa-zona').options.length)$('pa-zona').innerHTML=zonas.map(z=>`<option>${esc(z)}</option>`).join('');
  const empresas=cfg.empresa?[cfg.empresa]:(lista?.empresas??[]);
  const previa=$('pa-empresa').value;$('pa-empresa').innerHTML=empresas.map(e=>`<option>${esc(e)}</option>`).join('');if(empresas.includes(previa))$('pa-empresa').value=previa;
  $('pa-ubicacion').innerHTML='<option value="">Sin ubicación específica</option>'+ctx.puntos().filter(p=>p.commune===$('pa-zona').value).map(p=>`<option value="${esc(p.code)}">${esc(p.code)} · ${esc(p.address||p.type)}</option>`).join('');
  pintarAsistencia();pintarLista();pintarVehiculos();pintarPendientes();
}

function pintarAsistencia(){
  const zona=$('pa-zona').value,empresa=$('pa-empresa').value;
  const gente=(lista?.trabajadores??[]).filter(t=>t.empresa===empresa&&t.zonas.includes(zona)).sort((a,b)=>a.nombre.localeCompare(b.nombre,'es'));
  $('pa-trabajadores').innerHTML=gente.length?gente.map(t=>{const no=t.estado==='Bloqueado';return `<label class="personal-fila${no?' bloqueado':''}"><input type="checkbox" value="${esc(t.id)}" ${no?'disabled':''}><span><strong>${esc(t.nombre)}</strong> · ${esc(t.cargo)}<span class="field-hint">${no?'No habilitado'+(t.motivo?` (${esc(t.motivo)})`:''):t.estado==='Por vencer'?`Habilitado · vence el ${fecha(t.vigente_hasta)}`:'Habilitado'}${t.tareas.length?' · '+esc(t.tareas.join(', ')):''}</span></span></label>`;}).join(''):'<p class="field-hint">No hay personal habilitado de esta empresa en esta zona.</p>';
}

function pintarLista(){
  const t=lista?.trabajadores??[];
  $('personal-lista').innerHTML=t.length?`<table class="personal-tabla"><thead><tr><th>Nombre</th><th>Empresa</th><th>Cargo</th><th>Zonas</th><th>Vigente hasta</th><th>Estado</th></tr></thead><tbody>${t.map(x=>`<tr><td>${esc(x.nombre)}</td><td>${esc(x.empresa)}</td><td>${esc(x.cargo)}</td><td>${esc(x.zonas.join(', '))}</td><td>${fecha(x.vigente_hasta)}</td><td><span class="status ${COLOR[x.estado]}">${esc(x.estado)}</span>${x.motivo?`<span class="field-hint">${esc(x.motivo)}</span>`:''}</td></tr>`).join('')}</tbody></table>`:'<p class="field-hint">Sin personal en la lista.</p>';
}

function pintarVehiculos(){
  const v=lista?.vehiculos??[];
  $('personal-vehiculos').innerHTML=v.length?`<table class="personal-tabla"><thead><tr><th>Patente</th><th>Tipo</th><th>Empresa</th><th>Zonas</th><th>Vigente hasta</th><th>Estado</th></tr></thead><tbody>${v.map(x=>`<tr><td>${esc(x.patente)}</td><td>${esc(x.tipo)}</td><td>${esc(x.empresa)}</td><td>${esc(x.zonas.join(', '))}</td><td>${fecha(x.vigente_hasta)}</td><td><span class="status ${COLOR[x.estado]}">${esc(x.estado)}</span>${x.motivo?`<span class="field-hint">${esc(x.motivo)}</span>`:''}</td></tr>`).join('')}</tbody></table><p class="field-hint">Cada vehículo: documentos y seguros al día, alarma de retroceso, baliza ámbar, botiquín y extintor; la maquinaria pesada solo transita con autorización de COAR, por la berma y con escolta.</p>`:'<p class="field-hint">Sin vehículos en la lista.</p>';
}

function pintarPendientes(){
  const p=pendientes();
  $('pa-pendientes').innerHTML=p.length?`<h3>Registradas desde este teléfono</h3>${p.slice(0,15).map(r=>`<div class="record-meta">${esc(new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'short'}).format(new Date(r.momento)))} · ${esc(r.zona)} · ${esc(r.empresa)} · ${r.trabajadores.length} persona(s) · <strong>${r.enviado?'Enviada':'Pendiente de envío'}</strong>${r.error?` · ${esc(r.error)}`:''}</div>`).join('')}`:'';
}

function error(m){$('pa-error').textContent=m;$('pa-error').hidden=!m;}

async function registrar(){
  error('');
  const cfg=ctx.config();
  if(!cfg.asistenciaQueue)return error('Este teléfono todavía no tiene la configuración del proyecto. Conéctate y vuelve a abrir la aplicación.');
  const ids=[...$('pa-trabajadores').querySelectorAll('input:checked')].map(i=>i.value);
  if(!ids.length)return error('Marca a quienes están en la faena.');
  // A second check against the list, in case it changed while the screen was open.
  const por=new Map((lista?.trabajadores??[]).map(t=>[t.id,t]));
  if(ids.some(i=>por.get(i)?.estado==='Bloqueado'))return error('Hay personas no habilitadas en la selección.');
  $('pa-guardar').disabled=true;
  const gps=await requestFix();
  const r={version:1,id:randomId(),empresa:$('pa-empresa').value,zona:$('pa-zona').value,ubicacion:$('pa-ubicacion').value||null,momento:new Date().toISOString(),trabajadores:ids,registrado_por:cfg.email,gps:gps?{lat:gps.lat,lon:gps.lon,accuracy:gps.accuracy}:null,piloto:!!cfg.pilot};
  r.ruta=`${cfg.asistenciaQueue}${cfg.pilot?'/_PILOTO':''}/${r.zona}/${empresaCarpeta(r.empresa)}/${r.id}.json`;
  // Never drops a record that has not been sent: only sent ones are trimmed. A failed write is said, not hidden.
  const previos=pendientes(),conservar=[...previos.filter(x=>!x.enviado),...previos.filter(x=>x.enviado).slice(0,100)];
  if(!guardarPendientes([r,...conservar])){$('pa-guardar').disabled=false;return error('No se pudo guardar en este teléfono (sin espacio). Libera espacio y vuelve a intentarlo.');}
  $('pa-trabajadores').querySelectorAll('input:checked').forEach(i=>{i.checked=false;});
  $('pa-guardar').disabled=false;ctx.toast('Asistencia guardada en este teléfono. Enviando…');pintarPendientes();
  if(navigator.onLine)await enviarAsistencia();
}

export async function enviarAsistencia(){
  if(enviando||!dropbox.porEnlace())return;enviando=true;
  try{
    // The list is read again before each write and only this record is touched: a record saved while another one was
    // uploading (or in another tab) used to be overwritten and lost.
    const marcar=(id,cambio)=>guardarPendientes(pendientes().map(x=>x.id===id?{...x,...cambio}:x));
    for(const r of pendientes()){
      if(r.enviado)continue;
      if(r.registrado_por&&ctx.config().email&&r.registrado_por!==ctx.config().email){marcar(r.id,{error:`Lo registró ${r.registrado_por}: se envía cuando esa cuenta abra la aplicación en este teléfono.`});continue;}
      try{const {ruta,enviado:_e,error:_x,...cuerpo}=r;void _e;void _x;const blob=new Blob([JSON.stringify(cuerpo,null,1)],{type:'application/json'});
        const res=await dropbox.subirPorEnlace(ruta,blob,await dropbox.contentHash(blob));if(res.estado==='conflicto')throw new Error('Ya hay otro registro con este identificador.');marcar(r.id,{enviado:true,error:''});}
      catch(err){marcar(r.id,{error:err.message});}
    }
  }finally{enviando=false;pintarPendientes();}
}
