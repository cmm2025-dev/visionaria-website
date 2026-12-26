"""Cliente mínimo de Dropbox (API v2) con la app de la empresa. Solo conexiones salientes.

Alias de carpetas (PARTE_DROPBOX_ALIAS): «/Proyectos/2026-DPR-ANF_OPERACIONES=id:Wx3r…», varios separados por «;».
Toda ruta que empiece con la de la izquierda se envía a Dropbox relativa al identificador fijo de esa carpeta, que no
cambia si se renombra o se mueve. Así las rutas configuradas (comunas.json, .env, proyecto.json) siguen sirviendo
después de renombrar la carpeta, sin tocarlas.

Rutas prohibidas (PARTE_RUTAS_PROHIBIDAS): carpetas que el servicio nunca lee ni escribe, varias separadas por «;». En
Costa Arauco, la Sala y Operaciones. Cualquier operación sobre ellas falla antes de llegar a Dropbox, aunque una ruta de
la configuración apunte ahí por error.

Solo dentro (PARTE_SOLO_DENTRO): si se define, el servicio no opera fuera de esas carpetas (Costa Arauco: /CAR, la
carpeta de la app). Solo lectura (PARTE_SOLO_LECTURA): carpetas que el servicio lee pero nunca modifica (Costa Arauco:
/CAR/Entrada, lo que publica el equipo). Las rutas que devuelve Dropbox, con el nombre real de la carpeta, se traducen
de vuelta a la etiqueta del alias antes de revisarlas."""
import json
import os
import urllib.error
import urllib.parse
import urllib.request


class RutaProhibida(RuntimeError):
    pass


# Lo que solo lee en Dropbox; cualquier otra llamada se trata como escritura.
LECTURAS = {'files/get_metadata', 'files/list_folder', 'files/list_folder/continue', 'files/download', 'files/get_temporary_link'}


def prohibidas_desde(texto):
    return [r.strip().rstrip('/').lower() for r in texto.split(';') if r.strip().startswith('/')]


def es_prohibida(ruta, prohibidas):
    if not isinstance(ruta, str):
        return False
    bajo = ruta.rstrip('/').lower()
    return any(bajo == p or bajo.startswith(p + '/') for p in prohibidas)


class DropboxError(Exception):
    def __init__(self, estado, cuerpo):
        super().__init__('Dropbox respondió %s: %s' % (estado, cuerpo[:300]))
        self.estado, self.cuerpo = estado, cuerpo

    def es(self, texto):
        return self.estado == 409 and texto in self.cuerpo


def alias_desde(texto):
    """[(ruta en minúsculas, identificador)], de la más larga a la más corta."""
    pares = []
    for parte in texto.split(';'):
        ruta, _, ident = parte.strip().partition('=')
        ruta, ident = ruta.strip().rstrip('/'), ident.strip()
        if ruta.startswith('/') and ident.startswith('id:'):
            pares.append((ruta.lower(), ident))
    return sorted(pares, key=lambda p: -len(p[0]))


def resolver(ruta, alias):
    """La ruta tal cual, o relativa al identificador de la carpeta si empieza con una ruta con alias."""
    if not isinstance(ruta, str):
        return ruta
    bajo = ruta.lower()
    for prefijo, ident in alias:
        if bajo == prefijo:
            return ident
        if bajo.startswith(prefijo + '/'):
            return ident + ruta[len(prefijo):]
    return ruta


