import { createBggController } from "./bgg.controller.js";

export function registerBggRoutes(app, dependencies) {
  const controller = createBggController(dependencies);
  app.get(
    "/api/bgg/collection/:username",
    controller.getBggCollection,
  );
  app.get("/api/proxy-image", controller.proxyImage);
}
