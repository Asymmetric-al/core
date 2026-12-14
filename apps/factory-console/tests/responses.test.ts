import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { z } from "zod";

import { RUN } from "./fixtures/factory-fixture";
import { harness } from "./fixtures/harness";
import { seedScale } from "./fixtures/scale-fixture";
import { ApiError, api } from "../src/components/data";
import type { RequestBody } from "../src/components/data";
import {
  analysisReportResponse,
  artifactsResponse,
  askResponse,
  chatViewResponse,
  controlReceiptResponse,
  conversationResponse,
  issueDetailResponse,
  ledgerPageResponse,
  performanceResponse,
  requestIdResponse,
  runDetailResponse,
  snapshotResponse,
} from "../src/components/responses";
import { dispatch } from "../src/server/api";
import type { Factory } from "../src/server/factory";

type Fixture = ReturnType<typeof harness>;

type Flat<Type> = Type extends readonly (infer Item)[]
  ? Flat<Item>[]
  : Type extends object
    ? { [Key in keyof Type]: Flat<Type[Key]> }
    : Type;

type Parsed<Schema extends z.ZodType> = Flat<z.output<Schema>>;

type Served<Method extends keyof Factory> = Factory[Method] extends (
  ...input: never[]
) => infer Result
  ? Flat<Awaited<Result>>
  : never;

const ISSUES = [101, 102, 103, 104, 105, 106, 107];

async function serve(fixture: Fixture, path: string, body?: RequestBody) {
  const url = new URL(`/api/console/${path}`, fixture.auth.origin);

  const response = await dispatch(
    new Request(
      url,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    ),
    fixture.factory,
  );

  const json: unknown = await response.json();

  return { status: response.status, json };
}

async function sent(fixture: Fixture, path: string, body?: RequestBody) {
  const { status, json } = await serve(fixture, path, body);

  expect({ path, status }).toEqual({ path, status: 200 });

  return json;
}

function answer(response: Response) {
  vi.stubGlobal("fetch", async () => response);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Console response schemas", () => {
  it("parse into exactly the types the Console server sends", () => {
    expectTypeOf<Parsed<typeof snapshotResponse>>().toEqualTypeOf<
      Served<"snapshot">
    >();
    expectTypeOf<Parsed<typeof issueDetailResponse>>().toEqualTypeOf<
      Served<"issue">
    >();
    expectTypeOf<Parsed<typeof runDetailResponse>>().toEqualTypeOf<
      Served<"runDetail">
    >();
    expectTypeOf<Parsed<typeof artifactsResponse>>().toEqualTypeOf<
      Served<"runArtifacts">
    >();
    expectTypeOf<Parsed<typeof chatViewResponse>>().toEqualTypeOf<
      Served<"chat">
    >();
    expectTypeOf<Parsed<typeof conversationResponse>>().toEqualTypeOf<
      Served<"conversation">
    >();
    expectTypeOf<Parsed<typeof ledgerPageResponse>>().toEqualTypeOf<
      Served<"ledger">
    >();
    expectTypeOf<Parsed<typeof performanceResponse>>().toEqualTypeOf<
      Served<"performance">
    >();
    expectTypeOf<Parsed<typeof analysisReportResponse>>().toEqualTypeOf<
      Served<"report">
    >();
    expectTypeOf<Parsed<typeof controlReceiptResponse>>().toEqualTypeOf<
      Served<"execute">
    >();
    expectTypeOf<Parsed<typeof controlReceiptResponse>>().toEqualTypeOf<
      Served<"apply">
    >();
    expectTypeOf<Parsed<typeof askResponse>>().toEqualTypeOf<Served<"ask">>();
    expectTypeOf<Parsed<typeof requestIdResponse>>().toEqualTypeOf<{
      requestId: Served<"mintRequestId">;
    }>();
    expect(requestIdResponse.parse({ requestId: "cr-1" })).toStrictEqual({
      requestId: "cr-1",
    });
  });

  it("read every fixture read model exactly as the server sent it", async () => {
    const fixture = harness();

    const reads: [string, z.ZodType][] = [
      ["snapshot?offset=0", snapshotResponse],
      ...ISSUES.map((issue): [string, z.ZodType] => [
        `issues/${issue}`,
        issueDetailResponse,
      ]),
      [`runs/${RUN.review}`, runDetailResponse],
      [`runs/${RUN.repair}`, runDetailResponse],
      [`runs/${RUN.review}/artifacts`, artifactsResponse],
      ["chat", chatViewResponse],
      ["ledger?view=history&offset=0&limit=200", ledgerPageResponse],
      [
        "ledger?view=evidence&offset=0&limit=200&currency=all",
        ledgerPageResponse,
      ],
      ["performance", performanceResponse],
      [`analysis/${RUN.analysis}`, analysisReportResponse],
    ];

    for (const [path, schema] of reads) {
      const json = await sent(fixture, path);

      expect(schema.parse(json)).toStrictEqual(json);
    }
  });

  it("read the 2,000-issue scale fixture exactly as the server sent it", async () => {
    const fixture = harness();
    fixture.state.docs.clear();

    for (const [name, value] of Object.entries(
      seedScale({ issues: 2000, history: 40 }),
    )) {
      fixture.state.set(name, value);
    }

    const reads: [string, z.ZodType][] = [
      ["snapshot?offset=0", snapshotResponse],
      ["performance", performanceResponse],
      ["ledger?view=history&offset=1000&limit=200", ledgerPageResponse],
      ["ledger?view=evidence&offset=0&limit=200", ledgerPageResponse],
    ];

    for (const [path, schema] of reads) {
      const json = await sent(fixture, path);

      expect(schema.parse(json)).toStrictEqual(json);
    }
  });

  it("read each section's unavailable state as the server sent it", async () => {
    const stateDown = harness();
    stateDown.state.failure = "Factory state read failed (Archon CLI exit 1)";
    const engineDown = harness();
    engineDown.engine.setHealthy(false);

    const first = await sent(stateDown, "snapshot?offset=0");
    const second = await sent(engineDown, "snapshot?offset=0");

    expect(snapshotResponse.parse(first).factory.state).toBe("unavailable");
    expect(snapshotResponse.parse(second).engine.state).toBe("unavailable");
    expect(snapshotResponse.parse(first)).toStrictEqual(first);
    expect(snapshotResponse.parse(second)).toStrictEqual(second);
  });

  it("read the control, question and conversation responses as the server sent them", async () => {
    const fixture = harness();
    const ids = requestIdResponse.parse(await sent(fixture, "request-ids", {}));

    const receipt = await sent(fixture, "controls", {
      requestId: ids.requestId,
      action: { kind: "factory", action: "pause-intake" },
    });

    expect(controlReceiptResponse.parse(receipt)).toStrictEqual(receipt);

    const question = requestIdResponse.parse(
      await sent(fixture, "request-ids", {}),
    );

    const asked = await sent(fixture, "chat/ask", {
      requestId: question.requestId,
      conversation: null,
      question: "What is blocking issue 104?",
    });

    expect(askResponse.parse(asked)).toStrictEqual(asked);

    const chat = chatViewResponse.parse(await sent(fixture, "chat"));

    expect(chat.conversations.length).toBeGreaterThan(0);

    for (const conversation of chat.conversations) {
      const doc = await sent(fixture, `chat/${conversation.id}`);

      expect(conversationResponse.parse(doc)).toStrictEqual(doc);
    }
  });
});

