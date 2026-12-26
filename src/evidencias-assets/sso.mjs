// Prevención e incidentes (Costa Arauco, CAR-01-ES-002 §5). Three records, saved on the device first (they work without
// signal) and sent by one-file links to the prevention queue the office service reads:
// - «Incidente»: every account of the app, external ones included. The service tells Prevención, the Administrator
//   and the Director at once and prepares the folio of the notice to COAR.
// - Daily talk: the attendees come from the list of enabled personnel, each one signs on the screen.
// - Checklist of PPE or of a critical-work permit: an item that fails is reported.
// No health data: what happened, never diagnoses. Avoid the faces of road users in the photos.
import {PROYECTO,chileDate,randomId,nombreLocal} from './core.mjs';
import * as dropbox from './dropbox-client.mjs';
import {processImage,requestFix} from './media.mjs';

const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DB=nombreLocal('visionaria-sso-v1'),LISTA=nombreLocal('visionaria-personal-lista-v1');
let ctx=null,vista='incidente',fotos=[],firmas={},enviando=false,firmando=null;

function base(){return new Promise((ok,mal)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore('sso',{keyPath:'id'});r.onsuccess=()=>ok(r.result);r.onerror=()=>mal(r.error);});}
async function todos(){const d=await base();return new Promise((ok,mal)=>{const q=d.transaction('sso').objectStore('sso').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>mal(q.error);});}
async function guardar(r){const d=await base();return new Promise((ok,mal)=>{const t=d.transaction('sso','readwrite');t.objectStore('sso').put(r);t.oncomplete=()=>ok();t.onerror=()=>mal(t.error);t.onabort=()=>mal(t.error??new Error('No queda espacio en este dispositivo.'));});}
const ahoraLocal=()=>{const p=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()),g=t=>p.find(x=>x.type===t).value;return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;};
function conZona(local){if(!local)return null;const d=new Date(local+':00Z'),f=new Intl.DateTimeFormat('en-US',{timeZone:'America/Santiago',timeZoneName:'longOffset'}).formatToParts(d).find(x=>x.type==='timeZoneName')?.value??'GMT-03:00';return `${local}:00${f.replace('GMT','')||'+00:00'}`;}
const lista=()=>{try{return JSON.parse(localStorage.getItem(LISTA)||'null');}catch{return null;}};

