// Served by the server with the project filled in (src/lib/evidenciasRutas.ts): its cache suffix (empty for DPR) and
// every file of its app. Caches are shared by the whole site, so each project only ever deletes its own old caches.
const SUFIJO=/*SUFIJO*/'',PREFIJO='visionaria-evidence'+SUFIJO+'-v',CACHE=PREFIJO+'31';
const FILES=/*ARCHIVOS*/[];
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE&&k.startsWith(PREFIJO)&&/^\d+$/.test(k.slice(PREFIJO.length))).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',event=>{const url=new URL(event.request.url);if(event.request.method!=='GET'||url.origin!==self.location.origin||url.search||!FILES.includes(url.pathname))return;event.respondWith(fetch(event.request).then(response=>{if(response.ok&&response.type==='basic'){const copy=response.clone();caches.open(CACHE).then(c=>c.put(event.request,copy));}return response;}).catch(()=>caches.match(event.request).then(cached=>cached??Response.error())));});
// «Preparar para trabajar sin señal»: stores every app file now, and answers when it is done.
self.addEventListener('message',event=>{if(event.data?.tipo!=='preparar')return;const port=event.ports[0];event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES)).then(()=>port?.postMessage({ok:true,n:FILES.length}),error=>port?.postMessage({ok:false,error:String(error)})));});
