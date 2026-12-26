// Pruebas de aislamiento entre proyectos y entre empresas (E0 y E1 de CAR-01-ES-003).
//
// Uso, desde la raíz del repositorio y después de `npm run build`:
//     node tools/pruebas-aislamiento/probar.mjs
//
// Levanta el sitio construido en un puerto local con una configuración ficticia (sin Dropbox ni Vercel Blob: lo que
// llega hasta ellos responde 500 o 503, y eso cuenta como «pasó la autorización»), prueba accesos, tokens, enlaces de
// subida, panel, login y, con un navegador, que un teléfono con los dos proyectos no los mezcle. Termina con código 1
// si algo falla. Nada sale a internet.
import { spawn } from 'child_process';
import { createCipheriv, randomBytes, scryptSync } from 'crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { chromium } from 'playwright';

const PUERTO = 3199;
const BASE = `http://localhost:${PUERTO}`;
// CAR's root goes by the folder's fixed Dropbox id: «/CAR» is only the label every path starts with.
const RAIZ_CAR = '/CAR';
const ID_RAIZ_CAR = 'id:_zcv9S0iaooAAAAAAAAAAg';
const COLA_CAR = `${RAIZ_CAR}/Nucleo/Colas/Parte diario`;
const FOTOS_CAR = `${RAIZ_CAR}/Nucleo/Fotos/_PILOTO_CAPTURA`;

// Cuentas ficticias. «externo» es una cuenta provisoria de subcontratista en el dominio de la empresa (regla 12).
const U = {
  tdpr: 'terreno.dpr@visionaria.cl',
  gdpr: 'gestion.dpr@visionaria.cl',
  tcar: 'terreno.car@visionaria.cl',
  gcar: 'gestion.car@visionaria.cl',
  externo: 'supervisor.prueba@visionaria.cl',
  externoEnLista: 'doble.prueba@visionaria.cl',
  vencido: 'vencido@example.com',
  personal: 'otra.persona@visionaria.cl',
};

const dir = mkdtempSync(path.join(tmpdir(), 'aislamiento-'));
const personas = path.join(dir, 'personas.json');
const persona = (email, empresa, comunas, vigenteHasta) => ({
  email, nombre: 'Prueba', cargo: 'Supervisor', empresa, roles: ['terreno_externo'], comunas, vigenteHasta, activo: true,
});
writeFileSync(personas, JSON.stringify({
  'dpr-antofagasta': [],
  'costa-arauco': [
    persona(U.externo, 'Dictek', ['CPD'], '2099-12-31'),
    persona(U.externoEnLista, 'Dictek', ['CPD'], '2099-12-31'),
    persona(U.vencido, 'Santander Import', ['R160'], '2020-01-01'),
  ],
}));

const env = {
  ...process.env,
  NODE_ENV: 'production',
  SESSION_SECRET: 'secreto-de-prueba-aislamiento',
  PERSONAS_PRUEBA_ARCHIVO: personas,
  BLOB_READ_WRITE_TOKEN: '',
  VERCEL: '',
  DROPBOX_APP_KEY: '', DROPBOX_APP_SECRET: '', DROPBOX_REFRESH_TOKEN: '',
  INTRANET_ADMIN_EMAILS: '',
  PROYECTO_DPR_ANF_TERRENO: U.tdpr, EVIDENCIAS_TECH_EMAILS: '',
  PROYECTO_DPR_ANF_GESTION: U.gdpr, INTRANET_PANEL_EMAILS: '',
  PROYECTO_CAR_TERRENO: `${U.tcar},${U.externoEnLista}`,
  PROYECTO_CAR_GESTION: U.gcar,
  PANEL_INGEST_TOKEN: 'dpr-0123456789abcdef0123456789abcdef',
  PROYECTO_CAR_PANEL_TOKEN: 'car-0123456789abcdef0123456789abcdef',
  EVIDENCIAS_DROPBOX_ROOT: '/Proyectos/2026-DPR-ANF_OPERACIONES',
  EVIDENCIAS_PARTE_COLA: '/Proyectos/2026-DPR-ANF_OPERACIONES/Común/Cola parte diario',
  PROYECTO_CAR_DROPBOX_ID: ID_RAIZ_CAR,
  // Relative to the root, so it follows the root by id.
  PROYECTO_CAR_COLA_PARTE: 'Nucleo/Colas/Parte diario',
  PROYECTO_CAR_SENALIZACION: 'true',
};
for (const k of Object.keys(env)) if (env[k] === '') delete env[k];

