import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../src/app.js";

test("createApp serves games without starting MongoDB or listening itself", async () => {
  let requestedYear;
  const gamesCollection = {
    find(filter) {
      assert.deepEqual(filter, { yearPublished: requestedYear });
      return {
        sort(sort) {
          assert.deepEqual(sort, { id: -1 });
          return this;
        },
        async toArray() {
          return [];
        },
      };
    },
  };
  const cachedPopularGames = [{ gameName: "Azul" }];
  const app = createApp({
    gamesCollection,
    metaCollection: {
      async findOne() {
        return { popularGames: cachedPopularGames };
      },
    },
    playsCollection: {},
  });
  const server = app.listen(0);
  await once(server, "listening");

  try {
    requestedYear = "2026";
    const response2026 = await fetch(
      `http://127.0.0.1:${server.address().port}/api/games/2026`,
    );
    assert.equal(response2026.status, 200);
    assert.deepEqual(await response2026.json(), {
      games: [],
      sinceLastRun: false,
    });

    requestedYear = "2027";
    const response2027 = await fetch(
      `http://127.0.0.1:${server.address().port}/api/games/2027`,
    );
    assert.equal(response2027.status, 200);
    assert.deepEqual(await response2027.json(), {
      games: [],
      sinceLastRun: false,
    });

    const popularGamesResponse = await fetch(
      `http://127.0.0.1:${server.address().port}/api/analytics/popular-games`,
    );
    assert.equal(popularGamesResponse.status, 200);
    assert.deepEqual(await popularGamesResponse.json(), {
      popularGames: cachedPopularGames,
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