describe("Console API boundary", () => {
  it("returns a valid response exactly as the server sent it", async () => {
    const fixture = harness();
    const snapshot = await sent(fixture, "snapshot?offset=0");
    answer(Response.json(snapshot));

    await expect(
      api("snapshot?offset=0", snapshotResponse),
    ).resolves.toStrictEqual(snapshot);
  });

  it.each([
    ["a field of the wrong type", Response.json({ requestId: 42 })],
    ["a missing field", Response.json({})],
    ["an array instead of an object", Response.json([{ requestId: "cr-1" }])],
    ["a body that is not JSON", new Response("<html></html>")],
    ["an empty body", new Response(null)],
  ])("rejects %s with an ApiError", async (_, response) => {
    answer(response);
    const read = api("request-ids", requestIdResponse, {});

    await expect(read).rejects.toBeInstanceOf(ApiError);
    await expect(read).rejects.toMatchObject({
      name: "ApiError",
      status: 200,
      message:
        "The Console server sent a response this page cannot read (HTTP 200). Reload the page; the page and its server may be on different versions.",
    });
  });

  it("rejects a control receipt with an outcome the Console does not know", async () => {
    const fixture = harness();
    const ids = requestIdResponse.parse(await sent(fixture, "request-ids", {}));

    const receipt = controlReceiptResponse.parse(
      await sent(fixture, "controls", {
        requestId: ids.requestId,
        action: { kind: "factory", action: "pause-intake" },
      }),
    );

    answer(Response.json({ ...receipt, outcome: "maybe" }));

    await expect(
      api("controls", controlReceiptResponse, { requestId: ids.requestId }),
    ).rejects.toMatchObject({ name: "ApiError", status: 200 });
  });

  it("rejects a snapshot whose section state is neither available nor unavailable", async () => {
    const fixture = harness();

    const snapshot = snapshotResponse.parse(
      await sent(fixture, "snapshot?offset=0"),
    );

    answer(
      Response.json({
        ...snapshot,
        engine: { state: "stale", observedAt: snapshot.observedAt },
      }),
    );

    await expect(
      api("snapshot?offset=0", snapshotResponse),
    ).rejects.toMatchObject({ name: "ApiError", status: 200 });
  });

  it("keeps reporting the server's refusal and a lost connection as before", async () => {
    answer(Response.json({ error: "Invalid issue number" }, { status: 400 }));

    await expect(api("issues/0", issueDetailResponse)).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      message: "Invalid issue number",
    });

    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });

    await expect(api("issues/101", issueDetailResponse)).rejects.toMatchObject({
      name: "ApiError",
      status: null,
      message: "The Console could not reach its server.",
    });
  });
});
