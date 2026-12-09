import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

import { ApiError } from "./errors.js";

/**
 * @fastify/rate-limit THROWS whatever errorResponseBuilder returns, and the
 * global handler below turns anything that is not an ApiError into a 500. The
 * builder used to return a plain object, so every rate-limited client got
 * `500 internal server error` instead of a 429 (found while profiling search,
 * issue #555). Returning an ApiError keeps the 429 and the RATE_LIMITED code;
 * the plugin has already set retry-after and x-ratelimit-* headers by then.
 */
export function rateLimitError(
  _req: FastifyRequest,
  context: { statusCode: number; max: number; ttl: number }
): ApiError {
  const seconds = Math.max(1, Math.ceil(context.ttl / 1000));
  return new ApiError(
    context.statusCode,
    `Too many requests. The limit is ${context.max} a minute; try again in ${seconds} seconds.`,
    "RATE_LIMITED"
  );
}

/**
 * Centralized error to response shape. Routes throw ApiError for known cases;
 * Zod parse failures bubble up as ZodError; anything else is a 500.
 */
export function errorHandler(err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof ApiError) {
    return reply.code(err.statusCode).send({
      data: null,
      error: { message: err.message, ...(err.code ? { code: err.code } : {}) },
    });
  }

  if (err instanceof ZodError) {
    return reply.code(400).send({
      data: null,
      error: {
        message: err.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
        code: "VALIDATION_ERROR",
      },
    });
  }

  // Supabase/PostgREST errors carry `details` and `hint` fields that may
  // contain PostgreSQL constraint names, column references, or FK paths. Log
  // only the safe `code` field so we get a searchable signal without leaking
  // schema info to the log sink.
  if (err && typeof err === "object" && "details" in err) {
    req.log.warn({ pgCode: (err as unknown as Record<string, unknown>).code }, "supabase query failed");
    return reply.code(500).send({
      data: null,
      error: { message: "internal server error" },
    });
  }

  req.log.error(err);
  return reply.code(500).send({
    data: null,
    error: { message: "internal server error" },
  });
}
