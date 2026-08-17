import jwt from "jsonwebtoken";
import { api, createTestUser } from "./helpers";
import User from "../src/models/User";
import { TOKEN_TYPE } from "../src/middleware/authMiddleware";

const validSignup = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  password: "correct-horse-battery",
};

describe("POST /api/auth/signup", () => {
  it("creates a user and returns a session token", async () => {
    const res = await api().post("/api/auth/signup").send(validSignup);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: validSignup.name, email: validSignup.email });
    expect(typeof res.body.token).toBe("string");
    expect(res.body._id).toBeTruthy();
  });

  it("never returns the password hash", async () => {
    const res = await api().post("/api/auth/signup").send(validSignup);

    expect(res.body.passwordHash).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain("$2a$");
  });

  it("stores the password hashed, not in plaintext", async () => {
    await api().post("/api/auth/signup").send(validSignup);

    const user = await User.findOne({ email: validSignup.email }).select("+passwordHash");
    expect(user!.passwordHash).not.toBe(validSignup.password);
    expect(user!.passwordHash).toMatch(/^\$2[aby]\$/);
  });

  it("normalises the email to lowercase so accounts cannot be duplicated by case", async () => {
    await api().post("/api/auth/signup").send({ ...validSignup, email: "ADA@Example.COM" });

    const res = await api().post("/api/auth/signup").send(validSignup);
    expect(res.status).toBe(409);
  });

  it.each([
    ["missing name", { email: "a@b.com", password: "longenoughpassword" }],
    ["invalid email", { name: "A", email: "not-an-email", password: "longenoughpassword" }],
    ["short password", { name: "A", email: "a@b.com", password: "short" }],
    ["empty body", {}],
  ])("rejects %s with 400", async (_label, body) => {
    const res = await api().post("/api/auth/signup").send(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BAD_REQUEST");
  });

  it("rejects a duplicate email with 409", async () => {
    await api().post("/api/auth/signup").send(validSignup);
    const res = await api().post("/api/auth/signup").send(validSignup);

    expect(res.status).toBe(409);
  });
});

describe("POST /api/auth/login", () => {
  beforeEach(async () => {
    await api().post("/api/auth/signup").send(validSignup);
  });

  it("returns a token for correct credentials", async () => {
    const res = await api()
      .post("/api/auth/login")
      .send({ email: validSignup.email, password: validSignup.password });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
  });

  it("accepts a differently-cased email", async () => {
    const res = await api()
      .post("/api/auth/login")
      .send({ email: "ADA@EXAMPLE.COM", password: validSignup.password });

    expect(res.status).toBe(200);
  });

  it("rejects a wrong password with 401", async () => {
    const res = await api()
      .post("/api/auth/login")
      .send({ email: validSignup.email, password: "wrong-password" });

    expect(res.status).toBe(401);
  });

  it("gives an unknown email the same response as a wrong password", async () => {
    const unknown = await api()
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: "wrong-password" });
    const wrong = await api()
      .post("/api/auth/login")
      .send({ email: validSignup.email, password: "wrong-password" });

    // Identical status and message: the response must not reveal which accounts exist.
    expect(unknown.status).toBe(wrong.status);
    expect(unknown.body.message).toBe(wrong.body.message);
  });
});

describe("token verification", () => {
  it("rejects a request with no token", async () => {
    const res = await api().get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("rejects a token signed with a different secret", async () => {
    const forged = jwt.sign({ id: "507f1f77bcf86cd799439011" }, "not-the-real-secret");
    const res = await api().get("/api/auth/me").set("Authorization", `Bearer ${forged}`);

    expect(res.status).toBe(401);
  });

  it("rejects a Spotify OAuth state token used as a session token", async () => {
    // Both are signed with JWT_SECRET; only the purpose claim separates them.
    // Without that check, a state value would authenticate API calls.
    const user = await createTestUser();
    const stateToken = jwt.sign(
      { id: user.id, typ: TOKEN_TYPE.spotifyState },
      process.env.JWT_SECRET as string,
      { expiresIn: "10m" },
    );

    const res = await api()
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${stateToken}`);

    expect(res.status).toBe(401);
  });

  it("reports an expired token distinctly so the client can refresh", async () => {
    const user = await createTestUser();
    const expired = jwt.sign(
      { id: user.id, typ: TOKEN_TYPE.session },
      process.env.JWT_SECRET as string,
      { expiresIn: "-1h" },
    );

    const res = await api().get("/api/auth/me").set("Authorization", `Bearer ${expired}`);

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("TOKEN_EXPIRED");
  });

  it.each([
    ["malformed scheme", "Token abc"],
    ["empty bearer", "Bearer "],
    ["garbage token", "Bearer not.a.jwt"],
  ])("rejects %s", async (_label, header) => {
    const res = await api().get("/api/auth/me").set("Authorization", header);
    expect(res.status).toBe(401);
  });
});

describe("POST /api/auth/refresh", () => {
  it("issues a new token for a valid session", async () => {
    const user = await createTestUser();
    const res = await api().post("/api/auth/refresh").set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
  });

  it("renews a recently expired token inside the grace window", async () => {
    const user = await createTestUser();
    const expired = jwt.sign(
      { id: user.id, typ: TOKEN_TYPE.session },
      process.env.JWT_SECRET as string,
      { expiresIn: "-1h" },
    );

    const res = await api()
      .post("/api/auth/refresh")
      .set("Authorization", `Bearer ${expired}`);

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
  });

  it("refuses a token expired beyond the grace window", async () => {
    const user = await createTestUser();
    const ancient = jwt.sign(
      { id: user.id, typ: TOKEN_TYPE.session },
      process.env.JWT_SECRET as string,
      { expiresIn: "-30d" },
    );

    const res = await api()
      .post("/api/auth/refresh")
      .set("Authorization", `Bearer ${ancient}`);

    expect(res.status).toBe(401);
  });

  it("refuses to refresh for a deleted user", async () => {
    const user = await createTestUser();
    await User.findByIdAndDelete(user.id);

    const res = await api().post("/api/auth/refresh").set(...user.authHeader);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/auth/me", () => {
  it("returns the authenticated user without secrets", async () => {
    const user = await createTestUser();
    const res = await api().get("/api/auth/me").set(...user.authHeader);

    expect(res.status).toBe(200);
    expect(res.body.email).toBe(user.email);
    expect(res.body.passwordHash).toBeUndefined();
    expect(res.body.spotifyAccessToken).toBeUndefined();
  });
});
