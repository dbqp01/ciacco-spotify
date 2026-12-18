import {
  clearSpotifyAuth,
  loadSpotifyAuth,
  refreshSpotifyAuth,
  saveSpotifyAuth,
} from "./oauth.mjs";

const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API_BASE = "https://api.spotify.com/v1";
const USER_AGENT = "Ciacco-Spotify-Sidecar/0.0.1";
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 25;

export class SpotifyError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "SpotifyError";
    this.status = status;
    this.code = code;
  }
}

function invalid(message) {
  return new SpotifyError(400, "invalid_argument", message);
}

function authRequired(message = "Conecta una cuenta Spotify para importar tu biblioteca.") {
  return new SpotifyError(401, "auth_required", message);
}

function requiredId(value, kind = "recurso") {
  const id = String(value ?? "").trim();
  if (!/^[A-Za-z0-9]{1,80}$/.test(id)) {
    throw invalid(`El identificador de ${kind} no es válido`);
  }
  return id;
}

function pageNumber(value) {
  const page = Number(value ?? 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100_000) {
    throw invalid("La página debe ser un entero no negativo");
  }
  return page;
}

function firstImage(images) {
  if (!Array.isArray(images)) return undefined;
  const image = images.find((entry) => typeof entry?.url === "string");
  return image?.url;
}

function artistsOf(item) {
  const values = Array.isArray(item?.artists) ? item.artists : [item?.artist];
  return [
    ...new Set(
      values.map((artist) => String(artist?.name || "").trim()).filter(Boolean),
    ),
  ];
}

export function mapTrack(track) {
  const id = String(track?.id ?? "").trim();
  if (!id) return null;
  const mapped = {
    kind: "track",
    remoteId: id,
    title: String(track.name || "").trim(),
    artists: artistsOf(track),
    album: String(track.album?.name || "").trim(),
    durationMs: Math.max(0, Number(track.duration_ms || 0)),
    lossless: false,
  };
  const artwork = firstImage(track.album?.images);
  if (artwork) mapped.artworkUrl = artwork;
  return mapped;
}

export function mapAlbum(album) {
  const id = String(album?.id ?? "").trim();
  if (!id) return null;
  const mapped = {
    kind: "album",
    remoteId: id,
    title: String(album.name || "").trim(),
    artists: artistsOf(album),
  };
  const year = /^(\d{4})/.exec(String(album.release_date || ""))?.[1];
  if (year) mapped.year = Number(year);
  const artwork = firstImage(album.images);
  if (artwork) mapped.artworkUrl = artwork;
  return mapped;
}

export function mapArtist(artist) {
  const id = String(artist?.id ?? "").trim();
  if (!id) return null;
  const mapped = {
    kind: "artist",
    remoteId: id,
    name: String(artist.name || "").trim(),
  };
  const artwork = firstImage(artist.images);
  if (artwork) mapped.artworkUrl = artwork;
  const followers = Number(artist.followers?.total);
  if (Number.isFinite(followers) && followers >= 0) {
    mapped.subscriberCount = followers;
  }
  return mapped;
}

export function mapPlaylist(playlist) {
  const id = String(playlist?.id ?? "").trim();
  if (!id) return null;
  const mapped = {
    kind: "playlist",
    remoteId: id,
    title: String(playlist.name || "").trim(),
  };
  const count = Number(playlist.tracks?.total);
  if (Number.isFinite(count) && count >= 0) mapped.trackCount = count;
  const artwork = firstImage(playlist.images);
  if (artwork) mapped.artworkUrl = artwork;
  return mapped;
}

async function readJson(response, maxBytes = MAX_JSON_BYTES) {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) {
    await response.body?.cancel();
    throw new SpotifyError(502, "response_too_large", "Respuesta de Spotify demasiado grande");
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new SpotifyError(502, "response_too_large", "Respuesta de Spotify demasiado grande");
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new SpotifyError(502, "invalid_json", "Spotify devolvió JSON inválido");
  }
}

