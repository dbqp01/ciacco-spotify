import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  bestYoutubeMatch,
  ManagedYoutubeBridge,
  YoutubeBridgeClient,
} from "@ciacco/provider-kit";

const spotifyTrack = {
  kind: "track",
  remoteId: "sp1",
  title: "One More Time",
  artists: ["Daft Punk"],
  album: "Discovery",
  durationMs: 320_357,
  lossless: false,
};

test("strict YouTube matching accepts the same recording and rejects versions or wrong durations", () => {
  const exact = bestYoutubeMatch(spotifyTrack, [
    {
      kind: "track",
      remoteId: "wrong-live",
      title: "One More Time Live",
      artists: ["Daft Punk"],
      durationMs: 420_000,
    },
    {
      kind: "track",
      remoteId: "exact",
      title: "One More Time (Official Audio)",
      artists: ["Daft Punk"],
      durationMs: 321_000,
    },
  ]);
  assert.equal(exact?.candidate.remoteId, "exact");

  const noSafeMatch = bestYoutubeMatch(spotifyTrack, [
    {
      kind: "track",
      remoteId: "cover",
      title: "One More Time",
      artists: ["Some Cover Band"],
      durationMs: 320_000,
    },
    {
      kind: "track",
      remoteId: "too-long",
      title: "One More Time",
      artists: ["Daft Punk"],
      durationMs: 380_000,
    },
  ]);
  assert.equal(noSafeMatch, null);
});

test("YouTube bridge resolve keeps Range proxy headers and marks the real audio origin", async () => {
  const calls = [];
  const client = new YoutubeBridgeClient({
    baseUrl: "http://127.0.0.1:47910",
    token: "ytm_test",
    fetch: async (input, init = {}) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      if (url.pathname === "/v1/streams/resolve") {
        assert.equal(init.method, "POST");
        assert.deepEqual(JSON.parse(init.body), {
          remoteId: "video1",
          quality: "normal",
        });
        return new Response(
          JSON.stringify({
            url: "http://127.0.0.1:47910/v1/audio/video1",
            headers: { Authorization: "Bearer ytm_test" },
            mime: "audio/webm",
            bitrate: 160,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`URL inesperada: ${url}`);
    },
  });
  const resolved = await client.resolve("video1", null);
  assert.equal(resolved.url, "http://127.0.0.1:47910/v1/audio/video1");
  assert.equal(resolved.headers.Authorization, "Bearer ytm_test");
  assert.equal(resolved.mime, "audio/webm");
  assert.equal(resolved.source, "YouTube Music (coincidencia)");
  assert.equal(calls[0].init.headers.Authorization, "Bearer ytm_test");
});

test("managed fallback searches once and reuses the strict match on repeated playback", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ciacco-spotify-youtube-"));
  const searches = [];
  const resolutions = [];
  const client = {
    baseUrl: "http://127.0.0.1:1",
    token: "ytm_ready",
    fetch: globalThis.fetch,
    configure(baseUrl, token) {
      this.baseUrl = baseUrl;
      this.token = token;
    },
    async health() {
      return { status: "ok" };
    },
    async search(query) {
      searches.push(query);
      return [
        {
          kind: "track",
          remoteId: "video1",
          title: "One More Time",
          artists: ["Daft Punk"],
          durationMs: 320_357,
        },
      ];
    },
    async resolve(remoteId, quality) {
      resolutions.push({ remoteId, quality });
      return { url: "http://127.0.0.1:1/audio", source: "YouTube Music (coincidencia)" };
    },
  };
  try {
    const bridge = new ManagedYoutubeBridge({ dataDir: directory, env: {}, client });
    await bridge.resolveTrack(spotifyTrack, "normal");
    await bridge.resolveTrack(spotifyTrack, "normal");
    assert.equal(searches.length, 1);
    assert.match(searches[0], /One More Time Daft Punk/);
    assert.deepEqual(resolutions, [
      { remoteId: "video1", quality: "normal" },
      { remoteId: "video1", quality: "normal" },
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
