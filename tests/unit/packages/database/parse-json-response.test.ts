import { describe, expect, it } from "vitest";

import { parseJsonResponse } from "../../../../packages/database/http/parse-json-response";
import { readErrorMessage } from "../../../../packages/lib/http/fetch-result";

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("packages/database parseJsonResponse", () => {
  it("checks response.ok before reading the body", async () => {
    const events: string[] = [];

    class ObservedResponse extends Response {
      override get ok() {
        events.push("ok");

        return super.ok;
      }

      override async json() {
        events.push("json");

        return { error: "Nope" };
      }
    }

    const response = new ObservedResponse(null, { status: 403 });

    await expect(parseJsonResponse(response)).rejects.toThrow("Nope");
    expect(events).toEqual(["ok", "json"]);
  });

  it("returns the parsed payload on success", async () => {
    await expect(
      parseJsonResponse<{ location: { id: string } }>(
        jsonResponse(200, { location: { id: "loc_1" } }),
      ),
    ).resolves.toEqual({ location: { id: "loc_1" } });
  });

  it("throws the payload error on HTTP failure and a status fallback otherwise", async () => {
    await expect(
      parseJsonResponse(jsonResponse(409, { error: "taken" })),
    ).rejects.toThrow("taken");

    await expect(
      parseJsonResponse(new Response("nope", { status: 503 })),
    ).rejects.toThrow("Request failed with status 503");
  });

  it("uses a string message when error is missing, and ignores non-string error", async () => {
    await expect(
      parseJsonResponse(jsonResponse(500, { message: "boom" })),
    ).rejects.toThrow("boom");

    await expect(
      parseJsonResponse(jsonResponse(503, { error: { code: 1 } })),
    ).rejects.toThrow("Request failed with status 503");

    await expect(
      parseJsonResponse(jsonResponse(502, { error: [] })),
    ).rejects.toThrow("Request failed with status 502");
  });

  it("preserves HTTP status for portal access revocation", async () => {
    await expect(
      parseJsonResponse(jsonResponse(403, { error: "Forbidden" })),
    ).rejects.toMatchObject({ status: 403, message: "Forbidden" });
  });

  it("falls back to the status when the error and message are blank", async () => {
    await expect(
      parseJsonResponse(jsonResponse(400, { error: "   ", message: "\n" })),
    ).rejects.toMatchObject({ message: "Request failed with status 400" });
  });

  it.each([
    { error: "taken" },
    { message: "boom" },
    { error: "   " },
    { error: "  ", message: "why" },
    { message: "\t" },
    { error: { code: 1 } },
    null,
  ])(
    "says the same words as readErrorMessage in @asym/lib, its pinned copy, for %j",
    async (payload) => {
      await expect(
        parseJsonResponse(jsonResponse(400, payload)),
      ).rejects.toMatchObject({
        message: readErrorMessage(payload) ?? "Request failed with status 400",
      });
    },
  );

  it("throws when a success body is empty", async () => {
    await expect(
      parseJsonResponse(new Response(null, { status: 204 })),
    ).rejects.toThrow("Request returned an empty response.");
  });
});
