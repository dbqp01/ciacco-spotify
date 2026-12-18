import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPkce, saveSpotifyAuth } from "../src/oauth.mjs";
import { SpotifyClient, mapAlbum, mapTrack } from "../src/spotify.mjs";

const track = {
  id: "4cOdK2wGLETKBW3PvgPWqT",
  name: "One More Time",
  duration_ms: 320357,
  artists: [{ name: "Daft Punk" }],
  album: {
    name: "Discovery",
    images: [{ url: "https://i.scdn.co/image/example", width: 640, height: 640 }],
  },
};

test("maps Spotify tracks and albums to the Ciacco contract", () => {
  assert.deepEqual(mapTrack(track), {
    kind: "track",
    remoteId: "4cOdK2wGLETKBW3PvgPWqT",
    title: "One More Time",
    artists: ["Daft Punk"],
    album: "Discovery",
    durationMs: 320357,
    lossless: false,
    artworkUrl: "https://i.scdn.co/image/example",
  });
  assert.equal(
    mapAlbum({
      id: "2noRn2Aes5aoNVsU6iWThc",
      name: "Discovery",
      artists: [{ name: "Daft Punk" }],
      release_date: "2001-03-12",
    }).year,
    2001,
  );
});

test("Spotify search uses client credentials and paginates from zero", async () => {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("accounts.spotify.com")) {
      return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    assert.equal(new URL(url).searchParams.get("offset"), "25");
    assert.equal(new URL(url).searchParams.get("type"), "track");
    assert.equal(new URL(url).searchParams.get("limit"), "25");
    return new Response(
      JSON.stringify({ tracks: { total: 60, items: [track] } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  const client = new SpotifyClient({
    fetch,
    env: { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "secret" },
  });
  const result = await client.search("daft punk", "track", 1);
  assert.equal(result.nextPage, 2);
  assert.equal(result.items[0].title, "One More Time");
  assert.equal(calls.length, 2);
});

test("PKCE creates a verifier and its SHA-256 challenge", () => {
  const { verifier, challenge } = createPkce();
  assert.match(verifier, /^[A-Za-z0-9_-]{64}$/);
  assert.equal(
    challenge,
    createHash("sha256").update(verifier).digest("base64url"),
  );
});

test("library import uses OAuth user token and maps likes, playlists and artists", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ciacco-spotify-auth-"));
  try {
    saveSpotifyAuth(directory, {
      accessToken: "user-token",
      refreshToken: "refresh",
      expiresAt: Date.now() + 3_600_000,
    });
    const client = new SpotifyClient({
      dataDir: directory,
      env: { SPOTIFY_CLIENT_ID: "id", SPOTIFY_MARKET: "US" },
      fetch: async (input, init = {}) => {
        const url = new URL(String(input));
        assert.equal(init.headers.Authorization, "Bearer user-token");
        if (url.pathname === "/v1/me/tracks") {
          return new Response(
            JSON.stringify({ items: [{ track }], next: "next" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.pathname === "/v1/me/playlists") {
          return new Response(
            JSON.stringify({
              items: [{ id: "playlist1", name: "My playlist", tracks: { total: 2 } }],
              next: null,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.pathname === "/v1/me/following") {
          return new Response(
            JSON.stringify({
              artists: {
                items: [{ id: "artist1", name: "Daft Punk", followers: { total: 42 } }],
                next: null,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error(`URL inesperada: ${url}`);
      },
    });
    const likes = await client.getLikes(0);
    assert.equal(likes.tracks[0].title, "One More Time");
    assert.equal(likes.nextPage, 1);
    const playlists = await client.listUserPlaylists(0);
    assert.equal(playlists.playlists[0].title, "My playlist");
    const subscriptions = await client.getSubscriptions(0);
    assert.equal(subscriptions.artists[0].name, "Daft Punk");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