export class SpotifyClient {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.env = options.env || process.env;
    this.dataDir = options.dataDir;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.clientIdOverride = null;
  }

  clientId() {
    return (
      this.clientIdOverride ||
      this.env.SPOTIFY_CLIENT_ID?.trim() ||
      ""
    );
  }

  configured() {
    return Boolean(
      this.clientId() &&
        (this.env.SPOTIFY_CLIENT_SECRET?.trim() ||
          this.hasUserAuth()),
    );
  }

  hasUserAuth() {
    return Boolean(this.dataDir && loadSpotifyAuth(this.dataDir)?.accessToken);
  }

  async userToken() {
    const auth = this.dataDir ? loadSpotifyAuth(this.dataDir) : null;
    if (!auth?.accessToken) throw authRequired();
    if (Number(auth.expiresAt || 0) > Date.now() + 60_000) {
      return auth.accessToken;
    }
    const clientId = this.clientId();
    if (!clientId) throw authRequired("Falta SPOTIFY_CLIENT_ID para renovar la sesión.");
    const refreshed = await refreshSpotifyAuth(clientId, auth);
    if (!refreshed) {
      clearSpotifyAuth(this.dataDir);
      throw authRequired("La sesión de Spotify caducó. Vuelve a conectar la cuenta.");
    }
    saveSpotifyAuth(this.dataDir, refreshed);
    return refreshed.accessToken;
  }

  async appToken() {
    if (!this.clientId() || !this.env.SPOTIFY_CLIENT_SECRET?.trim()) {
      throw new SpotifyError(
        503,
        "not_configured",
        "Define SPOTIFY_CLIENT_ID y SPOTIFY_CLIENT_SECRET para el catálogo.",
      );
    }
    if (this.token && this.tokenExpiresAt > Date.now() + 60_000) return this.token;
    const basic = Buffer.from(
      `${this.clientId()}:${this.env.SPOTIFY_CLIENT_SECRET.trim()}`,
    ).toString("base64");
    const response = await this.fetch(TOKEN_URL, {
      method: "POST",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      body: "grant_type=client_credentials",
    });
    const payload = await readJson(response);
    if (!response.ok || !payload.access_token) {
      throw new SpotifyError(502, "auth_failed", "Spotify no entregó un token de aplicación.");
    }
    this.token = payload.access_token;
    this.tokenExpiresAt = Date.now() + Number(payload.expires_in || 3600) * 1000;
    return this.token;
  }

  async api(path, params = {}, options = {}) {
    const token = options.user
      ? await this.userToken()
      : options.preferUser && this.hasUserAuth()
        ? await this.userToken()
        : await this.appToken();
    const url = new URL(`${API_BASE}/${String(path).replace(/^\/+/, "")}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const response = await this.fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
    });
    const payload = await readJson(response);
    if (!response.ok) {
      const status = response.status === 429 ? 429 : response.status === 404 ? 404 : 502;
      const code = response.status === 429 ? "rate_limited" : response.status === 404 ? "not_available" : "upstream_error";
      throw new SpotifyError(status, code, `Spotify respondió HTTP ${response.status}`);
    }
    return payload;
  }

  async search(queryValue, kindValue, pageValue) {
    const query = String(queryValue || "").trim();
    if (!query) throw invalid("La consulta no puede estar vacía");
    if (query.length > 256) throw invalid("La consulta es demasiado larga");
    const kind = String(kindValue || "all").toLowerCase();
    if (!["all", "track", "album", "artist", "playlist"].includes(kind)) {
      throw invalid("Tipo de búsqueda Spotify no válido");
    }
    const page = pageNumber(pageValue);
    const offset = page * PAGE_SIZE;
    const types = kind === "all"
      ? "track,album,artist,playlist"
      : kind === "track"
        ? "track"
        : kind;
    const data = await this.api(
      "search",
      {
        q: query,
        type: types,
        limit: PAGE_SIZE,
        offset,
        market: this.env.SPOTIFY_MARKET?.trim() || "US",
      },
      { preferUser: true },
    );
    const map = { track: mapTrack, album: mapAlbum, artist: mapArtist, playlist: mapPlaylist };
    const groups = {
      track: data.tracks,
      album: data.albums,
      artist: data.artists,
      playlist: data.playlists,
    };
    const items = [];
    let nextPage = null;
    for (const [groupKind, group] of Object.entries(groups)) {
      if (kind !== "all" && kind !== groupKind) continue;
      const rows = Array.isArray(group?.items) ? group.items : [];
      items.push(...rows.map((row) => map[groupKind](row)).filter(Boolean));
      if (Number(group?.total || 0) > offset + PAGE_SIZE) nextPage = page + 1;
    }
    return nextPage ? { items, nextPage } : { items };
  }

  async getLikes(pageValue) {
    const page = pageNumber(pageValue);
    const offset = page * 50;
    const data = await this.api("me/tracks", { limit: 50, offset }, { user: true });
    const tracks = (data.items || [])
      .map((item) => mapTrack(item?.track))
      .filter(Boolean);
    const response = { tracks };
    if (data.next) response.nextPage = page + 1;
    return response;
  }

  async listUserPlaylists(pageValue) {
    const page = pageNumber(pageValue);
    const offset = page * 50;
    const data = await this.api("me/playlists", { limit: 50, offset }, { user: true });
    const playlists = (data.items || []).map(mapPlaylist).filter(Boolean);
    const response = { playlists };
    if (data.next) response.nextPage = page + 1;
    return response;
  }

  async getSubscriptions(pageValue) {
    const page = pageNumber(pageValue);
    let after = null;
    let group = null;
    for (let current = 0; current <= page; current += 1) {
      const data = await this.api(
        "me/following",
        {
          type: "artist",
          limit: 50,
          ...(after ? { after } : {}),
        },
        { user: true },
      );
      group = data.artists || {};
      after = group.cursors?.after || null;
      if (!after && current < page) break;
    }
    const response = {
      artists: (group?.items || []).map(mapArtist).filter(Boolean),
      tracks: [],
    };
    if (group?.next) response.nextPage = page + 1;
    return response;
  }

  async getAlbum(remoteId) {
    const id = requiredId(remoteId, "álbum");
    const album = await this.api(`albums/${id}`, {}, { preferUser: true });
    const tracks = [];
    let offset = 0;
    let incomplete = false;
    for (let page = 0; page < 10 && tracks.length < 1000; page += 1) {
      const data = await this.api(
        `albums/${id}/tracks`,
        { limit: 50, offset },
        { preferUser: true },
      );
      const rows = Array.isArray(data.items) ? data.items : [];
      tracks.push(...rows.map((track) => mapTrack(track)).filter(Boolean));
      offset += rows.length;
      if (rows.length === 0 || offset >= Number(data.total || offset)) break;
      if (page + 1 >= 10) incomplete = true;
    }
    return { album: mapAlbum(album), tracks, incomplete };
  }

  async getTrack(remoteId) {
    const id = requiredId(remoteId, "pista");
    const track = await this.api(
      `tracks/${id}`,
      { market: this.env.SPOTIFY_MARKET?.trim() || "US" },
      { preferUser: true },
    );
    const mapped = mapTrack(track);
    if (!mapped) {
      throw new SpotifyError(404, "not_available", "Spotify no devolvió una pista válida.");
    }
    return mapped;
  }

  async getPlaylist(remoteId) {
    const id = requiredId(remoteId, "lista");
    const playlist = await this.api(`playlists/${id}`, {}, { preferUser: true });
    const tracks = [];
    let offset = 0;
    let incomplete = false;
    for (let page = 0; page < 20 && tracks.length < 2000; page += 1) {
      const data = await this.api(
        `playlists/${id}/tracks`,
        { limit: 100, offset },
        { preferUser: true },
      );
      const rows = Array.isArray(data.items) ? data.items : [];
      tracks.push(...rows.map((item) => mapTrack(item?.track)).filter(Boolean));
      offset += rows.length;
      if (rows.length === 0 || offset >= Number(data.total || offset)) break;
      if (page + 1 >= 20) incomplete = true;
    }
    return { playlist: mapPlaylist(playlist), tracks, incomplete };
  }

  async getArtist(remoteId) {
    const id = requiredId(remoteId, "artista");
    const market = this.env.SPOTIFY_MARKET?.trim() || "US";
    const [artistResult, topResult, albumsResult] = await Promise.allSettled([
      this.api(`artists/${id}`, {}, { preferUser: true }),
      this.api(`artists/${id}/top-tracks`, { market }, { preferUser: true }),
      this.api(`artists/${id}/albums`, { market, limit: 50 }, { preferUser: true }),
    ]);
    if (artistResult.status === "rejected") throw artistResult.reason;
    return {
      artist: mapArtist(artistResult.value),
      tracks:
        topResult.status === "fulfilled"
          ? (topResult.value.tracks || []).map(mapTrack).filter(Boolean)
          : [],
      albums:
        albumsResult.status === "fulfilled"
          ? (albumsResult.value.items || []).map(mapAlbum).filter(Boolean)
          : [],
      playlists: [],
      similarArtists: [],
      radioId: null,
    };
  }
}
