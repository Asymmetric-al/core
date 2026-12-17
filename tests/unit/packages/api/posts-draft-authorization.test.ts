import { describe, expect, it } from "vitest";
import { z } from "zod";

import { postsQuerySchema } from "../../../../packages/api/src/schemas/posts";

describe("postsQuerySchema", () => {
  it("defaults to published when no status is supplied", () => {
    const parsed = postsQuerySchema.parse({ limit: "10", offset: "0" });

    expect(parsed.status).toBe("published");
  });

  it("accepts the two real post states", () => {
    expect(
      postsQuerySchema.parse({ limit: "10", offset: "0", status: "published" })
        .status,
    ).toBe("published");
    expect(
      postsQuerySchema.parse({ limit: "10", offset: "0", status: "draft" })
        .status,
    ).toBe("draft");
  });

  it("rejects an arbitrary status instead of forwarding it to the query", () => {
    expect(() =>
      postsQuerySchema.parse({ limit: "10", offset: "0", status: "archived" }),
    ).toThrow(z.ZodError);
  });

  it("discards the retired missionaryId filter even when supplied", () => {
    const parsed = postsQuerySchema.parse({
      limit: "5",
      offset: "0",
      status: "published",
      missionaryId: "login-1",
    });

    expect(parsed).not.toHaveProperty("missionaryId");
  });

  it("takes one update's id as a UUID, and no id when the param is absent (WP7 1b fix round, V1)", () => {
    const id = "0b9c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
    expect(postsQuerySchema.parse({ limit: "1", offset: "0", id }).id).toBe(id);
    expect(
      postsQuerySchema.parse({ limit: "10", offset: "0", id: null }).id,
    ).toBeUndefined();
    expect(() =>
      postsQuerySchema.parse({ limit: "1", offset: "0", id: "post-1" }),
    ).toThrow(z.ZodError);
  });

  it("bounds offset so the cache key cannot be sprayed", () => {
    expect(() =>
      postsQuerySchema.parse({ limit: "10", offset: "10001" }),
    ).toThrow(z.ZodError);
  });
});
