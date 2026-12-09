import { randomUUID } from "node:crypto";
import { parseStringPromise } from "xml2js";

const COLLECTION_STATUSES = [
  "own",
  "prevowned",
  "fortrade",
  "preordered",
];

const STATUS_LABELS = {
  own: "owned",
  prevowned: "previously owned",
  fortrade: "for trade",
  preordered: "preordered",
};

const MAX_QUEUE_ATTEMPTS = 5;
const LOCK_LEASE_MS = 10 * 60 * 1000;

export class CollectionSyncError extends Error {
  constructor(message, publicMessage = "The collection sync failed.") {
    super(message);
    this.name = "CollectionSyncError";
    this.publicMessage = publicMessage;
  }
}

function isQueuedXml(body) {
  return /<message\b[^>]*>[\s\S]*?\b(?:queued|queue)\b[\s\S]*?<\/message>/i.test(
    body,
  );
}

function normalizeCollectionXml(parsed, statusFilter) {
  const collection = parsed?.items;
  const totalItems = Number(collection?.$?.totalitems);
  const items = collection?.item ?? [];

  if (
    !collection ||
    !Number.isInteger(totalItems) ||
    totalItems < 0 ||
    !Array.isArray(items) ||
    items.length !== totalItems
  ) {
    throw new CollectionSyncError(
      "BGG returned an incomplete or invalid collection response.",
      "BGG returned an incomplete collection response. No snapshot was saved.",
    );
  }

  const gamesById = new Map();
  const conflictingGameIds = new Set();
  for (const item of items) {
    const rawId = item?.$?.objectid;
    const gameId = Number(rawId);
    const rawStatus = item?.status?.[0]?.$;
    if (!Number.isSafeInteger(gameId) || gameId <= 0 || !rawStatus) {
      throw new CollectionSyncError(
        "BGG returned a collection item without its required ID or status.",
        "BGG returned incomplete game details. No snapshot was saved.",
      );
    }

    const statuses = {};
    for (const status of COLLECTION_STATUSES) {
      if (rawStatus[status] !== "0" && rawStatus[status] !== "1") {
        throw new CollectionSyncError(
          `BGG returned an invalid ${status} status for game ${gameId}.`,
          "BGG returned incomplete game statuses. No snapshot was saved.",
        );
      }
      statuses[status] = rawStatus[status] === "1";
    }

    const nameNode =
      item.name?.find((name) => name.$?.type === "primary") ?? item.name?.[0];
    const gameName =
      typeof nameNode === "string"
        ? nameNode
        : typeof nameNode?._ === "string"
          ? nameNode._
          : `Game ${gameId}`;

    const previous = gamesById.get(gameId);
    if (!previous) {
      gamesById.set(gameId, { gameId, gameName, statuses });
      continue;
    }

    if (
      previous.gameName !== `Game ${gameId}` &&
      gameName !== `Game ${gameId}` &&
      previous.gameName !== gameName
    ) {
      conflictingGameIds.add(gameId);
    }
    if (previous.gameName === `Game ${gameId}`) {
      previous.gameName = gameName;
    }
    for (const status of COLLECTION_STATUSES) {
      previous.statuses[status] ||= statuses[status];
    }
  }

  if (conflictingGameIds.size > 0) {
    throw new CollectionSyncError(
      `BGG ${statusFilter} collection response contains conflicting names for duplicate game IDs: ${[...conflictingGameIds].join(", ")}.`,
      `BoardGameGeek returned conflicting duplicate game records for the ${statusFilter} filter (game IDs: ${[...conflictingGameIds].join(", ")}). No snapshot was saved.`,
    );
  }
  return [...gamesById.values()];
}

