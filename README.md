# Spotify para Ciacco

Repositorio externo de iteración. La prioridad es importar la biblioteca del
usuario (Me gusta, playlists, álbumes y artistas seguidos) con Spotify Web API;
el audio completo tiene dos modos separados (Free compatible y Premium nativo).

## Estado de la primera iteración

- Node 22+, sin dependencias de ejecución.
- `GET /v1/health`, `GET /v1/search` y OAuth PKCE con callback loopback para
  importar Me gusta, playlists y artistas seguidos. El catálogo anónimo usa
  client credentials; la cuenta Free puede autorizar la importación.
- No guarda URLs de audio ni usa previews.
- La UI puede instalar este plugin como HTTP local; el campo de audio todavía
  devuelve `501 not_implemented` hasta integrar el motor.

Para arrancarlo:

```powershell
$env:SPOTIFY_CLIENT_ID = "..."
$env:SPOTIFY_CLIENT_SECRET = "..." # opcional si sólo vas a usar OAuth/importación
npm start
```

También puedes pegar el Client ID en **Configurar → Client ID de tu app de
Spotify for Developers** y pulsar **Conectar cuenta**; la importación usa OAuth
PKCE y no necesita Client Secret. Para búsqueda anónima sin cuenta sí se
necesita Client Secret o una sesión OAuth válida. El callback debe estar
registrado en la app de Spotify como `http://127.0.0.1:8888/callback`.

La aplicación se registra gratis en Spotify for Developers; las credenciales
se leen del entorno y no se escriben en el repo.

## Cuenta gratuita y Premium

Spotify Web API permite leer catálogo y, con OAuth PKCE, la biblioteca de una
cuenta Free o Premium. La importación de Me gusta, playlists, álbumes y artistas
seguidos no necesita Premium; sólo necesita que el usuario autorice la app de
Spotify for Developers. Esa será la primera función de cuenta del repo.

Para **audio nativo de Spotify**, librespot sólo admite Premium. Spotify Free no
expone una API abierta de streaming completo: su reproductor web usa DRM y
anuncios/shuffle. Por eso habrá dos modos explícitos:

| Modo | Cuenta | Fuente del audio | Uso |
|---|---|---|---|
| `free` | Spotify Free o Premium | Coincidencia en YouTube/YouTube Music, etiquetada como tal | Reproducir la duración completa sin anuncios de Spotify; no es audio nativo de Spotify |
| `premium` | Spotify Premium | librespot | Audio nativo de Spotify, con el límite actual de claves explicado abajo |

En ningún modo se devuelve una preview de 30 s como si fuera una pista completa.
Si `free` no encuentra una coincidencia razonable, debe fallar o pedir confirmar
la coincidencia; no debe inventar que es la misma grabación.

## Decisión para audio nativo

Spotify no entrega audio por la Web API. La vía estándar abierta es
[librespot](https://github.com/librespot-org/librespot), que habla el protocolo
de Spotify y descarga/descifra el audio en un proceso externo. Es un proyecto
MIT, pero hay dos restricciones importantes:

1. **librespot sólo funciona con Spotify Premium**; no pretende soportar cuentas
   gratuitas, anuncios ni saltos limitados. Para Free se usará el modo `free`
   con una fuente alterna coincidente, nunca presentada como FLAC de Spotify.
2. En 2026 librespot advierte que Spotify cambió la entrega de claves de audio y
   algunas cuentas creadas después de un corte pueden fallar con
   `audio key error 0 1`, sin workaround conocido todavía.

Por eso la integración se hará como sidecar/motor externo y no dentro de
`ciacco-core`:

```text
Ciacco -> /v1/* adaptador Spotify -> librespot (Premium) -> audio
                                  \-> Spotify Web API (catálogo/OAuth)
```

La búsqueda y la biblioteca podrán avanzar aunque el motor de audio tenga un
bloqueo temporal. No se usará un preview de 30 s como si fuera una canción
completa.

## Proyectos que ya mantienen la parte frágil

- [devgianlu/go-librespot](https://github.com/devgianlu/go-librespot) (GPL-3.0,
  activo): implementación en Go con API REST/WebSocket, auth por
  `device_auth`/código, backend `pipe` y reintentos cuando Spotify rechaza
  claves de audio. Es mejor candidato para un sidecar que invocar el CLI de
  librespot directamente, aunque sigue exigiendo Premium.
- [Lelonio/Square](https://github.com/Lelonio/Square) (GPL-3.0, activo): cliente
  Android que mantiene dos motores, librespot y Spotify Web Playback SDK. El
  segundo sirve para cuentas Premium a las que Spotify les rechaza las claves
  de audio y usa una app de desarrollador propia. Es la prueba de que el
  problema tiene un camino oficial de respaldo, pero no es un motor para
  cuentas Free ni existe todavía como sidecar HTTP directo.
- [Spotube](https://github.com/KRTirtho/spotube) y
  [spotDL](https://github.com/spotDL/spotify-downloader): usan metadatos de
  Spotify y audio de YouTube/YouTube Music. Funcionan con cuentas Free, pero
  deben etiquetar que el audio no viene de Spotify.

No hay un repo activo que ofrezca audio nativo de Spotify con cuentas Free:
los clientes librespot son Premium-only y Spotify Web Playback SDK también
requiere Premium. Para Free, el modo `free` con YouTube/YouTube Music es la
solución mantenible; el modo `premium` puede apoyarse en go-librespot y, si
Spotify rechaza la clave, informar o delegar al fallback Web Playback SDK en
lugar de volver a una preview.

## Plan de iteraciones

1. Catálogo Web API, health y pruebas de contrato.
2. OAuth PKCE con navegador del sistema, sin cookies manuales, e importación de
   Me gusta, playlists, álbumes y artistas seguidos. Debe funcionar con cuenta
   Free.
3. Probe de librespot en un proceso aislado: versión, login Premium, prueba de
   clave de audio y detección de `audio key error 0 1`.
4. Modo `free`: búsqueda/coincidencia en YouTube o YouTube Music, proxy local
   con `Range`/`206`, caché y etiqueta de procedencia.
5. Modo `premium`: proxy de audio nativo con librespot y descarga completa.
6. Pruebas reales con Free y Premium; documentar exactamente qué nivel de
   cuenta funciona y cuál no.

## Alternativa

`spotDL`/`spotube` pueden descargar una coincidencia desde YouTube usando sólo
metadatos de Spotify. No son audio nativo de Spotify: si se usan, el plugin
debe etiquetar la fuente real y no presentarlos como FLAC de Spotify. Esa vía
queda como respaldo, no como implementación principal.

## Licencia

MIT. No es una integración oficial de Spotify; las credenciales de la app y la
cuenta pertenecen al usuario.
