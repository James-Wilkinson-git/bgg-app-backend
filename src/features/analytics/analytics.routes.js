import { createAnalyticsController } from "./analytics.controller.js";

export function registerAnalyticsRoutes(app, dependencies) {
  const controller = createAnalyticsController(dependencies);
  app.get(
    "/api/analytics/:username/most-played",
    controller.getMostPlayed,
  );
  app.get("/api/analytics/:username/stats", controller.getUserStats);
}
