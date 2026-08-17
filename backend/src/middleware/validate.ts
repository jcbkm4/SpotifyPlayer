import { NextFunction, Request, Response } from "express";
import { ZodError, ZodTypeAny, z } from "zod";
import ApiError from "../utils/ApiError";

/**
 * Schema validation for request `body`, `query` and `params`.
 *
 * Validated output replaces `req.validated`, so handlers read parsed, coerced,
 * bounded values instead of raw strings. Handlers must never reach past this
 * into `req.query` — that is how `position_ms=undefined` reached the Spotify API.
 */

export interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      validated?: {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      };
    }
  }
}

export const validate =
  (schemas: ValidationSchemas) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.validated = {
        ...(schemas.body ? { body: schemas.body.parse(req.body) } : {}),
        ...(schemas.query ? { query: schemas.query.parse(req.query) } : {}),
        ...(schemas.params ? { params: schemas.params.parse(req.params) } : {}),
      };
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        next(
          ApiError.badRequest(
            "Request validation failed",
            error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          ),
        );
        return;
      }
      next(error);
    }
  };

/** Typed accessors so handlers do not cast at every call site. */
export const validatedBody = <T>(req: Request): T => req.validated?.body as T;
export const validatedQuery = <T>(req: Request): T => req.validated?.query as T;
export const validatedParams = <T>(req: Request): T => req.validated?.params as T;

// ─── Shared field schemas ────────────────────────────────────────

/** Spotify ids are base62, 22 chars. Manual dictionary entries use a prefix. */
export const spotifyTrackId = z
  .string()
  .trim()
  .min(1, "Track id is required")
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "Track id contains invalid characters");

export const spotifyUri = z
  .string()
  .trim()
  .regex(/^spotify:[a-z]+:[A-Za-z0-9]+$/, "Invalid Spotify URI")
  .max(200);

export const shortText = (max = 300) => z.string().trim().min(1).max(max);
export const optionalText = (max = 300) =>
  z.string().trim().max(max).optional().default("");

/** Bounds every list endpoint so `?limit=99999999` cannot scan a collection. */
export const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine(
    (v) => v === "" || /^https?:\/\//i.test(v),
    "Must be an http(s) URL",
  );

export default validate;
