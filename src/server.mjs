import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  bearerToken,
  loadOrCreateSidecarToken,
  methodNotAllowed,
  pluginDataDir,
  sendError,
  sendJson,
  tokensMatch,
} from "@ciacco/provider-kit";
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
  const client = options.client || new SpotifyClient({ fetch: options.fetch, env: options.env });
  const expectedHost = new URL(origin).host;
  return createHttpServer(async (request, response) => {
    try {
      if (request.headers.host !== expectedHost) {
        sendError(response, 403, "invalid_host", "Host no permitido");
        return;
      }
      const url = new URL(request.url || "/", origin);
      const method = request.method || "GET";
      if (url.pathname === "/v1/health") {
        if (method !== "GET") return methodNotAllowed(response, "GET");
        sendJson(response, 200, { status: client.configured() ? "ok" : "degraded" });
        return;
      }
      if (!tokensMatch(bearerToken(request), token)) {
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
        sendJson(response, 200, {
          authenticated: false,
          libraryImportAvailable: false,
          method: "oauth",
          state: "idle",
          error: "Cuenta Spotify pendiente: la siguiente iteración añadirá OAuth PKCE y el motor librespot/Premium.",
        });
        return;
      }
      sendError(response, 501, "not_implemented", "Spotify audio se añadirá con el motor librespot/Premium.");
    } catch (error) {
      if (response.headersSent) return response.destroy();
      if (error instanceof SpotifyError) {
        sendError(response, error.status, error.code, error.message);
      } else {
        sendError(response, 500, "internal_error", "No se pudo completar la operación en Spotify");
      }
    }
  });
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
