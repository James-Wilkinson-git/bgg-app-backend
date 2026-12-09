import dotenv from "dotenv";
import { createApp } from "./app.js";
import { connectMongo, createMongoClient } from "./db/mongo.js";
import { loggedAsync, log } from "./utils/loggedAsync.js";

dotenv.config();

const PORT = process.env.PORT || 4000;
const mongoClient = createMongoClient(process.env.MONGODB_URI);

let server;
let shuttingDown = false;

const stopHttpServer = loggedAsync("stopHttpServer", async () => {
  await new Promise((resolve) => {
    server.close((err) => {
      if (err) {
        console.error("[bgg-app-backend] stopHttpServer failed:", err.message);
      }
      resolve();
    });
  });
});

const closeMongo = loggedAsync("closeMongo", async () => {
  await mongoClient.close();
});

const shutdown = loggedAsync(
  "shutdown",
  async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    await stopHttpServer();
    await closeMongo();
    process.exit(0);
  },
  (signal) => `signal=${signal}`,
);

try {
  const collections = await loggedAsync("connectMongo", () =>
    connectMongo(mongoClient),
  )();
  const app = createApp(collections);

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  await loggedAsync("startHttpServer", async () => {
    await new Promise((resolve) => {
      server = app.listen(PORT, resolve);
    });
    log(`HTTP server listening on port ${PORT}`);
  })();
} catch (error) {
  console.error("[bgg-app-backend] Server startup failed:", error);
  await mongoClient.close();
  process.exit(1);
}
