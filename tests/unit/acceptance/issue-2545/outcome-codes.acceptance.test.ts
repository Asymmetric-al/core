import { describe, expect, it } from "vitest";

import {
  OUTCOMES,
  refusal,
} from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  ApiHttpError,
  toErrorResponse,
} from "../../../../packages/api/src/shared/http-errors";
import { outcomeProblems } from "./catalogue-rules";

const entry = {
  status: 404,
  reason: "We couldn't find this import.",
  nextStep: "Go back to the Imports list.",
};

describe("#2545 outcome-code catalogue", () => {
  it("gives every code a status, a plain reason and exactly one next step", () => {
    expect(Object.keys(OUTCOMES).length).toBeGreaterThan(0);
    expect(outcomeProblems(OUTCOMES)).toEqual([]);
  });

  it.each([
    ["no next step", { ...entry, nextStep: "" }],
    ["a missing next step", { status: entry.status, reason: entry.reason }],
    [
      "two sentences of next steps",
      { ...entry, nextStep: "Check the file. Upload it again." },
    ],
    [
      "a list of next steps",
      { ...entry, nextStep: ["Check the file.", "Upload it again."] },
    ],
    [
      "an alternative next step",
      { ...entry, nextStep: "Check the file or upload another." },
    ],
    [
      "a chained next step",
      { ...entry, nextStep: "Check the file, then upload it again." },
    ],
    [
      "steps joined by and",
      { ...entry, nextStep: "Fix the file and upload it again." },
    ],
    [
      "steps joined by a comma and and",
      {
        ...entry,
        nextStep: "Go back to the Imports list, and start a new import.",
      },
    ],
    [
      "steps joined by commas",
      { ...entry, nextStep: "Check the file, upload it again, ask for help." },
    ],
    [
      "a second step after a ratified label",
      { ...entry, nextStep: "Go to Review and import and start again." },
    ],
    ["no reason", { ...entry, reason: " " }],
    ["a code for a reason", { ...entry, reason: "import_not_found" }],
    ["no refusal status", { ...entry, status: 200 }],
  ])("refuses an entry with %s", (_name, broken) => {
    expect(outcomeProblems({ import_not_found: entry })).toEqual([]);
    expect(outcomeProblems({ import_not_found: broken })).not.toEqual([]);
  });

  it("accepts a ratified label that holds a joining word", () => {
    expect(
      outcomeProblems({
        import_not_found: { ...entry, nextStep: "Go to Review and import." },
      }),
    ).toEqual([]);
  });

  it("names the field when a resume is refused and keeps the next step", async () => {
    const happened =
      "You can't edit No mail, so you can't go on with this import.";

    const nextStep = "Ask someone who can.";

    const response = toErrorResponse(
      refusal("access_refused", { happened, nextStep }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: happened,
      code: "access_refused",
      nextStep,
    });
  });

  it.each([
    ["import_not_found", 404],
    ["unexpected_failure", 500],
    ["temporarily_unavailable", 503],
  ] as const)(
    "answers %s with its status, reason, code and next step",
    async (code, status) => {
      const error = refusal(code);
      expect(error).toBeInstanceOf(ApiHttpError);

      const response = toErrorResponse(error, "Internal error", "request-1");
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toEqual({
        error: OUTCOMES[code].reason,
        requestId: "request-1",
        code,
        nextStep: OUTCOMES[code].nextStep,
      });
    },
  );

  it.each([
    [
      new ApiHttpError(409, "Changed.", undefined, "CHANGED"),
      '{"error":"Changed.","code":"CHANGED"}',
    ],
    [new ApiHttpError(404, "Missing."), '{"error":"Missing."}'],
    [
      new ApiHttpError(500, "secret detail", undefined, "SECRET"),
      '{"error":"Internal error"}',
    ],
  ])("leaves an existing answer byte for byte", async (thrown, body) => {
    await expect(toErrorResponse(thrown).text()).resolves.toBe(body);
  });
});
