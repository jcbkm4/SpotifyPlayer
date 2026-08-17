import { api, createTestUser } from "./helpers";
import Favorite from "../src/models/Favorite";

const track = (overrides: Partial<Record<string, unknown>> = {}) => ({
  spotifyTrackId: "4uLU6hMCjMI75M1A2tKUQC",
  trackName: "Bohemian Rhapsody",
  artistName: "Queen",
  albumName: "A Night at the Opera",
  albumArt: "https://example.com/art.jpg",
  trackUri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
  durationMs: 354000,
  ...overrides,
});

/** Inserts favorites directly, bypassing the API, for pagination/isolation setup. */
const seedFavorites = async (userId: string, count: number) => {
  await Favorite.insertMany(
    Array.from({ length: count }, (_, i) => ({
      userId,
      spotifyTrackId: `seed-track-${i}`,
      trackName: `Seed Track ${i}`,
      artistName: "Seed Artist",
    })),
  );
};

describe("GET /api/favorites", () => {
  it("rejects a request with no token", async () => {
    const res = await api().get("/api/favorites");
    expect(res.status).toBe(401);
  });

  it("defaults to page 1 / limit 20", async () => {
    const user = await createTestUser();
    await seedFavorites(user.id, 5);

    const res = await api().get("/api/favorites").set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(res.body.favorites).toHaveLength(5);
    expect(res.body.pagination).toEqual({ page: 1, limit: 20, total: 5, pages: 1 });
  });

  it("paginates correctly across pages", async () => {
    const user = await createTestUser();
    await seedFavorites(user.id, 25);

    const res = await api()
      .get("/api/favorites?page=2&limit=10")
      .set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(res.body.favorites).toHaveLength(10);
    expect(res.body.pagination).toEqual({ page: 2, limit: 10, total: 25, pages: 3 });
  });

  it.each([
    ["limit=99999999", "limit=99999999"],
    ["page=abc", "page=abc"],
  ])("rejects %s with 400", async (_label, qs) => {
    const user = await createTestUser();
    const res = await api().get(`/api/favorites?${qs}`).set(...user.authHeader);
    expect(res.status).toBe(400);
  });

  it("never returns another user's favorites", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    await seedFavorites(userA.id, 3);

    const res = await api().get("/api/favorites").set(...userB.authHeader);

    expect(res.body.favorites).toHaveLength(0);
    expect(res.body.pagination.total).toBe(0);
  });
});

describe("POST /api/favorites", () => {
  it("rejects a request with no token", async () => {
    const res = await api().post("/api/favorites").send(track());
    expect(res.status).toBe(401);
  });

  it("adds a track and returns 201", async () => {
    const user = await createTestUser();
    const res = await api().post("/api/favorites").set(...user.authHeader).send(track());

    expect(res.status).toBe(201);
    expect(res.body.spotifyTrackId).toBe(track().spotifyTrackId);
    expect(res.body.trackName).toBe(track().trackName);
  });

  it("rejects a body missing trackName", async () => {
    const user = await createTestUser();
    const { trackName, ...rest } = track();
    const res = await api().post("/api/favorites").set(...user.authHeader).send(rest);

    expect(res.status).toBe(400);
  });

  it("upserts rather than duplicating when the same track is added twice", async () => {
    const user = await createTestUser();
    await api().post("/api/favorites").set(...user.authHeader).send(track());
    const res = await api().post("/api/favorites").set(...user.authHeader).send(track());

    expect(res.status).toBe(201);

    const count = await Favorite.countDocuments({
      userId: user.id,
      spotifyTrackId: track().spotifyTrackId,
    });
    expect(count).toBe(1);
  });
});

