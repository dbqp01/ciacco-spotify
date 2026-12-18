# Spotify para Ciacco

Sidecar HTTP comunitario para Ciacco. No es una integración oficial de Spotify.
La prioridad de esta versión es importar la biblioteca del usuario y reproducir
canciones completas con una cuenta Free, sin previews y sin pedir cookies
manualmente.

## Qué funciona en 0.1.1

- Catálogo y búsqueda mediante Spotify Web API.
- OAuth PKCE con una app propia de Spotify for Developers. El usuario inicia
  sesión en una ventana temporal del navegador; el callback es
  `http://127.0.0.1:8888/callback`.
- Importación de Me gusta, playlists y artistas seguidos con cuentas Spotify
  Free o Premium. Los álbumes también se pueden abrir y listar.
- Audio completo en modo Free: busca una coincidencia estricta por título,
  artista y duración en YouTube Music, comprueba que no sea otra versión y
  devuelve un proxy local `Range`/`206`. El cliente muestra que el audio es una
  coincidencia de YouTube Music, no un FLAC nativo de Spotify.
- El catálogo de Spotify instala tres artefactos verificados: el sidecar de
  Spotify, `ciacco-ytm-bridge.exe` y `yt-dlp.exe`. Spotify reutiliza el bridge
  de YouTube Music que ya esté ejecutándose o arranca una instancia privada en
  un puerto libre. No hay que configurar otra URL ni copiar cookies.
- Si la coincidencia no es segura, se devuelve `not_available`; nunca se
  reproduce una pista distinta ni una preview de 30 segundos como canción
  completa.

## Cuenta y calidad

| Función | Cuenta necesaria | Plan | Audio |
|---|---|---|---|
| Buscar catálogo | No necesariamente | — | Web API con Client ID + Client Secret, o sesión conectada |
| Importar Me gusta, playlists y artistas | Sí | Free o Premium | Metadatos de Spotify; OAuth PKCE sin cookies manuales |
| Reproducir completo en modo Free | Sí para la sesión, o credenciales de app para catálogo anónimo | Free o Premium | Coincidencia en YouTube Music; Opus/AAC completo, no lossless |
| FLAC nativo de Spotify | Sí | Premium | Pendiente: librespot todavía no forma parte de 0.1.1 |

No se usa la API de previews. `lossless` queda en `false` porque el modo Free
no entrega el audio nativo de Spotify. El modo Premium nativo se añadirá como
motor separado para no presentar una coincidencia de YouTube como FLAC de
Spotify.

## Configuración

La app se registra gratis en Spotify for Developers. Para importar biblioteca
basta el Client ID; para búsqueda anónima sin sesión se necesita también el
Client Secret. El callback debe estar registrado como
`http://127.0.0.1:8888/callback`.

```powershell
$env:SPOTIFY_CLIENT_ID = "..."
$env:SPOTIFY_CLIENT_SECRET = "..." # opcional si se conecta una cuenta
npm start
```

El Client ID también se puede guardar en **Configurar → Client ID de tu app**.
Los secretos se leen del entorno o de la configuración privada del sidecar y no
se escriben en Git.

Para usar un bridge de YouTube Music ya iniciado pueden definirse
`SPOTIFY_YTM_URL` y `SPOTIFY_YTM_TOKEN`. En la instalación normal desde el
catálogo no hace falta: Spotify localiza el sidecar hermano o arranca el
ejecutable incluido.

## Arquitectura

```text
Ciacco -> /v1/* Spotify sidecar -> Spotify Web API (catálogo/biblioteca)
                              \-> YouTube Music bridge (audio completo Free)
```

El emparejamiento y el arranque del bridge viven en
`@ciacco/provider-kit`, compartidos con el conector de Apple Music. El motor no
guarda URLs firmadas en la biblioteca; resuelve cada pista al reproducir.

## Pruebas

```powershell
npm run check
npm test
bun build src/server.mjs --compile --outfile dist/ciacco-spotify.exe
```

Las pruebas cubren el contrato HTTP, la coincidencia estricta, el rechazo de
versiones y duraciones incompatibles, el proxy de resolución y el reuso de una
coincidencia ya verificada. La reproducción real con una cuenta y la clave de
audio Premium de librespot requieren credenciales del usuario.

## Licencia

MIT. El bridge de YouTube Music se distribuye como proceso separado bajo
GPL-3.0-or-later desde su propio repositorio.
