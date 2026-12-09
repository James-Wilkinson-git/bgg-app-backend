export function createAnalyticsController(
  { gamesCollection, playsCollection, year: WRAPPED_YEAR, loggedAsync },
) {
  // Analytics: Get user's most played games with mechanics, categories, and publishers
  const getMostPlayed = loggedAsync(
    "getMostPlayed",
    async (req, res) => {
      try {
        const username = req.params.username.trim().toLowerCase();
        const { excludeBGA } = req.query;

        const bgaLocations = [
          "Board Game Arena",
          "BoardGameArena",
          "BGA",
          "Boardgamearena",
          "BoardgameArena - Online",
          "BGA/Steam",
        ];

        // Build match criteria
        const matchCriteria = { username, year: WRAPPED_YEAR };
        if (excludeBGA === "true") {
          matchCriteria.location = { $nin: bgaLocations };
        }

        // Get most played games (top 10 for display)
        const mostPlayed = await playsCollection
          .aggregate([
            { $match: matchCriteria },
            {
              $group: {
                _id: "$item.objectid",
                gameName: { $first: "$item.name" },
                playCount: { $sum: { $toInt: "$quantity" } },
              },
            },
            { $sort: { playCount: -1 } },
            { $limit: 10 },
          ])
          .toArray();

        // Get ALL played games for statistics (not just top 10)
        const allPlayedGames = await playsCollection
          .aggregate([
            { $match: matchCriteria },
            {
              $group: {
                _id: "$item.objectid",
                gameName: { $first: "$item.name" },
                playCount: { $sum: { $toInt: "$quantity" } },
              },
            },
            { $sort: { playCount: -1 } },
          ])
          .toArray();

        // Get game IDs from most played for display
        const gameIds = mostPlayed.map((game) => parseInt(game._id));

        // Get ALL game IDs for statistics
        const allGameIds = allPlayedGames.map((game) => parseInt(game._id));

        // Fetch full game details with projection to reduce data transfer
        const gameDetails = await gamesCollection
          .find(
            { id: { $in: gameIds } },
            {
              projection: {
                id: 1,
                thumbnail: 1,
                mechanics: 1,
                categories: 1,
                publisher: 1,
                designer: 1,
                artist: 1,
              },
            },
          )
          .toArray();

        // Fetch ALL game details for statistics
        const allGameDetails = await gamesCollection
          .find(
            { id: { $in: allGameIds } },
            {
              projection: {
                id: 1,
                mechanics: 1,
                categories: 1,
                publisher: 1,
                designer: 1,
                artist: 1,
              },
            },
          )
          .toArray();

        // Create a map for quick lookup
        const gameDetailsMap = {};
        gameDetails.forEach((game) => {
          gameDetailsMap[game.id] = game;
        });

        // Create a map for ALL game details
        const allGameDetailsMap = {};
        allPlayedGames.forEach((game) => {
          const details = allGameDetails.find((g) => g.id === parseInt(game._id));
          if (details) {
            allGameDetailsMap[game._id] = {
              ...details,
              playCount: game.playCount,
            };
          }
        });

        // Enhance most played with full details
        const enhancedMostPlayed = mostPlayed.map((game) => {
          const details = gameDetailsMap[parseInt(game._id)];
          return {
            gameId: game._id,
            gameName: game.gameName,
            playCount: game.playCount,
            thumbnail:
              details?.thumbnail || "https://placehold.co/388x256?text=No+Image",
            mechanics: details?.mechanics || [],
            categories: details?.categories || [],
            publisher: details?.publisher || [],
          };
        });

        // Calculate most popular mechanics (weighted by play count across ALL games)
        const mechanicsCount = {};
        Object.values(allGameDetailsMap).forEach((game) => {
          game.mechanics?.forEach((mechanic) => {
            mechanicsCount[mechanic] =
              (mechanicsCount[mechanic] || 0) + game.playCount;
          });
        });
        const topMechanics = Object.entries(mechanicsCount)
          .filter(([mechanic]) => mechanic !== "Solo / Solitaire Game")
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([mechanic, count]) => ({ mechanic, count }));

        // Calculate most popular categories (themes) (weighted by play count across ALL games)
        const categoriesCount = {};
        Object.values(allGameDetailsMap).forEach((game) => {
          game.categories?.forEach((category) => {
            categoriesCount[category] =
              (categoriesCount[category] || 0) + game.playCount;
          });
        });
        const excludedThemeCategories = new Set(["dice", "card game"]);
        const topCategories = Object.entries(categoriesCount)
          .filter(
            ([category]) =>
              !excludedThemeCategories.has(category.trim().toLowerCase()),
          )
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([category, count]) => ({ category, count }));

        // Calculate most popular publishers (using primary/first publisher only) (weighted by play count across ALL games)
        const publishersCount = {};
        Object.values(allGameDetailsMap).forEach((game) => {
          const primaryPublisher = game.publisher?.[0];
          if (primaryPublisher) {
            publishersCount[primaryPublisher] =
              (publishersCount[primaryPublisher] || 0) + game.playCount;
          }
        });
        const topPublishers = Object.entries(publishersCount)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([publisher, count]) => ({ publisher, count }));

        const getCreditCounts = (field) => {
          const counts = {};
          Object.values(allGameDetailsMap).forEach((game) => {
            const credits = new Set(
              (game[field] || []).filter(
                (credit) => credit && credit !== "(Uncredited)",
              ),
            );
            credits.forEach((credit) => {
              const count = counts[credit] || { plays: 0, games: 0 };
              count.plays += game.playCount;
              count.games += 1;
              counts[credit] = count;
            });
          });
          return counts;
        };

        const rankCredits = (counts, nameKey) => {
          const values = Object.values(counts);
          const maxPlays = Math.max(1, ...values.map((count) => count.plays));
          const maxGames = Math.max(1, ...values.map((count) => count.games));
          const combinedScore = (count) =>
            0.5 * (count.plays / maxPlays) +
            0.5 * (count.games / maxGames);

          return Object.entries(counts)
            .sort(
              (a, b) =>
                combinedScore(b[1]) - combinedScore(a[1]) ||
                b[1].games - a[1].games ||
                b[1].plays - a[1].plays,
            )
            .slice(0, 10)
            .map(([name, count]) => ({
              [nameKey]: name,
              count: count.plays,
              gameCount: count.games,
            }));
        };

        const designerCounts = getCreditCounts("designer");
        const topDesigners = rankCredits(designerCounts, "designer");

        const artistCounts = getCreditCounts("artist");
        const topArtists = rankCredits(artistCounts, "artist");

        const result = {
          username,
          mostPlayed: enhancedMostPlayed,
          topMechanics,
          topCategories,
          topPublishers,
          topDesigners,
          topArtists,
        };

        res.json(result);
      } catch (error) {
        res
          .status(500)
          .json({ error: "Failed to fetch analytics", message: error.message });
      }
    },
    (req) => `username=${req.params.username}`,
  );


  // Analytics: Get user's stats summary
  const getUserStats = loggedAsync(
    "getUserStats",
    async (req, res) => {
      try {
        const username = req.params.username.trim().toLowerCase();
        const { excludeBGA } = req.query;

        const bgaLocations = [
          "Board Game Arena",
          "BoardGameArena",
          "BGA",
          "Boardgamearena",
          "BoardgameArena - Online",
          "BGA/Steam",
          "Digital",
        ];

        const matchCriteria = { username, year: WRAPPED_YEAR };
        if (excludeBGA === "true") {
          matchCriteria.location = { $nin: bgaLocations };
        }

        const plays = await playsCollection.find(matchCriteria).toArray();

        const totalPlays = plays.reduce(
          (sum, play) => sum + parseInt(play.quantity),
          0,
        );
        const uniqueGames = new Set(plays.map((play) => play.item.objectid)).size;

        // Plays by month
        const playsByMonth = plays.reduce((acc, play) => {
          const month = play.date.substring(0, 7); // YYYY-MM
          acc[month] = (acc[month] || 0) + parseInt(play.quantity);
          return acc;
        }, {});

        // Get game IDs with play counts
        const gamePlayCounts = {};
        plays.forEach((play) => {
          const gameId = parseInt(play.item.objectid);
          gamePlayCounts[gameId] =
            (gamePlayCounts[gameId] || 0) + parseInt(play.quantity);
        });

        const gameIds = Object.keys(gamePlayCounts).map((id) => parseInt(id));

        // Fetch game details with projection - only need yearPublished
        const gameDetails = await gamesCollection
          .find(
            { id: { $in: gameIds } },
            { projection: { id: 1, yearPublished: 1 } },
          )
          .toArray();

        // Count publication years weighted by play count
        const yearCounts = {};
        gameDetails.forEach((game) => {
          const yearStr = String(game.yearPublished);
          const yearNum = parseInt(yearStr);
          if (
            yearStr &&
            yearStr !== "N/A" &&
            !isNaN(yearNum) &&
            yearNum > 1900 &&
            yearNum <= WRAPPED_YEAR
          ) {
            const playCount = gamePlayCounts[game.id] || 1;
            yearCounts[yearNum] = (yearCounts[yearNum] || 0) + playCount;
          }
        });

        // Calculate average game age (weighted by play count)
        let totalWeightedAge = 0;
        let totalPlaysWithYear = 0;

        Object.entries(yearCounts).forEach(([year, count]) => {
          const age = WRAPPED_YEAR - parseInt(year);
          totalWeightedAge += age * count;
          totalPlaysWithYear += count;
        });

        const averageGameAge =
          totalPlaysWithYear > 0
            ? Math.round(totalWeightedAge / totalPlaysWithYear)
            : null;

        // Also find most common year for additional context
        let mostCommonYear = null;
        let maxCount = 0;
        Object.entries(yearCounts).forEach(([year, count]) => {
          if (count > maxCount) {
            maxCount = count;
            mostCommonYear = parseInt(year);
          }
        });

        const result = {
          username,
          year: WRAPPED_YEAR,
          totalPlays,
          uniqueGames,
          playsByMonth,
          averageGameAge,
          mostCommonYear,
        };

        res.json(result);
      } catch (error) {
        res
          .status(500)
          .json({ error: "Failed to fetch stats", message: error.message });
      }
    },
    (req) => `username=${req.params.username}`,
  );

  return { getMostPlayed, getUserStats };
}