export async function setupSso(c){
  ctx=c;
  const S=PROYECTO.sso,zonas=ctx.config().zonas?.length?ctx.config().zonas:PROYECTO.comunas;
  $('sso-root').innerHTML=`
   <div class="mode-switch sso-tabs"><label class="active"><input type="radio" name="sso-vista" value="incidente" checked>Incidente</label><label><input type="radio" name="sso-vista" value="charla">Charla diaria</label><label><input type="radio" name="sso-vista" value="verificacion">EPP y permisos</label></div>
   <form id="sso-form" class="card hecho-form" novalidate>
    <div class="field-row"><label>${esc(PROYECTO.etiquetaZona??'Zona')}<select id="so-zona">${zonas.map(z=>`<option>${esc(z)}</option>`).join('')}</select></label><label>Ubicación<span class="field-hint">Opcional</span><select id="so-ubicacion"></select></label></div>
    <div id="so-incidente">
     <p class="field-hint sso-aviso">Si hay lesionados, primero llama a emergencias. Después avisa a Prevención y al Administrador.</p>
     <div class="field-row"><label>Tipo de evento<select id="so-tipo">${S.tipos.map(t=>`<option>${esc(t)}</option>`).join('')}</select></label><label>Hora<input id="so-hora" type="datetime-local"></label></div>
     <label class="check-label"><input id="so-via" type="checkbox">Hay usuarios de la vía involucrados</label>
     <label>Qué pasó<span class="field-hint">Hechos, sin diagnósticos ni datos de salud</span><textarea id="so-descripcion" rows="3" maxlength="2000"></textarea></label>
     <label>Testigos<span class="field-hint">Solo nombre y empresa</span><input id="so-testigos" maxlength="300"></label>
    </div>
    <div id="so-charla" hidden>
     <div class="field-row"><label>Empresa<select id="so-empresa"></select></label><label>Tema<input id="so-tema" maxlength="300" placeholder="Ej. Trabajo en altura y análisis seguro de trabajo"></label></div>
     <div id="so-asistentes" class="personal-lista"></div>
    </div>
    <div id="so-verificacion" hidden>
     <label>Verificación<select id="so-vtipo">${Object.keys(S.verificaciones).map(t=>`<option>${esc(t)}</option>`).join('')}</select></label>
     <div id="so-items" class="personal-lista"></div>
    </div>
    <div id="so-fotos-bloque" class="hecho-archivos"><strong>Fotos</strong><span class="field-hint">Evita los rostros de usuarios de la vía.</span>
     <div class="camera-buttons"><button type="button" class="btn btn-camera" id="so-camara">Tomar foto</button><button type="button" class="btn btn-secondary" id="so-galeria">Desde galería</button></div>
     <input id="so-camara-input" type="file" accept="image/*" capture="environment" hidden><input id="so-galeria-input" type="file" accept="image/*" multiple hidden>
     <div id="so-lista" class="hecho-lista"></div></div>
    <div id="so-error" class="form-error" role="alert" hidden></div>
    <div class="submit-row"><div><strong>Se guarda primero en este dispositivo.</strong><p id="so-nota">El servicio avisa de inmediato a Prevención, al Administrador y al Director.</p></div><button class="btn btn-primary" type="submit" id="so-guardar">Guardar y enviar</button></div>
   </form>
   <section class="card"><h2>Registrados desde este dispositivo</h2><div id="sso-mios"></div></section>
   <div id="so-firma" class="sso-firma" hidden><div class="card"><strong id="so-firma-quien"></strong><canvas id="so-canvas" width="600" height="220"></canvas><div class="camera-buttons"><button type="button" class="btn btn-secondary" id="so-firma-borrar">Borrar</button><button type="button" class="btn btn-primary" id="so-firma-listo">Listo</button></div></div></div>`;
  document.querySelectorAll('input[name="sso-vista"]').forEach(r=>r.addEventListener('change',()=>{vista=r.value;document.querySelectorAll('.sso-tabs label').forEach(l=>l.classList.toggle('active',l.querySelector('input').checked));pintar();}));
  $('so-zona').addEventListener('change',pintar);$('so-empresa').addEventListener('change',pintarAsistentes);$('so-vtipo').addEventListener('change',pintarItems);
  $('so-hora').value=ahoraLocal();$('so-hora').max=ahoraLocal();
  $('so-camara').addEventListener('click',()=>$('so-camara-input').click());$('so-galeria').addEventListener('click',()=>$('so-galeria-input').click());
  for(const id of ['so-camara-input','so-galeria-input'])$(id).addEventListener('change',async e=>{for(const f of e.target.files){if(fotos.length>=10)break;fotos.push(await processImage(f,[`PREVENCIÓN · ${$('so-zona').value}`,new Date().toLocaleString('es-CL',{timeZone:'America/Santiago'})]).catch(()=>null)??f);}e.target.value='';pintarFotos();});
  $('so-lista').addEventListener('click',e=>{const i=e.target.closest('[data-quitar]')?.dataset.quitar;if(i!==undefined){fotos.splice(Number(i),1);pintarFotos();}});
  $('so-asistentes').addEventListener('click',e=>{const id=e.target.closest('[data-firmar]')?.dataset.firmar;if(id)abrirFirma(id);});
  prepararFirma();
  $('sso-form').addEventListener('submit',e=>{e.preventDefault();guardarRegistro();});
  pintar();await pintarMios();
}
export async function showSso(){pintar();await pintarMios();}

function pintar(){
  $('so-incidente').hidden=vista!=='incidente';$('so-charla').hidden=vista!=='charla';$('so-verificacion').hidden=vista!=='verificacion';
  $('so-nota').textContent=vista==='incidente'?'El servicio avisa de inmediato a Prevención, al Administrador y al Director.':vista==='charla'?'Cada asistente firma en la pantalla. Solo personal habilitado.':'Un ítem que no cumple se avisa a Prevención.';
  $('so-ubicacion').innerHTML='<option value="">Sin ubicación específica</option>'+ctx.puntos().filter(p=>p.commune===$('so-zona').value).map(p=>`<option value="${esc(p.code)}">${esc(p.code)} · ${esc(p.address||p.type)}</option>`).join('');
  const cfg=ctx.config(),empresas=cfg.empresa?[cfg.empresa]:(lista()?.empresas??[]);const previa=$('so-empresa').value;
  $('so-empresa').innerHTML=empresas.map(e=>`<option>${esc(e)}</option>`).join('');if(empresas.includes(previa))$('so-empresa').value=previa;
  pintarAsistentes();pintarItems();pintarFotos();
}
function pintarAsistentes(){
  const l=lista(),zona=$('so-zona').value,empresa=$('so-empresa').value;
  const gente=(l?.trabajadores??[]).filter(t=>t.empresa===empresa&&t.zonas.includes(zona)&&t.estado!=='Bloqueado');
  $('so-asistentes').innerHTML=!l?'<p class="field-hint">Abre «Personal» con señal para descargar la lista de habilitados.</p>':gente.length?gente.map(t=>`<div class="personal-fila"><span><strong>${esc(t.nombre)}</strong> · ${esc(t.cargo)}</span><button type="button" class="text-button" data-firmar="${esc(t.id)}">${firmas[t.id]?'✓ Firmó · volver a firmar':'Firmar'}</button></div>`).join(''):'<p class="field-hint">No hay personal habilitado de esta empresa en esta zona.</p>';
}
function pintarItems(){
  const items=PROYECTO.sso.verificaciones[$('so-vtipo').value]??[];
  $('so-items').innerHTML=items.map((it,i)=>`<div class="personal-fila"><span>${esc(it)}</span><select data-item="${i}"><option value="cumple">Cumple</option><option value="no_cumple">No cumple</option><option value="no_aplica">No aplica</option></select><input data-obs="${i}" maxlength="300" placeholder="Observación"></div>`).join('');
}
function pintarFotos(){$('so-lista').innerHTML=fotos.map((f,i)=>`<div class="hecho-archivo"><img src="${URL.createObjectURL(f)}" alt="Foto ${i+1}"><button type="button" class="text-button" data-quitar="${i}">Quitar</button></div>`).join('');}
function error(m){$('so-error').textContent=m;$('so-error').hidden=!m;}

