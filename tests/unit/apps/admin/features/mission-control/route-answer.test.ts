import {
  markRouteRefusal,
  ROUTE_REFUSAL_HEADER,
} from "@asym/database/request-scope-headers";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  isIncompleteWrite,
  readRefusalError,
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

const writers: [string, (send: () => Promise<Response>) => Promise<unknown>][] =
  [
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
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(RefusedWrite);
    expect((refused as RefusedWrite).message).toBe("Someone changed it first.");
    expect((refused as RefusedWrite).status).toBe(409);
  });

  it("reads a refusal carried only in a top-level message in the screen's own words, never the message", async () => {
    const refused = await write(
      answering(400, JSON.stringify({ message: "relation does not exist" })),
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(RefusedWrite);
    expect((refused as RefusedWrite).message).toBe(REFUSED);
  });
});

const onlyTheRouteRefuses: [
  string,
  (send: () => Promise<Response>) => Promise<unknown>,
][] = [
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

function answeredByRoute(status: number, body: string) {
  return () =>
    Promise.resolve(
      new Response(body, {
        status,
        headers: {
          "content-type": "application/json",
          [ROUTE_REFUSAL_HEADER]: "1",
        },
      }),
    );
}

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
        await expect(write(answeredByRoute(409, body))).rejects.toBeInstanceOf(
          UnknownOutcomeError,
        );
      },
    );

    it("reads the route's own error as a refusal, in its words", async () => {
      const refused = await write(
        answeredByRoute(
          409,
          JSON.stringify({ error: "Someone changed it first." }),
        ),
      ).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(RefusedWrite);
      expect((refused as RefusedWrite).message).toBe(
        "Someone changed it first.",
      );
    });

    it("reads a JSON 4xx with words that the route did not mark, as a gateway or proxy sends, as an unknown outcome (red: read as a refusal, so nothing was held)", async () => {
      await expect(
        write(
          answering(
            429,
            JSON.stringify({ error: "Too many requests", source: "gateway" }),
          ),
        ),
      ).rejects.toBeInstanceOf(UnknownOutcomeError);
    });
  },
);

function marked(status: number) {
  return new Response(null, {
    status,
    headers: { [ROUTE_REFUSAL_HEADER]: "1" },
  });
}

describe("routeRefusal", () => {
  it.each([
    ["a 408", 408, { error: "Timed out." }],
    ["a 5xx", 502, { error: "Bad gateway." }],
    ["an unreadable body", 409, null],
    ["a body with no route error", 409, {}],
  ])(
    "gives no refusal for %s (red: there was no shared reader)",
    (_case, status, payload) => {
      expect(routeRefusal(marked(status), payload)).toBeNull();
    },
  );

  it("gives the route's own error for a 4xx the route marked", () => {
    expect(routeRefusal(marked(409), { error: "Already sent." })).toBe(
      "Already sent.",
    );
  });

  it("gives no refusal for a 4xx with words that the route did not mark (red: a gateway's 429 was taken as the route's refusal)", () => {
    expect(
      routeRefusal(new Response(null, { status: 429 }), {
        error: "Too many requests",
        source: "gateway",
      }),
    ).toBeNull();
    expect(
      routeRefusal({ status: 409 }, { error: "Already sent." }),
    ).toBeNull();
  });
});

describe("readRefusalError", () => {
  it.each([
    ["a route error", { error: "Already sent." }, "Already sent."],
    ["a padded route error", { error: "  Already sent. " }, "  Already sent. "],
    ["a blank route error", { error: "   " }, null],
    ["a route error that is not text", { error: 409 }, null],
    ["only a top-level message", { message: "No." }, null],
    ["a list", [{ error: "No." }], null],
    ["bare text", "No.", null],
    ["a number", 409, null],
    ["no body", null, null],
    ["an absent body", undefined, null],
  ])("reads %s", (_case, payload, said) => {
    expect(readRefusalError(payload)).toBe(said);
  });
});

describe("a refused write", () => {
  it("keeps the route's status and its whole body", async () => {
    const refused = await writeRoute(
      answering(409, JSON.stringify({ error: "No.", code: "STALE" })),
      receipt,
      { refused: REFUSED },
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(RefusedWrite);
    expect(refused).toHaveProperty("message", "No.");
    expect(refused).toHaveProperty("status", 409);
    expect(refused).toHaveProperty("payload", { error: "No.", code: "STALE" });
  });

  it("hands the incomplete reader the route's body before any refusal is read", async () => {
    const bodies: unknown[] = [];

    const failure = await writeRoute(
      answering(409, JSON.stringify({ error: "Half done.", done: 2 })),
      receipt,
      {
        refused: REFUSED,
        incomplete: (payload) => {
          bodies.push(payload);

          return "Two of three were saved.";
        },
      },
    ).catch((error: unknown) => error);

    expect(bodies).toEqual([{ error: "Half done.", done: 2 }]);
    expect(isIncompleteWrite(failure)).toBe(true);
    expect(failure).toHaveProperty("message", "Two of three were saved.");
  });

  it("reads a route's 5xx as an unknown outcome even with an incomplete reader that finds nothing", async () => {
    await expect(
      writeRoute(answering(503, JSON.stringify({ error: "Down." })), receipt, {
        refused: REFUSED,
        incomplete: () => null,
      }),
    ).rejects.toBeInstanceOf(UnknownOutcomeError);
  });

  it("uses a custom refusal reader on the parsed body", async () => {
    const refused = await writeRouteNoContent(
      answering(422, JSON.stringify({ problem: "Name taken." })),
      { refused: REFUSED },
      (payload) =>
        z.object({ problem: z.string() }).safeParse(payload).data?.problem ??
        null,
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(RefusedWrite);
    expect(refused).toHaveProperty("message", "Name taken.");
    expect(refused).toHaveProperty("payload", { problem: "Name taken." });
  });
});

describe("the route's mark on its own refusals", () => {
  it.each([400, 401, 403, 404, 409, 422, 429])(
    "marks a %s the route answers (red: no mark)",
    (status) => {
      const answer = markRouteRefusal(
        Response.json({ error: "No." }, { status }),
      );

      expect(answer.headers.get(ROUTE_REFUSAL_HEADER)).toBe("1");
      expect(answer.status).toBe(status);
    },
  );

  it.each([200, 201, 204, 500, 502])("leaves a %s unmarked", (status) => {
    const answer = markRouteRefusal(
      new Response(status === 204 ? null : "{}", { status }),
    );

    expect(answer.headers.get(ROUTE_REFUSAL_HEADER)).toBeNull();
  });

  it("is read by the opt-in writers as the route's refusal, and leaves the default writers' reading unchanged", async () => {
    const send = () =>
      Promise.resolve(
        markRouteRefusal(
          Response.json({ error: "Already sent." }, { status: 409 }),
        ),
      );

    for (const [, write] of [...onlyTheRouteRefuses, ...writers]) {
      const refused = await write(send).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(RefusedWrite);
      expect((refused as RefusedWrite).message).toBe("Already sent.");
    }
  });
});
