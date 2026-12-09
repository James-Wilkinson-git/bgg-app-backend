import { SCRAPE_META_ID } from "../../config/constants.js";

export function createGamesController(
  { gamesCollection, metaCollection, year: WRAPPED_YEAR, loggedAsync },
) {
  // Get all 2026 games (optional ?sinceLastRun=true: indexed after prior scrape completion; see scripts/scrape.js meta)
  const getGames2026 = loggedAsync("getGames2026", async (req, res) => {
    try {
      const sinceLastRun = req.query.sinceLastRun === "true";

      let filter = { yearPublished: "2026" };
      if (sinceLastRun) {
        const scrapeMeta = await metaCollection.findOne({ _id: SCRAPE_META_ID });
        const watermark =
          scrapeMeta?.priorRunCompletedAt != null
            ? scrapeMeta.priorRunCompletedAt
            : new Date(0);
        filter = {
          ...filter,
          firstIndexedAt: { $gt: watermark },
        };
      }

      const games = await gamesCollection.find(filter).sort({ id: -1 }).toArray();

      res.json({
        games,
        sinceLastRun,
      });
    } catch (error) {
      console.error("Error fetching 2026 games:", error.message);
      res
        .status(500)
        .json({ error: "Failed to fetch games", message: error.message });
    }
  });

  return { getGames2026 };
}
