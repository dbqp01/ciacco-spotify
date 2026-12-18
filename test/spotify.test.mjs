import assert from "node:assert/strict";
import test from "node:test";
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
