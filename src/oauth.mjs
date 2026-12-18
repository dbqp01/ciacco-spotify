import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { writePrivateAtomic } from "@ciacco/provider-kit/runtime";

const AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const DEFAULT_REDIRECT = "http://127.0.0.1:8888/callback";
const SCOPES = [
  "user-library-read",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-follow-read",
];

export function createPkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function openBrowser(url) {
  const child =
    process.platform === "win32"
      ? spawn("explorer.exe", [url], { detached: true, stdio: "ignore" })
      : process.platform === "darwin"
        ? spawn("open", [url], { detached: true, stdio: "ignore" })
        : spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
  child.unref?.();
}

async function exchangeCode(clientId, redirectUri, code, verifier) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    throw new Error("Spotify no aceptó el código OAuth.");
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token || "",
    expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000,
  };
}

export async function authorizationBrowser({
  clientId,
  redirectUri = DEFAULT_REDIRECT,
  timeoutMs = 300_000,
}) {
  if (!clientId) throw new Error("Falta SPOTIFY_CLIENT_ID para OAuth PKCE.");
  const redirect = new URL(redirectUri);
  if (
    redirect.protocol !== "http:" ||
    redirect.hostname !== "127.0.0.1" ||
    !redirect.port
  ) {
    throw new Error("El callback OAuth debe ser http://127.0.0.1:<puerto>/callback");
  }
  const { verifier, challenge } = createPkce();
  const state = randomBytes(16).toString("hex");
  const authorize = new URL(AUTHORIZE_URL);
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("scope", SCOPES.join(" "));
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");

  const code = await new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const incoming = new URL(request.url || "/", redirectUri);
      if (incoming.pathname !== redirect.pathname) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("No encontrado");
        return;
      }
      if (incoming.searchParams.get("state") !== state) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Estado OAuth inválido");
        return;
      }
      const error = incoming.searchParams.get("error");
      if (error) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Spotify rechazó la autorización.");
        reject(new Error(`Spotify OAuth: ${error}`));
        return;
      }
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(
        "<!doctype html><meta charset=\"utf-8\"><title>Ciacco</title><p>Autorización completada. Ya puedes cerrar esta ventana.</p>",
      );
      server.close();
      resolve(incoming.searchParams.get("code") || "");
    });
    server.once("error", reject);
    server.listen(Number(redirect.port), "127.0.0.1", () => {
      openBrowser(authorize.toString());
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("La autorización de Spotify agotó el tiempo."));
    }, timeoutMs);
    server.once("close", () => clearTimeout(timer));
  });
  if (!code) throw new Error("Spotify no devolvió un código OAuth.");
  return exchangeCode(clientId, redirectUri, code, verifier);
}

export function saveSpotifyAuth(dataDir, auth) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writePrivateAtomic(
    path.join(dataDir, "auth.json"),
    `${JSON.stringify(auth, null, 2)}\n`,
  );
}

export function loadSpotifyAuth(dataDir) {
  try {
    const stat = fs.statSync(path.join(dataDir, "auth.json"));
    if (!stat.isFile() || stat.size > 64 * 1024) return null;
    return JSON.parse(fs.readFileSync(path.join(dataDir, "auth.json"), "utf8"));
  } catch {
    return null;
  }
}

export function clearSpotifyAuth(dataDir) {
  const file = path.join(dataDir, "auth.json");
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

export async function refreshSpotifyAuth(clientId, auth) {
  if (!auth?.refreshToken) return null;
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
      client_id: clientId,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) return null;
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token || auth.refreshToken,
    expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000,
  };
}
