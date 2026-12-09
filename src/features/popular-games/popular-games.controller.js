import { loggedAsync as defaultLoggedAsync } from "../../utils/loggedAsync.js";

export function createPopularGamesController(
  { getCommunityPopularGames, refreshCommunityPopularGames },
  loggedAsync = defaultLoggedAsync,
) {
  const getPopularGames = loggedAsync("getPopularGames", async (req, res) => {
    try {
      const popularGames =
        (await getCommunityPopularGames()) ??
        (await refreshCommunityPopularGames());
      res.json({ popularGames });
    } catch (error) {
      res
        .status(500)
        .json({ error: "Failed to fetch popular games", message: error.message });
    }
  });

  return { getPopularGames };
}
