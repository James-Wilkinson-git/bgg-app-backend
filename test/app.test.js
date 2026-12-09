import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../src/app.js";

test("createApp serves games without starting MongoDB or listening itself", async () => {
  const gamesCollection = {
    find(filter) {
      assert.deepEqual(filter, { yearPublished: "2026" });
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
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/games/2026`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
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
