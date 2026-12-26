// Hechos e instrucciones (Costa Arauco, CAR-01-ES-001 §7): a fact with an effect on time or cost, or an instruction from
// COAR or the Inspector Fiscal received in the field. Saved on the device first (works without signal), its photos and
// documents go up by one-file links, then one JSON goes to the queue the office service reads. The service opens its
// folio and deadline in the libro and tells management. Who registers does not see the project's list: only what was
// registered from this device (ES-003 §4: «Registra, no ve el listado»). External accounts never get this screen.
import {PROYECTO,chileDate,randomId,nombreLocal} from './core.mjs';
import * as dropbox from './dropbox-client.mjs';
import {processImage} from './media.mjs';

const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DB=nombreLocal('visionaria-hechos-v1');
let ctx=null,clase='hecho',archivos=[],registros=[],enviando=false,urls=[];

function base(){return new Promise((ok,mal)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore('hechos',{keyPath:'id'});r.onsuccess=()=>ok(r.result);r.onerror=()=>mal(r.error);});}
async function todos(){const d=await base();return new Promise((ok,mal)=>{const q=d.transaction('hechos').objectStore('hechos').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>mal(q.error);});}
async function guardar(r){const d=await base();return new Promise((ok,mal)=>{const t=d.transaction('hechos','readwrite');t.objectStore('hechos').put(r);t.oncomplete=()=>ok();t.onerror=()=>mal(t.error);t.onabort=()=>mal(t.error??new Error('No queda espacio en este dispositivo.'));});}
async function borrar(id){const d=await base();return new Promise((ok,mal)=>{const t=d.transaction('hechos','readwrite');t.objectStore('hechos').delete(id);t.oncomplete=()=>ok();t.onerror=()=>mal(t.error);t.onabort=()=>mal(t.error??new Error('No queda espacio en este dispositivo.'));});}

const ahoraLocal=()=>{const d=new Date(),p=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d),g=t=>p.find(x=>x.type===t).value;return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;};
// A local date-time from the form, as Chile's offset at that moment (Santiago changes offset during the year).
function conZona(local){if(!local)return null;const d=new Date(local+':00Z'),f=new Intl.DateTimeFormat('en-US',{timeZone:'America/Santiago',timeZoneName:'longOffset'}).formatToParts(d).find(x=>x.type==='timeZoneName')?.value??'GMT-03:00';const off=f.replace('GMT','')||'+00:00';return `${local}:00${off}`;}
const fechaHora=iso=>iso?new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'short'}).format(new Date(iso)):'—';

