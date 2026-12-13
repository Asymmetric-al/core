import { describe, expect, it, vi } from "vitest";

import { cleanupWave3Fixtures } from "./wp4b-wave3-suspended-handlers.postgrest-fixture";

describe("Wave 3 test cleanup", () => {
  it("attempts every user after row, database close and first-user failures", async () => {
    const steps: string[] = [];

    const failures = await cleanupWave3Fixtures({
      removeRows: async () => {
        steps.push("rows");
        throw new Error("fixture failure");
      },
      close: async () => {
        steps.push("close");
        throw new Error("fixture failure");
      },
      authUsers: ["first", "second", "third"],
      removeUser: async (user) => {
        steps.push(user);

        if (user === "first") {
          throw new Error("fixture failure");
        }

        return new Response(null, { status: user === "second" ? 503 : 204 });
      },
    });

    expect(steps).toEqual(["rows", "close", "first", "second", "third"]);
    expect(failures).toEqual([
      "tenant fixture removal failed",
      "database close failed",
      "Auth user 1: deletion failed",
      "Auth user 2: 503",
    ]);
  });

  it("retains reported row errors and closes once after partial setup", async () => {
    const close = vi.fn(async () => {});
    const removeUser = vi.fn(async () => new Response(null, { status: 204 }));

    const failures = await cleanupWave3Fixtures({
      removeRows: async (errors) => {
        errors.push("storage failed");
      },
      close,
      authUsers: ["created before sign-in failed"],
      removeUser,
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(removeUser.mock.calls).toEqual([["created before sign-in failed"]]);
    expect(failures).toEqual(["storage failed"]);
  });
});
