import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { createApp } from "../src/app.js";
import { buildSyncMessage, createDiscordController } from "../src/features/discord/discord.controller.js";
import { once } from "node:events";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const publicKeyHex = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");

function signBody(body, timestamp = String(Math.floor(Date.now() / 1000))) {
  return {
    timestamp,
    signature: sign(
      null,
      Buffer.concat([Buffer.from(timestamp), body]),
      privateKey,
    ).toString("hex"),
  };
}

test("Discord controller returns a public defer and disables mentions in result edits", async () => {
  const body = Buffer.from(
    JSON.stringify({
      type: 2,
      application_id: "app-id",
      token: "interaction-token",
      data: { name: "sync-collection" },
    }),
  );
  const { timestamp, signature } = signBody(body);
  let updatedPayload;
  const controller = createDiscordController({
    env: { DISCORD_PUBLIC_KEY: publicKeyHex },
    collectionSyncService: {
      async sync() {
        return {
          username: "james",
          baseline: true,
          gameCount: 1,
          added: [],
          removed: [],
          statusChanged: [],
        };
      },
    },
    fetchImpl: async (_url, options) => {
      updatedPayload = JSON.parse(options.body);
      return { ok: true };
    },
  });
  const response = {
    statusCode: undefined,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
    get headersSent() {
      return this.statusCode !== undefined;
    },
  };

  await controller.handleInteraction(
    {
      body,
      get(name) {
        return {
          "X-Signature-Ed25519": signature,
          "X-Signature-Timestamp": timestamp,
        }[name];
      },
    },
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { type: 5 });
  assert.deepEqual(updatedPayload.allowed_mentions, { parse: [] });
  assert.match(updatedPayload.content, /initial snapshot/);
  assert.ok(updatedPayload.content.length <= 2000);
});

test("interaction route verifies the raw body signature and answers Discord PING", async () => {
  const app = createApp({});
  const server = app.listen(0);
  await once(server, "listening");

  try {
    const body = Buffer.from('{"type":1}');
    const { timestamp, signature } = signBody(body);
    const valid = await fetch(
      `http://127.0.0.1:${server.address().port}/api/discord/interactions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Signature-Ed25519": signature,
          "X-Signature-Timestamp": timestamp,
        },
        body,
      },
    );
    assert.equal(valid.status, 503);

    const original = process.env.DISCORD_PUBLIC_KEY;
    process.env.DISCORD_PUBLIC_KEY = publicKeyHex;
    try {
      const signedBody = Buffer.from('{"type":1}');
      const signed = signBody(signedBody);
      const ping = await fetch(
        `http://127.0.0.1:${server.address().port}/api/discord/interactions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Signature-Ed25519": signed.signature,
            "X-Signature-Timestamp": signed.timestamp,
          },
          body: signedBody,
        },
      );
      assert.equal(ping.status, 200);
      assert.deepEqual(await ping.json(), { type: 1 });
    } finally {
      if (original === undefined) delete process.env.DISCORD_PUBLIC_KEY;
      else process.env.DISCORD_PUBLIC_KEY = original;
    }
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test("sync summaries stay within Discord's message limit", () => {
  const message = buildSyncMessage({
    username: "james",
    baseline: false,
    gameCount: 500,
    added: Array.from({ length: 300 }, (_, index) => ({
      gameName: `Game ${index}`,
    })),
    removed: [],
    statusChanged: [],
  });
  assert.ok(message.length <= 2000);
  assert.match(message, /more\./);
});

test("new for-trade status is labeled as now for sale", () => {
  const message = buildSyncMessage({
    username: "james",
    baseline: false,
    gameCount: 1,
    added: [],
    removed: [],
    statusChanged: [
      {
        gameName: "American Dictator",
        from: ["owned"],
        to: ["owned", "for trade"],
      },
    ],
  });

  assert.match(message, /Now for sale: American Dictator/);
  assert.doesNotMatch(message, /Status changes: American Dictator/);
});
