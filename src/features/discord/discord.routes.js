import express from "express";
import { createCollectionSyncService } from "./collection-sync.service.js";
import { createDiscordController } from "./discord.controller.js";

export function registerDiscordRoutes(app, dependencies = {}) {
  const collectionSyncService = createCollectionSyncService(dependencies);
  const controller = createDiscordController({ collectionSyncService });
  app.post(
    "/api/discord/interactions",
    express.raw({ type: "application/json", limit: "1mb" }),
    controller.handleInteraction,
  );
}
