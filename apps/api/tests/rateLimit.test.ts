import { describe, expect, it } from "bun:test";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";

import { errorHandler, rateLimitError } from "../src/lib/errorHandler.js";

// Wire-level: the same plugin options and handler src/index.ts uses, driven
// past the limit. Before #555 the over-limit response was a 500.
async function app(max: number) {
  const a = Fastify();
  await a.register(rateLimit, { global: true, max, timeWindow: "1 minute", errorResponseBuilder: rateLimitError });
  a.setErrorHandler(errorHandler);
  a.get("/x", async () => ({ data: "ok", error: null }));
  await a.ready();
  return a;
}

describe("rate limiting", () => {
  it("answers 429 RATE_LIMITED with retry-after once over the limit", async () => {
    const a = await app(2);
    expect((await a.inject("/x")).statusCode).toBe(200);
    expect((await a.inject("/x")).statusCode).toBe(200);
    const res = await a.inject("/x");
    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
    const body = res.json();
    expect(body.data).toBeNull();
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.message).not.toMatch(/[–—]/);
    await a.close();
  });

  it("still maps unknown errors to a 500 without leaking the message", async () => {
    const a = Fastify();
    a.setErrorHandler(errorHandler);
    a.get("/boom", async () => {
      throw new Error("secret internals");
    });
    const res = await a.inject("/boom");
    expect(res.statusCode).toBe(500);
    expect(res.json().error.message).toBe("internal server error");
    await a.close();
  });
});
