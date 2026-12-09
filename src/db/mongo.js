import { MongoClient } from "mongodb";
import { COMMUNITY_POPULAR_GAMES_META_ID } from "../config/constants.js";

export function createMongoClient(uri) {
  return new MongoClient(uri, {
    maxPoolSize: 10,
    minPoolSize: 5,
    maxIdleTimeMS: 30000,
  });
}

export async function connectMongo(mongoClient) {
  await mongoClient.connect();

  const db = mongoClient.db("bgg");
  const gamesCollection = db.collection("games");
  const gameIds2025 = db.collection("2025games");
  const playsCollection = db.collection("plays");
  const metaCollection = db.collection("meta");
  const collectionSnapshotsCollection = db.collection("collectionSnapshots");
  const collectionSyncStateCollection = db.collection("collectionSyncState");

  await playsCollection.createIndex({ year: 1 });
  await collectionSnapshotsCollection.createIndex(
    { username: 1, generation: 1, gameId: 1 },
    { unique: true },
  );
  await metaCollection.updateOne(
    { _id: COMMUNITY_POPULAR_GAMES_META_ID },
    { $setOnInsert: { revision: 0 } },
    { upsert: true },
  );

  return {
    db,
    gamesCollection,
    gameIds2025,
    playsCollection,
    metaCollection,
    collectionSnapshotsCollection,
    collectionSyncStateCollection,
  };
}