export async function setupHechos(c){
  ctx=c;
  $('hechos-root').innerHTML=`
   <div class="hechos-tabs mode-switch"><label class="active"><input type="radio" name="hecho-clase" value="hecho" checked>Hecho con efecto en plazo o costo</label><label><input type="radio" name="hecho-clase" value="instruccion">Instrucción de COAR o del Inspector Fiscal</label></div>
   <form id="hecho-form" class="card hecho-form" novalidate>
    <div class="field-row"><label>${esc(PROYECTO.etiquetaZona??'Frente')}<select id="hf-zona"></select></label><label id="hf-ubic-label">Ubicaciones<span class="field-hint">Una o varias del catálogo</span><select id="hf-ubicaciones" multiple size="4"></select></label></div>
    <div id="hf-hecho">
     <div class="field-row"><label>Tipo de hecho<select id="hf-tipo">${(PROYECTO.hechos?.tipos??[]).map(t=>`<option>${esc(t)}</option>`).join('')}</select></label>
      <label>Efecto<select id="hf-efecto"><option value="plazo">En plazo</option><option value="costo">En costo</option><option value="ambos">En plazo y costo</option></select></label></div>
     <div class="field-row"><label>Inicio<input id="hf-inicio" type="datetime-local"></label><label>Término<span class="field-hint">Vacío: sigue abierto</span><input id="hf-termino" type="datetime-local"></label></div>
     <div class="field-row"><label>Días estimados de efecto<input id="hf-dias" type="number" min="0" max="3650" inputmode="numeric"></label><label>Actividades afectadas<input id="hf-actividades" maxlength="500" placeholder="Ej. E07 Energía en R160-05"></label></div>
     <label>Testigos<span class="field-hint">Solo nombre y empresa</span><input id="hf-testigos" maxlength="300"></label>
     <label>Qué pasó<textarea id="hf-descripcion" rows="3" maxlength="2000" placeholder="Hechos, no opiniones. Sin montos ni datos personales."></textarea></label>
    </div>
    <div id="hf-instruccion" hidden>
     <div class="field-row"><label>De quién<select id="hf-quien"><option>COAR</option><option>Inspector Fiscal</option></select></label><label>Cómo la dio<select id="hf-forma"><option value="escrita">Escrita</option><option value="verbal">Verbal</option></select></label></div>
     <p id="hf-verbal" class="field-hint hecho-aviso" hidden>Una instrucción verbal se pide por escrito hoy mismo; si no, no existe. Avisa al Administrador de Contrato. Nadie más acepta compromisos.</p>
     <div class="field-row"><label>Quién la dio<span class="field-hint">Nombre y cargo</span><input id="hf-nombre" maxlength="200"></label><label id="hf-numero-label">N° de la orden<span class="field-hint">Si la trae, por ejemplo GGCA-080/27</span><input id="hf-numero" maxlength="41"></label></div>
     <div class="field-row"><label>Recibida<input id="hf-recibida" type="datetime-local"></label><label>Plazo que fija<input id="hf-plazo" type="date"></label></div>
     <label>Qué pide<textarea id="hf-pide" rows="3" maxlength="2000"></textarea></label>
    </div>
    <div class="hecho-archivos"><strong>Evidencia</strong><span class="field-hint" id="hf-archivos-hint">Fotos y documentos (PDF). Evita los rostros de usuarios de la vía.</span>
     <div class="camera-buttons"><button type="button" class="btn btn-camera" id="hf-camara">Tomar foto</button><button type="button" class="btn btn-secondary" id="hf-galeria">Foto o documento</button></div>
     <input id="hf-camara-input" type="file" accept="image/*" capture="environment" hidden><input id="hf-galeria-input" type="file" accept="image/*,application/pdf" multiple hidden>
     <div id="hf-lista" class="hecho-lista"></div></div>
    <div id="hf-error" class="form-error" role="alert" hidden></div>
    <div class="submit-row"><div><strong>Se guarda primero en este dispositivo.</strong><p>El servicio le abre su folio y su plazo, y avisa a la Dirección.</p></div><button class="btn btn-primary" type="submit" id="hf-guardar">Guardar y enviar</button></div>
   </form>
   <section class="card"><h2>Registrados desde este dispositivo</h2><div id="hechos-mios"></div></section>`;
  document.querySelectorAll('input[name="hecho-clase"]').forEach(r=>r.addEventListener('change',()=>{clase=r.value;document.querySelectorAll('.hechos-tabs label').forEach(l=>l.classList.toggle('active',l.querySelector('input').checked));$('hf-hecho').hidden=clase!=='hecho';$('hf-instruccion').hidden=clase!=='instruccion';}));
  const zonas=ctx.config().zonas?.length?ctx.config().zonas:PROYECTO.comunas;
  $('hf-zona').innerHTML=zonas.map(z=>`<option>${esc(z)}</option>`).join('');
  const ubicaciones=()=>{$('hf-ubicaciones').innerHTML=ctx.puntos().filter(p=>p.commune===$('hf-zona').value).map(p=>`<option value="${esc(p.code)}">${esc(p.code)} · ${esc(p.address||p.type)}</option>`).join('');};
  $('hf-zona').addEventListener('change',ubicaciones);ubicaciones();
  $('hf-forma').addEventListener('change',()=>{$('hf-verbal').hidden=$('hf-forma').value!=='verbal';$('hf-numero-label').hidden=$('hf-forma').value==='verbal';});
  $('hf-inicio').value=ahoraLocal();$('hf-recibida').value=ahoraLocal();$('hf-inicio').max=$('hf-recibida').max=ahoraLocal();
  $('hf-camara').addEventListener('click',()=>$('hf-camara-input').click());$('hf-galeria').addEventListener('click',()=>$('hf-galeria-input').click());
  for(const id of ['hf-camara-input','hf-galeria-input'])$(id).addEventListener('change',async e=>{await agregar([...e.target.files]);e.target.value='';});
  $('hf-lista').addEventListener('click',e=>{const i=e.target.closest('[data-quitar]')?.dataset.quitar;if(i!==undefined){archivos.splice(Number(i),1);pintarArchivos();}});
  $('hechos-mios').addEventListener('click',async e=>{const id=e.target.closest('[data-borrar]')?.dataset.borrar;if(id&&confirm('¿Borrar la copia de este dispositivo? Lo enviado se conserva en el servicio.')){await borrar(id);await pintarMios();}});
  $('hecho-form').addEventListener('submit',e=>{e.preventDefault();guardarRegistro();});
  await pintarMios();
}

