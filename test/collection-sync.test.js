import assert from "node:assert/strict";
import test from "node:test";
import {
  CollectionSyncError,
  createCollectionSyncService,
  fetchBggCollection,
} from "../src/features/discord/collection-sync.service.js";

const statuses = [
  "own",
  "prevowned",
  "fortrade",
  "preordered",
];

const xmlStatuses = [
  ...statuses,
  "want",
  "wanttoplay",
  "wanttobuy",
  "wishlist",
];

function collectionXml(games) {
  const items = games
    .map(({ id, name, activeStatus, statusOverrides = {} }) => {
      const status = xmlStatuses
        .map(
          (key) =>
            `${key}="${statusOverrides[key] ?? (key === activeStatus ? "1" : "0")}"`,
        )
        .join(" ");
      return `<item objecttype="thing" objectid="${id}"><name type="primary">${name}</name><status ${status} /></item>`;
    })
    .join("");
  return `<items totalitems="${games.length}">${items}</items>`;
}

function memoryCollections() {
  const snapshots = [];
  let state = null;
  return {
    snapshots: {
      find(filter) {
        return {
          async toArray() {
            return snapshots.filter(
              (game) =>
                game.username === filter.username &&
                game.generation === filter.generation,
            );
          },
        };
      },
      async bulkWrite(operations) {
        for (const { updateOne } of operations) {
          const index = snapshots.findIndex(
            (game) =>
              game.username === updateOne.filter.username &&
              game.generation === updateOne.filter.generation &&
              game.gameId === updateOne.filter.gameId,
          );
          const game = updateOne.update.$set;
          if (index === -1) snapshots.push(game);
          else snapshots[index] = game;
        }
      },
      async deleteMany(filter) {
        for (let index = snapshots.length - 1; index >= 0; index -= 1) {
          if (
            snapshots[index].username === filter.username &&
            snapshots[index].generation !== filter.generation.$ne
          ) {
            snapshots.splice(index, 1);
          }
        }
      },
    },
    state: {
      async findOne() {
        return state;
      },
      async findOneAndUpdate(filter, update) {
        if (filter.syncOwner) {
          if (state?.syncOwner !== filter.syncOwner) return null;
          state = { ...state, ...update.$set };
          return state;
        }
        if (state?.syncLeaseUntil > new Date()) {
          const error = new Error("duplicate key");
          error.code = 11000;
          throw error;
        }
        state = { ...(state ?? { _id: "james" }), ...update.$set };
        return state;
      },
      async updateOne(filter, update) {
        if (filter.syncOwner && state?.syncOwner !== filter.syncOwner) {
          return { matchedCount: 0 };
        }
        if (
          filter.syncLeaseUntil?.$gt &&
          state.syncLeaseUntil <= filter.syncLeaseUntil.$gt
        ) {
          return { matchedCount: 0 };
        }
        state = { ...state, ...update.$set };
        for (const key of Object.keys(update.$unset ?? {})) delete state[key];
        return { matchedCount: 1 };
      },
      get current() {
        return state;
      },
    },
    get snapshotsData() {
      return snapshots;
    },
  };
}

function createServiceFixture(responses, fetchOverride) {
  const db = memoryCollections();
  const requestedUrls = [];
  let responseIndex = 0;
  const service = createCollectionSyncService({
    collectionSnapshotsCollection: db.snapshots,
    collectionSyncStateCollection: db.state,
    env: { BGG_COLLECTION_USERNAME: "james", BGG_API_KEY: "test-key" },
    fetchImpl:
      fetchOverride ??
      (async (url, options) => {
        requestedUrls.push(new URL(url));
        assert.equal(options.headers.Authorization, "Bearer test-key");
        const response = responses[Math.floor(responseIndex / statuses.length)];
        responseIndex += 1;
        return {
          status: response.status ?? 200,
          ok: response.status == null || response.status === 200,
          headers: { get: () => null },
          text: async () => response.body,
        };
      }),
    sleepImpl: async () => {},
  });
  return { db, requestedUrls, service };
}

