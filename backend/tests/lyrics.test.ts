import mongoose from "mongoose";
import axios from "axios";
import { api, createTestUser } from "./helpers";
import Lyric from "../src/models/Lyric";
import { clearLyricsMissCache } from "../src/services/lyricsService";

/**
 * `lyricsService` (and `spotifyClient`) each build their client with a
 * module-level `axios.create(...)`, called as a side effect of importing
 * `./helpers` below. `jest.mock` is hoisted above all imports in this file,
 * so the mock `get` fn must be created *inside* the factory closure — a
 * `const` declared in this file's own body would still be in its temporal
 * dead zone when that import-time `axios.create()` call runs. Stashing it on
 * the mocked module lets the test body retrieve the same reference afterward.
 */
jest.mock("axios", () => {
  const mockGet = jest.fn();
  return {
    __esModule: true,
    default: {
      create: jest.fn(() => ({ get: mockGet })),
      __mockGet: mockGet,
    },
  };
});

const mockLyricsGet = (axios as unknown as { __mockGet: jest.Mock }).__mockGet;

beforeEach(() => {
  mockLyricsGet.mockReset();
  // The provider's negative-result cache lives in module scope and would
  // otherwise leak a "known miss" from one test into the next.
  clearLyricsMissCache();
});

const track = (overrides: Partial<Record<string, unknown>> = {}) => ({
  trackName: "Bohemian Rhapsody",
  artistName: "Queen",
  spotifyTrackId: "4uLU6hMCjMI75M1A2tKUQC",
  ...overrides,
});

describe("GET /api/lyrics/all", () => {
  it("is public and requires no token", async () => {
    const res = await api().get("/api/lyrics/all");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("is matched before the /:id route, so it never 400s as an invalid id", async () => {
    const res = await api().get("/api/lyrics/all");
    expect(res.status).not.toBe(400);
  });

  it("omits plainLyrics unless includeLyrics=true", async () => {
    await Lyric.create({
      spotifyTrackId: "cachedSong1",
      trackName: "Cached Song",
      artistName: "Cached Artist",
      plainLyrics: "la la la",
    });

    const withoutLyrics = await api().get("/api/lyrics/all");
    expect(withoutLyrics.body[0].plainLyrics).toBeUndefined();

    const withLyrics = await api().get("/api/lyrics/all?includeLyrics=true");
    expect(withLyrics.body[0].plainLyrics).toBe("la la la");
  });

  it("bounds the result to the requested limit", async () => {
    await Lyric.insertMany(
      Array.from({ length: 5 }, (_, i) => ({
        spotifyTrackId: `boundedSong${i}`,
        trackName: `Song ${i}`,
        artistName: "Artist",
      })),
    );

    const res = await api().get("/api/lyrics/all?limit=2");
    expect(res.body).toHaveLength(2);
  });

  it.each([
    ["limit=0", "limit=0"],
    ["limit=501", "limit=501"],
  ])("rejects %s with 400", async (_label, qs) => {
    const res = await api().get(`/api/lyrics/all?${qs}`);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/lyrics", () => {
  it("rejects a request with no token", async () => {
    const res = await api().get("/api/lyrics").query(track());
    expect(res.status).toBe(401);
  });

  it.each([
    ["missing trackName", { artistName: "Queen", spotifyTrackId: "abc123" }],
    ["missing artistName", { trackName: "Song", spotifyTrackId: "abc123" }],
    ["missing spotifyTrackId", { trackName: "Song", artistName: "Queen" }],
  ])("rejects %s with 400", async (_label, query) => {
    const user = await createTestUser();
    const res = await api().get("/api/lyrics").set(...user.authHeader).query(query);
    expect(res.status).toBe(400);
  });

  it("returns a cached row without calling the provider", async () => {
    const user = await createTestUser();
    await Lyric.create({
      spotifyTrackId: track().spotifyTrackId,
      trackName: track().trackName,
      artistName: track().artistName,
      syncedLyrics: "[00:01.00] la",
      plainLyrics: "la",
    });

    const res = await api().get("/api/lyrics").set(...user.authHeader).query(track());

    expect(res.status).toBe(200);
    expect(res.body.plainLyrics).toBe("la");
    expect(mockLyricsGet).not.toHaveBeenCalled();
  });

  it("fetches from the provider on a miss and caches the result", async () => {
    const user = await createTestUser();
    mockLyricsGet.mockResolvedValueOnce({
      data: { syncedLyrics: "[00:01.00] la", plainLyrics: "la" },
    });

    const res = await api().get("/api/lyrics").set(...user.authHeader).query(track());

    expect(res.status).toBe(200);
    expect(res.body.plainLyrics).toBe("la");
    expect(res.body.spotifyTrackId).toBe(track().spotifyTrackId);
    expect(mockLyricsGet).toHaveBeenCalledTimes(1);

    const stored = await Lyric.findOne({ spotifyTrackId: track().spotifyTrackId }).lean();
    expect(stored).not.toBeNull();
  });

  it("returns 404 when the provider has no match, and never makes a real network call", async () => {
    const user = await createTestUser();
    mockLyricsGet.mockRejectedValueOnce({ response: { status: 404 } });

    const res = await api().get("/api/lyrics").set(...user.authHeader).query(track());

    expect(res.status).toBe(404);
    const stored = await Lyric.findOne({ spotifyTrackId: track().spotifyTrackId }).lean();
    expect(stored).toBeNull();
  });
});

describe("POST /api/lyrics/manual", () => {
  it("rejects a request with no token", async () => {
    const res = await api()
      .post("/api/lyrics/manual")
      .send({ trackName: "Manual Song", artistName: "Manual Artist" });
    expect(res.status).toBe(401);
  });

  it("creates a manual dictionary entry", async () => {
    const user = await createTestUser();
    const res = await api()
      .post("/api/lyrics/manual")
      .set(...user.authHeader)
      .send({ trackName: "Manual Song", artistName: "Manual Artist" });

    expect(res.status).toBe(201);
    expect(res.body.isManual).toBe(true);
  });

  it("rejects a duplicate title+artist with 409", async () => {
    const user = await createTestUser();
    const body = { trackName: "Manual Song", artistName: "Manual Artist" };
    await api().post("/api/lyrics/manual").set(...user.authHeader).send(body);

    const res = await api().post("/api/lyrics/manual").set(...user.authHeader).send(body);

    expect(res.status).toBe(409);
  });
});

describe("GET /api/lyrics/:id", () => {
  it("returns 404 for a valid but absent ObjectId", async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const res = await api().get(`/api/lyrics/${id}`);
    expect(res.status).toBe(404);
  });

  it("returns 400 for a malformed id", async () => {
    const res = await api().get("/api/lyrics/not-an-id");
    expect(res.status).toBe(400);
  });

  it("returns the cached lyric document", async () => {
    const doc = await Lyric.create({
      spotifyTrackId: "song1",
      trackName: "Song",
      artistName: "Artist",
    });

    const res = await api().get(`/api/lyrics/${doc._id}`);
    expect(res.status).toBe(200);
    expect(res.body.trackName).toBe("Song");
  });
});
