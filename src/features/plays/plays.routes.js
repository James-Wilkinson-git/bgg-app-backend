import { createPlaysController } from "./plays.controller.js";

export function registerPlaysRoutes(app, dependencies) {
  const controller = createPlaysController(dependencies);
  app.get("/api/plays/:username", controller.getPlays);
}
