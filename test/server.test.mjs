import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPluginServer } from "../src/server.mjs";

function freePort() {
  return new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

test("Spotify resolve endpoint returns full audio with the real source label", async () => {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ciacco-spotify-server-"));
  const resolvedCalls = [];
  const server = createPluginServer({
    origin,
    dataDir: directory,
    sidecarToken: "spo_test",
    env: {},
    client: {
      configured: () => true,
      async getTrack(remoteId) {
        return {
          kind: "track",
          remoteId,
          title: "One More Time",
          artists: ["Daft Punk"],
          durationMs: 320_357,
        };
      },
    },
    youtube: {
      async resolveTrack(track, quality) {
        resolvedCalls.push({ track, quality });
        return {
          url: "http://127.0.0.1:47910/v1/audio/video1",
          headers: { Authorization: "Bearer ytm_test" },
          mime: "audio/webm",
          source: "YouTube Music (coincidencia)",
        };
      },
    },
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  try {
    const response = await fetch(`${origin}/v1/streams/resolve`, {
      method: "POST",
      headers: {
        Authorization: "Bearer spo_test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ remoteId: "sp1", quality: "normal" }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.source, "YouTube Music (coincidencia)");
    assert.equal(body.headers.Authorization, "Bearer ytm_test");
    assert.equal(resolvedCalls[0].track.remoteId, "sp1");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