function sellar(salt, payload) {
  const key = scryptSync(env.SESSION_SECRET, salt, 32);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(JSON.stringify(payload)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64url');
}
const cookie = email => sellar('visionaria-intranet-session-v1', { email, issuedAt: Date.now() });

let fallas = 0, total = 0;
function ver(nombre, ok, detalle = '') {
  total++;
  if (!ok) fallas++;
  console.log(`${ok ? '  ok ' : '  MAL'} ${nombre}${ok ? '' : `  → ${detalle}`}`);
}

async function pedir(email, ruta, { metodo = 'GET', cuerpo, cabeceras = {} } = {}) {
  const res = await fetch(BASE + ruta, {
    method: metodo,
    redirect: 'manual',
    headers: { ...(email ? { cookie: `visionaria_intranet_session=${cookie(email)}` } : {}), ...(cuerpo ? { 'content-type': 'application/json' } : {}), ...cabeceras },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null;
  try { json = await res.clone().json(); } catch { /* no JSON */ }
  return { status: res.status, location: res.headers.get('location') ?? '', json };
}

async function esperarServidor(proceso) {
  for (let i = 0; i < 60; i++) {
    if (proceso.exitCode !== null) throw new Error('El sitio no arrancó (¿falta npm run build?).');
    try { await fetch(BASE); return; } catch { await new Promise(r => setTimeout(r, 500)); }
  }
  throw new Error('El sitio no respondió a tiempo.');
}

const HASH = 'a'.repeat(64);
// A small valid PNG for the photo tests.
const PNG = path.join(dir, 'foto.png');
writeFileSync(PNG, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64'));
const subida = (email, ruta) => pedir(email, '/api/evidencias/p/costa-arauco/subida', { metodo: 'POST', cuerpo: { ruta, hash: HASH } });
const pasaAutorizacion = s => s === 503 || s === 500;

async function http() {
  console.log('Accesos a la app');
  ver('terreno DPR abre la app de DPR', (await pedir(U.tdpr, '/api/evidencias/app')).status === 200);
  ver('terreno CAR no abre la app de DPR', (await pedir(U.tcar, '/api/evidencias/app')).status === 307);
  ver('externo de CAR no abre la app de DPR', (await pedir(U.externo, '/api/evidencias/app')).status === 307);
  ver('terreno CAR abre la app de CAR', (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/app')).status === 200);
  ver('externo de CAR abre la app de CAR', (await pedir(U.externo, '/api/evidencias/p/costa-arauco/app')).status === 200);
  ver('terreno DPR no abre la app de CAR', (await pedir(U.tdpr, '/api/evidencias/p/costa-arauco/app')).status === 307);
  ver('personal sin rol no abre ninguna', (await pedir(U.personal, '/api/evidencias/p/costa-arauco/app')).status === 307);
  ver('DPR no responde en /p/dpr-antofagasta', (await pedir(U.tdpr, '/api/evidencias/p/dpr-antofagasta/app')).status === 404);
  ver('externo vencido no abre la app de CAR', (await pedir(U.vencido, '/api/evidencias/p/costa-arauco/app')).status === 307);

  console.log('Token de Dropbox (solo personal interno de su proyecto)');
  ver('terreno DPR lo pide en DPR', pasaAutorizacion((await pedir(U.tdpr, '/api/evidencias/dropbox-token')).status));
  ver('terreno DPR no lo obtiene en CAR', [401, 403].includes((await pedir(U.tdpr, '/api/evidencias/p/costa-arauco/dropbox-token')).status));
  ver('en CAR nadie recibe token, ni el personal interno', (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/dropbox-token')).status === 403);
  ver('ni gestión', (await pedir(U.gcar, '/api/evidencias/p/costa-arauco/dropbox-token')).status === 403);
  ver('terreno CAR no lo obtiene en DPR', (await pedir(U.tcar, '/api/evidencias/dropbox-token')).status === 401);
  ver('externo no lo obtiene', (await pedir(U.externo, '/api/evidencias/p/costa-arauco/dropbox-token')).status >= 401);
  ver('externo que además está en la lista de terreno no lo obtiene', (await pedir(U.externoEnLista, '/api/evidencias/p/costa-arauco/dropbox-token')).status >= 401);

  console.log('Configuración del externo');
  const cfg = (await pedir(U.externo, '/api/evidencias/p/costa-arauco/config')).json ?? {};
  ver('es externo y sube por enlace', cfg.externo === true && cfg.subida === 'enlace' && cfg.completo === false, JSON.stringify(cfg));
  ver('solo su zona', JSON.stringify(cfg.zonas) === '["CPD"]', JSON.stringify(cfg.zonas));
  ver('solo parte diario', JSON.stringify(cfg.areas) === '["captura","registros"]', JSON.stringify(cfg.areas));
  ver('sin cola de levantamiento ni alias ni «ver todo»', cfg.levantamientoQueue === null && cfg.alias?.length === 0 && cfg.verTodo === false);
  const cfgDoble = (await pedir(U.externoEnLista, '/api/evidencias/p/costa-arauco/config')).json ?? {};
  ver('el registro manda sobre la lista de terreno', cfgDoble.externo === true && cfgDoble.completo === false, JSON.stringify(cfgDoble));

  console.log('Hechos e instrucciones (personal del proyecto, nunca externos)');
  ver('el externo no recibe la cola de hechos', !('hechosQueue' in cfg) && !('hechosFolder' in cfg), JSON.stringify(cfg));
  const cfgH = (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/config')).json ?? {};
  ver('terreno CAR recibe la cola y la carpeta de hechos', cfgH.hechosQueue === `${RAIZ_CAR}/Nucleo/Colas/Hechos` && cfgH.hechosFolder === `${RAIZ_CAR}/Nucleo/Hechos`, JSON.stringify(cfgH));
  const HECHO_ID = '0123abcd-0000-4000-8000-000000000001';
  const archivoHecho = `${RAIZ_CAR}/Nucleo/Hechos/_PILOTO/2027-03/${HECHO_ID}/CAR-HECHO-0123abcd-1.jpg`;
  const registroHecho = `${RAIZ_CAR}/Nucleo/Colas/Hechos/_PILOTO/${HECHO_ID}.json`;
  ver('terreno CAR sube la foto de un hecho', pasaAutorizacion((await subida(U.tcar, archivoHecho)).status));
  ver('y su registro a la cola', pasaAutorizacion((await subida(U.tcar, registroHecho)).status));
  ver('gestión CAR también', pasaAutorizacion((await subida(U.gcar, registroHecho)).status));
  ver('el externo no sube a hechos', (await subida(U.externo, archivoHecho)).status === 403 && (await subida(U.externo, registroHecho)).status === 403);
  ver('un PDF de documento sí; un ejecutable no', pasaAutorizacion((await subida(U.tcar, archivoHecho.replace('.jpg', '.pdf'))).status) && (await subida(U.tcar, archivoHecho.replace('.jpg', '.exe'))).status === 403);
  ver('fuera de la carpeta piloto en modo piloto, no', (await subida(U.tcar, registroHecho.replace('/_PILOTO', ''))).status === 403);
  ver('una ruta con más niveles, no', (await subida(U.tcar, `${RAIZ_CAR}/Nucleo/Hechos/_PILOTO/2027-03/${HECHO_ID}/otra/x.jpg`)).status === 403);

  console.log('Personal habilitado y asistencia (E3)');
  const cfgPx = (await pedir(U.externo, '/api/evidencias/p/costa-arauco/config')).json ?? {};
  ver('el externo recibe la cola de asistencia con su empresa', cfgPx.asistenciaQueue === `${RAIZ_CAR}/Nucleo/Colas/Asistencia` && cfgPx.empresa === 'Dictek', JSON.stringify(cfgPx));
  ver('terreno CAR también, sin empresa fija', cfgH.asistenciaQueue === `${RAIZ_CAR}/Nucleo/Colas/Asistencia` && cfgH.empresa === null);
  ver('el externo pide su lista (sin Dropbox aquí: vacía)', (await pedir(U.externo, '/api/evidencias/p/costa-arauco/personal')).status === 200);
  ver('DPR no tiene lista de habilitados', (await pedir(U.tdpr, '/api/evidencias/personal')).status === 404);
  ver('sin sesión no hay lista', (await pedir(null, '/api/evidencias/p/costa-arauco/personal')).status === 401);
  const asistencia = (zona, empresa) => `${RAIZ_CAR}/Nucleo/Colas/Asistencia/_PILOTO/${zona}/${empresa}/0123abcd-0000-4000-8000-000000000009.json`;
  ver('el externo registra la asistencia de su empresa en su zona', pasaAutorizacion((await subida(U.externo, asistencia('CPD', 'Dictek'))).status));
  ver('no la de otra empresa', (await subida(U.externo, asistencia('CPD', 'Santander-Import'))).status === 403);
  ver('ni en otra zona', (await subida(U.externo, asistencia('R160', 'Dictek'))).status === 403);
  ver('terreno CAR registra la de cualquier empresa', pasaAutorizacion((await subida(U.tcar, asistencia('R160', 'Santander-Import'))).status));

  console.log('Prevención e incidentes (E4)');
  ver('el externo recibe la cola de prevención (botón «Incidente»)', cfgPx.ssoQueue === `${RAIZ_CAR}/Nucleo/Colas/SSO` && cfgPx.ssoFolder === `${RAIZ_CAR}/Nucleo/SSO`, JSON.stringify(cfgPx));
  const regSso = `${RAIZ_CAR}/Nucleo/Colas/SSO/_PILOTO/0123abcd-0000-4000-8000-00000000000a.json`;
  const fotoSso = `${RAIZ_CAR}/Nucleo/SSO/_PILOTO/2027-04/0123abcd-0000-4000-8000-00000000000a/PREV-0123abcd-1.jpg`;
  ver('el externo envía un incidente y su foto', pasaAutorizacion((await subida(U.externo, regSso)).status) && pasaAutorizacion((await subida(U.externo, fotoSso)).status));
  ver('terreno CAR también', pasaAutorizacion((await subida(U.tcar, regSso)).status));
  ver('una ruta de prevención fuera de forma, no', (await subida(U.externo, `${RAIZ_CAR}/Nucleo/SSO/_PILOTO/x/y/z/a.jpg`)).status === 403);
  const prev = '/api/intranet/proyectos/costa-arauco/prevencion';
  ver('gestión CAR abre «Prevención»', (await pedir(U.gcar, prev)).status === 200);
  ver('terreno CAR y el externo no', (await pedir(U.tcar, prev)).status === 403 && (await pedir(U.externo, prev)).status === 403);
  ver('sin sesión, no', (await pedir(null, prev)).status === 401);
  ver('DPR no tiene «Prevención»', (await pedir(U.gdpr, '/api/intranet/proyectos/dpr-antofagasta/prevencion')).status === 404);
  ver('una acción del libro no entra por «Prevención»', (await pedir(U.gcar, prev, { metodo: 'POST', cuerpo: { accion: 'nota', folio: 'CAR-CL-0001', texto: 'x' } })).status === 400);
  ver('una medida válida va a la cola (aquí sin Dropbox: 503)', (await pedir(U.gcar, prev, { metodo: 'POST', cuerpo: { accion: 'sso_medida', evento: 'sso-inc-0001', descripcion: 'Amarrar', responsable: 'Supervisor', plazo: '2027-04-10' } })).status === 503);
  ver('el externo no envía medidas', (await pedir(U.externo, prev, { metodo: 'POST', cuerpo: { accion: 'sso_cerrar', evento: 'x' } })).status === 403);

  console.log('Auditoría del 26-12-2026');
  const fila = (email, roles) => ({ email, nombre: 'Prueba', cargo: 'Supervisor', empresa: 'Dictek', roles, comunas: ['CPD'], vigenteHasta: '2027-12-31', activo: true });
  const pers = '/api/intranet/proyectos/costa-arauco/personas';
  const bloqueo = await pedir('cmejias@visionaria.cl', pers, { metodo: 'PUT', cuerpo: { personas: [fila(U.gdpr, ['terreno_externo'])] } });
  ver('quien administra personas de CAR no puede dejar como externo a la gestión de otro proyecto', bloqueo.status === 400 && /no puede registrarse como externo/.test(bloqueo.json?.error ?? ''), JSON.stringify(bloqueo.json));
  ver('ni a un administrador de personas', (await pedir('cmejias@visionaria.cl', pers, { metodo: 'PUT', cuerpo: { personas: [fila('iandaur@visionaria.cl', ['terreno_externo'])] } })).status === 400);
  ver('un archivo de la app con nombre de propiedad interna no rompe el servidor', (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/assets/constructor')).status === 404);
  const cfgNoCache = await fetch(BASE + '/api/evidencias/p/costa-arauco/config', { headers: { cookie: `visionaria_intranet_session=${cookie(U.tcar)}` } });
  ver('la configuración de la app no se guarda en cachés', (cfgNoCache.headers.get('cache-control') ?? '').includes('no-store'));

  console.log('Señalización y segregación (E5)');
  const cfgSen = (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/config')).json ?? {};
  ver('terreno y el externo reciben la cola de señalización', cfgSen.senalizacionQueue === `${RAIZ_CAR}/Nucleo/Colas/Senalizacion` && cfgPx.senalizacionQueue === cfgSen.senalizacionQueue && cfgPx.senalizacionFolder === `${RAIZ_CAR}/Nucleo/Senalizacion`, JSON.stringify(cfgPx));
  const fae = '/api/evidencias/p/costa-arauco/faenas';
  ver('las faenas: terreno y el externo sí; sin sesión, no', (await pedir(U.tcar, fae)).status === 200 && (await pedir(U.externo, fae)).status === 200 && (await pedir(null, fae)).status === 401);
  const regPss = `${RAIZ_CAR}/Nucleo/Colas/Senalizacion/_PILOTO/PSS-R160-17-1/0123abcd-0000-4000-8000-00000000000b.json`;
  ver('sin el plan publicado y abierto, el servidor no deja subir a la señalización', (await subida(U.tcar, regPss)).status === 403 && (await subida(U.externo, regPss)).status === 403);
  ver('una ruta de señalización fuera de forma, no', (await subida(U.tcar, `${RAIZ_CAR}/Nucleo/Senalizacion/_PILOTO/2027-04/x.jpg`)).status === 403);
  const sen = '/api/intranet/proyectos/costa-arauco/senalizacion';
  const gs = await pedir(U.gcar, sen);
  ver('gestión abre «Señalización», con el catálogo y los frentes con plan', gs.status === 200 && gs.json.ubicaciones.some(u => u.codigo === 'R160-17') && JSON.stringify(gs.json.zonas) === '["R160","LPR"]', JSON.stringify(gs.json?.ubicaciones?.slice(0, 3)));
  ver('terreno CAR y el externo no', (await pedir(U.tcar, sen)).status === 403 && (await pedir(U.externo, sen)).status === 403);
  ver('sin sesión, no; DPR no tiene «Señalización»', (await pedir(null, sen)).status === 401 && (await pedir(U.gdpr, '/api/intranet/proyectos/dpr-antofagasta/senalizacion')).status === 404);
  const PSS = { accion: 'pss_plan', ubicacion: 'R160-17', tipologias: ['SG-01'], elementos: '20 conos', banderilleros: 1, empresa: 'Dictek', responsable: 'Supervisor', ventana: { desde: '2027-04-01', hasta: '2027-04-30', horario: '09:00 a 17:00' } };
  ver('un plan en CPD (bajo techo) no', (await pedir(U.gcar, sen, { metodo: 'POST', cuerpo: { ...PSS, ubicacion: 'CPD-CHI' } })).status === 400);
  ver('salvo una faena marcada «afecta la vía» (aquí sin Dropbox: 503)', (await pedir(U.gcar, sen, { metodo: 'POST', cuerpo: { ...PSS, ubicacion: 'CPD-CHI', tipologias: ['SG-06'], afecta_via: true } })).status === 503);
  ver('una ubicación fuera del catálogo, no', (await pedir(U.gcar, sen, { metodo: 'POST', cuerpo: { ...PSS, ubicacion: 'R160-99' } })).status === 400);
  ver('un plan válido va a la cola (aquí sin Dropbox: 503)', (await pedir(U.gcar, sen, { metodo: 'POST', cuerpo: PSS })).status === 503);
  ver('una ATR que vence antes de empezar, no', (await pedir(U.gcar, sen, { metodo: 'POST', cuerpo: { accion: 'pss_atr', plan: 'PSS-R160-17-1', version: 1, numero: 'A', desde: '2027-04-10', hasta: '2027-04-01' } })).status === 400);
  ver('una acción de prevención no entra por «Señalización»', (await pedir(U.gcar, sen, { metodo: 'POST', cuerpo: { accion: 'sso_cerrar', evento: 'x' } })).status === 400);

  console.log('Raíz por identificador (CAR)');
  const cfgT = (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/config')).json ?? {};
  ver('la raíz es la etiqueta /CAR', cfgT.root === RAIZ_CAR, cfgT.root);
  ver('el personal interno de CAR también sube por enlace', cfgT.subida === 'enlace', cfgT.subida);
  ver('el teléfono no recibe el id ni alias: los aplica el servidor', (cfgT.alias ?? []).length === 0, JSON.stringify(cfgT.alias));
  ver('la cola va relativa a la raíz', cfgT.parteQueue === COLA_CAR, cfgT.parteQueue);
  ver('el externo también trabaja bajo /CAR, sin recibir el id', cfg.root === RAIZ_CAR && cfg.parteQueue === COLA_CAR && cfg.alias?.length === 0, JSON.stringify(cfg));
  const foto1 = encodeURIComponent(`${RAIZ_CAR}/Nucleo/Fotos/R160/R160-17/E04/x.jpg`);
  ver('gestión CAR abre una foto del panel (el servidor busca dónde está)', pasaAutorizacion((await pedir(U.gcar, `/api/intranet/proyectos/costa-arauco/foto?ruta=${foto1}`)).status));
  ver('el enlace de fotos no sale de la raíz', (await pedir(U.gcar, `/api/intranet/proyectos/costa-arauco/foto?ruta=${encodeURIComponent('/Proyectos/2026-Sala_CostaArauco/x.jpg')}`)).status === 404);
  ver('el externo no abre fotos del panel', (await pedir(U.externo, `/api/intranet/proyectos/costa-arauco/foto?ruta=${foto1}`)).status === 403);
  ver('gestión DPR no abre fotos de CAR', (await pedir(U.gdpr, `/api/intranet/proyectos/costa-arauco/foto?ruta=${foto1}`)).status === 403);

  console.log('Enlaces de subida (el servidor revisa cada ruta)');
  const foto = `${FOTOS_CAR}/CPD/CPD-CHI/E02/CAR-CPD-CHI-E02-20270112-101500-1.jpg`;
  ver('foto en su zona, ubicación y etapa válidas', pasaAutorizacion((await subida(U.externo, foto)).status));
  ver('foto en otra zona', (await subida(U.externo, `${FOTOS_CAR}/R160/R160-17/E04/CAR-R160-17-E04-20270112-101500-1.jpg`)).status === 403);
  ver('ubicación de otra zona dentro de su carpeta', (await subida(U.externo, `${FOTOS_CAR}/CPD/R160-17/E04/x.jpg`)).status === 403);
  ver('etapa que no es de la ubicación', (await subida(U.externo, `${FOTOS_CAR}/CPD/CPD-CHI/E09/x.jpg`)).status === 403);
  ver('fuera de la carpeta piloto en modo piloto', (await subida(U.externo, `${RAIZ_CAR}/Nucleo/Fotos/CPD/CPD-CHI/E02/x.jpg`)).status === 403);
  ver('lo que publica el equipo (Entrada)', (await subida(U.externo, `${RAIZ_CAR}/Entrada/Correspondencia/x.json`)).status === 403);
  ver('ni el personal interno escribe en Entrada', (await subida(U.tcar, `${RAIZ_CAR}/Entrada/Registro maestro/x.json`)).status === 403);
  ver('las planillas de Salida no se suben desde el teléfono', (await subida(U.tcar, `${RAIZ_CAR}/Salida/Planillas de terreno/x.jpg`)).status === 403);
  ver('Operaciones', (await subida(U.tcar, '/Proyectos/2026-CAR_OPERACIONES/x.jpg')).status === 403);
  ver('la Sala', (await subida(U.externo, '/Proyectos/2026-Sala_CostaArauco/12/x.jpg')).status === 403);
  ver('subir un ejecutable', (await subida(U.externo, `${FOTOS_CAR}/CPD/CPD-CHI/E02/x.exe`)).status === 403);
  ver('salir de la carpeta con ..', (await subida(U.externo, `${FOTOS_CAR}/../../x.jpg`)).status === 403);
  ver('ruta de más de 200 caracteres', (await subida(U.externo, `${FOTOS_CAR}/CPD/CPD-CHI/E02/${'a'.repeat(150)}.jpg`)).status === 403);
  ver('registro en la cola de su zona', pasaAutorizacion((await subida(U.externo, `${COLA_CAR}/_PILOTO/CPD/CPD-CHI_2027-01-12_abc.json`)).status));
  ver('registro en la cola de otra zona', (await subida(U.externo, `${COLA_CAR}/_PILOTO/R160/R160-17_2027-01-12_abc.json`)).status === 403);
  ver('terreno interno de CAR también envía por enlace', pasaAutorizacion((await subida(U.tcar, foto)).status));
  ver('terreno interno de CAR envía a cualquier frente', pasaAutorizacion((await subida(U.tcar, `${FOTOS_CAR}/R160/R160-17/E04/x.jpg`)).status));
  ver('terreno DPR no pide enlaces en CAR', (await subida(U.tdpr, foto)).status === 401);
  ver('externo vencido no pide enlaces', (await subida(U.vencido, foto)).status === 401);

  console.log('Panel');
  ver('gestión DPR ve el panel de DPR', (await pedir(U.gdpr, '/api/intranet/panel')).status === 200);
  ver('gestión DPR no ve el de CAR', (await pedir(U.gdpr, '/api/intranet/panel?p=costa-arauco')).status === 403);
  ver('gestión CAR ve el de CAR', (await pedir(U.gcar, '/api/intranet/panel?p=costa-arauco')).status === 200);
  ver('gestión CAR no ve el de DPR', (await pedir(U.gcar, '/api/intranet/panel')).status === 403);
  ver('externo no ve el de CAR', (await pedir(U.externo, '/api/intranet/panel?p=costa-arauco')).status === 403);
  const ingest = token => pedir(null, '/api/intranet/panel/ingest', { metodo: 'POST', cuerpo: { generado: 'x', comunas: [], registros: [] }, cabeceras: { authorization: `Bearer ${token}` } });
  ver('el token de DPR entra al ingreso', (await ingest(env.PANEL_INGEST_TOKEN)).status !== 401);
  ver('el token de CAR entra al ingreso', (await ingest(env.PROYECTO_CAR_PANEL_TOKEN)).status !== 401);
  ver('otro token no entra', (await ingest('otro-0123456789abcdef0123456789abcdef')).status === 401);

  console.log('Comunicaciones (libro, solo gestión)');
  const com = '/api/intranet/proyectos/costa-arauco/comunicaciones';
  const comGcar = await pedir(U.gcar, com);
  ver('gestión CAR abre el libro', comGcar.status === 200 && 'libro' in (comGcar.json ?? {}), JSON.stringify(comGcar.json));
  ver('sin sesión no se abre', (await pedir(null, com)).status === 401);
  ver('terreno CAR no lo ve', (await pedir(U.tcar, com)).status === 403);
  ver('el externo no lo ve', (await pedir(U.externo, com)).status === 403);
  ver('gestión DPR no ve el de CAR', (await pedir(U.gdpr, com)).status === 403);
  ver('DPR no tiene libro', (await pedir(U.gdpr, '/api/intranet/proyectos/dpr-antofagasta/comunicaciones')).status === 404);
  const solicitud = (u, cuerpo, cabeceras) => pedir(u, com, { metodo: 'POST', cuerpo, cabeceras });
  ver('el externo no envía solicitudes', (await solicitud(U.externo, { accion: 'nota', folio: 'CAR-CL-0001', texto: 'x' })).status === 403);
  ver('terreno CAR no envía solicitudes', (await solicitud(U.tcar, { accion: 'nota', folio: 'CAR-CL-0001', texto: 'x' })).status === 403);
  ver('una acción desconocida se rechaza', (await solicitud(U.gcar, { accion: 'borrar', folio: 'CAR-CL-0001' })).status === 400);
  ver('desde otro sitio no se envía', (await solicitud(U.gcar, { accion: 'nota', folio: 'CAR-CL-0001', texto: 'x' }, { 'sec-fetch-site': 'cross-site' })).status === 403);
  ver('una válida va a la cola por la cuenta técnica (aquí sin Dropbox: 503)', (await solicitud(U.gcar, { accion: 'nota', folio: 'CAR-CL-0001', texto: 'x' })).status === 503);
  ver('el panel no lleva el libro', !('libro' in ((await pedir(U.gcar, '/api/intranet/panel?p=costa-arauco')).json?.snapshot ?? {})));

  console.log('Intranet (permisos por rol, nunca por dominio)');
  const st = (await pedir(U.externo, '/api/intranet/status')).json ?? {};
  ver('la cuenta provisoria del dominio cuenta como externa', st.externo === true, JSON.stringify(st));
  ver('solo ve Costa Arauco, con su rol', JSON.stringify((st.projects ?? []).map(p => [p.slug, p.roles.map(r => r.id)])) === '[["costa-arauco",["terreno_externo"]]]', JSON.stringify(st.projects));
  ver('no ve módulos de gestión', (st.projects?.[0]?.modules ?? []).every(m => m.id === 'evidencias'), JSON.stringify(st.projects?.[0]?.modules));
  ver('no lee los enlaces internos', JSON.stringify((await pedir(U.externo, '/api/intranet/content')).json?.links) === '[]');
  const stDoble = (await pedir(U.externoEnLista, '/api/intranet/status')).json ?? {};
  ver('el externo que está en una lista de terreno no recibe ese rol', JSON.stringify((stDoble.projects ?? []).map(p => p.roles.map(r => r.id))) === '[["terreno_externo"]]', JSON.stringify(stDoble.projects));
  ver('el personal interno no es externo', (await pedir(U.tdpr, '/api/intranet/status')).json?.externo === false);
  const enlace = email => `/api/intranet/auth/verify?token=${encodeURIComponent(sellar('visionaria-intranet-magic-link-v1', { email, locale: 'es', issuedAt: Date.now() }))}`;
  ver('el externo vigente entra', !(await pedir(null, enlace(U.externo))).location.includes('error=1'));
  ver('el externo vencido no entra', (await pedir(null, enlace(U.vencido))).location.includes('error=1'));

  console.log('Datos del equipo');
  const lev = (await pedir(U.externo, '/api/evidencias/p/costa-arauco/levantamiento')).json ?? {};
  ver('el externo no recibe el avance del equipo', lev.levantamientos?.length === 0 && lev.fibra?.length === 0);
  ver('terreno DPR no informa latidos en CAR', (await pedir(U.tdpr, '/api/evidencias/p/costa-arauco/latido', { metodo: 'POST', cuerpo: { dispositivo: 'abcd1234' } })).status === 401);
}

async function navegador() {
  console.log('Un teléfono con los dos proyectos');
  // The project's Playwright may expect another browser build than the one installed: CHROMIUM_PATH, or the
  // container's own Chromium, when there is one.
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  // Saving a stage with required shots missing asks first: these tests save partial stages on purpose.
  page.on('dialog', d => d.accept());
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  const pedidos = [];
  page.on('request', r => pedidos.push(new URL(r.url()).pathname));
  const abrir = async (email, ruta) => {
    await ctx.clearCookies();
    await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(email), domain: 'localhost', path: '/' }]);
    await page.goto(BASE + ruta, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);
  };
  const leer = () => page.evaluate(async () => ({
    proyecto: document.querySelector('.workspace strong')?.textContent,
    zonas: [...document.querySelectorAll('#commune option')].map(o => o.value),
    dbs: (await indexedDB.databases()).map(d => d.name).sort(),
    caches: (await caches.keys()).sort(),
  }));
  await abrir(U.tdpr, '/api/evidencias/app');
  const dpr = await leer();
  await abrir(U.tcar, '/api/evidencias/p/costa-arauco/app');
  const car = await leer();
  ver('DPR conserva sus nombres de siempre', dpr.dbs.includes('visionaria-evidencias-v1') && dpr.caches.some(c => /^visionaria-evidence-v\d+$/.test(c)), JSON.stringify(dpr));
  ver('CAR guarda aparte', car.dbs.includes('visionaria-evidencias-v1-costa-arauco') && car.caches.some(c => c.startsWith('visionaria-evidence-costa-arauco-v')), JSON.stringify(car));
  ver('CAR muestra sus frentes', JSON.stringify(car.zonas) === '["R160","LPR","CPD"]', JSON.stringify(car.zonas));

  console.log('Parte diario por etapa (CAR)');
  await page.selectOption('#point', 'R160-17');
  const etapasCaptura = await page.$$eval('#activity option', os => os.map(o => o.value).filter(Boolean));
  ver('un punto de captura ofrece E00 a E12', etapasCaptura.length === 13, JSON.stringify(etapasCaptura));
  await page.selectOption('#activity', 'Malla de puesta a tierra');
  const tomas = await page.$$eval('#proto-slots .proto-slot strong', s => s.map(x => x.textContent));
  // The bundled lists (version 2): the shots of the «Tomas» sheet, photos only.
  ver('la etapa trae las fotos de la hoja «Tomas»', tomas.length === 2 && tomas[0].startsWith('E04-1 · Malla antes de tapar'), JSON.stringify(tomas));
  ver('el nombre sigue la convención de CAR', (await page.textContent('#name-example')) === 'CAR-R160-17-E04-AAAAMMDD-hhmmss-1.jpg');
  await page.selectOption('#commune', 'CPD');
  await page.selectOption('#point', 'CPD-CHI');
  const etapasRecinto = await page.$$eval('#activity option', os => os.map(o => o.value).filter(Boolean));
  ver('un recinto ofrece sus propias etapas', etapasRecinto.length === 5 && etapasRecinto[1] === 'Habilitación', JSON.stringify(etapasRecinto));
  await page.selectOption('#point', 'WEB-LEB');
  const etapasWeb = await page.$$eval('#activity option', os => os.map(o => o.value).filter(Boolean));
  ver('un acceso web (del extracto real) ofrece solo E01 y E02', JSON.stringify(etapasWeb) === '["Habilitación del acceso web","Prueba de acceso y acta"]', JSON.stringify(etapasWeb));
  ver('«COM-PIL» ya no está en el catálogo', !(await page.$$eval('#point option', os => os.map(o => o.value))).includes('COM-PIL'));
  ver('«Ejecutó» es la lista publicada', JSON.stringify(await page.$$eval('#executor option', os => os.map(o => o.value).filter(Boolean))) === '["Visionaria","Dictek","Santander Import","Distribuidora eléctrica","COAR","Otro"]');
  ver('sin «GENERAL» ni novedades', !(await page.$$eval('#point option', os => os.map(o => o.value))).includes('GENERAL'));

  console.log('Pantalla «Hechos e instrucciones»');
  ver('terreno CAR ve «Hechos e instrucciones»', await page.isVisible('nav [data-view="hechos"]'));
  const antesHecho = pedidos.length;
  await page.click('nav [data-view="hechos"]');
  await page.selectOption('#hf-zona', 'R160');
  await page.selectOption('#hf-ubicaciones', ['R160-05', 'R160-06']);
  await page.selectOption('#hf-tipo', 'Falla energética');
  await page.fill('#hf-descripcion', 'Corte de energía de la distribuidora');
  const [selHecho] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hf-galeria')]);
  await selHecho.setFiles(PNG);
  await page.waitForTimeout(800);
  await page.click('#hf-guardar');
  await page.waitForTimeout(3000);
  ver('el hecho queda en el dispositivo', (await page.textContent('#hechos-mios')).includes('Falla energética'));
  // Without Dropbox here the first link fails: the record stays on the device, pending, with the reason.
  ver('pide enlace para su foto y, sin Dropbox, queda pendiente', pedidos.includes('/api/evidencias/p/costa-arauco/subida') && (await page.textContent('#hechos-mios')).includes('Pendiente de envío'));
  await page.click('.hechos-tabs label:nth-child(2)');
  await page.selectOption('#hf-forma', 'verbal');
  ver('una instrucción verbal recuerda pedirla por escrito', await page.isVisible('#hf-verbal'));
  await page.click('nav [data-view="capture"]');

  console.log('Guardar un registro en el teléfono');
  const registros = nombre => page.evaluate(nombre => new Promise(ok => {
    const r = indexedDB.open(nombre);
    r.onsuccess = () => { const q = r.result.transaction('photos').objectStore('photos').getAll(); q.onsuccess = () => ok(q.result.map(x => ({ name: x.name, folder: x.folder, status: x.status, error: x.error }))); };
  }), nombre);
  const guardarTomas = async (toma, archivo) => {
    const [selector] = await Promise.all([page.waitForEvent('filechooser'), page.click(`[data-proto-gallery="${toma}"]`)]);
    await selector.setFiles(archivo);
    await page.waitForTimeout(800);
    await page.click('#save-capture');
    await page.waitForTimeout(2500);
  };
  await abrir(U.tcar, '/api/evidencias/p/costa-arauco/app');
  // R160 lleva plan de señalización (E5): una faena habilitada para R160-17.
  await page.evaluate(f => localStorage.setItem('visionaria-faenas-v1-costa-arauco', JSON.stringify(f)), faenasPrueba(true));
  await page.selectOption('#point', 'R160-17');
  await page.selectOption('#activity', 'Malla de puesta a tierra');
  await page.selectOption('#executor', 'Dictek');
  await guardarTomas('E04-1', PNG);
  const filasCar = await registros('visionaria-evidencias-v1-costa-arauco');
  ver('CAR nombra la foto con su convención', /^CAR-R160-17-E04-\d{8}-\d{6}-1\.jpg$/.test(filasCar[0]?.name ?? ''), JSON.stringify(filasCar));
  ver('CAR la guarda en Nucleo/Fotos/<zona>/<ubicación>/<etapa>', filasCar[0]?.folder === `${FOTOS_CAR}/R160/R160-17/E04`, filasCar[0]?.folder);

  await abrir(U.tdpr, '/api/evidencias/app');
  await page.click('.mode-switch label:has(input[value="protocol"])');
  await page.selectOption('#commune', 'Antofagasta');
  const puntoDpr = await page.$eval('#point option:nth-child(2)', o => o.value);
  await page.selectOption('#point', puntoDpr);
  await page.selectOption('#activity', 'Izaje');
  await page.selectOption('#executor', 'Equipo propio');
  await guardarTomas('1.1', PNG);
  const filasDpr = await registros('visionaria-evidencias-v1');
  ver('DPR sigue nombrando como antes', new RegExp(`^${puntoDpr}_\\d{4}-\\d{2}-\\d{2}_izaje_11_general_panoramica\\.jpg$`).test(filasDpr[0]?.name ?? ''), JSON.stringify(filasDpr));
  ver('DPR sigue guardando en <comuna>/Fotos', filasDpr[0]?.folder === '/Proyectos/2026-DPR-ANF_OPERACIONES/Antofagasta/Fotos/_PILOTO_CAPTURA', filasDpr[0]?.folder);
  ver('los registros de un proyecto no aparecen en el otro', filasDpr.length === 1 && filasCar.length === 1);

  await abrir(U.externo, '/api/evidencias/p/costa-arauco/app');
  ver('el externo solo ve su frente', JSON.stringify((await leer()).zonas) === '["CPD"]');
  ver('el externo no ve «Hechos e instrucciones»', !(await page.isVisible('nav [data-view="hechos"]')));
  ver('el externo ve «Personal»', await page.isVisible('nav [data-view="personal"]'));
  ver('el externo ve «Incidente»', await page.isVisible('nav [data-view="sso"]'));
  await page.selectOption('#point', 'CPD-CHI');
  await page.selectOption('#activity', 'Montaje');
  await page.selectOption('#executor', 'Dictek');
  await guardarTomas('E02-1', PNG);
  ver('el externo envía pidiendo un enlace por archivo', pedidos.includes('/api/evidencias/p/costa-arauco/subida'), pedidos.filter(p => p.includes('/api/')).join(' '));
  ver('ningún teléfono de CAR pide el token de Dropbox', !pedidos.includes('/api/evidencias/p/costa-arauco/dropbox-token'));
  ver('el personal interno de CAR también envió por enlace', pedidos.filter(p => p === '/api/evidencias/p/costa-arauco/subida').length >= 2);

  await page.waitForTimeout(1000);
  await ctx.setOffline(true);
  await page.goto(BASE + '/api/evidencias/p/costa-arauco/app').catch(() => {});
  await page.waitForTimeout(1500);
  ver('CAR abre sin señal', (await page.textContent('.workspace strong').catch(() => '')) === 'Costa Arauco');
  await page.goto(BASE + '/api/evidencias/app').catch(() => {});
  await page.waitForTimeout(1500);
  ver('DPR abre sin señal', (await page.textContent('.workspace strong').catch(() => '')) === 'DPR Antofagasta');
  ver('sin errores de JavaScript', errores.length === 0, errores.join(' | '));
  await browser.close();
}

// The «Tomas» sheet of the lists (version 2, bundled copy): conditions, repetition, values with units, files apart.
async function hojaTomas() {
  console.log('Hoja «Tomas» (listas versión 2)');
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(U.tcar), domain: 'localhost', path: '/' }]);
  await page.goto(BASE + '/api/evidencias/p/costa-arauco/app', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  // R160 lleva plan de señalización (E5): una faena habilitada para R160-17, donde se guarda.
  await page.evaluate(f => localStorage.setItem('visionaria-faenas-v1-costa-arauco', JSON.stringify(f)), faenasPrueba(true));
  const fotos = () => page.$$eval('#proto-slots .proto-slot strong', s => s.map(x => x.textContent));
  const etapa = async (punto, nombre, zona = 'R160') => { await page.selectOption('#commune', zona); await page.selectOption('#point', punto); await page.selectOption('#activity', nombre); };
  await etapa('R160-17', 'Poste de 14 m');
  ver('«Con cámara térmica» aparece donde el punto tiene 1 térmica', (await fotos()).some(t => t.includes('Canastillo y brazo')), JSON.stringify(await fotos()));
  await etapa('R160-01', 'Poste de 14 m');
  ver('y no donde tiene 0 térmica', !(await fotos()).some(t => t.includes('Canastillo y brazo')) && (await fotos()).length === 4, JSON.stringify(await fotos()));
  await etapa('R160-01', 'Condición inicial');
  const e00 = await fotos();
  ver('una toma con «No» se ofrece sin marcarse obligatoria', e00.length === 7 && /Daños preexistentes/.test(e00[6]) && !e00[6].includes('obligatoria') && e00[0].includes('obligatoria'), JSON.stringify(e00));
  ver('la nota se muestra', (await page.textContent('#proto-slots')).includes('Solo si hay daños'));
  await etapa('R160-17', 'Malla de puesta a tierra');
  ver('un Dato pide su valor con su unidad y su nota', (await page.textContent('#proto-slots')).includes('E04-3 · Resistencia de puesta a tierra (ohm)') && (await page.textContent('#proto-slots')).includes('Debe ser menor que 5 ohm'));
  const agregar = async (toma, n = 1) => {
    for (let i = 0; i < n; i++) {
      const [selector] = await Promise.all([page.waitForEvent('filechooser'), page.click(`[data-proto-gallery="${toma}"]`)]);
      await selector.setFiles(PNG);
      await page.waitForTimeout(600);
    }
  };
  await page.selectOption('#executor', 'Dictek');
  await agregar('E04-1', 2);
  ver('«Una»: una segunda captura reemplaza a la primera', (await page.$$('[data-proto-remove^="E04-1|"]')).length === 1);
  await page.fill('[data-dato="E04-3"]', 'cinco');
  await page.click('#save-capture');
  await page.waitForTimeout(600);
  ver('un número mal escrito no se guarda', ((await page.textContent('#form-error')) ?? '').includes('escribe un número'));
  await page.fill('[data-dato="E04-3"]', '3,2');
  let aviso = '';
  page.once('dialog', d => { aviso = d.message(); d.dismiss(); });
  await page.click('#save-capture');
  await page.waitForTimeout(800);
  ver('faltan obligatorias: pregunta antes de guardar', aviso.includes('E04-2 Instrumento con la lectura') && !aviso.includes('E04-3'), aviso);
  page.once('dialog', d => d.accept());
  await page.click('#save-capture');
  await page.waitForTimeout(2500);
  const filas = await page.evaluate(() => new Promise(ok => {
    const r = indexedDB.open('visionaria-evidencias-v1-costa-arauco');
    r.onsuccess = () => { const q = r.result.transaction('photos').objectStore('photos').getAll(); q.onsuccess = () => ok(q.result.map(x => ({ datos: x.datos, faltan: x.faltan, archivo: x.archivo }))); };
  }));
  ver('el valor viaja con su unidad', JSON.stringify(filas[0]?.datos) === JSON.stringify([{ toma: 'E04-3', nombre: 'Resistencia de puesta a tierra', valor: '3,2', unidad: 'ohm' }]), JSON.stringify(filas));
  ver('y lo que faltó queda en el registro', JSON.stringify(filas[0]?.faltan) === JSON.stringify(['E04-2 Instrumento con la lectura']) && filas[0]?.archivo === 'Foto', JSON.stringify(filas));
  await page.goto(BASE + '/api/evidencias/p/costa-arauco/app', { waitUntil: 'networkidle' });   // after saving, the app shows the records
  await page.waitForTimeout(1500);
  await etapa('R160-17', 'Acometida de fibra');
  ver('un Documento se recuerda aparte, con su archivo', /Se entregan aparte.*Medición OTDR \(Medición OTDR\) · obligatoria/.test(await page.textContent('#proto-slots')));
  await etapa('R160-17', 'Montaje de equipos');
  ver('«Una por banco» (v2 real) admite varias capturas', (await fotos()).some(t => t.includes('Banco de baterías')) && (await page.textContent('#proto-slots')).includes('Una por banco: admite varias capturas'));
  await etapa('LPR-CHI', 'Postación y montaje por vía', 'LPR');
  await page.selectOption('#executor', 'Dictek');
  await agregar('E02-2', 2);
  ver('«Una por lector» admite varias capturas', (await page.$$('[data-proto-remove^="E02-2|"]')).length === 2);
  await browser.close();
}

// A published worksite for R160-17, with its ATR in force today (installed or not).
function faenasPrueba(instalada) {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const fin = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(Date.now() + 10 * 86400000));
  const faena = (plan, ubicacion, zona, tipologias) => ({ plan, version: 1, ubicacion, zona, empresa: 'Visionaria', tipologias,
    km: '20+100', sentido: 'Norte', pista: 'Berma', ventana: { desde: hoy, hasta: fin, horario: '09:00 a 17:00' }, responsable: 'Supervisor', elementos: '20 conos',
    banderilleros: 1, vehiculo_proteccion: true, atr: { numero: 'ATR-COAR-15', desde: hoy, hasta: fin }, estado: instalada ? 'Habilitada' : 'Por instalar', instalada, habilitada: instalada });
  return { hoy, recibido: new Date().toISOString(), zonas: ['R160', 'LPR'], faenas: [faena('PSS-R160-17-1', 'R160-17', 'R160', ['SG-01']), faena('PSS-LPR-CHI-1', 'LPR-CHI', 'LPR', ['SG-06'])] };
}

// Signage in the app: the parte diario of a location in R160 is locked until there is a plan with its ATR and the
// installation is registered with its checklist and photos; CPD (indoors) is never locked.
async function pantallaFaena() {
  console.log('Pantalla «Faena del día» y bloqueo del parte diario (E5)');
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  page.on('dialog', d => d.accept());
  await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(U.tcar), domain: 'localhost', path: '/' }]);
  await page.goto(BASE + '/api/evidencias/p/costa-arauco/app', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const punto = async p => { await page.selectOption('#point', 'R160-16'); await page.selectOption('#point', p); await page.selectOption('#activity', 'Malla de puesta a tierra'); await page.waitForTimeout(200); };
  await punto('R160-17');
  ver('sin los planes descargados, el parte diario de R160 queda bloqueado', await page.isVisible('#faena-aviso') && (await page.textContent('#faena-aviso')).includes('Faena del día') && await page.isDisabled('#save-capture'));
  await page.evaluate(f => localStorage.setItem('visionaria-faenas-v1-costa-arauco', JSON.stringify(f)), faenasPrueba(false));
  await punto('R160-17');
  ver('con plan y ATR pero sin instalación, sigue bloqueado y dice por qué', (await page.textContent('#faena-aviso')).includes('instalación') && await page.isDisabled('#save-capture'));
  await punto('R160-18');
  ver('una ubicación de R160 sin plan, bloqueada', (await page.textContent('#faena-aviso')).includes('no tiene un plan'));
  await page.click('nav [data-view="senalizacion"]');
  await page.waitForTimeout(500);
  ver('«Faena del día» muestra el plan con su ATR', (await page.textContent('#pss-faenas')).includes('PSS-R160-17-1') && (await page.textContent('#pss-faenas')).includes('ATR-COAR-15'));
  await page.click('[data-plan="PSS-R160-17-1"][data-registrar="instalacion"]');
  await page.setInputFiles('#pss-galeria-input', [PNG]);
  await page.waitForTimeout(500);
  await page.click('#pss-guardar');
  await page.waitForTimeout(300);
  ver('la instalación pide las fotos mínimas', ((await page.textContent('#pss-error')) ?? '').includes('al menos 2'));
  await page.setInputFiles('#pss-galeria-input', [PNG]);
  await page.waitForTimeout(500);
  await page.click('#pss-guardar');
  await page.waitForTimeout(2000);
  ver('la instalación queda en el teléfono, pendiente (sin Dropbox aquí)', (await page.textContent('#pss-mios')).includes('Instalación · PSS-R160-17-1') && (await page.textContent('#pss-mios')).includes('Pendiente de envío'));
  ver('y la faena queda habilitada en el teléfono', (await page.textContent('#pss-faenas')).includes('Habilitada'));
  await page.click('nav [data-view="capture"]');
  await punto('R160-17');
  ver('con la instalación registrada, el parte diario de R160-17 se desbloquea', !(await page.isVisible('#faena-aviso')));
  await page.selectOption('#commune', 'CPD');
  await page.selectOption('#point', 'CPD-CHI');
  await page.waitForTimeout(200);
  ver('CPD (bajo techo) no lleva plan: no se bloquea', !(await page.isVisible('#faena-aviso')));
  // Los planes guardados caducan: una autorización anulada entretanto no puede seguir habilitando.
  await page.evaluate(f => localStorage.setItem('visionaria-faenas-v1-costa-arauco', JSON.stringify({ ...f, recibido: new Date(Date.now() - 49 * 3600 * 1000).toISOString() })), faenasPrueba(true));
  await page.selectOption('#commune', 'R160'); await punto('R160-17');
  ver('planes descargados hace más de dos días: vuelve a bloquear hasta actualizarlos', await page.isVisible('#faena-aviso') && (await page.textContent('#faena-aviso')).includes('Faena del día'));
  await page.selectOption('#commune', 'CPD'); await page.selectOption('#point', 'CPD-CHI');
  // Una faena de CPD marcada «afecta la vía» sí exige plan, ATR e instalación.
  await page.evaluate(f => { f.faenas.push({ ...f.faenas[0], plan: 'PSS-CPD-CHI-1', ubicacion: 'CPD-CHI', zona: 'CPD', tipologias: ['SG-06'], afecta_via: true }); localStorage.setItem('visionaria-faenas-v1-costa-arauco', JSON.stringify(f)); }, faenasPrueba(false));
  await page.selectOption('#point', 'CPD-CUR'); await page.selectOption('#point', 'CPD-CHI'); await page.selectOption('#activity', { index: 1 }); await page.waitForTimeout(200);
  ver('una faena de CPD marcada «afecta la vía» sí se bloquea', await page.isVisible('#faena-aviso') && (await page.textContent('#faena-aviso')).includes('PSS-CPD-CHI-1'), await page.textContent('#faena-aviso'));
  await page.selectOption('#commune', 'R160');
  await page.selectOption('#point', 'R160-18'); await page.selectOption('#activity', 'Malla de puesta a tierra');
  await page.fill('#date', '2026-12-01'); await page.dispatchEvent('#date', 'change'); await page.waitForTimeout(200);
  ver('una fecha pasada no se bloquea: se avisa que queda como diferido', (await page.textContent('#faena-aviso')).includes('diferido') && !(await page.textContent('#faena-aviso')).includes('bloqueadas'), await page.textContent('#faena-aviso'));
  ver('sin errores de JavaScript', errores.length === 0, errores.join(' | '));
  await browser.close();
}

// The «Señalización» page with a sample plan: authorization form and no closing while the signage is installed.
async function paginaSenalizacion() {
  console.log('Página «Señalización» (E5)');
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext();
  const enviadas = [];
  const plan = { plan: 'PSS-R160-17-1', version: 2, ubicacion: 'R160-17', zona: 'R160',
    datos: { tipologias: ['SG-01', 'SG-07'], km: '20+100', sentido: 'Norte', pista: 'Berma', elementos: '20 conos', banderilleros: 1, vehiculo_proteccion: true,
      ventana: { desde: '2027-04-01', hasta: '2027-04-30', horario: '21:00 a 05:00' }, empresa: 'Dictek', responsable: 'Supervisor', evaluacion: null, procedimiento: null, croquis: null, motivo: 'Trabajo nocturno' },
    versiones: [{ version: 1, por: U.gcar, registrado_en: '2027-04-01T12:00:00Z', motivo: null }, { version: 2, por: U.gcar, registrado_en: '2027-04-03T12:00:00Z', motivo: 'Trabajo nocturno' }],
    atr: [{ id: 'ATR-1', version: 2, numero: 'ATR-COAR-16', desde: '2027-04-03', hasta: '2027-04-20', folio: null, anulada: null }],
    atr_vigente: { id: 'ATR-1', version: 2, numero: 'ATR-COAR-16', desde: '2027-04-03', hasta: '2027-04-20', folio: null, anulada: null },
    estado: 'Habilitada', instalada: true, habilitada: true, cerrado: false, cierre: null,
    registros: [{ id: 'r1', clase: 'inspeccion', version_plan: 2, momento: '2027-04-05T14:00:00Z', completa: true, registrado_por: U.tcar, items: [{ item: 'Conos', estado: 'no_cumple', observacion: 'Dos caídos' }], observacion: null, gps: true, archivos: [] }],
    observaciones: [{ registro: 'r1', clase: 'inspeccion', momento: '2027-04-05T14:00:00Z', texto: 'No cumple: Conos (Dos caídos)' }] };
  await ctx.route('**/api/intranet/proyectos/costa-arauco/senalizacion', async route => {
    if (route.request().method() === 'POST') { enviadas.push(JSON.parse(route.request().postData())); return route.fulfill({ json: { ok: true, id: 'x' } }); }
    return route.fulfill({ json: { proyecto: 'Costa Arauco', generado: '2027-04-05T15:00:00Z', solicitudes: [], ubicaciones: [{ codigo: 'R160-17', zona: 'R160', nombre: 'Coronel' }],
      tipologias: { 'SG-01': 'Trabajo en berma sin afectar pistas', 'SG-07': 'Trabajo nocturno' },
      senalizacion: { hoy: '2027-04-05', zonas: ['R160', 'LPR'], tipologias: {}, planes: [plan], activos: 1, habilitadas: 1, con_observaciones: 1, atr_por_vencer: [], partes_sin_faena: [{ fecha: '2027-04-04', ubicacion: 'R160-18' }] } } });
  });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(U.gcar), domain: 'localhost', path: '/' }]);
  await page.goto(BASE + '/es/intranet/proyectos/costa-arauco/senalizacion', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  const texto = await page.textContent('body');
  ver('muestra el plan, su versión, la ATR vigente y la observación', texto.includes('PSS-R160-17-1') && texto.includes('versión 2') && texto.includes('ATR-COAR-16') && texto.includes('Dos caídos'));
  ver('avisa el parte diario sin faena habilitada', texto.includes('R160-18 el 04-04-2027'));
  ver('con la señalización instalada no ofrece cerrar sin retiro', !texto.includes('Cerrar el plan') && texto.includes('se cierra con el retiro'));
  await page.fill('input[placeholder="CAR-CL-0000"]', '');
  const f = page.locator('form:has-text("Registrar la ATR de la versión 2")');
  await f.locator('input').nth(0).fill('ATR-COAR-17');
  await f.locator('input[type="date"]').nth(0).fill('2027-04-21');
  await f.locator('input[type="date"]').nth(1).fill('2027-04-30');
  await f.locator('button[type="submit"]').click();
  await page.waitForTimeout(400);
  ver('registrar la ATR envía la solicitud de la versión vigente', JSON.stringify(enviadas[0]) === JSON.stringify({ accion: 'pss_atr', plan: 'PSS-R160-17-1', version: 2, numero: 'ATR-COAR-17', desde: '2027-04-21', hasta: '2027-04-30', folio: '' }), JSON.stringify(enviadas[0]));
  ver('sin errores de JavaScript', errores.length === 0, errores.join(' | '));
  await browser.close();
}

// Prevention in the app: incident, daily talk with signatures from the enabled list, checklist.
async function pantallaPrevencion() {
  console.log('Pantalla «Incidente · Prevención» (E4)');
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  page.on('dialog', d => d.accept());
  await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(U.externo), domain: 'localhost', path: '/' }]);
  await page.goto(BASE + '/api/evidencias/p/costa-arauco/app', { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('visionaria-personal-lista-v1-costa-arauco', JSON.stringify({ trabajadores: [
    { id: 'D-1', nombre: 'Ana Prueba', empresa: 'Dictek', cargo: 'Liniero', zonas: ['CPD'], tareas: [], vigente_hasta: '2027-06-30', estado: 'Habilitado', motivo: null },
    { id: 'D-2', nombre: 'Beto Prueba', empresa: 'Dictek', cargo: 'Liniero', zonas: ['CPD'], tareas: [], vigente_hasta: '2027-06-30', estado: 'Bloqueado', motivo: null }],
    vehiculos: [], empresas: ['Dictek'], calculado: '2027-01-05' })));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await page.click('nav [data-view="sso"]');
  await page.selectOption('#so-tipo', 'Incidente o casi accidente');
  await page.fill('#so-descripcion', 'Cae una herramienta');
  await page.click('#so-guardar');
  await page.waitForTimeout(1500);
  ver('el incidente queda en el teléfono, pendiente (sin Dropbox aquí)', (await page.textContent('#sso-mios')).includes('Incidente o casi accidente') && (await page.textContent('#sso-mios')).includes('Pendiente de envío'));
  await page.click('.sso-tabs label:nth-child(2)');
  ver('la charla ofrece solo habilitados de su empresa', (await page.textContent('#so-asistentes')).includes('Ana Prueba') && !(await page.textContent('#so-asistentes')).includes('Beto Prueba'));
  await page.click('[data-firmar="D-1"]');
  const caja = await page.locator('#so-canvas').boundingBox();
  await page.mouse.move(caja.x + 20, caja.y + 40); await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(caja.x + 20 + i * 20, caja.y + 40 + (i % 2) * 30);
  await page.mouse.up();
  await page.click('#so-firma-listo');
  await page.waitForTimeout(300);
  ver('la firma queda registrada', (await page.textContent('#so-asistentes')).includes('✓ Firmó'));
  await page.fill('#so-tema', 'Trabajo en altura');
  await page.click('#so-guardar');
  await page.waitForTimeout(1500);
  ver('la charla queda en el teléfono', (await page.textContent('#sso-mios')).includes('Charla: Trabajo en altura (1)'));
  await page.click('.sso-tabs label:nth-child(3)');
  await page.selectOption('[data-item="0"]', 'no_cumple');
  await page.click('#so-guardar');
  await page.waitForTimeout(500);
  ver('lo que no cumple pide su observación', ((await page.textContent('#so-error')) ?? '').includes('observación'));
  ver('sin errores de JavaScript', errores.length === 0, errores.join(' | '));
  await browser.close();
}

// The «Prevención» page with a sample event: measures, investigation, closing only with everything verified.
async function paginaPrevencion() {
  console.log('Página «Prevención» (E4)');
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext();
  const enviadas = [];
  await ctx.route('**/api/intranet/proyectos/costa-arauco/prevencion', async route => {
    if (route.request().method() === 'POST') { enviadas.push(JSON.parse(route.request().postData())); return route.fulfill({ json: { ok: true, id: 'x' } }); }
    return route.fulfill({ json: { proyecto: 'Costa Arauco', generado: '2027-04-12T12:00:00Z', solicitudes: [], sso: {
      dias_sin_accidentes: 7, abiertos: 1, medidas_vencidas: 1, charlas_mes: 3, verificaciones_mes: 4, no_cumple_mes: 1, hoy: '2027-04-12', tipos: [], permisos: [],
      eventos: [{ id: 'sso-inc-0002', tipo: 'Accidente sin tiempo perdido', momento: '2027-04-05T13:30:00Z', zona: 'R160', ubicacion: 'R160-05', descripcion: 'Golpe en la mano',
        testigos: 'Jefe de cuadrilla, Dictek', usuarios_via: false, empresa: 'Dictek', registrado_por: U.tcar, folio: 'CAR-CL-0007', informe_limite: '2027-04-07T13:30:00Z',
        archivos: [{ nombre: 'PREV-1.jpg', ruta: '/CAR/Nucleo/SSO/2027-04/sso-inc-0002/PREV-1.jpg' }],
        medidas: [{ medida: 'M-abc12345', descripcion: 'Amarrar herramientas', responsable: 'Supervisor', plazo: '2027-04-10', verificada: false, vencida: true }],
        medidas_pendientes: ['M-abc12345'], investigado: true, cerrado: false, acciones: [] }] } } });
  });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(U.gcar), domain: 'localhost', path: '/' }]);
  await page.goto(BASE + '/es/intranet/proyectos/costa-arauco/prevencion', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  const texto = await page.textContent('body');
  ver('muestra días sin accidentes, abiertos y medidas vencidas', texto.includes('Días sin accidentes') && texto.includes('Medidas vencidas') && texto.includes('Golpe en la mano'));
  ver('el aviso a COAR enlaza su folio', texto.includes('Aviso a COAR: CAR-CL-0007'));
  ver('no se puede cerrar con medidas sin verificar', await page.isDisabled('text=Cerrar evento') && texto.includes('Faltan medidas por verificar: M-abc12345'));
  await page.fill('input[placeholder="Cómo se verificó"]', 'Revisado en terreno');
  await page.click('text=Verificar');
  await page.waitForTimeout(400);
  ver('verificar una medida envía la solicitud', JSON.stringify(enviadas[0]) === JSON.stringify({ accion: 'sso_verificar', medida: 'M-abc12345', evidencia: 'Revisado en terreno' }), JSON.stringify(enviadas[0]));
  ver('sin errores de JavaScript', errores.length === 0, errores.join(' | '));
  await browser.close();
}

