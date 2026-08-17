import { api, createTestUser } from "./helpers";

describe("GET /health", () => {
  it("reports ok", async () => {
    const res = await api().get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });
});

describe("GET /health/ready", () => {
  it("reports ready with a healthy database check", async () => {
    const res = await api().get("/health/ready");
    expect(res.status).toBe(200);
    expect(res.body.checks.database.healthy).toBe(true);
  });
});

describe("GET /metrics", () => {
  it("rejects a request with no token", async () => {
    const res = await api().get("/metrics");
    expect(res.status).toBe(401);
  });

  it("returns operational data for an authenticated caller", async () => {
    const user = await createTestUser();
    const res = await api().get("/metrics").set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(typeof res.body.latency).toBe("object");
    expect(res.body.latency).not.toBeNull();
  });
});

describe("unknown routes", () => {
  it("returns a structured 404", async () => {
    const res = await api().get("/api/this-route-does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });
});

describe("security headers", () => {
  it("sets helmet's nosniff header and removes X-Powered-By", async () => {
    const res = await api().get("/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("malformed request bodies", () => {
  it("rejects malformed JSON with 400 MALFORMED_JSON", async () => {
    const res = await api()
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send("{oops");

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("MALFORMED_JSON");
  });

  it("rejects an oversized body with 413", async () => {
    const res = await api()
      .post("/api/auth/signup")
      .send({
        name: "A",
        email: "a@b.com",
        // Comfortably over the 100kb express.json() limit.
        password: "x".repeat(200_000),
      });

    expect(res.status).toBe(413);
  });
});

describe("error response hygiene", () => {
  it("never leaks a stack trace or a Mongo connection string on 400/404/401", async () => {
    const responses = await Promise.all([
      api().get("/api/this-route-does-not-exist"), // 404
      api().get("/api/favorites"), // 401, no token
      api().post("/api/auth/signup").send({}), // 400, empty body
    ]);

    for (const res of responses) {
      expect(res.body.stack).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain("mongodb://");
    }
  });
});

describe("authentication is required on every protected /api route", () => {
  const protectedPaths: Array<["get" | "post" | "delete", string]> = [
    ["get", "/api/auth/me"],
    ["post", "/api/auth/refresh"],
    ["get", "/api/favorites"],
    ["post", "/api/favorites"],
    ["post", "/api/favorites/check"],
    ["get", "/api/favorites/check/abc"],
    ["delete", "/api/favorites/abc"],
    ["post", "/api/analytics/log"],
    ["get", "/api/analytics/stats"],
    ["get", "/api/analytics/history"],
    ["get", "/api/lyrics"],
    ["post", "/api/lyrics/manual"],
    ["get", "/api/spotify/current-track"],
    ["get", "/api/spotify/profile"],
  ];

  it.each(protectedPaths)("responds 401, not 500, for %s %s", async (method, path) => {
    const res = await api()[method](path);
    expect(res.status).toBe(401);
  });
});
