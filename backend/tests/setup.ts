import mongoose from "mongoose";

// Set before any application module is imported, because `config/env` validates
// the environment at import time and exits the process if it is unusable.
process.env.NODE_ENV = "test";
process.env.JWT_SECRET =
  process.env.JWT_SECRET ?? "test-secret-value-at-least-32-characters-long";
process.env.SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID ?? "test-client-id";
process.env.SPOTIFY_CLIENT_SECRET =
  process.env.SPOTIFY_CLIENT_SECRET ?? "test-client-secret";
process.env.SPOTIFY_REDIRECT_URI =
  process.env.SPOTIFY_REDIRECT_URI ?? "http://localhost:8888/api/spotify/callback";
process.env.FRONTEND_URL = process.env.FRONTEND_URL ?? "http://localhost:3000";
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? "silent";

beforeAll(async () => {
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(process.env.MONGO_URL as string, {
      serverSelectionTimeoutMS: 10000,
    });
  }
});

// A clean slate per test keeps ordering accidental rather than load-bearing.
afterEach(async () => {
  if (mongoose.connection.readyState !== 1) return;

  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
});