// The «Personal» screen with a sample list (as the office service publishes it): a blocked person cannot be chosen.
async function pantallaPersonal() {
  console.log('Pantalla «Personal» (E3)');
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const t = (id, nombre, estado, extra = {}) => ({ id, nombre, empresa: 'Dictek', cargo: 'Liniero', zonas: ['CPD'], tareas: ['Trabajo en altura'], vigente_hasta: '2027-06-30', estado, motivo: null, ...extra });
  await ctx.route('**/api/evidencias/p/costa-arauco/personal', route => route.fulfill({ json: { lista: {
    trabajadores: [t('D-1', 'Ana Prueba', 'Habilitado'), t('D-2', 'Beto Prueba', 'Bloqueado'), t('D-3', 'Carla Prueba', 'Por vencer', { vigente_hasta: '2027-01-10' })],
    vehiculos: [{ patente: 'ABCD12', tipo: 'Camión pluma', empresa: 'Dictek', zonas: ['CPD'], vigente_hasta: '2027-05-01', estado: 'Habilitado', motivo: null }],
    empresas: ['Dictek'], calculado: '2027-01-05', origen: { publicada: '2027-01-04' } } } }));
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(U.externo), domain: 'localhost', path: '/' }]);
  await page.goto(BASE + '/api/evidencias/p/costa-arauco/app', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await page.click('nav [data-view="personal"]');
  await page.waitForTimeout(800);
  ver('el externo tiene fija su empresa', JSON.stringify(await page.$$eval('#pa-empresa option', o => o.map(x => x.value))) === '["Dictek"]');
  ver('un bloqueado no se puede elegir', await page.isDisabled('#pa-trabajadores input[value="D-2"]') && !(await page.isDisabled('#pa-trabajadores input[value="D-1"]')));
  ver('se muestra «No habilitado», sin motivo para el externo', (await page.textContent('#pa-trabajadores')).includes('No habilitado') && !(await page.textContent('#pa-trabajadores')).includes('('));
  ver('quien está por vencer muestra su fecha', (await page.textContent('#pa-trabajadores')).includes('vence el 10-01-2027'));
  await page.check('#pa-trabajadores input[value="D-1"]');
  await page.click('#pa-guardar');
  await page.waitForTimeout(1500);
  const guardadas = await page.evaluate(() => JSON.parse(localStorage.getItem('visionaria-asistencia-v1-costa-arauco') || '[]'));
  ver('la asistencia queda en el teléfono con la ruta de su empresa', guardadas[0]?.trabajadores?.join() === 'D-1' && /\/Asistencia\/_PILOTO\/CPD\/Dictek\/[^/]+\.json$/.test(guardadas[0]?.ruta ?? ''), JSON.stringify(guardadas[0]));
  await page.click('.personal-tabs label:nth-child(3)');
  ver('la ficha de vehículos', (await page.textContent('#personal-vehiculos')).includes('ABCD12'));
  ver('sin errores de JavaScript', errores.length === 0, errores.join(' | '));
  await browser.close();
}

