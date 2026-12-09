import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { errorHandler, rateLimitError } from "./lib/errorHandler.js";
import { redis } from "./lib/redis.js";
import { venuesRoutes } from "./routes/venues.js";
import { fieldsRoutes } from "./routes/fields.js";
import { searchRoutes } from "./routes/search.js";
import { healthRoute } from "./routes/health.js";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL ?? "info",
    transport: process.env.NODE_ENV === "production"
      ? undefined
      : { target: "pino-pretty", options: { colorize: true } },
  },
  // Behind a load balancer / reverse proxy every request arrives from the
  // proxy's IP, which would collapse the per-IP rate limit into one shared
  // bucket for all users. TRUST_PROXY=true makes Fastify honour
  // X-Forwarded-For so req.ip is the real client. Leave unset for direct
  // exposure (local dev) — trusting the header without a proxy lets clients
  // spoof their IP to dodge rate limits.
  trustProxy: process.env.TRUST_PROXY === "true",
});

// Security headers before CORS so they apply to preflight responses too.
// CSP disabled: API-only server with no HTML responses.
await app.register(helmet, { contentSecurityPolicy: false });

const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(",").map((s) => s.trim());
await app.register(cors, {
  origin: allowedOrigins && allowedOrigins.length > 0 ? allowedOrigins : false,
});

// Global rate limit: 60 req/min per IP. The search endpoint sets its own
// per-route limit in searchRoutes (also 60/min — see the comment there); it
// inherits this keyGenerator.
//
// Key off Fly's `Fly-Client-IP`, not `req.ip`. With trustProxy=true (needed so
// req.ip is real behind Fly), Fastify honours the whole X-Forwarded-For chain,
// and Fly *appends* the client IP rather than replacing it — so a client that
// pre-seeds `X-Forwarded-For: <random>` makes req.ip the spoofed leftmost
// value and gets a fresh bucket per request, defeating the limit. Fly-Client-IP
// is set by the proxy and cannot be forged through it. Fall back to req.ip for
// local/direct runs where the header is absent.
await app.register(rateLimit, {
  global: true,
  max: 60,
  timeWindow: "1 minute",
  keyGenerator: (req) => {
    const flyIp = req.headers["fly-client-ip"];
    return (typeof flyIp === "string" && flyIp) || req.ip;
  },
  errorResponseBuilder: rateLimitError,
});

// No global auth hook. Every route on this server serves public catalog data
// (venues / fields / search) and none reads `req.user`, so registering
// `verifyJWT` globally only added a blocking Supabase `auth.getUser()` round
// trip to every request that carries any bearer token — pure cost and a DoS
// amplifier. When a user-scoped route is added, register `verifyJWT` (still in
// src/lib/verifyJWT.ts) as a scoped preHandler on just that route.

app.setErrorHandler(errorHandler);

await app.register(healthRoute);
await app.register(venuesRoutes);
await app.register(fieldsRoutes);
await app.register(searchRoutes);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  try {
    await app.close();
    redis.disconnect();
  } catch (err) {
    app.log.error(err, "error during shutdown");
  }
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ port: PORT, host: HOST });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
