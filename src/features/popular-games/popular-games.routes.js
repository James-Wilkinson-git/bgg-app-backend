export function registerPopularGamesRoutes(app, controller) {
  app.get("/api/analytics/popular-games", controller.getPopularGames);
}