class Dropbox:
    def __init__(self, key=None, secret=None, refresh=None):
        self.key = key or os.environ.get('DROPBOX_APP_KEY')
        self.secret = secret or os.environ.get('DROPBOX_APP_SECRET')
        self.refresh = refresh or os.environ.get('DROPBOX_REFRESH_TOKEN')
        if not (self.key and self.secret and self.refresh):
            raise RuntimeError('Faltan DROPBOX_APP_KEY, DROPBOX_APP_SECRET o DROPBOX_REFRESH_TOKEN.')
        self.token = None
        self.raiz = None
        self.alias = alias_desde(os.environ.get('PARTE_DROPBOX_ALIAS', ''))
        self.prohibidas = prohibidas_desde(os.environ.get('PARTE_RUTAS_PROHIBIDAS', ''))
        self.solo_dentro = prohibidas_desde(os.environ.get('PARTE_SOLO_DENTRO', ''))
        self.solo_lectura = prohibidas_desde(os.environ.get('PARTE_SOLO_LECTURA', ''))
        self._reales = {}    # etiqueta del alias → ruta real de su carpeta, en minúsculas
        self._alias_revisados = not self.alias

    def _revisar_alias(self):
        """Un alias apunta a un identificador, que puede estar en cualquier parte: antes de la primera operación se
        revisa dónde está cada uno de verdad, y si cae en una carpeta prohibida no se hace nada."""
        if self._alias_revisados:
            return
        self._alias_revisados = True
        for prefijo, ident in self.alias:
            try:
                real = self.rpc('files/get_metadata', {'path': ident}).get('path_display', '')
            except Exception:
                self._alias_revisados = False
                raise
            if es_prohibida(real, self.prohibidas):
                self._alias_revisados = False
                raise RutaProhibida('El alias %s apunta a una carpeta prohibida: %s' % (prefijo, real))
            self._reales[prefijo] = real.rstrip('/').lower()

    def logica(self, ruta):
        """La ruta con la etiqueta del alias: deshace la traducción a «id:…» y el nombre real que devuelve Dropbox."""
        if not isinstance(ruta, str):
            return ruta
        bajo = ruta.lower()
        for prefijo, ident in self.alias:
            for origen in (ident.lower(), self._reales.get(prefijo)):
                if origen and (bajo == origen or bajo.startswith(origen + '/')):
                    return prefijo + ruta[len(origen):]
        return ruta

    def vigilar(self, *rutas, escritura=False):
        self._revisar_alias()
        for ruta in rutas:
            if not isinstance(ruta, str):
                continue
            # Los candados comparan prefijos: una ruta con «..» los saltaría si Dropbox la resolviera.
            if any(p in ('.', '..') for p in ruta.split('/')):
                raise RutaProhibida('Ruta con «..»: %s' % ruta)
            if es_prohibida(ruta, self.prohibidas):
                raise RutaProhibida('Ruta prohibida (PARTE_RUTAS_PROHIBIDAS): %s' % ruta)
            logica = self.logica(ruta)
            if self.solo_dentro and not es_prohibida(logica, self.solo_dentro) and not any(
                    ident.lower() == ruta.lower() for _, ident in self.alias):
                raise RutaProhibida('Fuera de la carpeta de la app (PARTE_SOLO_DENTRO): %s' % ruta)
            if escritura and es_prohibida(logica, self.solo_lectura):
                raise RutaProhibida('Carpeta de solo lectura (PARTE_SOLO_LECTURA): %s' % ruta)

    def _pedir(self, url, datos, cabeceras):
        req = urllib.request.Request(url, data=datos, headers=cabeceras, method='POST')
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                return resp.read(), dict(resp.headers)
        except urllib.error.HTTPError as e:
            raise DropboxError(e.code, e.read().decode('utf-8', 'replace'))

    def _token(self):
        if not self.token:
            datos = urllib.parse.urlencode({'grant_type': 'refresh_token', 'refresh_token': self.refresh,
                                            'client_id': self.key, 'client_secret': self.secret}).encode()
            cuerpo, _ = self._pedir('https://api.dropboxapi.com/oauth2/token', datos,
                                    {'Content-Type': 'application/x-www-form-urlencoded'})
            self.token = json.loads(cuerpo)['access_token']
            cuenta, _ = self._pedir('https://api.dropboxapi.com/2/users/get_current_account', None,
                                    {'Authorization': 'Bearer ' + self.token})
            self.raiz = json.loads(cuenta)['root_info']['root_namespace_id']
        return self.token

    def _cabeceras(self, extra):
        c = {'Authorization': 'Bearer ' + self._token(),
             'Dropbox-API-Path-Root': json.dumps({'.tag': 'root', 'root': self.raiz})}
        c.update(extra)
        return c

    def _con_reintento(self, fn):
        try:
            return fn()
        except DropboxError as e:
            if e.estado != 401:
                raise
            self.token = None  # el token de acceso caducó: se pide otro y se repite una vez
            return fn()

    def resolver(self, ruta):
        return resolver(ruta, self.alias)

    def rpc(self, ruta, cuerpo):
        self.vigilar(*(cuerpo.get(k) for k in ('path', 'from_path', 'to_path')),
                     (cuerpo.get('commit_info') or {}).get('path') if isinstance(cuerpo.get('commit_info'), dict) else None,
                     escritura=ruta not in LECTURAS)
        cuerpo = {k: self.resolver(v) if k in ('path', 'from_path', 'to_path') else v for k, v in cuerpo.items()}
        if isinstance(cuerpo.get('commit_info'), dict):
            cuerpo['commit_info'] = {**cuerpo['commit_info'], 'path': self.resolver(cuerpo['commit_info'].get('path'))}
        def ir():
            datos, _ = self._pedir('https://api.dropboxapi.com/2/' + ruta, json.dumps(cuerpo).encode(),
                                   self._cabeceras({'Content-Type': 'application/json'}))
            return json.loads(datos) if datos else {}
        return self._con_reintento(ir)

    def metadata(self, ruta):
        return self.rpc('files/get_metadata', {'path': ruta})

    def descargar(self, ruta):
        self.vigilar(ruta)

        def ir():
            datos, cab = self._pedir('https://content.dropboxapi.com/2/files/download', b'',
                                     self._cabeceras({'Dropbox-API-Arg': json.dumps({'path': self.resolver(ruta)}),
                                                      'Content-Type': 'text/plain'}))
            meta = {k.lower(): v for k, v in cab.items()}['dropbox-api-result']
            return datos, json.loads(meta)
        return self._con_reintento(ir)

    def subir(self, ruta, datos, modo='add', sobrescribir=False):
        """modo: 'add' (falla si existe), 'overwrite', o {'.tag':'update','update':rev} (falla si cambió)."""
        self.vigilar(ruta, escritura=True)
        arg = {'path': self.resolver(ruta), 'mode': modo, 'autorename': False, 'mute': True, 'strict_conflict': not sobrescribir}

        def ir():
            cuerpo, _ = self._pedir('https://content.dropboxapi.com/2/files/upload', datos,
                                    self._cabeceras({'Dropbox-API-Arg': json.dumps(arg),
                                                     'Content-Type': 'application/octet-stream'}))
            return json.loads(cuerpo)
        return self._con_reintento(ir)

    def listar(self, carpeta, recursivo=False):
        r = self.rpc('files/list_folder', {'path': carpeta, 'recursive': bool(recursivo)})
        entradas = r['entries']
        while r.get('has_more'):
            r = self.rpc('files/list_folder/continue', {'cursor': r['cursor']})
            entradas += r['entries']
        return entradas

    def copiar(self, origen, destino):
        """Copia dentro de Dropbox (sin descargar): el origen solo se lee, el destino se escribe."""
        self.vigilar(origen)
        self.vigilar(destino, escritura=True)

        def ir():
            datos, _ = self._pedir('https://api.dropboxapi.com/2/files/copy_v2',
                                   json.dumps({'from_path': self.resolver(origen), 'to_path': self.resolver(destino), 'autorename': False}).encode(),
                                   self._cabeceras({'Content-Type': 'application/json'}))
            return json.loads(datos) if datos else {}
        return self._con_reintento(ir)

    def mover(self, origen, destino):
        return self.rpc('files/move_v2', {'from_path': origen, 'to_path': destino, 'autorename': True})
