// Señalización y segregación (Costa Arauco, CAR-01-ES-002 §6). «Faena del día»: the worksites with a signage plan, as
// the office service publishes them (faenas.json, through the app's server, which gives an external supervisor only its
// company's). Four records, saved on the device first (they work without signal) and sent by one-file links:
// - installation: the checklist and photos with GPS; until it is complete, the parte diario of that location is locked;
// - inspections during the worksite, and incidents;
// - removal with photos, which closes the plan.
// The parte diario of a location in the fronts with a plan needs an enabled worksite: plan open, road-work
// authorization (ATR) in force today for its current version and a complete installation of that version.
import {PROYECTO,chileDate,randomId,nombreLocal,rutaApi} from './core.mjs';
import * as dropbox from './dropbox-client.mjs';
import {processImage,requestFix} from './media.mjs';

const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DB=nombreLocal('visionaria-senalizacion-v1'),FAENAS=nombreLocal('visionaria-faenas-v1');
const CLASES={instalacion:'Instalación',inspeccion:'Inspección',incidencia:'Incidencia',retiro:'Retiro'};
let ctx=null,locales=[],abierta=null,fotos=[],enviando=false;

function base(){return new Promise((ok,mal)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore('pss',{keyPath:'id'});r.onsuccess=()=>ok(r.result);r.onerror=()=>mal(r.error);});}
async function todos(){const d=await base();return new Promise((ok,mal)=>{const q=d.transaction('pss').objectStore('pss').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>mal(q.error);});}
async function guardar(r){const d=await base();return new Promise((ok,mal)=>{const t=d.transaction('pss','readwrite');t.objectStore('pss').put(r);t.oncomplete=()=>ok();t.onerror=()=>mal(t.error);t.onabort=()=>mal(t.error??new Error('No queda espacio en este dispositivo.'));});}
// The copy on the phone is good for two days: after that an authorization annulled in the meantime could still look in
// force, so the plans must be downloaded again (the lock says so).
const VIGENCIA_MS=48*3600*1000;
const guardadas=()=>{try{return JSON.parse(localStorage.getItem(FAENAS)||'null');}catch{return null;}};
const publicadas=()=>{const d=guardadas();return d&&d.recibido&&Date.now()-Date.parse(d.recibido)<VIGENCIA_MS&&Array.isArray(d.faenas)?d:null;};
const fechaCL=iso=>iso?iso.slice(0,10).split('-').reverse().join('-'):'—';

/** The worksites the server last sent (kept for working without signal). */
let nPendientes=0;
/** Records of this module still on the phone (for the app's pending count and the office heartbeat). */
export const pendientesSenalizacion=()=>nPendientes;
/** Forgets the downloaded plans (another account opened the app on this phone). */
export const olvidarFaenas=()=>{try{localStorage.removeItem(FAENAS);}catch{}};
export async function actualizarFaenas(){
  try{const r=await fetch(rutaApi('faenas'),{cache:'no-store'});if(r.ok){const d=await r.json();if(d.faenas){localStorage.setItem(FAENAS,JSON.stringify({...d.faenas,recibido:new Date().toISOString()}));}}}catch{/* sin señal: las últimas guardadas */}
  return publicadas();
}

// A complete installation saved on this phone counts at once (it may not have reached the office yet); a removal saved
// here closes the plan for this phone.
const completa=r=>r.clase==='instalacion'&&!r.items.some(i=>i.estado==='no_cumple')&&r.archivos.length>=(PROYECTO.senalizacion?.fotosMin?.instalacion??2);
const retiradaAqui=plan=>locales.some(r=>r.plan===plan&&r.clase==='retiro');
const instaladaAqui=f=>locales.some(r=>r.plan===f.plan&&r.version_plan===f.version&&completa(r));
const atrHoy=f=>!!f.atr&&f.atr.desde<=chileDate()&&chileDate()<=f.atr.hasta;

/**
 * Whether the parte diario of a location may be written today: {requiere, ok, motivo, faena}. Only the fronts with a
 * plan (PROYECTO.senalizacion.zonas) require one.
 */