export async function showHechos(){await pintarMios();}
export async function contarPendientesHechos(){try{return (await todos()).filter(r=>r.estado!=='enviado').length;}catch{return 0;}}

async function agregar(lista){
  for(const f of lista){
    if(archivos.length>=10){error('Hasta 10 archivos por registro.');break;}
    if(f.size>25*1024*1024){error(`${f.name}: supera los 25 MB.`);continue;}
    const pdf=f.type==='application/pdf'||/\.pdf$/i.test(f.name);
    if(!pdf&&!f.type.startsWith('image/')){error(`${f.name}: usa fotos o PDF.`);continue;}
    let blob=f,ext=pdf?'pdf':'jpg';
    if(!pdf){blob=await processImage(f,[`${clase==='hecho'?'HECHO':'INSTRUCCIÓN'} · ${$('hf-zona').value}`,new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'short'}).format(new Date())]).catch(()=>null)??f;if(blob.type&&blob.type!=='image/jpeg')ext=({'image/png':'png','image/webp':'webp','image/heic':'heic','image/heif':'heif'})[blob.type]??'jpg';}
    archivos.push({blob,ext,original:f.name});
  }
  pintarArchivos();
}
function pintarArchivos(){urls.forEach(URL.revokeObjectURL);urls=[];
  $('hf-lista').innerHTML=archivos.map((a,i)=>{if(a.ext==='pdf')return `<div class="hecho-archivo"><span>📄 ${esc(a.original)}</span><button type="button" class="text-button" data-quitar="${i}">Quitar</button></div>`;const u=URL.createObjectURL(a.blob);urls.push(u);return `<div class="hecho-archivo"><img src="${u}" alt="Evidencia ${i+1}"><button type="button" class="text-button" data-quitar="${i}">Quitar</button></div>`;}).join('');}
function error(m){$('hf-error').textContent=m;$('hf-error').hidden=!m;}

async function guardarRegistro(){
  error('');
  const cfg=ctx.config();
  if(!cfg.hechosQueue||!cfg.hechosFolder)return error('Este dispositivo todavía no tiene la configuración del proyecto. Conéctate y vuelve a abrir la aplicación.');
  const id=randomId(),zona=$('hf-zona').value,ubic=[...$('hf-ubicaciones').selectedOptions].map(o=>o.value);
  const r={version:1,id,clase,registrado_por:cfg.email,registrado_en:new Date().toISOString(),zona,ubicaciones:ubic,piloto:!!cfg.pilot};
  if(clase==='hecho'){
    const desc=$('hf-descripcion').value.trim(),inicio=conZona($('hf-inicio').value),termino=conZona($('hf-termino').value),dias=$('hf-dias').value;
    if(!inicio)return error('Indica el inicio.');if(!desc)return error('Cuenta qué pasó.');
    if(termino&&termino<inicio)return error('El término es anterior al inicio.');
    if(dias!==''&&!/^\d+$/.test(dias))return error('Los días estimados deben ser un número entero.');
    r.hecho={tipo:$('hf-tipo').value,efecto:$('hf-efecto').value,inicio,termino,dias_estimados:dias===''?null:Number(dias),actividades:$('hf-actividades').value.trim()||null,testigos:$('hf-testigos').value.trim()||null,descripcion:desc};
  }else{
    const pide=$('hf-pide').value.trim(),recibida=conZona($('hf-recibida').value),forma=$('hf-forma').value;
    if(!pide)return error('Indica qué pide la instrucción.');if(!recibida)return error('Indica cuándo la recibiste.');
    const numero=forma==='escrita'?$('hf-numero').value.trim()||null:null;
    if(numero&&!/^[A-Za-z0-9][A-Za-z0-9/._-]{0,40}$/.test(numero))return error('El número de la orden no es válido.');
    if(forma==='escrita'&&!archivos.length&&!confirm('Una instrucción escrita se registra con la foto del documento. ¿Guardar igual sin foto?'))return;
    r.instruccion={quien:$('hf-quien').value,forma,numero,nombre:$('hf-nombre').value.trim()||null,pide,plazo:$('hf-plazo').value||null,recibida};
  }
  const mes=chileDate().slice(0,7),carpeta=`${cfg.hechosFolder}${cfg.pilot?'/_PILOTO':''}/${mes}/${id}`;
  r.archivos=archivos.map((a,i)=>({nombre:`${PROYECTO.capturaPorEtapas?.prefijo??'HECHO'}-HECHO-${id.slice(0,8)}-${i+1}.${a.ext}`,ruta:'',blob:a.blob}));
  r.archivos.forEach(a=>{a.ruta=`${carpeta}/${a.nombre}`;});
  r.cola=`${cfg.hechosQueue}${cfg.pilot?'/_PILOTO':''}/${id}.json`;r.estado='pendiente';r.guardado=new Date().toISOString();
  await guardar(r);
  archivos=[];pintarArchivos();$('hecho-form').reset();$('hf-inicio').value=ahoraLocal();$('hf-recibida').value=ahoraLocal();$('hf-verbal').hidden=true;
  ctx.toast(clase==='hecho'?'Hecho guardado en este dispositivo. Enviando…':'Instrucción guardada en este dispositivo. Enviando…');
  await pintarMios();
  if(navigator.onLine)await enviarHechos();
}

