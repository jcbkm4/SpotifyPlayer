import { api, createTestUser } from "./helpers";
import ListeningHistory from "../src/models/ListeningHistory";

const play = (overrides: Partial<Record<string, unknown>> = {}) => ({
  spotifyTrackId: "4uLU6hMCjMI75M1A2tKUQC",
  trackName: "Bohemian Rhapsody",
  artistName: "Queen",
  albumArt: "https://example.com/art.jpg",
  durationMs: 354000,
  ...overrides,
});

/** Seeds `count` plays for one artist, one row per play, most recent last. */
const seedArtistPlays = async (
  userId: string,
  artistName: string,
  count: number,
  durationMs = 600000,
) => {
  await ListeningHistory.insertMany(
    Array.from({ length: count }, () => ({
      userId,
      spotifyTrackId: `${artistName.toLowerCase()}-track`,
      trackName: `${artistName} Song`,
      artistName,
      albumArt: "",
      durationMs,
      playedAt: new Date(),
    })),
  );
};

const seedHistoryRows = async (userId: string, count: number) => {
  await ListeningHistory.insertMany(
    Array.from({ length: count }, (_, i) => ({
      userId,
      spotifyTrackId: `row-${i}`,
      trackName: `Row ${i}`,
      artistName: "Row Artist",
      durationMs: 1000,
      // Spaced apart so `playedAt desc` ordering is deterministic.
      playedAt: new Date(Date.now() - i * 1000),
    })),
  );
};

describe("POST /api/analytics/log", () => {
  it("rejects a request with no token", async () => {
    const res = await api().post("/api/analytics/log").send(play());
    expect(res.status).toBe(401);
  });

  it("rejects a body missing trackName", async () => {
    const user = await createTestUser();
    const { trackName, ...rest } = play();
    const res = await api().post("/api/analytics/log").set(...user.authHeader).send(rest);

    expect(res.status).toBe(400);
  });

  it("creates a play record on first log", async () => {
    const user = await createTestUser();
    const res = await api().post("/api/analytics/log").set(...user.authHeader).send(play());

    expect(res.status).toBe(201);
    expect(res.body.spotifyTrackId).toBe(play().spotifyTrackId);

    const count = await ListeningHistory.countDocuments({ userId: user.id });
    expect(count).toBe(1);
  });

  // The client re-emits a "now playing" log on every remount of the player
  // page. Without this dedupe, ten reloads of one song recorded ten plays.
  it("deduplicates a repeat log of the same track within the 60s window", async () => {
    const user = await createTestUser();
    await api().post("/api/analytics/log").set(...user.authHeader).send(play());

    const res = await api().post("/api/analytics/log").set(...user.authHeader).send(play());

    expect(res.status).toBe(200);
    expect(res.body.deduplicated).toBe(true);

    const count = await ListeningHistory.countDocuments({ userId: user.id });
    expect(count).toBe(1);
  });

  it("still logs a different track played within the same window", async () => {
    const user = await createTestUser();
    await api().post("/api/analytics/log").set(...user.authHeader).send(play());

    const res = await api()
      .post("/api/analytics/log")
      .set(...user.authHeader)
      .send(play({ spotifyTrackId: "differentTrackId123" }));

    expect(res.status).toBe(201);

    const count = await ListeningHistory.countDocuments({ userId: user.id });
    expect(count).toBe(2);
  });

  it("logs a fresh row once a prior play has aged out of the dedupe window", async () => {
    const user = await createTestUser();
    // Inserted directly so the row's `playedAt` is unambiguously outside the
    // 60s window, rather than depending on real wall-clock delay in the test.
    await ListeningHistory.create({
      ...play(),
      userId: user.id,
      playedAt: new Date(Date.now() - 61 * 1000),
    });

    const res = await api().post("/api/analytics/log").set(...user.authHeader).send(play());

    expect(res.status).toBe(201);

    const count = await ListeningHistory.countDocuments({ userId: user.id });
    expect(count).toBe(2);
  });
});

describe("GET /api/analytics/stats", () => {
  it("rejects a request with no token", async () => {
    const res = await api().get("/api/analytics/stats");
    expect(res.status).toBe(401);
  });

  it("aggregates totals, top artists and top tracks", async () => {
    const user = await createTestUser();
    // Strictly decreasing counts avoid tie-order ambiguity at the top-5 cutoff.
    const counts = [7, 6, 5, 4, 3, 2, 1];
    for (let i = 0; i < counts.length; i++) {
      await seedArtistPlays(user.id, `Artist${i + 1}`, counts[i]);
    }

    const res = await api().get("/api/analytics/stats").set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(res.body.totalPlays).toBe(28); // 7+6+5+4+3+2+1
    expect(res.body.totalMinutes).toBe(280); // 28 plays * 10 minutes each
    expect(res.body.totalHours).toBe(5); // round(280/60)

    expect(res.body.topArtists).toHaveLength(5);
    expect(res.body.topArtists.map((a: { artistName: string }) => a.artistName)).toEqual([
      "Artist1",
      "Artist2",
      "Artist3",
      "Artist4",
      "Artist5",
    ]);
    expect(res.body.topArtists.map((a: { playCount: number }) => a.playCount)).toEqual([
      7, 6, 5, 4, 3,
    ]);

    expect(res.body.topTracks).toHaveLength(5);
    expect(res.body.topTracks[0].playCount).toBe(7);
    expect(res.body.topTracks[0].artistName).toBe("Artist1");
  });

  it("only aggregates the calling user's plays", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    await seedArtistPlays(userA.id, "OnlyA", 3);
    await seedArtistPlays(userB.id, "OnlyB", 2);

    const res = await api().get("/api/analytics/stats").set(...userA.authHeader);

    expect(res.body.totalPlays).toBe(3);
    expect(res.body.topArtists.map((a: { artistName: string }) => a.artistName)).toEqual([
      "OnlyA",
    ]);
  });

  it("returns zeroed stats for a user with no history", async () => {
    const user = await createTestUser();
    const res = await api().get("/api/analytics/stats").set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(res.body.totalPlays).toBe(0);
    expect(res.body.totalMinutes).toBe(0);
    expect(res.body.topArtists).toEqual([]);
    expect(res.body.topTracks).toEqual([]);
  });
});

describe("GET /api/analytics/history", () => {
  it("rejects a request with no token", async () => {
    const res = await api().get("/api/analytics/history");
    expect(res.status).toBe(401);
  });

  it("paginates correctly", async () => {
    const user = await createTestUser();
    await seedHistoryRows(user.id, 25);

    const res = await api()
      .get("/api/analytics/history?page=2&limit=10")
      .set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(res.body.history).toHaveLength(10);
    expect(res.body.pagination).toEqual({ page: 2, limit: 10, total: 25, pages: 3 });
  });

  it.each([
    ["limit=99999999", "limit=99999999"],
    ["page=abc", "page=abc"],
  ])("rejects %s with 400", async (_label, qs) => {
    const user = await createTestUser();
    const res = await api().get(`/api/analytics/history?${qs}`).set(...user.authHeader);
    expect(res.status).toBe(400);
  });

  it("only returns the calling user's history", async () => {
    const userA = await createTestUser();
    const userB = await createTestUser();
    await seedHistoryRows(userA.id, 2);
    await seedHistoryRows(userB.id, 3);

    const res = await api().get("/api/analytics/history").set(...userA.authHeader);

    expect(res.body.pagination.total).toBe(2);
    expect(res.body.history).toHaveLength(2);
  });
});
