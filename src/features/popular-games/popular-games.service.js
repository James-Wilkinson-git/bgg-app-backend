import { COMMUNITY_POPULAR_GAMES_META_ID } from "../../config/constants.js";

export function createPopularGamesService({
  gamesCollection,
  metaCollection,
  playsCollection,
  year,
}) {
  const buildCommunityPopularGames = async () => {
    const popularGames = await playsCollection
      .aggregate([
        { $match: { year } },
        {
          $group: {
            _id: "$item.objectid",
            gameName: { $first: "$item.name" },
            playCount: { $sum: { $toInt: "$quantity" } },
            uniquePlayers: { $addToSet: "$username" },
          },
        },
        {
          $project: {
            gameName: 1,
            playCount: 1,
            playerCount: { $size: "$uniquePlayers" },
          },
        },
        {
          $addFields: {
            // Rank by the product of log-scaled play and player counts.
            popularityScore: {
              $multiply: [
                { $ln: { $add: [1, { $max: [0, "$playCount"] }] } },
                { $ln: { $add: [1, "$playerCount"] } },
              ],
            },
          },
        },
        {
          $sort: {
            popularityScore: -1,
            playerCount: -1,
            playCount: -1,
          },
        },
        { $project: { popularityScore: 0 } },
        { $limit: 20 },
      ])
      .toArray();

    const gameIds = popularGames.map((game) => parseInt(game._id));
    const gameDetails = await gamesCollection
      .find({ id: { $in: gameIds } }, { projection: { id: 1, thumbnail: 1 } })
      .toArray();

    const thumbnailMap = {};
    gameDetails.forEach((game) => {
      thumbnailMap[game.id] = game.thumbnail;
    });

    return popularGames.map((game) => {
      const gameId = parseInt(game._id);
      return {
        ...game,
        thumbnail: thumbnailMap[gameId] || null,
      };
    });
  };

  const getCommunityPopularGames = async () => {
    const cache = await metaCollection.findOne(
      { _id: COMMUNITY_POPULAR_GAMES_META_ID },
      { projection: { popularGames: 1 } },
    );
    return Array.isArray(cache?.popularGames) ? cache.popularGames : null;
  };

  const saveCommunityPopularGames = (popularGames, revision) =>
    metaCollection.updateOne(
      { _id: COMMUNITY_POPULAR_GAMES_META_ID, revision },
      { $set: { popularGames, updatedAt: new Date() } },
    );

  const refreshCommunityPopularGames = async () => {
    const cacheState = await metaCollection.findOne(
      { _id: COMMUNITY_POPULAR_GAMES_META_ID },
      { projection: { revision: 1 } },
    );
    const revision = cacheState?.revision ?? 0;
    const popularGames = await buildCommunityPopularGames();
    const saveResult = await saveCommunityPopularGames(popularGames, revision);
    const latestPopularGames =
      saveResult.matchedCount === 0 ? await getCommunityPopularGames() : null;

    // Do not return an older in-flight aggregation if a newer refresh won the race.
    return latestPopularGames ?? popularGames;
  };

  const invalidateCommunityPopularGames = async () => {
    // The revision prevents an in-flight older aggregation from overwriting new data.
    await metaCollection.updateOne(
      { _id: COMMUNITY_POPULAR_GAMES_META_ID },
      {
        $inc: { revision: 1 },
        $unset: { popularGames: "", updatedAt: "" },
      },
      { upsert: true },
    );
  };

  return {
    getCommunityPopularGames,
    invalidateCommunityPopularGames,
    refreshCommunityPopularGames,
  };
}
