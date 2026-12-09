import cors from "cors";
import express from "express";
import { registerAnalyticsRoutes } from "./features/analytics/analytics.routes.js";
import { registerBggRoutes } from "./features/bgg/bgg.routes.js";
import { registerDiscordRoutes } from "./features/discord/discord.routes.js";
import { registerGamesRoutes } from "./features/games/games.routes.js";
import { registerPlaysRoutes } from "./features/plays/plays.routes.js";
import { createPopularGamesController } from "./features/popular-games/popular-games.controller.js";
import { registerPopularGamesRoutes } from "./features/popular-games/popular-games.routes.js";
import { createPopularGamesService } from "./features/popular-games/popular-games.service.js";
import { loggedAsync } from "./utils/loggedAsync.js";
import { WRAPPED_YEAR } from "./config/constants.js";

const allowedOrigins = [
  "https://bgg-app.onrender.com",
  "http://localhost:3000",
  "http://localhost:5173",
];

const isBoardgaymesjamesOrigin = (origin) => {
  try {
    const { hostname } = new URL(origin);
    return (
      hostname === "boardgaymesjames.com" ||
      hostname.endsWith(".boardgaymesjames.com")
    );
  } catch {
    return false;
  }
};

export function createApp(collections) {
  const app = express();

  app.use(
    cors({
      origin: (origin, callback) => {
        if (
          !origin ||
          allowedOrigins.includes(origin) ||
          isBoardgaymesjamesOrigin(origin)
        ) {
          callback(null, true);
        } else {
          callback(new Error(`CORS blocked for origin: ${origin}`));
        }
      },
      credentials: true,
    }),
  );

  registerDiscordRoutes(app, collections);
  app.use(express.json({ limit: "10mb" }));

  const routeDependencies = {
    ...collections,
    loggedAsync,
    year: WRAPPED_YEAR,
  };

  const popularGamesService = createPopularGamesService(routeDependencies);
  const popularGamesController = createPopularGamesController(
    popularGamesService,
    loggedAsync,
  );
  registerPlaysRoutes(app, {
    ...routeDependencies,
    ...popularGamesService,
  });
  registerAnalyticsRoutes(app, routeDependencies);
  registerPopularGamesRoutes(app, popularGamesController);
  registerBggRoutes(app, routeDependencies);
  registerGamesRoutes(app, routeDependencies);

  return app;
}
