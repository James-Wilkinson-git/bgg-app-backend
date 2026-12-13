import { SCRAPE_META_ID } from "../../config/constants.js";

export function createGamesController(
  { gamesCollection, metaCollection, year: WRAPPED_YEAR, loggedAsync },
) {
  const getGamesForYear = (year) =>
    loggedAsync(`getGames${year}`, async (req, res) => {
      try {
        const sinceLastRun = req.query.sinceLastRun === "true";

        let filter = { yearPublished: String(year) };
        if (sinceLastRun) {
          const scrapeMeta = await metaCollection.findOne({
            _id: SCRAPE_META_ID,
          });
          const watermark =
            scrapeMeta?.priorRunCompletedAt != null
              ? scrapeMeta.priorRunCompletedAt
              : new Date(0);
          filter = {
            ...filter,
            firstIndexedAt: { $gt: watermark },
          };
        }

        const games = await gamesCollection
          .find(filter)
          .sort({ id: -1 })
          .toArray();

        res.json({
          games,
          sinceLastRun,
        });
      } catch (error) {
        console.error(`Error fetching ${year} games:`, error.message);
        res
          .status(500)
          .json({ error: "Failed to fetch games", message: error.message });
      }
    });

  return {
    getGames2026: getGamesForYear(2026),
    getGames2027: getGamesForYear(2027),
  };
}