export function faenaHabilitada(ubicacion,zona){
  const S=PROYECTO.senalizacion;
  if(!S)return {requiere:false,ok:true,motivo:''};
  const d=publicadas();
  // A front without plans (CPD, indoors) requires one only where management marked a worksite «afecta la vía».
  if(!S.zonas.includes(zona)&&!(d?.faenas??[]).some(f=>f.ubicacion===ubicacion&&f.afecta_via&&!retiradaAqui(f.plan)))return {requiere:false,ok:true,motivo:''};
  if(!d)return {requiere:true,ok:false,motivo:'Abre «Faena del día» con señal para descargar los planes de señalización. Sin ellos no se guardan tomas de terreno en la vía.'};
  const faenas=d.faenas.filter(f=>f.ubicacion===ubicacion&&!retiradaAqui(f.plan));
  if(!faenas.length)return {requiere:true,ok:false,motivo:`${ubicacion} no tiene un plan de señalización abierto. Sin plan, autorización de trabajo en ruta e instalación no se guardan tomas de terreno (los documentos se entregan aparte).`};
  const ok=faenas.find(f=>atrHoy(f)&&(f.instalada||instaladaAqui(f)));
  if(ok)return {requiere:true,ok:true,motivo:'',faena:ok};
  const f=faenas[0];
  if(!atrHoy(f))return {requiere:true,ok:false,motivo:`El plan ${f.plan} no tiene una autorización de trabajo en ruta vigente hoy${f.atr?` (la ${f.atr.numero} vale del ${fechaCL(f.atr.desde)} al ${fechaCL(f.atr.hasta)})`:''}.`,faena:f};
  return {requiere:true,ok:false,motivo:`Primero registra la instalación de la señalización del plan ${f.plan} en «Faena del día», con su lista de verificación y fotos.`,faena:f};
}

export async function setupSenalizacion(c){
  ctx=c;
  locales=await todos().catch(()=>[]);
  $('senalizacion-root').innerHTML=`
   <div class="card"><div class="field-row"><label>${esc(PROYECTO.etiquetaZona??'Zona')}<select id="pss-zona"></select></label><button type="button" class="btn btn-secondary" id="pss-actualizar">Actualizar planes</button></div><p class="field-hint" id="pss-recibido"></p></div>
   <div id="pss-faenas"></div>
   <form id="pss-form" class="card hecho-form" novalidate hidden>
    <h2 id="pss-titulo"></h2><p class="field-hint" id="pss-detalle"></p>
    <div id="pss-items" class="personal-lista"></div>
    <label>Observación<span class="field-hint" id="pss-obs-hint">Opcional</span><textarea id="pss-obs" rows="2" maxlength="1000"></textarea></label>
    <div class="hecho-archivos"><strong>Fotos</strong><span class="field-hint" id="pss-fotos-hint"></span>
     <div class="camera-buttons"><button type="button" class="btn btn-camera" id="pss-camara">Tomar foto</button><button type="button" class="btn btn-secondary" id="pss-galeria">Desde galería</button></div>
     <input id="pss-camara-input" type="file" accept="image/*" capture="environment" hidden><input id="pss-galeria-input" type="file" accept="image/*" multiple hidden>
     <div id="pss-lista" class="hecho-lista"></div></div>
    <div id="pss-error" class="form-error" role="alert" hidden></div>
    <div class="submit-row"><div><strong>Se guarda primero en este dispositivo.</strong><p>La ubicación GPS se toma al guardar; sin GPS, la foto debe mostrar el hito kilométrico u otra referencia visible. Evita los rostros de usuarios de la vía.</p></div><div class="camera-buttons"><button type="button" class="btn btn-secondary" id="pss-cancelar">Cancelar</button><button class="btn btn-primary" type="submit" id="pss-guardar">Guardar y enviar</button></div></div>
   </form>
   <section class="card"><h2>Registrados desde este dispositivo</h2><div id="pss-mios"></div></section>`;
  pintarZonas();
  $('pss-zona').addEventListener('change',pintar);
  $('pss-actualizar').addEventListener('click',async()=>{await actualizarFaenas();pintarZonas();pintar();ctx.onCambio?.();});
  $('pss-faenas').addEventListener('click',e=>{const b=e.target.closest('[data-registrar]');if(b)abrir(b.dataset.plan,b.dataset.registrar);});
  $('pss-camara').addEventListener('click',()=>$('pss-camara-input').click());$('pss-galeria').addEventListener('click',()=>$('pss-galeria-input').click());
  for(const id of ['pss-camara-input','pss-galeria-input'])$(id).addEventListener('change',async e=>{for(const f of e.target.files){if(fotos.length>=10)break;fotos.push(await processImage(f,[`SEÑALIZACIÓN · ${abierta?.faena.plan??''} · ${CLASES[abierta?.clase]??''}`,new Date().toLocaleString('es-CL',{timeZone:'America/Santiago'})]).catch(()=>null)??f);}e.target.value='';pintarFotos();});
  $('pss-lista').addEventListener('click',e=>{const i=e.target.closest('[data-quitar]')?.dataset.quitar;if(i!==undefined){fotos.splice(Number(i),1);pintarFotos();}});
  $('pss-cancelar').addEventListener('click',cerrarForm);
  $('pss-form').addEventListener('submit',e=>{e.preventDefault();guardarRegistro();});
  await actualizarFaenas();pintarZonas();pintar();await pintarMios();
}
// The fronts with a plan, and any other front of the person that has a worksite marked «afecta la vía».
function pintarZonas(){const previa=$('pss-zona').value,zonas=(ctx.config().zonas?.length?ctx.config().zonas:PROYECTO.comunas).filter(z=>PROYECTO.senalizacion.zonas.includes(z)||(publicadas()?.faenas??[]).some(f=>f.zona===z));
  $('pss-zona').innerHTML=zonas.map(z=>`<option>${esc(z)}</option>`).join('');if(zonas.includes(previa))$('pss-zona').value=previa;}