test("sync saves a baseline, then reports added games and status changes", async () => {
  const { db, requestedUrls, service } = createServiceFixture([
    {
      body: collectionXml([{ id: 1, name: "Azul", activeStatus: "own" }]),
    },
    {
      body: collectionXml([
        { id: 1, name: "Azul", activeStatus: "preordered" },
        { id: 2, name: "Cascadia", activeStatus: "own" },
      ]),
    },
  ]);

  const baseline = await service.sync();
  assert.equal(baseline.baseline, true);
  assert.equal(baseline.gameCount, 1);
  assert.deepEqual(baseline.added, []);

  const changes = await service.sync();
  assert.equal(changes.baseline, false);
  assert.deepEqual(changes.added.map((game) => game.gameName), ["Cascadia"]);
  assert.equal(changes.statusChanged.length, 1);
  assert.deepEqual(changes.statusChanged[0].from, ["owned"]);
  assert.deepEqual(changes.statusChanged[0].to, ["preordered"]);
  assert.equal(db.snapshotsData.length, 2);

  assert.equal(requestedUrls.length, statuses.length * 2);
  for (const [index, status] of statuses.entries()) {
    const params = requestedUrls[index].searchParams;
    assert.equal(params.get("username"), "james");
    assert.equal(params.get("stats"), "1");
    assert.equal(params.get("showprivate"), "1");
    const filter = status === "fortrade" ? "trade" : status;
    assert.equal(params.get(filter), "1");
    for (const otherStatus of statuses) {
      const otherFilter =
        otherStatus === "fortrade" ? "trade" : otherStatus;
      if (otherFilter !== filter) {
        assert.equal(params.has(otherFilter), false);
      }
    }
    for (const ignoredStatus of ["want", "wanttoplay", "wanttobuy", "wishlist"]) {
      assert.equal(params.has(ignoredStatus), false);
    }
  }
});

test("queued BGG response is retried and malformed XML is rejected", async () => {
  let calls = 0;
  const games = await fetchBggCollection({
    username: "james",
    apiKey: "test-key",
    fetchImpl: async () => {
      calls += 1;
      return {
        status: calls === 1 ? 202 : 200,
        ok: calls !== 1,
        headers: { get: () => null },
        text: async () =>
          calls === 1
            ? "<message>Request has been queued</message>"
            : collectionXml([]),
      };
    },
    sleepImpl: async () => {},
  });
  assert.deepEqual(games, []);
  assert.equal(calls, statuses.length + 1);

  await assert.rejects(
    fetchBggCollection({
      username: "james",
      apiKey: "test-key",
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        headers: { get: () => null },
        text: async () => "<items><item>",
      }),
    }),
    (error) =>
      error instanceof CollectionSyncError &&
      /malformed collection data/.test(error.publicMessage),
  );
});

test("incomplete BGG collection response is not accepted as a snapshot", async () => {
  const { service, db } = createServiceFixture([
    { body: '<items totalitems="2"><item objectid="1"/></items>' },
  ]);
  await assert.rejects(service.sync(), /incomplete or invalid collection response/);
  assert.equal(db.state.current.initialized, undefined);
  assert.equal(db.state.current.syncOwner, undefined);
  assert.equal(db.snapshotsData.length, 0);
});

test("duplicate game records merge status flags into one snapshot game", async () => {
  const duplicateRecords = collectionXml([
    {
      id: 1,
      name: "Azul",
      activeStatus: "own",
      statusOverrides: { wishlist: "1" },
    },
    {
      id: 1,
      name: "Azul",
      activeStatus: "preordered",
      statusOverrides: { wishlist: "1" },
    },
  ]);
  const { service, db } = createServiceFixture([{ body: duplicateRecords }]);

  const result = await service.sync();

  assert.equal(result.gameCount, 1);
  assert.equal(db.snapshotsData.length, 1);
  assert.deepEqual(db.snapshotsData[0].statuses, {
    own: true,
    prevowned: false,
    fortrade: false,
    preordered: true,
  });
});