export async function fetchBggCollection({
  username,
  apiKey,
  fetchImpl = globalThis.fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onRequest,
}) {
  const gamesById = new Map();
  const filtersByGameId = new Map();
  // BGG combines multiple status filters, so fetch each status separately.
  for (const [statusIndex, status] of COLLECTION_STATUSES.entries()) {
    if (statusIndex > 0) await sleepImpl(1_000);
    const url = new URL("https://boardgamegeek.com/xmlapi2/collection");
    url.searchParams.set("username", username);
    url.searchParams.set("stats", "1");
    url.searchParams.set("showprivate", "1");
    url.searchParams.set(status === "fortrade" ? "trade" : status, "1");

    let games;
    for (let attempt = 0; attempt < MAX_QUEUE_ATTEMPTS; attempt += 1) {
      let response;
      let body;
      await onRequest?.();
      try {
        response = await fetchImpl(url, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "User-Agent": "bgg-app-backend/1.0",
          },
          signal: AbortSignal.timeout(30_000),
        });
        body = await response.text();
      } catch (error) {
        throw new CollectionSyncError(
          `Unable to reach BGG: ${error.message}`,
          "Could not reach BoardGameGeek. No snapshot was saved.",
        );
      }

      if (response.status === 202 || isQueuedXml(body)) {
        if (attempt === MAX_QUEUE_ATTEMPTS - 1) {
          throw new CollectionSyncError(
            `BGG ${status} collection request remained queued after all retries.`,
            "BoardGameGeek is still processing the collection request. Try again shortly; no snapshot was saved.",
          );
        }
        const retryAfter = Number(response.headers?.get?.("retry-after"));
        const waitMs =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 30_000)
            : Math.min(3_000 * (attempt + 1), 10_000);
        await sleepImpl(waitMs);
        continue;
      }

      if (!response.ok) {
        throw new CollectionSyncError(
          `BGG ${status} collection request failed with HTTP ${response.status}.`,
          `BoardGameGeek returned HTTP ${response.status}. No snapshot was saved.`,
        );
      }

      let parsed;
      try {
        parsed = await parseStringPromise(body, { trim: true, strict: true });
      } catch (error) {
        throw new CollectionSyncError(
          `BGG returned malformed XML for ${status}: ${error.message}`,
          "BoardGameGeek returned malformed collection data. No snapshot was saved.",
        );
      }

      if (parsed?.message) {
        throw new CollectionSyncError(
          `BGG collection error for ${status}: ${JSON.stringify(parsed.message)}`,
          "BoardGameGeek could not return this collection. Check the username and API access; no snapshot was saved.",
        );
      }

      games = normalizeCollectionXml(parsed, status);
      break;
    }

    if (!games) {
      throw new CollectionSyncError(
        `BGG ${status} collection retry loop ended unexpectedly.`,
      );
    }
    for (const game of games) {
      const previous = gamesById.get(game.gameId);
      if (previous && !equalStatuses(previous.statuses, game.statuses)) {
        const previousFilter = filtersByGameId.get(game.gameId);
        throw new CollectionSyncError(
          `BGG statuses for game ${game.gameId} differ between the ${previousFilter} and ${status} collection filters.`,
          `BoardGameGeek returned inconsistent statuses for game ID ${game.gameId} between the ${previousFilter} and ${status} filters. No snapshot was saved; try again.`,
        );
      }
      gamesById.set(game.gameId, game);
      filtersByGameId.set(game.gameId, status);
    }
  }
  return [...gamesById.values()];
}

function statusNames(statuses) {
  return COLLECTION_STATUSES.filter((status) => statuses[status]).map(
    (status) => STATUS_LABELS[status],
  );
}

function equalStatuses(left, right) {
  return COLLECTION_STATUSES.every(
    (status) => left?.[status] === right?.[status],
  );
}

function isDuplicateKeyError(error) {
  return error?.code === 11000;
}

async function acquireLock(state, username) {
  const owner = randomUUID();
  const now = new Date();
  try {
    await state.findOneAndUpdate(
      {
        _id: username,
        $or: [
          { syncLeaseUntil: { $lte: now } },
          { syncLeaseUntil: { $exists: false } },
        ],
      },
      {
        $set: {
          syncOwner: owner,
          syncLeaseUntil: new Date(now.getTime() + LOCK_LEASE_MS),
        },
      },
      { upsert: true, returnDocument: "after" },
    );
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new CollectionSyncError(
        `A collection sync for ${username} is already in progress.`,
        "A collection sync is already in progress. Try again shortly.",
      );
    }
    throw error;
  }
  return owner;
}

async function renewLock(state, username, owner) {
  const now = new Date();
  const lock = await state.findOneAndUpdate(
    {
      _id: username,
      syncOwner: owner,
      syncLeaseUntil: { $gt: now },
    },
    {
      $set: { syncLeaseUntil: new Date(now.getTime() + LOCK_LEASE_MS) },
    },
    { returnDocument: "after" },
  );
  if (!lock) {
    throw new CollectionSyncError(
      `Collection sync lock expired for ${username}.`,
      "The collection sync took too long and was stopped safely. Please try again.",
    );
  }
}

