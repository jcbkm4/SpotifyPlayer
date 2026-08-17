/**
 * Endpoint latency benchmark.
 *
 * Measures in-process request latency: Express routing, validation, auth, and
 * the MongoDB round trip, with no network hop to the server. Real-world figures
 * add proxy and internet latency on top, and any endpoint that calls Spotify
 * adds that upstream call — so treat these as the floor, and as a regression
 * baseline rather than a production SLO.
 *
 * Run with: npm run bench
 */

import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app";
import User from "../src/models/User";
import Favorite from "../src/models/Favorite";
import ListeningHistory from "../src/models/ListeningHistory";
import Lyric from "../src/models/Lyric";
import { signSessionToken } from "../src/middleware/authMiddleware";

const WARMUP = 20;
const ITERATIONS = 200;

interface Case {
  name: string;
  run: () => Promise<unknown>;
}

const percentile = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];

const measure = async ({ name, run }: Case) => {
  for (let i = 0; i < WARMUP; i++) await run();

  const samples: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const start = process.hrtime.bigint();
    await run();
    samples.push(Number(process.hrtime.bigint() - start) / 1e6);
  }

  samples.sort((a, b) => a - b);

  return {
    name,
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    p99: percentile(samples, 99),
    max: samples[samples.length - 1],
    mean: samples.reduce((a, b) => a + b, 0) / samples.length,
  };
};

const main = async () => {
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = "silent";

  const mongoUrl = process.env.MONGO_URL;
  if (!mongoUrl) {
    console.error("MONGO_URL is required. Run via `npm run bench`.");
    process.exit(1);
  }

  await mongoose.connect(mongoUrl);
  const app = createApp();

  // ─── Seed ──────────────────────────────────────────────────────
  const user = await User.create({
    name: "Bench User",
    email: `bench-${Date.now()}@example.com`,
    passwordHash: "$2a$04$abcdefghijklmnopqrstuvwxyz012345678901234567890123456",
  });
  const auth: [string, string] = ["Authorization", `Bearer ${signSessionToken(user.id)}`];

  const trackIds = Array.from({ length: 50 }, (_, i) => `benchtrack${String(i).padStart(12, "0")}`);

  await Favorite.insertMany(
    trackIds.slice(0, 25).map((id) => ({
      userId: user._id,
      spotifyTrackId: id,
      trackName: `Track ${id}`,
      artistName: "Bench Artist",
    })),
  );

  await ListeningHistory.insertMany(
    Array.from({ length: 500 }, (_, i) => ({
      userId: user._id,
      spotifyTrackId: trackIds[i % trackIds.length],
      trackName: `Track ${i % 50}`,
      artistName: `Artist ${i % 10}`,
      durationMs: 210000,
      playedAt: new Date(Date.now() - i * 60000),
    })),
  );

  await Lyric.insertMany(
    trackIds.slice(0, 30).map((id) => ({
      spotifyTrackId: id,
      trackName: `Track ${id}`,
      artistName: "Bench Artist",
      plainLyrics: "la ".repeat(200),
    })),
  );

  // Ensure indexes exist, otherwise the first queries measure index builds.
  await Promise.all([
    Favorite.syncIndexes(),
    ListeningHistory.syncIndexes(),
    Lyric.syncIndexes(),
    User.syncIndexes(),
  ]);

  const cases: Case[] = [
    { name: "GET  /health", run: () => request(app).get("/health") },
    { name: "GET  /health/ready", run: () => request(app).get("/health/ready") },
    { name: "GET  /api/auth/me", run: () => request(app).get("/api/auth/me").set(...auth) },
    {
      name: "GET  /api/favorites",
      run: () => request(app).get("/api/favorites").set(...auth),
    },
    {
      name: "GET  /api/favorites/check/:id (single)",
      run: () => request(app).get(`/api/favorites/check/${trackIds[0]}`).set(...auth),
    },
    {
      name: "POST /api/favorites/check (batch of 50)",
      run: () =>
        request(app).post("/api/favorites/check").set(...auth).send({ trackIds }),
    },
    {
      name: "GET  /api/analytics/stats (500 rows)",
      run: () => request(app).get("/api/analytics/stats").set(...auth),
    },
    {
      name: "GET  /api/analytics/history",
      run: () => request(app).get("/api/analytics/history?page=1&limit=20").set(...auth),
    },
    { name: "GET  /api/lyrics/all", run: () => request(app).get("/api/lyrics/all") },
    {
      name: "GET  /api/lyrics (cache hit)",
      run: () =>
        request(app)
          .get("/api/lyrics")
          .query({
            trackName: "Track x",
            artistName: "Bench Artist",
            spotifyTrackId: trackIds[0],
          })
          .set(...auth),
    },
    {
      name: "GET  /api/auth/me (no token → 401)",
      run: () => request(app).get("/api/auth/me"),
    },
  ];

  const results = [];
  for (const testCase of cases) results.push(await measure(testCase));

  // ─── Report ────────────────────────────────────────────────────
  const pad = (s: string, n: number) => s.padEnd(n);
  const num = (n: number) => `${n.toFixed(2)}`.padStart(8);

  console.log(`\nEndpoint latency — ${ITERATIONS} iterations each (milliseconds)\n`);
  console.log(
    `${pad("endpoint", 42)}${pad("p50", 9)}${pad("p95", 9)}${pad("p99", 9)}${pad("max", 9)}`,
  );
  console.log("─".repeat(78));

  for (const r of results) {
    console.log(`${pad(r.name, 42)}${num(r.p50)} ${num(r.p95)} ${num(r.p99)} ${num(r.max)}`);
  }

  const batch = results.find((r) => r.name.includes("batch of 50"));
  const single = results.find((r) => r.name.includes("single"));
  if (batch && single) {
    console.log(
      `\nBatch favorites check vs. 50 sequential single checks:` +
        `\n  batch of 50 : ${batch.p50.toFixed(2)} ms` +
        `\n  50 × single : ${(single.p50 * 50).toFixed(2)} ms (extrapolated)` +
        `\n  reduction   : ${(100 - (batch.p50 / (single.p50 * 50)) * 100).toFixed(1)}%`,
    );
  }

  console.log(
    "\nNote: in-process timings. Add network RTT for real clients, and the " +
      "upstream call for Spotify-backed endpoints.\n",
  );

  await User.deleteMany({ _id: user._id });
  await Promise.all([
    Favorite.deleteMany({ userId: user._id }),
    ListeningHistory.deleteMany({ userId: user._id }),
    Lyric.deleteMany({ spotifyTrackId: { $in: trackIds } }),
  ]);
  await mongoose.disconnect();
};

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