test("duplicate IDs with different names merge using the first available name", async () => {
  const duplicateRecords = collectionXml([
    { id: 42, name: "Azul", activeStatus: "own" },
    { id: 42, name: "Different title", activeStatus: "own" },
  ]);
  const { service, db } = createServiceFixture([{ body: duplicateRecords }]);

  const result = await service.sync();

  assert.equal(result.gameCount, 1);
  assert.equal(db.snapshotsData.length, 1);
  assert.equal(db.snapshotsData[0].gameName, "Azul");
});

test("statuses from separate filters merge and status changes are reported", async () => {
  const statusesBySync = [
    new Set(["own", "preordered"]),
    new Set(["own", "fortrade"]),
  ];
  let requestIndex = 0;
  const { service, db } = createServiceFixture([], async (url) => {
    const params = new URL(url).searchParams;
    const status = statuses.find(
      (candidate) =>
        params.get(candidate === "fortrade" ? "trade" : candidate) === "1",
    );
    const syncIndex = Math.floor(requestIndex / statuses.length);
    requestIndex += 1;
    const games = statusesBySync[syncIndex].has(status)
      ? [
          {
            id: 42,
            name: "Azul",
            activeStatus: "own",
            statusOverrides: { [status]: "0" },
          },
        ]
      : [];
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: async () => collectionXml(games),
    };
  });

  const baseline = await service.sync();
  assert.equal(baseline.gameCount, 1);
  assert.deepEqual(db.snapshotsData[0].statuses, {
    own: true,
    prevowned: false,
    fortrade: false,
    preordered: true,
  });

  const changes = await service.sync();
  assert.equal(changes.gameCount, 1);
  assert.equal(changes.statusChanged.length, 1);
  assert.deepEqual(changes.statusChanged[0].from, ["owned", "preordered"]);
  assert.deepEqual(changes.statusChanged[0].to, ["owned", "for trade"]);
});

test("transition from owned to previously owned is reported as removed", async () => {
  const statusesBySync = [new Set(["own"]), new Set(["prevowned"])];
  let requestIndex = 0;
  const { service } = createServiceFixture([], async (url) => {
    const params = new URL(url).searchParams;
    const status = statuses.find(
      (candidate) =>
        params.get(candidate === "fortrade" ? "trade" : candidate) === "1",
    );
    const syncIndex = Math.floor(requestIndex / statuses.length);
    requestIndex += 1;
    const games = statusesBySync[syncIndex].has(status)
      ? [{ id: 42, name: "Azul", activeStatus: status }]
      : [];
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: async () => collectionXml(games),
    };
  });

  await service.sync();
  const changes = await service.sync();

  assert.deepEqual(changes.removed.map((game) => game.gameName), ["Azul"]);
  assert.deepEqual(changes.statusChanged, []);
});

test("overlapping syncs for one username cannot write competing snapshots", async () => {
  let markFetchStarted;
  let completeFetch;
  const fetchStarted = new Promise((resolve) => {
    markFetchStarted = resolve;
  });
  const pendingResponse = new Promise((resolve) => {
    completeFetch = resolve;
  });
  let fetchCount = 0;
  const { service, db } = createServiceFixture([], async () => {
    fetchCount += 1;
    markFetchStarted();
    return pendingResponse;
  });

  const firstSync = service.sync();
  await fetchStarted;
  await assert.rejects(
    service.sync(),
    (error) =>
      error instanceof CollectionSyncError &&
      /already in progress/.test(error.publicMessage),
  );
  completeFetch({
    status: 200,
    ok: true,
    headers: { get: () => null },
    text: async () =>
      collectionXml([{ id: 1, name: "Azul", activeStatus: "own" }]),
  });
  assert.equal((await firstSync).baseline, true);
  assert.equal(fetchCount, statuses.length);
  assert.equal(db.snapshotsData.length, 1);
});