export async function showSenalizacion(){locales=await todos().catch(()=>locales);await actualizarFaenas();pintarZonas();pintar();await pintarMios();}

function estadoLocal(f){
  if(retiradaAqui(f.plan))return {texto:'Retirada (pendiente de envío)',clase:'sent'};
  if(!atrHoy(f))return {texto:f.atr?'ATR no vigente hoy':'Sin ATR vigente',clase:'error'};
  if(f.instalada||instaladaAqui(f))return {texto:'Habilitada',clase:'sent'};
  return {texto:locales.some(r=>r.plan===f.plan&&r.clase==='instalacion'&&r.version_plan===f.version)?'Instalación incompleta':'Por instalar',clase:''};
}
function pintar(){
  const d=publicadas(),zona=$('pss-zona').value;
  const vieja=guardadas();
  $('pss-recibido').textContent=d?.recibido?`Planes recibidos el ${new Date(d.recibido).toLocaleString('es-CL',{timeZone:'America/Santiago'})}.${d.hoy&&d.hoy!==chileDate()?` La oficina dice que hoy es ${fechaCL(d.hoy)} y este teléfono, ${fechaCL(chileDate())}: revisa la fecha del teléfono.`:''}`:vieja?.recibido?'Los planes guardados tienen más de dos días: conéctate y pulsa «Actualizar planes».':'Todavía no se han recibido los planes: conéctate y pulsa «Actualizar planes».';
  const faenas=(d?.faenas??[]).filter(f=>f.zona===zona);
  $('pss-faenas').innerHTML=faenas.length?faenas.map(f=>{const e=estadoLocal(f),T=PROYECTO.senalizacion.tipologias,cerrada=retiradaAqui(f.plan),instalada=f.instalada||instaladaAqui(f);
    return `<article class="card faena" data-faena="${esc(f.plan)}"><div class="record-top"><div><h3>${esc(f.plan)} · versión ${esc(f.version)}${f.afecta_via?' · afecta la vía':''}</h3><div class="record-meta">${esc(f.ubicacion)}${f.km?' · km '+esc(f.km):''}${f.sentido?' · '+esc(f.sentido):''}${f.pista?' · '+esc(f.pista):''} · ${esc(f.empresa)}</div></div><span class="status ${e.clase}">${esc(e.texto)}</span></div>
    <p class="field-hint">${f.tipologias.map(c=>`${esc(c)} ${esc(T[c]??'')}`).join(' · ')}</p>
    <p class="field-hint">Ventana: ${fechaCL(f.ventana.desde)} a ${fechaCL(f.ventana.hasta)}, ${esc(f.ventana.horario)} · ATR: ${f.atr?`${esc(f.atr.numero)} hasta ${fechaCL(f.atr.hasta)}`:'sin ATR vigente'}</p>
    <p class="field-hint">Elementos: ${esc(f.elementos)} · Banderilleros: ${esc(f.banderilleros)}${f.vehiculo_proteccion?' · Vehículo de protección':''} · Responsable: ${esc(f.responsable)}</p>
    ${cerrada?'':`<div class="camera-buttons">${instalada?'':`<button type="button" class="btn btn-primary" data-plan="${esc(f.plan)}" data-registrar="instalacion">Instalación</button>`}<button type="button" class="btn btn-secondary" data-plan="${esc(f.plan)}" data-registrar="inspeccion">Inspección</button><button type="button" class="btn btn-secondary" data-plan="${esc(f.plan)}" data-registrar="incidencia">Incidencia</button>${instalada?`<button type="button" class="btn btn-secondary" data-plan="${esc(f.plan)}" data-registrar="retiro">Retiro</button>`:''}</div>`}</article>`;}).join(''):'<p class="card field-hint">No hay planes de señalización abiertos en este frente. Sin plan no se anota el parte diario en la vía: pide a Gestión que registre el plan y su autorización.</p>';
}
function abrir(plan,clase){
  const f=(publicadas()?.faenas??[]).find(x=>x.plan===plan);if(!f)return;
  abierta={faena:f,clase};fotos=[];error('');
  $('pss-titulo').textContent=`${CLASES[clase]} · ${f.plan}`;
  $('pss-detalle').textContent=clase==='instalacion'?'Antes de empezar: instala según el esquema y fotografía la señalización completa. Sin esto, el parte diario de la ubicación queda bloqueado.':clase==='retiro'?'Al terminar: retiro completo con fotos. Cierra el plan; una faena nueva necesita un plan nuevo.':clase==='inspeccion'?'Durante la faena: revisa y corrige de inmediato lo que se desordene.':'Cualquier cosa que afecte la señalización o la segregación.';
  const items=PROYECTO.senalizacion.listas[clase]??[];
  $('pss-items').innerHTML=items.map((it,i)=>`<div class="personal-fila"><span>${esc(it)}</span><select data-pss-item="${i}"><option value="cumple">Cumple</option><option value="no_cumple">No cumple</option><option value="no_aplica">No aplica</option></select><input data-pss-obs="${i}" maxlength="300" placeholder="Observación"></div>`).join('');
  const min=PROYECTO.senalizacion.fotosMin?.[clase]??0;
  $('pss-fotos-hint').textContent=min?`Mínimo ${min} fotos.`:'Opcional.';
  $('pss-obs-hint').textContent=clase==='incidencia'?'Obligatoria: qué pasó':'Opcional';
  $('pss-obs').value='';pintarFotos();$('pss-form').hidden=false;$('pss-form').scrollIntoView({behavior:'instant'});
}
function cerrarForm(){abierta=null;fotos=[];$('pss-form').hidden=true;}
function pintarFotos(){$('pss-lista').innerHTML=fotos.map((f,i)=>`<div class="hecho-archivo"><img src="${URL.createObjectURL(f)}" alt="Foto ${i+1}"><button type="button" class="text-button" data-quitar="${i}">Quitar</button></div>`).join('');}
function error(m){$('pss-error').textContent=m;$('pss-error').hidden=!m;}

