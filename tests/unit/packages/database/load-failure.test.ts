import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  readErrorStatus,
  readLoadFailure,
} from "../../../../packages/database/load-failure";

function failed(status: number) {
  return Object.assign(new Error(`Failed (${status})`), { status });
}

describe("a failed load after rows were shown (ISM-04)", () => {
  it.each([500, 502, 503, 504, 408, 429])(
    "keeps the loaded rows on a transient %i and reports it beside them",
    (status) => {
      const error = failed(status);

      expect(readLoadFailure(error, { hasRows: true })).toEqual({
        blocking: null,
        retained: error,
      });
    },
  );

  it("keeps the loaded rows when the network drops", () => {
    const error = new TypeError("Failed to fetch");

    expect(readLoadFailure(error, { hasRows: true })).toEqual({
      blocking: null,
      retained: error,
    });
  });

  it.each([401, 403, 404, 410])(
    "withdraws the loaded rows when access ends (%i)",
    (status) => {
      const error = failed(status);

      expect(readLoadFailure(error, { hasRows: true })).toEqual({
        blocking: error,
        retained: null,
      });
    },
  );

  it("keeps the loaded rows when a dropped connection is wrapped", () => {
    const error = new Error("The contributions couldn’t be read.", {
      cause: new TypeError("Failed to fetch"),
    });

    expect(readLoadFailure(error, { hasRows: true }).retained).toBe(error);
  });

  it("keeps the loaded rows when an answer fails its schema", () => {
    const parsed = z.object({ id: z.string() }).safeParse({ id: 7 });
    assert(!parsed.success);

    const wrapped = new Error("Request returned an unexpected response.", {
      cause: parsed.error,
    });

    expect(readLoadFailure(parsed.error, { hasRows: true }).retained).toBe(
      parsed.error,
    );
    expect(readLoadFailure(wrapped, { hasRows: true }).retained).toBe(wrapped);
  });

  it("withdraws the loaded rows when the failure names no status", () => {
    const error = new Error("Something went wrong.");

    expect(readLoadFailure(error, { hasRows: true })).toEqual({
      blocking: error,
      retained: null,
    });
  });

  it("reads a refusal wrapped in a cause", () => {
    const error = new Error("Outer", { cause: failed(403) });

    expect(readErrorStatus(error)).toBe(403);
    expect(readLoadFailure(error, { hasRows: true }).blocking).toBe(error);
  });

  it("blocks when nothing was loaded, so a failure never reads as empty", () => {
    const error = failed(500);

    expect(readLoadFailure(error, { hasRows: false })).toEqual({
      blocking: error,
      retained: null,
    });
  });

  it("reports nothing while loading is healthy", () => {
    expect(readLoadFailure(null, { hasRows: true })).toEqual({
      blocking: null,
      retained: null,
    });
  });
});