function prepararFirma(){
  const c=$('so-canvas'),g=c.getContext('2d');let dibujando=false,trazos=0;
  const punto=e=>{const r=c.getBoundingClientRect();return [(e.clientX-r.left)*c.width/r.width,(e.clientY-r.top)*c.height/r.height];};
  c.addEventListener('pointerdown',e=>{dibujando=true;g.beginPath();g.moveTo(...punto(e));c.setPointerCapture(e.pointerId);});
  c.addEventListener('pointermove',e=>{if(!dibujando)return;g.lineTo(...punto(e));g.lineWidth=3;g.lineCap='round';g.strokeStyle='#1e1b18';g.stroke();trazos++;});
  c.addEventListener('pointerup',()=>{dibujando=false;});
  $('so-firma-borrar').addEventListener('click',()=>{g.clearRect(0,0,c.width,c.height);trazos=0;});
  $('so-firma-listo').addEventListener('click',()=>{if(trazos<5)return;c.toBlob(b=>{firmas[firmando]=b;$('so-firma').hidden=true;pintarAsistentes();},'image/png');});
  c.dataset.limpiar='1';c.limpiar=()=>{g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);trazos=0;};
}
function abrirFirma(id){firmando=id;const t=(lista()?.trabajadores??[]).find(x=>x.id===id);$('so-firma-quien').textContent=`Firma de ${t?.nombre??id}`;$('so-canvas').limpiar();$('so-firma').hidden=false;}

async function guardarRegistro(){
  error('');const cfg=ctx.config();
  if(!cfg.ssoQueue||!cfg.ssoFolder)return error('Este dispositivo todavía no tiene la configuración del proyecto. Conéctate y vuelve a abrir la aplicación.');
  const id=randomId(),gps=await requestFix();
  const r={version:1,id,clase:vista,registrado_por:cfg.email,zona:$('so-zona').value,ubicacion:$('so-ubicacion').value||null,momento:new Date().toISOString(),piloto:!!cfg.pilot,gps:gps?{lat:gps.lat,lon:gps.lon,accuracy:gps.accuracy}:null};
  const archivos=fotos.map((b,i)=>({nombre:`PREV-${id.slice(0,8)}-${i+1}.jpg`,blob:b}));
  if(vista==='incidente'){
    const d=$('so-descripcion').value.trim();if(!d)return error('Cuenta qué pasó.');
    Object.assign(r,{tipo:$('so-tipo').value,momento:conZona($('so-hora').value)??r.momento,descripcion:d,testigos:$('so-testigos').value.trim()||null,usuarios_via:$('so-via').checked,empresa:cfg.empresa??null});
  }else if(vista==='charla'){
    const ids=Object.keys(firmas);if(!ids.length)return error('Cada asistente firma en la pantalla.');
    const tema=$('so-tema').value.trim();if(!tema)return error('Indica el tema de la charla.');
    Object.assign(r,{tema,empresa:$('so-empresa').value,asistentes:ids});
    for(const t of ids)archivos.push({nombre:`FIRMA-${id.slice(0,8)}-${t.replace(/[^A-Za-z0-9._-]/g,'')}.png`,blob:firmas[t],trabajador:t});
  }else{
    const items=PROYECTO.sso.verificaciones[$('so-vtipo').value].map((it,i)=>({item:it,estado:document.querySelector(`[data-item="${i}"]`).value,observacion:document.querySelector(`[data-obs="${i}"]`).value.trim()||null}));
    if(items.some(i=>i.estado==='no_cumple'&&!i.observacion))return error('Explica en la observación lo que no cumple.');
    Object.assign(r,{tipo:$('so-vtipo').value,items,empresa:cfg.empresa??($('so-empresa').value||null)});
  }
  const carpeta=`${cfg.ssoFolder}${cfg.pilot?'/_PILOTO':''}/${chileDate().slice(0,7)}/${id}`;
  r.archivos=archivos.map(a=>({...a,ruta:`${carpeta}/${a.nombre}`}));
  r.cola=`${cfg.ssoQueue}${cfg.pilot?'/_PILOTO':''}/${id}.json`;r.estado='pendiente';r.guardado=new Date().toISOString();
  try{await guardar(r);}catch(e){return error('No se pudo guardar en este dispositivo: '+(e?.message??'sin espacio')+' Libera espacio y vuelve a intentarlo.');}
  fotos=[];firmas={};$('sso-form').reset();$('so-hora').value=ahoraLocal();pintar();
  ctx.toast(vista==='incidente'?'Incidente guardado. Enviando a Prevención…':'Guardado en este dispositivo. Enviando…');
  await pintarMios();if(navigator.onLine)await enviarSso();
}

