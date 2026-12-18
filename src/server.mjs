import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  bearerToken,
  loadOrCreateSidecarToken,
  methodNotAllowed,
  pluginDataDir,
  readJsonBody,
  sendError,
  sendJson,
  tokensMatch,
  ManagedYoutubeBridge,
  YoutubeError,
} from "@ciacco/provider-kit";
import {
  authorizationBrowser,
  clearSpotifyAuth,
  saveSpotifyAuth,
} from "./oauth.mjs";
import { SpotifyClient, SpotifyError } from "./spotify.mjs";

const PLUGIN_ID = "spotify";
const DEFAULT_ORIGIN = "http://127.0.0.1:7400";

export function createPluginServer(options = {}) {
  const origin = options.origin || DEFAULT_ORIGIN;
  const directory = options.dataDir || pluginDataDir(PLUGIN_ID, options.env);
  const token =
    options.sidecarToken ||
    loadOrCreateSidecarToken({
      dataDir: directory,
      origin,
      pluginId: PLUGIN_ID,
      prefix: "spo",
    });
  const env = options.env || process.env;
  const client =
    options.client ||
    new SpotifyClient({ fetch: options.fetch, env, dataDir: directory });
  const youtube =
    options.youtube ||
    new ManagedYoutubeBridge({
      dataDir: directory,
      env,
      client: undefined,
    });
  const expectedHost = new URL(origin).host;
  let browserAuth = null;

  async function startAuth(clientId) {
    if (browserAuth?.state === "pending") return;
    browserAuth = { state: "pending" };
    authorizationBrowser({
      clientId,
      redirectUri:
        env.SPOTIFY_REDIRECT_URI?.trim() ||
        "http://127.0.0.1:8888/callback",
    })
      .then((auth) => {
        saveSpotifyAuth(directory, auth);
        browserAuth = { state: "done" };
      })
      .catch((error) => {
        browserAuth = {
          state: "failed",
          error:
            error instanceof Error
              ? error.message
              : "No se pudo iniciar sesión en Spotify.",
        };
      });
  }

  function authStatus() {
    if (browserAuth?.state === "pending") {
      return {
        authenticated: false,
        libraryImportAvailable: false,
        method: "oauth",
        state: "pending",
      };
    }
    if (browserAuth?.state === "failed") {
      return {
        authenticated: false,
        libraryImportAvailable: false,
        method: "oauth",
        state: "failed",
        error: browserAuth.error,
      };
    }
    if (client.hasUserAuth()) {
      return {
        authenticated: true,
        libraryImportAvailable: true,
        method: "oauth",
        state: "connected",
      };
    }
    return {
      authenticated: false,
      libraryImportAvailable: false,
      method: "oauth",
      state: "idle",
      error: "Conecta una cuenta Spotify Free o Premium con una app propia de Spotify for Developers para importar biblioteca. No se usan cookies.",
    };
  }

  const server = createHttpServer(async (request, response) => {
    try {
      if (request.headers.host !== expectedHost) {
        sendError(response, 403, "invalid_host", "Host no permitido");
        return;
      }
      const url = new URL(request.url || "/", origin);
      const method = request.method || "GET";
      const presented = bearerToken(request);
      const configuredClientId =
        presented && !tokensMatch(presented, token) && /^[a-f0-9]{32}$/i.test(presented)
          ? presented
          : null;
      const activeClientId = configuredClientId || env.SPOTIFY_CLIENT_ID?.trim() || "";
      client.clientIdOverride = configuredClientId;
      if (url.pathname === "/v1/health") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(response, 200, { status: client.configured() ? "ok" : "degraded" });
        return;
      }
      if (!tokensMatch(presented, token) && !configuredClientId) {
        sendError(response, 401, "invalid_token", "Credencial del sidecar inválida");
        return;
      }
      if (url.pathname === "/v1/search") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(response, 200, await client.search(
          url.searchParams.get("q"),
          url.searchParams.get("kind") || "all",
          url.searchParams.get("page") || 0,
        ));
        return;
      }
      if (url.pathname === "/v1/auth/status") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(response, 200, authStatus());
        return;
      }
      if (url.pathname === "/v1/auth/device") {
        if (method !== "POST") return methodNotAllowed(response, "POST");
        await readJsonBody(request).catch(() => ({}));
        if (client.hasUserAuth()) {
          sendJson(response, 200, authStatus());
          return;
        }
        if (browserAuth?.state === "failed") browserAuth = null;
        await startAuth(activeClientId);
        sendJson(response, 200, authStatus());
        return;
      }
      if (url.pathname === "/v1/auth/logout") {
        if (method !== "POST") return methodNotAllowed(response, "POST");
        await readJsonBody(request).catch(() => ({}));
        clearSpotifyAuth(directory);
        browserAuth = null;
        sendJson(response, 200, authStatus());
        return;
      }
      if (url.pathname === "/v1/user/playlists") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(
          response,
          200,
          await client.listUserPlaylists(url.searchParams.get("page") || 0),
        );
        return;
      }
      if (url.pathname === "/v1/user/likes") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(
          response,
          200,
          await client.getLikes(url.searchParams.get("page") || 0),
        );
        return;
      }
      if (url.pathname === "/v1/user/subscriptions") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(
          response,
          200,
          await client.getSubscriptions(url.searchParams.get("page") || 0),
        );
        return;
      }
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      if (parts.length === 3 && parts[0] === "v1" && parts[1] === "albums") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(response, 200, await client.getAlbum(parts[2]));
        return;
      }
      if (parts.length === 3 && parts[0] === "v1" && parts[1] === "playlists") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(response, 200, await client.getPlaylist(parts[2]));
        return;
      }
      if (parts.length === 3 && parts[0] === "v1" && parts[1] === "artists") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(response, 200, await client.getArtist(parts[2]));
        return;
      }
      if (url.pathname === "/v1/streams/resolve") {
        if (method !== "POST") return methodNotAllowed(response, "POST");
        const body = await readJsonBody(request);
        const remoteId = String(body?.remoteId || "").trim();
        const quality = body?.quality == null ? null : String(body.quality);
        if (!remoteId) {
          sendError(response, 400, "invalid_argument", "Falta remoteId de la pista Spotify.");
          return;
        }
        const track = await client.getTrack(remoteId);
        sendJson(response, 200, await youtube.resolveTrack(track, quality));
        return;
      }
      sendError(response, 501, "not_implemented", "Operación no disponible en Spotify.");
    } catch (error) {
      if (response.headersSent) return response.destroy();
      if (error instanceof SpotifyError || error instanceof YoutubeError) {
        sendError(response, error.status, error.code, error.message);
      } else {
        sendError(response, 500, "internal_error", "No se pudo completar la operación en Spotify");
      }
    }
  });
  server.on("close", () => {
    Promise.resolve(youtube.close?.()).catch(() => {});
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const origin = DEFAULT_ORIGIN;
  const directory = pluginDataDir(PLUGIN_ID);
  const token = loadOrCreateSidecarToken({
    dataDir: directory,
    origin,
    pluginId: PLUGIN_ID,
    prefix: "spo",
  });
  const server = createPluginServer({ origin, dataDir: directory, sidecarToken: token });
  const port = new URL(origin).port;
  server.on("error", (error) => {
    console.error(`No se pudo iniciar Spotify: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(Number(port), "127.0.0.1", () => console.log(`Plugin Spotify escuchando en ${origin}`));
}
