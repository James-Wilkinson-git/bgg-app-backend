import { createPublicKey, verify } from "node:crypto";
import { log } from "../../utils/loggedAsync.js";

const DISCORD_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;
const DISCORD_CONTENT_LIMIT = 1900;

function verifySignature(rawBody, signature, timestamp, publicKeyHex) {
  if (
    !Buffer.isBuffer(rawBody) ||
    !/^[a-f\d]{128}$/i.test(signature ?? "") ||
    !/^\d+$/.test(timestamp ?? "") ||
    !/^[a-f\d]{64}$/i.test(publicKeyHex ?? "")
  ) {
    return false;
  }

  const timestampSeconds = Number(timestamp);
  if (
    !Number.isSafeInteger(timestampSeconds) ||
    Math.abs(Date.now() / 1000 - timestampSeconds) >
      DISCORD_TIMESTAMP_TOLERANCE_SECONDS
  ) {
    return false;
  }

  try {
    const publicKey = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(publicKeyHex, "hex"),
      ]),
      format: "der",
      type: "spki",
    });
    return verify(
      null,
      Buffer.concat([Buffer.from(timestamp), rawBody]),
      publicKey,
      Buffer.from(signature, "hex"),
    );
  } catch {
    return false;
  }
}

function cleanName(value) {
  return String(value ?? "Unknown game")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 120);
}

export function buildSyncMessage(result) {
  if (result.baseline) {
    return `Saved the initial snapshot for ${result.username}: ${result.gameCount} games tracked. Future syncs will report changes.`;
  }

  const { added, removed, statusChanged } = result;
  const nowForSale = statusChanged.filter(
    (game) => !game.from.includes("for trade") && game.to.includes("for trade"),
  );
  const otherStatusChanges = statusChanged.filter(
    (game) => !nowForSale.includes(game),
  );
  const lines = [
    `Collection sync for ${result.username}: ${added.length} added, ${removed.length} removed, ${statusChanged.length} status changes.`,
  ];
  const detailGroups = [
    ["Added", added.map((game) => cleanName(game.gameName))],
    ["Removed", removed.map((game) => cleanName(game.gameName))],
    ["Now for sale", nowForSale.map((game) => cleanName(game.gameName))],
    [
      "Status changes",
      otherStatusChanges.map(
        (game) =>
          `${cleanName(game.gameName)} (${game.from.join(", ") || "none"} => ${game.to.join(", ") || "none"})`,
      ),
    ],
  ];
  let omitted = 0;
  for (const [label, entries] of detailGroups) {
    if (entries.length === 0) continue;
    for (const [index, entry] of entries.entries()) {
      const line = `\n${label}: ${entry}`;
      if (lines.join("").length + line.length > DISCORD_CONTENT_LIMIT - 32) {
        omitted += entries.length - index;
        break;
      }
      lines.push(line);
    }
  }
  if (omitted > 0) {
    lines.push(`\n...and ${omitted} more.`);
  }
  return lines.join("").slice(0, DISCORD_CONTENT_LIMIT);
}

async function editOriginalResponse({
  applicationId,
  interactionToken,
  content,
  fetchImpl,
}) {
  const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(applicationId)}/${encodeURIComponent(interactionToken)}/messages/@original`;
  const response = await fetchImpl(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content,
      allowed_mentions: { parse: [] },
    }),
  });
  if (!response.ok) {
    const details = await response.text().catch(() => "");
    throw new Error(
      `Discord response edit failed with HTTP ${response.status}: ${details.slice(0, 300)}`,
    );
  }
}

export function createDiscordController({
  collectionSyncService,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  return {
    async handleInteraction(req, res) {
      const rawBody = req.body;
      const signature = req.get("X-Signature-Ed25519");
      const timestamp = req.get("X-Signature-Timestamp");
      if (!env.DISCORD_PUBLIC_KEY) {
        return res.status(503).json({
          error: "Discord interactions are unavailable because DISCORD_PUBLIC_KEY is not configured",
        });
      }
      if (
        !verifySignature(rawBody, signature, timestamp, env.DISCORD_PUBLIC_KEY)
      ) {
        return res.status(401).json({ error: "Invalid Discord request signature" });
      }

      let interaction;
      try {
        interaction = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return res.status(400).json({ error: "Invalid interaction payload" });
      }

      if (interaction.type === 1) {
        return res.status(200).json({ type: 1 });
      }

      if (
        interaction.type !== 2 ||
        typeof interaction.application_id !== "string" ||
        typeof interaction.token !== "string"
      ) {
        return res.status(400).json({ error: "Unsupported interaction payload" });
      }

      if (interaction.data?.name !== "sync-collection") {
        return res.status(200).json({
          type: 4,
          data: {
            content: "This command is not supported.",
            flags: 64,
            allowed_mentions: { parse: [] },
          },
        });
      }

      res.status(200).json({ type: 5 });
      let result;
      try {
        result = await collectionSyncService.sync();
      } catch (error) {
        log(`sync-collection failed: ${error.message}`);
        const message =
          error.publicMessage ??
          "The collection sync failed and no successful sync was recorded. Try again later.";
        try {
          await editOriginalResponse({
            applicationId: interaction.application_id,
            interactionToken: interaction.token,
            content: message.slice(0, DISCORD_CONTENT_LIMIT),
            fetchImpl,
          });
        } catch (discordError) {
          console.error(
            "[bgg-app-backend] Failed to send sync-collection result to Discord:",
            discordError.message,
          );
        }
        return undefined;
      }

      try {
        await editOriginalResponse({
          applicationId: interaction.application_id,
          interactionToken: interaction.token,
          content: buildSyncMessage(result),
          fetchImpl,
        });
      } catch (error) {
        console.error(
          "[bgg-app-backend] Sync completed but its Discord response could not be delivered:",
          error.message,
        );
      }
      return undefined;
    },
  };
}
