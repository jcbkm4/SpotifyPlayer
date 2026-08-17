import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import User from "../models/User";
import ApiError from "../utils/ApiError";
import { signSessionToken, verifySessionToken } from "../middleware/authMiddleware";
import { validatedBody } from "../middleware/validate";
import logger from "../config/logger";

// ─── Schemas ─────────────────────────────────────────────────────
export const signupSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100),
  email: z.string().trim().toLowerCase().email("Invalid email format").max(254),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    // bcrypt silently truncates beyond 72 bytes; rejecting is honest.
    .max(72, "Password must be at most 72 characters"),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email format").max(254),
  password: z.string().min(1, "Password is required").max(72),
});

type SignupBody = z.infer<typeof signupSchema>;
type LoginBody = z.infer<typeof loginSchema>;

const BCRYPT_ROUNDS = env.isTest ? 4 : 12;

/** The user shape safe to return over the wire — never the password hash. */
const publicUser = (user: { id?: string; name: string; email: string }) => ({
  _id: user.id,
  name: user.name,
  email: user.email,
});

// @desc    Register a new user
// @route   POST /api/auth/signup
export const registerUser = async (req: Request, res: Response): Promise<void> => {
  const { name, email, password } = validatedBody<SignupBody>(req);

  const existing = await User.findOne({ email }).select("_id").lean();
  if (existing) {
    // Signup is unavoidably an account-existence oracle; rate limiting on this
    // route is what keeps it from being enumerable at scale.
    throw ApiError.conflict("An account with this email already exists");
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  try {
    const user = await User.create({ name, email, passwordHash });
    logger.info("user registered", { userId: user.id });

    res.status(201).json({
      ...publicUser(user),
      token: signSessionToken(user.id),
    });
  } catch (error) {
    // Two simultaneous signups for one address: the unique index is the real
    // guard, the check above is only a fast path.
    if ((error as { code?: number }).code === 11000) {
      throw ApiError.conflict("An account with this email already exists");
    }
    throw error;
  }
};

// @desc    Authenticate a user
// @route   POST /api/auth/login
export const loginUser = async (req: Request, res: Response): Promise<void> => {
  const { email, password } = validatedBody<LoginBody>(req);

  // passwordHash is `select: false` on the schema and must be asked for.
  const user = await User.findOne({ email }).select("+passwordHash");

  // Hash against a dummy value when the user is absent so the response time
  // does not reveal whether the address is registered.
  const hash = user?.passwordHash ?? "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv";
  const matches = await bcrypt.compare(password, hash);

  if (!user || !matches) {
    logger.warn("failed login attempt", { email });
    throw ApiError.unauthorized("Invalid email or password");
  }

  res.json({
    ...publicUser(user),
    token: signSessionToken(user.id),
  });
};

// @desc    Exchange a valid (or recently expired) token for a fresh one
// @route   POST /api/auth/refresh
export const refreshToken = async (req: Request, res: Response): Promise<void> => {
  const header = req.headers.authorization;
  const [scheme, token] = header?.split(" ") ?? [];

  if (!/^Bearer$/i.test(scheme ?? "") || !token) {
    throw ApiError.unauthorized("No token provided");
  }

  let userId: string;

  try {
    userId = verifySessionToken(token).id;
  } catch (error) {
    // A token that expired minutes ago should still be renewable — otherwise a
    // user who left a tab open is logged out with no way back except re-login.
    // Signature and purpose are still enforced; only the clock is relaxed.
    if (error instanceof jwt.TokenExpiredError) {
      try {
        const stale = jwt.verify(token, env.JWT_SECRET, {
          ignoreExpiration: true,
        }) as { id?: string; typ?: string; exp?: number };

        const GRACE_SECONDS = 7 * 24 * 60 * 60;
        const expiredFor = Math.floor(Date.now() / 1000) - (stale.exp ?? 0);

        if (
          !stale.id ||
          (stale.typ && stale.typ !== "session") ||
          expiredFor > GRACE_SECONDS
        ) {
          throw ApiError.unauthorized("Session expired, please log in again");
        }

        userId = stale.id;
      } catch (inner) {
        if (inner instanceof ApiError) throw inner;
        throw ApiError.unauthorized("Session expired, please log in again");
      }
    } else {
      throw ApiError.unauthorized("Invalid token, please log in again");
    }
  }

  const user = await User.findById(userId).select("name email");
  if (!user) throw ApiError.unauthorized("User no longer exists");

  res.json({
    ...publicUser(user),
    token: signSessionToken(user.id),
  });
};

// @desc    Return the authenticated user
// @route   GET /api/auth/me
export const getMe = async (req: Request, res: Response): Promise<void> => {
  const user = await User.findById(req.user!.id).select(
    "name email spotifyConnectedAt",
  );
  if (!user) throw ApiError.unauthorized("User no longer exists");

  res.json({
    ...publicUser(user),
    spotifyConnected: Boolean(user.spotifyConnectedAt),
  });
};