describe("POST /api/favorites/check", () => {
  it("rejects a request with no token", async () => {
    const res = await api().post("/api/favorites/check").send({ trackIds: ["a"] });
    expect(res.status).toBe(401);
  });

  it("rejects an empty trackIds array with 400", async () => {
    const user = await createTestUser();
    const res = await api()
      .post("/api/favorites/check")
      .set(...user.authHeader)
      .send({ trackIds: [] });

    expect(res.status).toBe(400);
  });

  it("rejects more than 100 trackIds with 400", async () => {
    const user = await createTestUser();
    const trackIds = Array.from({ length: 101 }, (_, i) => `track${i}`);
    const res = await api()
      .post("/api/favorites/check")
      .set(...user.authHeader)
      .send({ trackIds });

    expect(res.status).toBe(400);
  });

  it("returns an entry for every requested id, including ones not favorited", async () => {
    const user = await createTestUser();
    await api().post("/api/favorites").set(...user.authHeader).send(track());

    const res = await api()
      .post("/api/favorites/check")
      .set(...user.authHeader)
      .send({ trackIds: [track().spotifyTrackId, "not-favorited-1", "not-favorited-2"] });

    expect(res.status).toBe(200);
    expect(res.body.favorites).toEqual({
      [track().spotifyTrackId]: true,
      "not-favorited-1": false,
      "not-favorited-2": false,
    });
  });

  it("never reports another user's favorite as true", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    await api().post("/api/favorites").set(...userA.authHeader).send(track());

    const res = await api()
      .post("/api/favorites/check")
      .set(...userB.authHeader)
      .send({ trackIds: [track().spotifyTrackId] });

    expect(res.body.favorites[track().spotifyTrackId]).toBe(false);
  });
});

describe("GET /api/favorites/check/:trackId", () => {
  it("rejects a request with no token", async () => {
    const res = await api().get(`/api/favorites/check/${track().spotifyTrackId}`);
    expect(res.status).toBe(401);
  });

  it("reports true once the track is favorited", async () => {
    const user = await createTestUser();
    await api().post("/api/favorites").set(...user.authHeader).send(track());

    const res = await api()
      .get(`/api/favorites/check/${track().spotifyTrackId}`)
      .set(...user.authHeader);

    expect(res.body).toEqual({ isFavorited: true });
  });

  it("reports false for a track the user never favorited", async () => {
    const user = await createTestUser();
    const res = await api()
      .get(`/api/favorites/check/${track().spotifyTrackId}`)
      .set(...user.authHeader);

    expect(res.body).toEqual({ isFavorited: false });
  });

  it("never reports another user's favorite as true", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    await api().post("/api/favorites").set(...userA.authHeader).send(track());

    const res = await api()
      .get(`/api/favorites/check/${track().spotifyTrackId}`)
      .set(...userB.authHeader);

    expect(res.body).toEqual({ isFavorited: false });
  });
});

describe("DELETE /api/favorites/:trackId", () => {
  it("rejects a request with no token", async () => {
    const res = await api().delete(`/api/favorites/${track().spotifyTrackId}`);
    expect(res.status).toBe(401);
  });

  it("removes an existing favorite and returns 200", async () => {
    const user = await createTestUser();
    await api().post("/api/favorites").set(...user.authHeader).send(track());

    const res = await api()
      .delete(`/api/favorites/${track().spotifyTrackId}`)
      .set(...user.authHeader);

    expect(res.status).toBe(200);
    const count = await Favorite.countDocuments({ userId: user.id });
    expect(count).toBe(0);
  });

  it("returns 404 when the favorite does not exist", async () => {
    const user = await createTestUser();
    const res = await api()
      .delete(`/api/favorites/${track().spotifyTrackId}`)
      .set(...user.authHeader);

    expect(res.status).toBe(404);
  });

  it("never deletes another user's favorite", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    await api().post("/api/favorites").set(...userA.authHeader).send(track());

    const res = await api()
      .delete(`/api/favorites/${track().spotifyTrackId}`)
      .set(...userB.authHeader);

    expect(res.status).toBe(404);

    const count = await Favorite.countDocuments({
      userId: userA.id,
      spotifyTrackId: track().spotifyTrackId,
    });
    expect(count).toBe(1);
  });
});
