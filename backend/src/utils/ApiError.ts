/**
 * An error carrying an HTTP status and a message that is safe to show a client.
 *
 * The distinction matters: anything thrown that is *not* an ApiError is treated
 * as an internal fault by the error handler and reported to the caller as a
 * generic 500, so driver internals and stack traces never reach the browser.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** Marks the message as safe to return verbatim to the client. */
  readonly expose = true;

  constructor(
    status: number,
    message: string,
    code = "ERROR",
    details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    Error.captureStackTrace?.(this, ApiError);
  }

  static badRequest(message: string, details?: unknown): ApiError {
    return new ApiError(400, message, "BAD_REQUEST", details);
  }

  static unauthorized(message = "Not authorized"): ApiError {
    return new ApiError(401, message, "UNAUTHORIZED");
  }

  static forbidden(message = "Forbidden"): ApiError {
    return new ApiError(403, message, "FORBIDDEN");
  }

  static notFound(message = "Resource not found"): ApiError {
    return new ApiError(404, message, "NOT_FOUND");
  }

  static conflict(message: string): ApiError {
    return new ApiError(409, message, "CONFLICT");
  }

  static tooManyRequests(message = "Too many requests"): ApiError {
    return new ApiError(429, message, "RATE_LIMITED");
  }

  static badGateway(message = "Upstream service failed"): ApiError {
    return new ApiError(502, message, "UPSTREAM_ERROR");
  }

  static serviceUnavailable(message = "Service unavailable"): ApiError {
    return new ApiError(503, message, "UNAVAILABLE");
  }

  static gatewayTimeout(message = "Upstream service timed out"): ApiError {
    return new ApiError(504, message, "UPSTREAM_TIMEOUT");
  }
}

export const isApiError = (error: unknown): error is ApiError =>
  error instanceof ApiError;

export default ApiError;
