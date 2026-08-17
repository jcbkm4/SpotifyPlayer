import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { setContextUser } from "../config/logger";
import ApiError from "../utils/ApiError";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: { id: string };
    }
  }
}

/**
 * Token purposes.
 *
 * Both session tokens and the Spotify OAuth `state` parameter are signed with
 * JWT_SECRET. Without a purpose claim they are interchangeable, so a short-lived
 * state value would be accepted as a session bearer token. `typ` keeps them
 * distinct and every verifier asserts the one it expects.
 */
export const TOKEN_TYPE = {
  session: "session",
  spotifyState: "spotify_oauth",
} as const;

export type TokenType = (typeof TOKEN_TYPE)[keyof typeof TOKEN_TYPE];

export interface SessionClaims {
  id: string;
  typ?: string;
  iat?: number;
  exp?: number;
}

export const signSessionToken = (userId: string): string =>
  jwt.sign({ id: userId, typ: TOKEN_TYPE.session }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });

/**
 * Verifies a session token.
 *
 * Tokens minted before the `typ` claim existed are still accepted, so this
 * change does not log every user out on deploy. Tokens carrying a *different*
 * purpose are always rejected.
 */
export const verifySessionToken = (token: string): SessionClaims => {
  const decoded = jwt.verify(token, env.JWT_SECRET) as SessionClaims;

  if (decoded.typ && decoded.typ !== TOKEN_TYPE.session) {
    throw new jwt.JsonWebTokenError("Token is not a session token");
  }
  if (!decoded.id || typeof decoded.id !== "string") {
    throw new jwt.JsonWebTokenError("Token is missing a subject");
  }

  return decoded;
};

const extractBearer = (req: Request): string | null => {
  const header = req.headers.authorization;
  if (!header) return null;

  const [scheme, value] = header.split(" ");
  if (!/^Bearer$/i.test(scheme ?? "") || !value) return null;

  return value.trim() || null;
};

/** Rejects the request unless it carries a valid session token. */
export const protect = (req: Request, _res: Response, next: NextFunction): void => {
  const token = extractBearer(req);

  if (!token) {
    next(ApiError.unauthorized("Not authorized, no token"));
    return;
  }

  try {
    const decoded = verifySessionToken(token);
    req.user = { id: decoded.id };
    setContextUser(decoded.id);
    next();
  } catch (error) {
    // Distinguishing expiry from invalidity lets the client refresh instead of
    // dumping the user back to the login screen.
    if (error instanceof jwt.TokenExpiredError) {
      next(new ApiError(401, "Token expired", "TOKEN_EXPIRED"));
      return;
    }
    next(ApiError.unauthorized("Not authorized, token failed"));
  }
};

/**
 * Attaches the user when a valid token is present but never rejects.
 * Used by endpoints that serve both signed-in and anonymous callers.
 */
export const optionalAuth = (req: Request, _res: Response, next: NextFunction): void => {
  const token = extractBearer(req);
  if (!token) {
    next();
    return;
  }

  try {
    const decoded = verifySessionToken(token);
    req.user = { id: decoded.id };
    setContextUser(decoded.id);
  } catch {
    // Anonymous is a valid outcome here.
  }

  next();
};

export default protect;