async function guardarRegistro(){
  error('');const cfg=ctx.config();
  if(!abierta)return;
  if(!cfg.senalizacionQueue||!cfg.senalizacionFolder)return error('Este dispositivo todavía no tiene la configuración del proyecto. Conéctate y vuelve a abrir la aplicación.');
  const {faena:f,clase}=abierta,items=(PROYECTO.senalizacion.listas[clase]??[]).map((it,i)=>({item:it,estado:document.querySelector(`[data-pss-item="${i}"]`).value,observacion:document.querySelector(`[data-pss-obs="${i}"]`).value.trim()||null}));
  if(items.some(i=>i.estado==='no_cumple'&&!i.observacion))return error('Explica en la observación lo que no cumple.');
  const observacion=$('pss-obs').value.trim()||null;
  if(clase==='incidencia'&&!observacion)return error('Describe la incidencia.');
  const min=PROYECTO.senalizacion.fotosMin?.[clase]??0;
  if(fotos.length<min)return error(`Faltan fotos: se piden al menos ${min}.`);
  if(clase==='instalacion'&&items.some(i=>i.estado==='no_cumple')&&!confirm('Hay ítems que no cumplen: la instalación queda incompleta y el parte diario sigue bloqueado hasta corregirla. ¿Guardar igual?'))return;
  if(clase==='retiro'&&!confirm(`El retiro cierra el plan ${f.plan}. ¿Confirmas que la vía quedó despejada?`))return;
  const id=randomId(),gps=await requestFix();
  const carpeta=`${cfg.senalizacionFolder}${cfg.pilot?'/_PILOTO':''}/${chileDate().slice(0,7)}/${f.plan}`;
  const r={version:1,id,clase,plan:f.plan,version_plan:f.version,ubicacion:f.ubicacion,zona:f.zona,registrado_por:cfg.email,empresa:cfg.empresa??null,momento:new Date().toISOString(),
    items,observacion,piloto:!!cfg.pilot,gps:gps?{lat:gps.lat,lon:gps.lon,accuracy:gps.accuracy}:null,
    archivos:fotos.map((b,i)=>({nombre:`PSS-${id.slice(0,8)}-${i+1}.jpg`,ruta:`${carpeta}/PSS-${id.slice(0,8)}-${i+1}.jpg`,blob:b})),
    cola:`${cfg.senalizacionQueue}${cfg.pilot?'/_PILOTO':''}/${f.plan}/${id}.json`,estado:'pendiente',guardado:new Date().toISOString()};
  try{await guardar(r);}catch(e){return error('No se pudo guardar en este dispositivo: '+(e?.message??'sin espacio')+' Libera espacio y vuelve a intentarlo.');}
  locales=await todos().catch(()=>[...locales,r]);
  cerrarForm();pintar();ctx.onCambio?.();
  ctx.toast((clase==='instalacion'&&completa(r)?'Instalación guardada: las tomas de terreno de la ubicación quedan habilitadas.':'Guardado en este dispositivo.')+(!gps&&(clase==='instalacion'||clase==='retiro')?' Sin GPS: queda con observación; revisa que las fotos muestren el hito kilométrico.':'')+' Enviando…');
  await pintarMios();if(navigator.onLine)await enviarSenalizacion();
}