// The «Comunicaciones» page with a sample libro (as the office service sends it): list, traffic light, record and forms.
async function paginaComunicaciones() {
  console.log('Página «Comunicaciones»');
  const ejecutable = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch(ejecutable ? { executablePath: ejecutable } : {});
  const ctx = await browser.newContext();
  const evento = (estado, por, cuando) => ({ clase: 'estado', estado, por, registrado_en: cuando, detalle: {} });
  const folio = (o) => ({ sentido: 'saliente', tipo: 'CL', tema: 'Seguros', remitente: null, destinatarios: [], clausula: null, decision_mayor: false,
    responsable: null, origen: 'intranet', estado: 'Borrador', vencida: false, limite: null, limite_hora: null, plazo: null, plazo_notas: [],
    semaforo: 'sin_plazo', habiles_restantes: null, fecha_documento: null, registrado_por: U.gcar, registrado_en: '2027-01-05T15:00:00Z',
    corrige: null, corregido_por: null, revisar: false, fecha_efecto: null, eventos: [evento('Borrador', U.gcar, '2027-01-05T15:00:00Z')], documentos: [], ...o });
  const libro = {
    folios: [
      folio({ folio: 'CAR-CL-0001', asunto: '[SCCA 04-DS150][Costa Arauco][CL][Seguros] Entrega de pólizas · CAR-CL-0001', limite: '2027-01-08', semaforo: 'rojo', habiles_restantes: 1, plazo: { id: 'POLIZAS', base: 'cl. 19.2' } }),
      folio({ folio: 'COAR-GGCA-072/26', sentido: 'entrante', tema: 'Otro', asunto: '[SCCA 04-DS150][Costa Arauco][CL][Otro] Suscripción del contrato · autorización de subcontratistas', estado: 'Recibida',
        remitente: 'persona@costarauco.cl', revisar: true, fecha_efecto: '2026-12-24T14:41:11+00:00', origen: 'correspondencia',
        origen_mop: { tipo: 'Oficio', numero: 'ORD-123', fecha_acto: '2026-12-20', fecha_comunicacion_coar: '2026-12-24', medio: 'Carta certificada', copia: 'Sin copia', efecto: '2026-12-26' },
        documentos: [{ nombre: 'correo.msg', sha256: 'a'.repeat(64), ruta: '/CAR/Entrada/Correspondencia/correo.msg', bytes: 538112, registrado_en: '2027-01-05T15:00:00Z' }] }),
      folio({ folio: 'CAR-INT-0002', sentido: 'interno', tipo: 'INT', tema: 'Energía', asunto: '[SCCA 04-DS150][Costa Arauco][INT][Energía] Hecho: Falla energética en R160-05 · CAR-INT-0002',
        estado: 'Registrada', limite: '2027-01-12', semaforo: 'amarillo', habiles_restantes: 3, origen: 'hecho',
        registro: { id: 'h1', clase: 'hecho', registrado_por: U.tcar, zona: 'R160', ubicaciones: ['R160-05'],
          hecho: { tipo: 'Falla energética', efecto: 'plazo', inicio: '2027-01-07T11:00:00Z', termino: null, dias_estimados: 2, actividades: 'E07', testigos: null, descripcion: 'Corte de la distribuidora' } } }),
      folio({ folio: 'CAR-INT-0001', sentido: 'interno', tipo: 'INT', tema: 'Clima', asunto: '[SCCA 04-DS150][Costa Arauco][INT][Clima] Detención por viento · CAR-INT-0001', estado: 'Respondida o cerrada', semaforo: 'cerrado' }),
    ],
    solicitudes: [],
    meta: { temas: ['Contrato', 'Seguros', 'Subcontratos', 'Clima', 'Otro'], plazos: [{ id: 'POLIZAS', comunica: 'Pólizas definitivas', gatillo: 'Suscripción', base: 'cl. 19.2', unidad: 'dias_habiles' }],
      estados: { saliente: ['Borrador', 'Revisión técnica', 'Aprobación de la Dirección', 'Firma del Administrador', 'Enviada', 'Acuse', 'Respondida o cerrada'],
        entrante: ['Recibida', 'Respondida o cerrada'], interno: ['Registrada', 'Respondida o cerrada'] },
      direccion: ['otra.persona@visionaria.cl'], administrador: [U.gcar], hoy: '2027-01-07',
      origen_mop: { tipos: ['Anotación en el libro de explotación', 'Oficio', 'Resolución', 'Otro'], medios: ['En mano', 'Carta certificada', 'Correo electrónico'], copia: ['Adjunta', 'Sin copia'] } },
  };
  const enviadas = [];
  await ctx.route('**/api/intranet/proyectos/costa-arauco/comunicaciones', async route => {
    if (route.request().method() === 'POST') {
      enviadas.push(JSON.parse(route.request().postData()));
      return route.fulfill({ json: { ok: true, id: 'sol-' + enviadas.length } });
    }
    return route.fulfill({ json: { proyecto: 'Costa Arauco', email: U.gcar, generado: '2027-01-07T12:00:00Z', libro } });
  });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', e => errores.push(e.message));
  await ctx.addCookies([{ name: 'visionaria_intranet_session', value: cookie(U.gcar), domain: 'localhost', path: '/' }]);
  await page.goto(BASE + '/es/intranet/proyectos/costa-arauco/comunicaciones', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  const filas = await page.$$eval('tbody tr', t => t.map(r => r.querySelector('td')?.textContent?.trim()));
  ver('abiertas primero, la más urgente arriba; la cerrada no aparece', JSON.stringify(filas) === '["CAR-CL-0001","CAR-INT-0002","COAR-GGCA-072/26"]', JSON.stringify(filas));
  ver('el semáforo dice los días hábiles', (await page.textContent('tbody tr')).includes('1 día hábil'));
  await page.fill('input[placeholder^="Folio"]', 'subcontratistas');
  ver('la búsqueda filtra', (await page.$$('tbody tr')).length === 1);
  await page.fill('input[placeholder^="Folio"]', '');
  await page.click('tbody tr:first-child');
  const opciones = await page.$$eval('form select option', o => o.map(x => x.textContent).filter(x => !x.startsWith('Elige')));
  ver('la ficha ofrece solo los estados que corresponden (sin la aprobación de la Dirección)', opciones.includes('Firma del Administrador') && !opciones.includes('Aprobación de la Dirección') && !opciones.includes('Borrador'), JSON.stringify(opciones));
  await page.selectOption('form select', 'Firma del Administrador');
  await page.click('form button[type=submit]');
  await page.waitForTimeout(500);
  ver('cambiar estado envía la solicitud', JSON.stringify(enviadas[0]) === JSON.stringify({ accion: 'estado', folio: 'CAR-CL-0001', nuevo: 'Firma del Administrador', detalle: {} }), JSON.stringify(enviadas));
  ver('y queda «En cola» hasta que vuelva el resultado', (await page.textContent('body')).includes('En cola'));
  await page.click('tbody tr:nth-child(2)');
  ver('la ficha de un hecho muestra lo registrado en terreno', (await page.textContent('body')).includes('Hecho registrado en terreno') && (await page.textContent('body')).includes('Corte de la distribuidora'));
  await page.click('tbody tr:nth-child(3)');
  ver('una entrante sin codificación se marca para revisar', (await page.textContent('body')).includes('debe revisar su tipo y su tema'));
  ver('el origen MOP muestra las dos fechas y la falta de copia', (await page.textContent('body')).includes('comunicado por COAR el 24-12-2026') && (await page.textContent('body')).includes('Sin copia: el Administrador la pide a COAR'));
  await page.click('text=Armar expediente de este folio');
  await page.waitForTimeout(500);
  ver('el expediente de un folio se pide por la cola', JSON.stringify(enviadas.at(-1)) === JSON.stringify({ accion: 'expediente', criterio: { folio: 'COAR-GGCA-072/26' } }), JSON.stringify(enviadas.at(-1)));
  ver('el documento abre por el servidor (raíz por id)', (await page.getAttribute('a[href*="/foto?ruta="]', 'href'))?.includes(encodeURIComponent('/CAR/Entrada/Correspondencia/correo.msg')));
  await page.click('text=Registrar comunicación');
  await page.selectOption('form select >> nth=0', 'entrante');
  await page.fill('input[placeholder="GGCA-072/26"]', 'GGCA-080/27');
  await page.selectOption('form select >> nth=2', 'Contrato');
  await page.check('text=Transmite un acto del MOP');
  await page.fill('input[placeholder="Folio de la anotación u oficio"]', 'ANOT-45');
  const fechasMop = page.locator('fieldset:has(legend:text("Origen MOP")) input[type=date]');
  await fechasMop.nth(0).fill('2027-01-04');
  await fechasMop.nth(1).fill('2027-01-06');
  await page.click('text=Enviar al libro');
  await page.waitForTimeout(500);
  const alta = enviadas.find(e => e.accion === 'registrar');
  ver('el alta envía sentido, tipo, tema y número de COAR', alta?.accion === 'registrar' && alta.datos.sentido === 'entrante' && alta.datos.tipo === 'CL'
    && alta.datos.tema === 'Contrato' && alta.datos.folio_coar === 'GGCA-080/27', JSON.stringify(alta));
  ver('con su origen MOP', JSON.stringify(alta?.datos.origen_mop) === JSON.stringify({ tipo: 'Anotación en el libro de explotación', numero: 'ANOT-45', fecha_acto: '2027-01-04', fecha_comunicacion_coar: '2027-01-06', medio: 'En mano', copia: 'Sin copia' }), JSON.stringify(alta?.datos));
  await page.selectOption('form:has-text("Expediente por tema") select', 'Seguros');
  await page.click('text=Armar expediente >> nth=-1');
  await page.waitForTimeout(500);
  ver('el expediente por tema también', JSON.stringify(enviadas.at(-1)) === JSON.stringify({ accion: 'expediente', criterio: { tema: 'Seguros' } }), JSON.stringify(enviadas.at(-1)));
  ver('sin errores de JavaScript en la página', errores.length === 0, errores.join(' | '));
  await page.screenshot({ path: process.env.CAPTURA_COMUNICACIONES ?? '/dev/null', fullPage: true }).catch(() => {});

  console.log('Panel: plazos, hechos e instrucciones (E2.7)');
  await ctx.route('**/api/intranet/panel?p=costa-arauco', route => route.fulfill({ json: {
    snapshot: { generado: new Date().toISOString(), comunas: [], registros: [] }, puntos: [], telefonos: [],
    libro: { cuenta: { vencido: 1, rojo: 2, amarillo: 0, verde: 4 }, hoy: '2027-02-10',
      plazos: [{ folio: 'CAR-CL-0009', tipo: 'CL', tema: 'Seguros', limite: '2027-02-09', semaforo: 'vencido', habiles: -1, nota: null }],
      hechos: [{ folio: 'CAR-INT-0004', tipo: 'Clima', inicio: '2027-01-15', dias: 26, vence: '2027-02-14', abierto: true }],
      instrucciones: [{ folio: 'COAR-SN-20270201-abc', quien: 'COAR', forma: 'verbal', limite: '2027-02-12', semaforo: 'amarillo', habiles: 2 }],
      actosMop: [{ folio: 'COAR-GGCA-100/27', tipo: 'Resolución', fecha_acto: '2027-02-01', fecha_comunicacion: '2027-02-05', limite: null, semaforo: 'sin_plazo', falta_vencimiento: true }] },
  } }));
  await page.goto(BASE + '/es/intranet/proyectos/costa-arauco/panel', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const panelTexto = await page.textContent('body');
  ver('el panel cuenta los plazos por semáforo', panelTexto.includes('Plazos, hechos e instrucciones') && panelTexto.includes('Menos de 2 días hábiles'));
  ver('muestra el hecho frente al día 30', panelTexto.includes('Día 26 de 30 · vence el 14-02-2027'));
  ver('la instrucción verbal y el acto del MOP con sus dos fechas', panelTexto.includes('COAR · verbal') && panelTexto.includes('01-02-2027') && panelTexto.includes('05-02-2027') && panelTexto.includes('Falta el vencimiento para COAR'));
  ver('sin errores de JavaScript en el panel', errores.length === 0, errores.join(' | '));
  await browser.close();
}

// Without the root's id, CAR must not send anything: sending to the bare label would create a stray «/CAR» folder.
async function sinId() {
  console.log('CAR sin el id de su raíz');
  const c = (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/config')).json ?? {};
  ver('sin raíz ni cola: la app no envía', c.root === null && c.parteQueue === null, JSON.stringify(c));
  const foto = `${FOTOS_CAR}/CPD/CPD-CHI/E02/x.jpg`;
  ver('y no hay enlaces de subida', (await subida(U.externo, foto)).status === 403);
  ver('DPR sigue igual', (await pedir(U.tdpr, '/api/evidencias/config')).json?.root === env.EVIDENCIAS_DROPBOX_ROOT);
}

let salidaError = '';
async function conSitio(entorno, pruebas) {
  const sitio = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PUERTO)], { env: entorno, stdio: ['ignore', 'ignore', 'pipe'] });
  sitio.stderr.on('data', d => { salidaError += d; });
  try {
    await esperarServidor(sitio);
    await pruebas();
  } finally {
    sitio.kill();
    await new Promise(r => sitio.once('exit', r));
  }
}
try {
  await conSitio(env, async () => { await http(); await navegador(); await hojaTomas(); await pantallaPersonal(); await pantallaPrevencion(); await paginaPrevencion(); await pantallaFaena(); await paginaSenalizacion(); await paginaComunicaciones(); });
  const sinIdEnv = { ...env };
  delete sinIdEnv.PROYECTO_CAR_DROPBOX_ID;
  await conSitio(sinIdEnv, sinId);
  // The signage module is off until the first road-work authorization is about to be issued (ES-002 §6.5, decision 8).
  const sinSenal = { ...env };
  delete sinSenal.PROYECTO_CAR_SENALIZACION;
  await conSitio(sinSenal, async () => {
    console.log('Señalización apagada (hasta la primera autorización)');
    const cfg = (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/config')).json ?? {};
    ver('la app no recibe la cola ni la pantalla', !cfg.senalizacionQueue && (await pedir(U.tcar, '/api/evidencias/p/costa-arauco/faenas')).status === 404);
    const modulo = await (await fetch(BASE + '/api/evidencias/p/costa-arauco/assets/proyecto.mjs', { headers: { cookie: `visionaria_intranet_session=${cookie(U.tcar)}` } })).text();
    ver('ni la regla del bloqueo: el parte diario de R160 sigue como antes', modulo.includes('"senalizacion":null'), modulo.slice(0, 200));
    ver('la Intranet no tiene «Señalización»', (await pedir(U.gcar, '/api/intranet/proyectos/costa-arauco/senalizacion')).status === 404);
    ver('ni enlaces de subida a su carpeta', (await subida(U.tcar, `${RAIZ_CAR}/Nucleo/Colas/Senalizacion/_PILOTO/PSS-R160-17-1/0123abcd-0000-4000-8000-00000000000b.json`)).status === 403);
  });
} catch (error) {
  fallas++;
  console.error('ERROR', error.message, salidaError.slice(-500));
}
console.log(`\n${total - fallas} de ${total} pruebas en verde.`);
process.exit(fallas ? 1 : 0);
