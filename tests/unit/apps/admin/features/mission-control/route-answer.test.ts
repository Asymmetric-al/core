import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  RefusedWrite,
  UnknownOutcomeError,
  writeRoute,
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