export async function enviarSenalizacion(){
  if(enviando||!dropbox.porEnlace())return;enviando=true;
  try{for(const r of await todos()){
    if(r.estado==='enviado')continue;
    if(r.registrado_por&&ctx.config().email&&r.registrado_por!==ctx.config().email){if(!r.error?.startsWith('Lo registró')){r.error=`Lo registró ${r.registrado_por}: se envía cuando esa cuenta abra la aplicación en este teléfono.`;await guardar(r);}continue;}
    try{
      for(const a of r.archivos){if(a.enviado)continue;const res=await dropbox.subirPorEnlace(a.ruta,a.blob,await dropbox.contentHash(a.blob));if(res.estado==='conflicto')throw new Error(`Ya hay otro archivo ${a.nombre}.`);a.dropbox_id=res.id??null;a.enviado=true;await guardar(r);}
      const {cola,estado:_e,guardado:_g,error:_x,ubicacion:_u,zona:_z,...cuerpo}=r;void _e;void _g;void _x;void _u;void _z;
      cuerpo.archivos=r.archivos.map(a=>({nombre:a.nombre,ruta:a.ruta,dropbox_id:a.dropbox_id??null}));
      const json=new Blob([JSON.stringify(cuerpo,null,1)],{type:'application/json'});const res=await dropbox.subirPorEnlace(cola,json,await dropbox.contentHash(json));
      if(res.estado==='conflicto')throw new Error('La cola ya tiene otro registro con este identificador.');
      r.estado='enviado';r.error='';r.archivos=r.archivos.map(({blob:_b,...a})=>(void _b,a));await guardar(r);
    }catch(err){r.error=err.message;await guardar(r);}
  }}finally{enviando=false;locales=await todos().catch(()=>locales);await pintarMios();}
}

async function pintarMios(){
  nPendientes=locales.filter(r=>r.estado!=='enviado').length;
  if(!$('pss-mios'))return;
  const rs=[...locales].sort((a,b)=>b.guardado.localeCompare(a.guardado)).slice(0,30);
  $('pss-mios').innerHTML=rs.length?rs.map(r=>`<article class="record"><div class="record-top"><div><h3>${esc(CLASES[r.clase])} · ${esc(r.plan)}</h3><div class="record-meta">${esc(r.ubicacion??'')} · ${new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'short'}).format(new Date(r.momento))}${r.gps?'':' · Sin GPS'}${r.piloto?' · Prueba':''}</div></div><span class="status ${r.estado==='enviado'?'sent':r.error?'error':''}">${r.estado==='enviado'?'Enviado':'Pendiente de envío'}</span></div>${r.error?`<div class="record-error">${esc(r.error)} Queda guardado en este dispositivo.</div>`:''}</article>`).join(''):'<p class="field-hint">Todavía no hay registros desde este dispositivo.</p>';
}
