import { isText } from "../../../../packages/auth/guards";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  readRouteRefusal,
  routeRefusalBody,
} from "../../../../packages/database/worker-record-state";

const answer = (body: unknown, status = 409) =>
  new Response(isText(body) ? body : JSON.stringify(body), {
    status,
  });

describe("pull request 2884 F9: one named runtime schema for a route's refusal body", () => {
  it("keeps a valid error and a valid code", async () => {
    await expect(
      readRouteRefusal(
        answer({ error: "Not connected", code: "WORKER_RECORD_NOT_SET_UP" }),
        "fallback",
      ),
    ).resolves.toEqual({
      error: "Not connected",
      code: "WORKER_RECORD_NOT_SET_UP",
    });
  });

  it("keeps the fallback where the error is missing, empty or not text, and keeps a valid code beside it", async () => {
    for (const body of [
      { code: "WORKER_RECORD_NOT_SET_UP" },
      { error: "", code: "WORKER_RECORD_NOT_SET_UP" },
      { error: 7, code: "WORKER_RECORD_NOT_SET_UP" },
    ]) {
      await expect(readRouteRefusal(answer(body), "fallback")).resolves.toEqual(
        {
          error: "fallback",
          code: "WORKER_RECORD_NOT_SET_UP",
        },
      );
    }
  });

  it("gives no code where the code is not text, and the fallback where the body is not JSON or not an object", async () => {
    await expect(
      readRouteRefusal(answer({ error: "Refused", code: 5 }), "fallback"),
    ).resolves.toEqual({ error: "Refused", code: undefined });

    for (const body of ["not json", "null", "[1]", '"text"']) {
      await expect(readRouteRefusal(answer(body), "fallback")).resolves.toEqual(
        {
          error: "fallback",
          code: undefined,
        },
      );
    }
  });

  it("is a schema, so a body is checked before it is used", () => {
    expect(routeRefusalBody.parse({ error: "x", code: 1 })).toEqual({
      error: "x",
      code: undefined,
    });
  });

  it("is the one parser of the three refusal readers on the missionary's pages", () => {
    for (const file of [
      "apps/missionary/app/donors/donor-mutation-client.ts",
      "packages/missionary/components/add-partner-api.ts",
      "packages/missionary/components/task-api.ts",
    ]) {
      const text = readFileSync(file, "utf-8");
      expect(text, file).toMatch(/\breadRouteRefusal\(/);
      expect(text, file).not.toMatch(/code\?: unknown/);
    }
  });
});
