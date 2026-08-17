import type { Express } from "express";
import request from "supertest";
import { createApp } from "../src/app";
import User from "../src/models/User";
import { signSessionToken } from "../src/middleware/authMiddleware";

export const app: Express = createApp();
export const api = () => request(app);

export interface TestUser {
  id: string;
  email: string;
  name: string;
  token: string;
  authHeader: [string, string];
}

let counter = 0;

/** Creates a user directly in the database and returns a usable session token. */
export const createTestUser = async (
  overrides: Partial<{ name: string; email: string; password: string }> = {},
): Promise<TestUser> => {
  counter += 1;

  const email = overrides.email ?? `user${counter}-${Date.now()}@example.com`;
  const name = overrides.name ?? `Test User ${counter}`;

  const user = await User.create({
    name,
    email,
    // A fixed bcrypt hash: these tests never verify this password, and hashing
    // per user would dominate the suite's runtime.
    passwordHash: "$2a$04$abcdefghijklmnopqrstuvwxyz012345678901234567890123456",
  });

  const token = signSessionToken(user.id);

  return {
    id: user.id,
    email,
    name,
    token,
    authHeader: ["Authorization", `Bearer ${token}`],
  };
};

/** Attaches valid Spotify tokens to a user (encrypted by the pre-save hook). */
export const connectSpotify = async (userId: string): Promise<void> => {
  const user = await User.findById(userId).select(
    "+spotifyAccessToken +spotifyRefreshToken",
  );
  if (!user) throw new Error("user not found");

  user.setSpotifyTokens({
    accessToken: "test-access-token",
    refreshToken: "test-refresh-token",
  });
  await user.save();
};
