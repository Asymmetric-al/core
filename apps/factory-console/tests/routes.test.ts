import { afterEach, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { RUN } from "./fixtures/factory-fixture";
import { ENVIRONMENT, harness } from "./fixtures/harness";
import { GET, POST } from "../src/app/api/console/[...path]/route";
import { dispatch } from "../src/server/api";

const origin = ENVIRONMENT.CONSOLE_ORIGIN;
const auth = `Basic ${Buffer.from(`${ENVIRONMENT.CONSOLE_OWNER}:${ENVIRONMENT.CONSOLE_PASSWORD}`).toString("base64")}`;

function configure() {
  for (const [key, value] of Object.entries({
    ...ENVIRONMENT,
    // A nonexistent CLI proves no process is needed for these paths.
    FACTORY_ARCHON_CLI: "/nonexistent/archon",
    FACTORY_CONTROL_SCRIPT: "/nonexistent/control.mjs",
  })) {
    vi.stubEnv(key, value);
  }
}

async function json<Schema extends z.ZodType>(
  response: Response,
  schema: Schema,
): Promise<z.output<Schema>> {
  return schema.parse(await response.json());
}

const requestIdBody = z.object({ requestId: z.string() });

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`${origin}/api/console/${path}`, {
    method: "POST",
    headers: {
      authorization: auth,
      origin,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("closed BFF boundary", () => {
  it("rejects unauthenticated reads and cross-origin writes before touching any backend", async () => {
    configure();
    const transport = vi.fn();
    vi.stubGlobal("fetch", transport);
    expect(
      (await GET(new Request(`${origin}/api/console/snapshot`))).status,
    ).toBe(401);
    expect(
      (
        await POST(
          post("request-ids", {}, { origin: "https://attacker.invalid" }),
        )
      ).status,
    ).toBe(403);
    expect(transport).not.toHaveBeenCalled();
  });

  it("mints a signed request id for an authenticated same-origin click", async () => {
    configure();
    const response = await POST(post("request-ids", {}));
    expect(response.status).toBe(200);
    expect((await json(response, requestIdBody)).requestId).toMatch(/^cr-/);
  });

  it("rejects unknown operations, forged ids and oversized bodies", async () => {
    configure();
    expect(
      (await POST(post("runs/run-1/hold", { requestId: "x" }))).status,
    ).toBe(404);

    const forged = await POST(
      post("controls", {
        requestId: "cr-forged0-0000000000000000-0000000000000000",
        action: { kind: "factory", action: "pause-intake" },
      }),
    );

    expect(forged.status).toBe(400);
    expect(
      (await json(forged, z.object({ error: z.string() }))).error,
    ).toContain("not issued");

    const invalid = await POST(
      post("controls", {
        requestId: "cr-x",
        action: { kind: "factory", action: "explode" },
      }),
    );

    expect(invalid.status).toBe(400);

    const large = await POST(
      post("chat/ask", {
        requestId: "x",
        conversation: null,
        question: "a".repeat(50_000),
      }),
    );

    expect(large.status).toBe(413);
  });

  it("reports an unreachable factory CLI as unavailable instead of failing the page", async () => {
    configure();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    );

    const response = await GET(
      new Request(`${origin}/api/console/snapshot`, {
        headers: { authorization: auth },
      }),
    );

    expect(response.status).toBe(200);
    const text = await response.text();

    const snapshot = z
      .object({
        factory: z.object({ state: z.string(), reason: z.string() }),
        engine: z.object({ state: z.string() }),
      })
      .parse(JSON.parse(text));

    expect(snapshot.factory).toMatchObject({
      state: "unavailable",
      reason: "The Archon CLI could not be started",
    });
    expect(snapshot.engine.state).toBe("unavailable");
    expect(text).not.toContain("/nonexistent");
  });
});

test("passes unencoded, uncacheable JSON from the route handler to Next's HTTP server", async () => {
  configure();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("down", { status: 503 })),
  );

  const response = await GET(
    new Request(`${origin}/api/console/snapshot`, {
      headers: { authorization: auth, "accept-encoding": "gzip" },
    }),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toMatch(/application\/json/);
  expect(
    (
      await json(
        response,
        z.object({ factory: z.object({ state: z.string() }) }),
      )
    ).factory,
  ).toMatchObject({
    state: "unavailable",
  });
});

describe("dispatch over the factory seams", () => {
  it("mints, applies and reads back an issue control end to end", async () => {
    const { factory } = harness();

    const minted = await json(
      await dispatch(post("request-ids", {}), factory),
      requestIdBody,
    );

    const response = await dispatch(
      post("controls", {
        requestId: minted.requestId,
        action: {
          kind: "issue",
          issue: 102,
          action: "hold",
          reason: "Check design",
        },
      }),
      factory,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      outcome: "applied",
      observed: { recorded: true },
    });

    const issue = await json(
      await dispatch(new Request(`${origin}/api/console/issues/102`), factory),
      z.object({ item: z.object({ control: z.string() }) }),
    );

    expect(issue.item.control).toBe("hold");

    const missing = await dispatch(
      new Request(`${origin}/api/console/issues/abc`),
      factory,
    );

    expect(missing.status).toBe(400);
  });

  it("requires confirmation before moving an issue to the installed release", async () => {
    const { factory, control } = harness();
    const action = { kind: "issue", issue: 104, action: "adopt-policy" };

    const minted = await json(
      await dispatch(post("request-ids", {}), factory),
      requestIdBody,
    );

    const unconfirmed = await dispatch(
      post("controls", { requestId: minted.requestId, action }),
      factory,
    );

    expect(unconfirmed.status).toBe(400);
    expect(control.calls).toEqual([]);

    await dispatch(
      post("controls", {
        requestId: minted.requestId,
        action,
        confirmed: true,
      }),
      factory,
    );

    expect(control.calls.map((call) => call.slice(0, 3))).toEqual([
      ["issue", "104", "adopt-policy"],
    ]);
  });

  it("requires confirmation for a cancel and serves run detail and chat", async () => {
    const { factory } = harness();

    const minted = await json(
      await dispatch(post("request-ids", {}), factory),
      requestIdBody,
    );

    const unconfirmed = await dispatch(
      post("controls", {
        requestId: minted.requestId,
        action: { kind: "cancel-run", runId: RUN.review },
      }),
      factory,
    );

    expect(unconfirmed.status).toBe(400);

    const confirmed = await dispatch(
      post("controls", {
        requestId: minted.requestId,
        action: { kind: "cancel-run", runId: RUN.review },
        confirmed: true,
      }),
      factory,
    );

    expect(
      (await json(confirmed, z.object({ outcome: z.string() }))).outcome,
    ).toBe("applied");

    const detail = await json(
      await dispatch(
        new Request(`${origin}/api/console/runs/${RUN.review}`),
        factory,
      ),
      z.object({ run: z.object({ status: z.string() }) }),
    );

    expect(detail.run.status).toBe("cancelled");

    const chat = await json(
      await dispatch(new Request(`${origin}/api/console/chat`), factory),
      z.object({ conversations: z.array(z.object({ id: z.string() })) }),
    );

    expect(chat.conversations).toHaveLength(1);

    const report = await dispatch(
      new Request(`${origin}/api/console/analysis/${RUN.analysis}`),
      factory,
    );

    const { result } = await json(
      report,
      z.object({
        result: z.object({
          findings: z.array(z.object({ material: z.boolean() })),
        }),
      }),
    );

    expect(result.findings[0].material).toBe(true);
  });
});
