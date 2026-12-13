import { createGamesController } from "./games.controller.js";

export function registerGamesRoutes(app, dependencies) {
  const controller = createGamesController(dependencies);
  app.get("/api/games/2026", controller.getGames2026);
  app.get("/api/games/2027", controller.getGames2027);
}
