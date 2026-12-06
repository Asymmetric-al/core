import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  RefusedWrite,
  routeRefusal,
  UnknownOutcomeError,
  writeRoute,
  writeRouteNoContent,
  writeRouteWithRefusal,
} from "../../../../../../apps/admin/features/mission-control/route-answer";

const receipt = z.object({ saved: z.literal(true) });
const refusal = z.object({ error: z.string(), code: z.string().optional() });
const REFUSED = "The screen's own words.";

function answering(status: number, body: string, type = "application/json") {
  return () =>
    Promise.resolve(
      new Response(body, { status, headers: { "content-type": type } }),
    );
}

const writers: Array<
  [string, (send: () => Promise<Response>) => Promise<unknown>]
> = [
  ["writeRoute", (send) => writeRoute(send, receipt, { refused: REFUSED })],
  [
    "writeRouteWithRefusal",
    (send) =>
      writeRouteWithRefusal(send, receipt, refusal, { refused: REFUSED }),
  ],
];

describe.each(writers)("%s", (_, write) => {
  it("reads a 408 as an unknown outcome, even when it says why, since the write may still be running", async () => {
    await expect(
      write(answering(408, JSON.stringify({ error: "Request timed out." }))),
    ).rejects.toBeInstanceOf(UnknownOutcomeError);
  });

  it.each([
    ["an HTML page", 400, "<html><body>Bad request</body></html>", "text/html"],
    ["an empty body", 403, "", "text/plain"],
    ["a cut-off body", 409, '{"error":"Already', "application/json"],
  ])(
    "reads a 4xx with %s as an unknown outcome, since nothing says the write was refused",
    async (_case, status, body, type) => {
      await expect(write(answering(status, body, type))).rejects.toBeInstanceOf(
        UnknownOutcomeError,
      );
    },
  );

  it("reads a 4xx that says why as a refusal, in its words", async () => {
    const refused = await write(
      answering(409, JSON.stringify({ error: "Someone changed it first." })),
    ).catch((caught: unknown) => caught);

    expect(refused).toBeInstanceOf(RefusedWrite);
    expect((refused as RefusedWrite).message).toBe("Someone changed it first.");
    expect((refused as RefusedWrite).status).toBe(409);
  });

  it("reads a refusal carried only in a top-level message in the screen's own words, never the message", async () => {
    const refused = await write(
      answering(400, JSON.stringify({ message: "relation does not exist" })),
    ).catch((caught: unknown) => caught);

    expect(refused).toBeInstanceOf(RefusedWrite);
    expect((refused as RefusedWrite).message).toBe(REFUSED);
  });
});

const onlyTheRouteRefuses: Array<
  [string, (send: () => Promise<Response>) => Promise<unknown>]
> = [
  [
    "writeRoute",
    (send) =>
      writeRoute(send, receipt, { refused: REFUSED, onlyRouteRefuses: true }),
  ],
  [
    "writeRouteNoContent",
    (send) =>
      writeRouteNoContent(send, { refused: REFUSED, onlyRouteRefuses: true }),
  ],
];

describe.each(onlyTheRouteRefuses)(
  "%s for a screen where only the route's own error refuses",
  (_, write) => {
    it.each([
      ["a body that names no route error", "{}"],
      [
        "only a top-level message",
        JSON.stringify({ message: "relation does not exist" }),
      ],
      ["a blank route error", JSON.stringify({ error: "   " })],
    ])(
      "reads a 4xx with %s as an unknown outcome (red: read as a refusal in the screen's words)",
      async (_case, body) => {
        await expect(write(answering(409, body))).rejects.toBeInstanceOf(
          UnknownOutcomeError,
        );
      },
    );

    it("reads the route's own error as a refusal, in its words", async () => {
      const refused = await write(
        answering(409, JSON.stringify({ error: "Someone changed it first." })),
      ).catch((caught: unknown) => caught);

      expect(refused).toBeInstanceOf(RefusedWrite);
      expect((refused as RefusedWrite).message).toBe(
        "Someone changed it first.",
      );
    });
  },
);

describe("routeRefusal", () => {
  it.each([
    ["a 408", 408, { error: "Timed out." }],
    ["a 5xx", 502, { error: "Bad gateway." }],
    ["an unreadable body", 409, null],
    ["a body with no route error", 409, {}],
  ])(
    "gives no refusal for %s (red: there was no shared reader)",
    (_case, status, payload) => {
      expect(routeRefusal(status, payload)).toBeNull();
    },
  );

  it("gives the route's own error for a 4xx that says why", () => {
    expect(routeRefusal(409, { error: "Already sent." })).toBe("Already sent.");
  });
});