export async function enviarSso(){
  if(enviando||!dropbox.porEnlace())return;enviando=true;
  try{for(const r of await todos()){
    if(r.estado==='enviado')continue;
    if(r.registrado_por&&ctx.config().email&&r.registrado_por!==ctx.config().email){if(!r.error?.startsWith('Lo registró')){r.error=`Lo registró ${r.registrado_por}: se envía cuando esa cuenta abra la aplicación en este teléfono.`;await guardar(r);}continue;}
    try{
      for(const a of r.archivos){if(a.enviado)continue;const res=await dropbox.subirPorEnlace(a.ruta,a.blob,await dropbox.contentHash(a.blob));if(res.estado==='conflicto')throw new Error(`Ya hay otro archivo ${a.nombre}.`);a.dropbox_id=res.id??null;a.enviado=true;await guardar(r);}
      const {cola,estado:_e,guardado:_g,error:_x,...cuerpo}=r;void _e;void _g;void _x;
      cuerpo.archivos=r.archivos.map(a=>({nombre:a.nombre,ruta:a.ruta,dropbox_id:a.dropbox_id??null,...(a.trabajador?{trabajador:a.trabajador}:{})}));
      const json=new Blob([JSON.stringify(cuerpo,null,1)],{type:'application/json'});const res=await dropbox.subirPorEnlace(cola,json,await dropbox.contentHash(json));
      if(res.estado==='conflicto')throw new Error('La cola ya tiene otro registro con este identificador.');
      r.estado='enviado';r.error='';r.archivos=r.archivos.map(({blob:_b,...a})=>(void _b,a));await guardar(r);
    }catch(err){r.error=err.message;await guardar(r);}
  }}finally{enviando=false;await pintarMios();}
}

let nPendientes=0;
/** Records of this module still on the phone (for the app's pending count and the office heartbeat). */
export const pendientesSso=()=>nPendientes;
async function pintarMios(){
  const todosLos=await todos().catch(()=>[]);nPendientes=todosLos.filter(r=>r.estado!=='enviado').length;
  const rs=todosLos.sort((a,b)=>b.guardado.localeCompare(a.guardado)).slice(0,30);
  const titulo=r=>r.clase==='incidente'?r.tipo:r.clase==='charla'?`Charla: ${r.tema} (${r.asistentes.length})`:`Verificación: ${r.tipo}`;
  $('sso-mios').innerHTML=rs.length?rs.map(r=>`<article class="record"><div class="record-top"><div><h3>${esc(titulo(r))}</h3><div class="record-meta">${esc(r.zona)}${r.ubicacion?' · '+esc(r.ubicacion):''} · ${new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'short'}).format(new Date(r.momento))}${r.piloto?' · Prueba':''}</div></div><span class="status ${r.estado==='enviado'?'sent':r.error?'error':''}">${r.estado==='enviado'?'Enviado':'Pendiente de envío'}</span></div>${r.error?`<div class="record-error">${esc(r.error)} Queda guardado en este dispositivo.</div>`:''}</article>`).join(''):'<p class="field-hint">Todavía no hay registros desde este dispositivo.</p>';
}
