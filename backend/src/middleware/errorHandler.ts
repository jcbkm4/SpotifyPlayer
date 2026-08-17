import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import mongoose from "mongoose";
import { env } from "../config/env";
import logger, { serializeError } from "../config/logger";
import ApiError, { isApiError } from "../utils/ApiError";

/** Terminal 404 for any request that matched no route. */
export const notFoundHandler = (req: Request, _res: Response, next: NextFunction): void => {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.path}`));
};

interface ErrorBody {
  message: string;
  code: string;
  requestId?: string;
  details?: unknown;
  stack?: string;
}

/**
 * Translates anything thrown into a client-safe response.
 *
 * The rule: only errors that explicitly declare themselves safe (`ApiError`) or
 * that we recognise and map here get their message forwarded. Everything else
 * becomes a generic 500, because the alternative — the previous
 * `err.message || "Internal Server Error"` — happily forwarded Mongo driver
 * internals, connection strings and validation paths to the browser.
 */
export const errorHandler = (
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (res.headersSent) {
    next(err);
    return;
  }

  let status = 500;
  let body: ErrorBody = { message: "Internal server error", code: "INTERNAL_ERROR" };

  if (isApiError(err)) {
    status = err.status;
    body = { message: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) };
  } else if (err instanceof ZodError) {
    status = 400;
    body = {
      message: "Request validation failed",
      code: "VALIDATION_ERROR",
      details: err.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    };
  } else if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    body = {
      message: "Invalid data",
      code: "VALIDATION_ERROR",
      details: Object.keys(err.errors),
    };
  } else if (err instanceof mongoose.Error.CastError) {
    // A malformed ObjectId in a path param is a client mistake, not a fault.
    status = 400;
    body = { message: `Invalid value for '${err.path}'`, code: "INVALID_ID" };
  } else if ((err as { code?: number })?.code === 11000) {
    status = 409;
    body = { message: "Resource already exists", code: "DUPLICATE" };
  } else if ((err as { type?: string })?.type === "entity.too.large") {
    status = 413;
    body = { message: "Request body too large", code: "PAYLOAD_TOO_LARGE" };
  } else if ((err as { type?: string })?.type === "entity.parse.failed") {
    status = 400;
    body = { message: "Malformed JSON body", code: "MALFORMED_JSON" };
  }

  const logFields = {
    method: req.method,
    path: req.originalUrl,
    status,
    error: serializeError(err),
  };

  if (status >= 500) {
    logger.error("unhandled error", logFields);
  } else {
    logger.warn("request error", logFields);
  }

  const requestId = res.getHeader("X-Request-Id");
  if (typeof requestId === "string") body.requestId = requestId;

  // Stacks are a debugging aid outside production only.
  if (!env.isProduction && err instanceof Error && status >= 500) {
    body.stack = err.stack;
  }

  res.status(status).json(body);
};

export default errorHandler;
