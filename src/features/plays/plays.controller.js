import axios from "axios";
import { parseStringPromise } from "xml2js";

export function createPlaysController(
  {
    gamesCollection,
    playsCollection,
    year: WRAPPED_YEAR,
    loggedAsync,
    invalidateCommunityPopularGames,
    refreshCommunityPopularGames,
  },
) {
  const getPlays = loggedAsync(
    "getPlays",
    async (req, res) => {
      try {
        const username = req.params.username.trim().toLowerCase();
        const { refetch, excludeBGA } = req.query;

        const bgaLocations = [
          "Board Game Arena",
          "BoardGameArena",
          "BGA",
          "Boardgamearena",
          "BoardgameArena - Online",
          "BGA/Steam",
        ];

        console.log(
          `[BGG WRAPPED] Fetching plays for user: ${username} (refetch=${
            refetch === "true"
          }, excludeBGA=${excludeBGA === "true"})`,
        );

        // Check if plays already exist for this user (check all plays, not filtered)
        const existingPlays = await playsCollection
          .find({ username, year: WRAPPED_YEAR })
          .toArray();

        if (existingPlays.length > 0 && refetch !== "true") {
          console.log(
            `[BGG WRAPPED] Returning cached plays for user: ${username} (total: ${existingPlays.length})`,
          );
          return res.json({
            username,
            year: WRAPPED_YEAR,
            totalPlays: existingPlays.length,
            plays: existingPlays,
            cached: true,
          });
        }

        const allPlays = [];
        let page = 1;
        let hasMorePages = true;

        while (hasMorePages) {
          const url = `https://boardgamegeek.com/xmlapi2/plays?username=${username}&mindate=${WRAPPED_YEAR}-01-01&maxdate=${WRAPPED_YEAR}-12-31&page=${page}`;
          console.log(
            `[BGG WRAPPED] Requesting BGG API for user: ${username}, page: ${page}`,
          );

          const response = await axios.get(url, {
            headers: {
              Authorization: `Bearer ${process.env.BGG_API_KEY}`,
            },
          });
          const playsData = await parseStringPromise(response.data);

          // Check if we have plays in the response
          if (playsData.plays && playsData.plays.play) {
            const plays = playsData.plays.play;

            // Parse and format the plays
            const formattedPlays = plays.map((play) => ({
              id: play.$.id,
              date: play.$.date,
              quantity: play.$.quantity,
              length: play.$.length,
              incomplete: play.$.incomplete === "1",
              nowinstats: play.$.nowinstats === "1",
              location: play.$.location || "",
              item: {
                name: play.item[0].$.name,
                objecttype: play.item[0].$.objecttype,
                objectid: play.item[0].$.objectid,
              },
              comments: play.comments?.[0] || "",
            }));

            allPlays.push(...formattedPlays);

            // Check if there are more pages
            const total = parseInt(playsData.plays.$.total);
            const currentCount = page * 100;
            hasMorePages = currentCount < total;

            if (hasMorePages) {
              page++;
              // Add delay to respect BGG rate limits
              await new Promise((resolve) => setTimeout(resolve, 1000));
            }
          } else {
            // No plays found or no more pages
            hasMorePages = false;
          }
        }

        console.log(
          `[BGG WRAPPED] Finished fetching plays for user: ${username}. Total plays: ${allPlays.length}`,
        );

        // Save ALL plays to MongoDB (no filtering at save time)
        if (allPlays.length > 0) {
          // Add username to each play document
          const playsWithUsername = allPlays.map((play) => ({
            ...play,
            username,
            year: WRAPPED_YEAR,
          }));

          // Remove existing plays for this user and year, then insert new ones
          await playsCollection.deleteMany({ username, year: WRAPPED_YEAR });
          await playsCollection.insertMany(playsWithUsername);
          await invalidateCommunityPopularGames();

          // Extract unique game IDs from plays (before filtering)
          const gameIds = [
            ...new Set(allPlays.map((play) => parseInt(play.item.objectid))),
          ];

          // Check which games already exist in the database
          const existingGames = await gamesCollection
            .find({ id: { $in: gameIds } })
            .toArray();
          const existingGameIds = existingGames.map((game) => game.id);
          const newGameIds = gameIds.filter(
            (id) => !existingGameIds.includes(id),
          );

          // Fetch game details in batches of 20
          const fetchGameDetailsWithDelay = loggedAsync(
            "fetchGameDetailsWithDelay",
            async (ids) => {
              const gameDetailsUrl = `https://boardgamegeek.com/xmlapi2/thing?id=${ids.join(
                ",",
              )}`;
              const gameResponse = await axios.get(gameDetailsUrl, {
                headers: {
                  Authorization: `Bearer ${process.env.BGG_API_KEY}`,
                },
              });
              if (gameResponse.status !== 200) {
                throw new Error("Failed to fetch the game details");
              }
              const gameXmlText = await gameResponse.data;
              return parseStringPromise(gameXmlText);
            },
            (ids) => `ids=${ids.length}`,
          );

          const newGames = [];
          for (let i = 0; i < newGameIds.length; i += 20) {
            const batchIds = newGameIds.slice(i, i + 20);
            const gameResult = await fetchGameDetailsWithDelay(batchIds);
            const gamesToInsert = (gameResult.items.item || []).map((game) => ({
              id: parseInt(game.$?.id) || "N/A",
              name: game.name?.[0]?.$.value || "No name available",
              description: game.description?.[0] || "No description available",
              yearPublished: game.yearpublished?.[0]?.$.value || "N/A",
              minPlayers: game.minplayers?.[0]?.$.value || "N/A",
              maxPlayers: game.maxplayers?.[0]?.$.value || "N/A",
              playingTime: game.playingtime?.[0]?.$.value || "N/A",
              minAge: game.minage?.[0]?.$.value || "N/A",
              thumbnail:
                game.thumbnail?.[0] ||
                "https://placehold.co/388x256?text=No+Image",
              categories:
                game.link
                  ?.filter((link) => link.$.type === "boardgamecategory")
                  .map((link) => link.$.value) || [],
              mechanics:
                game.link
                  ?.filter((link) => link.$.type === "boardgamemechanic")
                  .map((link) => link.$.value) || [],
              designer:
                game.link
                  ?.filter((link) => link.$.type === "boardgamedesigner")
                  .map((link) => link.$.value) || [],
              artist:
                game.link
                  ?.filter((link) => link.$.type === "boardgameartist")
                  .map((link) => link.$.value) || [],
              publisher:
                game.link
                  ?.filter((link) => link.$.type === "boardgamepublisher")
                  .map((link) => link.$.value) || [],
              dateAdded: new Date(),
            }));

            // Insert each game into MongoDB as it is fetched
            for (const game of gamesToInsert) {
              await gamesCollection.updateOne(
                { id: game.id },
                { $set: game },
                { upsert: true },
              );
              newGames.push(game);
            }

            if (i + 20 < newGameIds.length) {
              await new Promise((resolve) => setTimeout(resolve, 5500));
            }
          }

          await refreshCommunityPopularGames();
        }

        // Retrieve plays from database
        const finalPlays = await playsCollection
          .find({ username, year: WRAPPED_YEAR })
          .toArray();

        res.json({
          username,
          year: WRAPPED_YEAR,
          totalPlays: finalPlays.length,
          plays: finalPlays,
        });
      } catch (error) {
        console.error("Error fetching user plays:", error.message);
        res
          .status(500)
          .json({ error: "Failed to fetch user plays", message: error.message });
      }
    },
    (req) => `username=${req.params.username}`,
  );

  return { getPlays };
}