async function releaseLock(state, username, owner) {
  await state.updateOne(
    { _id: username, syncOwner: owner },
    { $unset: { syncOwner: "", syncLeaseUntil: "" } },
  );
}

export function createCollectionSyncService({
  collectionSnapshotsCollection,
  collectionSyncStateCollection,
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleepImpl,
} = {}) {
  return {
    async sync() {
      const username = env.BGG_COLLECTION_USERNAME?.trim();
      if (!username) {
        throw new CollectionSyncError(
          "BGG_COLLECTION_USERNAME is not configured.",
          "Sync is unavailable because BGG_COLLECTION_USERNAME is not configured.",
        );
      }
      if (!env.BGG_API_KEY) {
        throw new CollectionSyncError(
          "BGG_API_KEY is not configured.",
          "Sync is unavailable because BGG_API_KEY is not configured.",
        );
      }
      if (!collectionSnapshotsCollection || !collectionSyncStateCollection) {
        throw new CollectionSyncError(
          "MongoDB collection snapshot storage is not configured.",
          "Sync is unavailable because MongoDB snapshot storage is not configured.",
        );
      }

      const owner = await acquireLock(
        collectionSyncStateCollection,
        username,
      );
      const keepLock = () =>
        renewLock(collectionSyncStateCollection, username, owner);
      try {
        const games = await fetchBggCollection({
          username,
          apiKey: env.BGG_API_KEY,
          fetchImpl,
          onRequest: keepLock,
          ...(sleepImpl ? { sleepImpl } : {}),
        });

        await keepLock();
        const previousState =
          await collectionSyncStateCollection.findOne({ _id: username });
        const generation = randomUUID();
        const previousGames = previousState
          ? await collectionSnapshotsCollection
              .find({
                username,
                generation: previousState.generation,
              })
              .toArray()
          : [];

        const baseline = !previousState?.initialized;
        const previousById = new Map(
          previousGames.map((game) => [String(game.gameId), game]),
        );
        const currentById = new Map(
          games.map((game) => [String(game.gameId), game]),
        );
        const added = baseline
          ? []
          : games.filter((game) => !previousById.has(String(game.gameId)));
        const removed = baseline
          ? []
          : previousGames.filter(
              (game) => !currentById.has(String(game.gameId)),
            );
        const statusChanged = baseline
          ? []
          : games.flatMap((game) => {
              const previous = previousById.get(String(game.gameId));
              return previous && !equalStatuses(previous.statuses, game.statuses)
                ? [
                    {
                      gameId: game.gameId,
                      gameName: game.gameName,
                      from: statusNames(previous.statuses),
                      to: statusNames(game.statuses),
                    },
                  ]
                : [];
            });

        if (games.length > 0) {
          await collectionSnapshotsCollection.bulkWrite(
            games.map((game) => ({
              updateOne: {
                filter: { username, generation, gameId: game.gameId },
                update: {
                  $set: {
                    username,
                    generation,
                    gameId: game.gameId,
                    gameName: game.gameName,
                    statuses: game.statuses,
                  },
                },
                upsert: true,
              },
            })),
            { ordered: true },
          );
        }

        await keepLock();
        const syncedAt = new Date();
        const commit = await collectionSyncStateCollection.updateOne(
          {
            _id: username,
            syncOwner: owner,
            syncLeaseUntil: { $gt: syncedAt },
          },
          {
            $set: {
              generation,
              lastSyncedAt: syncedAt,
              initialized: true,
            },
            $unset: {
              syncOwner: "",
              syncLeaseUntil: "",
            },
          },
        );
        if (commit.matchedCount !== 1) {
          throw new CollectionSyncError(
            `Collection sync lock expired before committing for ${username}.`,
            "The collection sync took too long and was stopped safely. Please try again.",
          );
        }

        try {
          await collectionSnapshotsCollection.deleteMany({
            username,
            generation: { $ne: generation },
          });
        } catch (error) {
          console.error(
            "[bgg-app-backend] Failed to clean up old collection snapshots:",
            error.message,
          );
        }

        return {
          username,
          baseline,
          gameCount: games.length,
          added,
          removed,
          statusChanged,
        };
      } finally {
        try {
          await releaseLock(collectionSyncStateCollection, username, owner);
        } catch (error) {
          console.error(
            "[bgg-app-backend] Failed to release collection sync lock:",
            error.message,
          );
        }
      }
    },
  };
}
