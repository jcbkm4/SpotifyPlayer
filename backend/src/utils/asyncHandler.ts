import { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * Wraps an async route handler so a rejected promise reaches Express's error
 * pipeline.
 *
 * Express 4 does not await handlers: an `async` handler that throws produces an
 * unhandled rejection and a request that hangs until the client gives up. Every
 * async handler in this codebase goes through here.
 */
export const asyncHandler =
  <T extends (req: Request, res: Response, next: NextFunction) => Promise<unknown>>(
    handler: T,
  ): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

export default asyncHandler;