// Sends what is pending: every file first, then the record (the service only reads complete records).
export async function enviarHechos(){
  if(enviando||!dropbox.porEnlace())return;enviando=true;
  try{
    for(const r of await todos()){
      if(r.estado==='enviado')continue;
      // A record another account saved on this phone is never sent under this session.
      if(r.registrado_por&&ctx.config().email&&r.registrado_por!==ctx.config().email){if(!r.error?.startsWith('Lo registró')){r.error=`Lo registró ${r.registrado_por}: se envía cuando esa cuenta abra la aplicación en este teléfono.`;await guardar(r);}continue;}
      try{
        for(const a of r.archivos){if(a.enviado)continue;const res=await dropbox.subirPorEnlace(a.ruta,a.blob,await dropbox.contentHash(a.blob));if(res.estado==='conflicto')throw new Error(`Ya hay otro archivo con el nombre ${a.nombre}.`);a.dropbox_id=res.id??null;a.enviado=true;await guardar(r);}
        const {cola,estado,guardado,error:_e,...cuerpo}=r;void estado;void guardado;void _e;
        cuerpo.archivos=r.archivos.map(a=>({nombre:a.nombre,ruta:a.ruta,dropbox_id:a.dropbox_id??null}));
        const json=new Blob([JSON.stringify(cuerpo,null,1)],{type:'application/json'});
        const res=await dropbox.subirPorEnlace(cola,json,await dropbox.contentHash(json));
        if(res.estado==='conflicto')throw new Error('La cola ya tiene otro registro con este identificador.');
        // Sent: the files stay in Dropbox; the device keeps only the summary.
        r.estado='enviado';r.error='';r.enviadoEn=new Date().toISOString();r.archivos=r.archivos.map(({blob:_b,...a})=>(void _b,a));await guardar(r);
      }catch(err){r.error=err.message;await guardar(r);}
    }
  }finally{enviando=false;await pintarMios();}
}

let nPendientes=0;
/** Records of this module still on the phone (for the app's pending count and the office heartbeat). */
export const pendientesHechos=()=>nPendientes;
async function pintarMios(){
  registros=(await todos().catch(()=>[])).sort((a,b)=>b.guardado.localeCompare(a.guardado));nPendientes=registros.filter(r=>r.estado!=='enviado').length;
  $('hechos-mios').innerHTML=registros.length?registros.map(r=>`<article class="record"><div class="record-top"><div><h3>${r.clase==='hecho'?esc(r.hecho.tipo):`Instrucción ${esc(r.instruccion.forma)} de ${esc(r.instruccion.quien)}`}</h3>
   <div class="record-meta">${esc(r.zona)}${r.ubicaciones.length?' · '+esc(r.ubicaciones.join(', ')):''} · ${fechaHora(r.clase==='hecho'?r.hecho.inicio:r.instruccion.recibida)} · ${r.archivos.length} archivo(s)${r.piloto?' · Prueba':''}</div></div>
   <span class="status ${r.estado==='enviado'?'sent':r.error?'error':''}">${r.estado==='enviado'?'Enviado al servicio':'Pendiente de envío'}</span></div>
   ${r.error?`<div class="record-error">${esc(r.error)} Queda guardado en este dispositivo.</div>`:''}
   <div class="record-actions">${r.estado!=='enviado'?'<button type="button" class="text-button" data-enviar-hechos>Enviar ahora</button>':''}<button type="button" class="text-button" data-borrar="${esc(r.id)}">Borrar copia local</button></div></article>`).join(''):'<p class="field-hint">Todavía no hay registros desde este dispositivo.</p>';
  $('hechos-mios').querySelectorAll('[data-enviar-hechos]').forEach(b=>b.addEventListener('click',()=>enviarHechos()));
}
