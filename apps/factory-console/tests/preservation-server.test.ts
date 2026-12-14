import { describe, expect, it } from "vitest";

import { Archon } from "../src/server/archon";
import { interpret, processControlRunner } from "../src/server/control";
import {
  factoryConfiguration,
  factoryFixtureLabel,
  factoryPolicy,
} from "../src/server/factory-config";
import { cliStateReader } from "../src/server/state";
import { configuration } from "../src/server/security";

import type { ProcessRunner } from "../src/server/process";

const stdoutRunner =
  (stdout: string): ProcessRunner =>
  async () => ({
    code: 0,
    stdout,
    stderr: "",
    timedOut: false,
    overflow: false,
  });

const controlConfig = factoryConfiguration({
  FACTORY_NODE: "/opt/node/bin/node",
});

async function interpreted(
  kind: Parameters<typeof interpret>[0],
  stdout: string,
) {
  const run = await processControlRunner(
    controlConfig,
    stdoutRunner(stdout),
  ).run(["factory", "drain"]);

  return interpret(kind, run);
}

const stateDocument = (stdout: string) =>
  cliStateReader(factoryConfiguration({}), stdoutRunner(stdout)).get(
    "core/factory",
  );

type EventData = {
  model_usage?: string[] | { resolved: number };
  model?: string;
  effort?: number;
  provider?: string;
  duration_ms?: number;
};

const engineConfig = configuration({
  CONSOLE_ORIGIN: "http://127.0.0.1:3092",
  CONSOLE_OWNER: "owner",
  CONSOLE_PASSWORD: "fixture-password-not-a-real-secret",
  ARCHON_URL: "http://127.0.0.1:39190",
  ARCHON_CODEBASE_ID: "core",
  ARCHON_STORE_ID: "store",
});

const engineHealth = {
  status: "ok",
  version: "0.14.0",
  storeId: "store",
  concurrency: { active: 0, queuedTotal: 0, maxConcurrent: 2 },
  runningWorkflows: 0,
};

const engineRun = {
  id: "run-1",
  workflow_name: "core-deliver",
  codebase_id: "core",
  status: "running",
  started_at: "2026-11-10T00:00:00Z",
  completed_at: null,
  last_activity_at: null,
  user_message: "Issue request",
  parent_run_id: null,
  metadata: {},
};

describe("factory configuration parsing keeps its accepted shapes", () => {
  it("reads owners in file order and only safe positive admission limits", () => {
    expect(
      factoryPolicy(
        JSON.stringify({
          owners: { "b-x": { login: "b" }, a: {} },
          limits: { admittedIssues: 1 },
        }),
      ),
    ).toEqual({ owners: ["b-x", "a"], capacity: 1, reason: null });

    for (const admittedIssues of [0, -2, 1.5, "3", 2 ** 53, null]) {
      expect(
        factoryPolicy(
          JSON.stringify({ owners: { a: {} }, limits: { admittedIssues } }),
        ).capacity,
      ).toBeNull();
    }
  });

  it("rejects every owner map that is empty, has a bad alias or a non-object owner", () => {
    for (const owners of [{}, { Core: {} }, { a: [] }, { a: {}, b: 5 }, []]) {
      expect(
        factoryPolicy(
          JSON.stringify({ owners, limits: { admittedIssues: 2 } }),
        ),
      ).toEqual({
        owners: null,
        capacity: 2,
        reason: "The factory configuration has no valid owners",
      });
    }

    for (const text of ["5", "[]", "null", '"text"']) {
      expect(factoryPolicy(text)).toEqual({
        owners: null,
        capacity: null,
        reason:
          "The factory configuration has no valid owners or limits.admittedIssues",
      });
    }
  });

  it("turns control characters in the fixture label into spaces", () => {
    expect(
      factoryFixtureLabel({
        FACTORY_FIXTURE_LABEL: "\u0007 run\u0000x\u007F\t ok\u0085 😀 ",
      }),
    ).toBe("run x   ok\u0085 😀");
    expect(
      factoryFixtureLabel({ FACTORY_FIXTURE_LABEL: "\u0000\n " }),
    ).toBeNull();
    expect(factoryFixtureLabel({})).toBeNull();
  });

  it("accepts an argv array only of non-empty, single-line strings led by an absolute path", () => {
    expect(
      factoryConfiguration({ FACTORY_ARCHON_CLI: '["/usr/bin/node","--x"]' })
        .archonCommand,
    ).toEqual(["/usr/bin/node", "--x"]);

    for (const command of [
      "[]",
      '["/usr/bin/node",""]',
      '["/usr/bin/node",3]',
      '["relative"]',
      '["/usr/bin/node","a\\nb"]',
      "[not json",
    ]) {
      expect(() =>
        factoryConfiguration({ FACTORY_ARCHON_CLI: command }),
      ).toThrow("FACTORY_ARCHON_CLI");
    }
  });
});

describe("state documents keep their parsed defaults", () => {
  it("defaults a missing revision and value and keeps a lease live unless it says false", async () => {
    await expect(
      stateDocument(
        JSON.stringify({
          name: "core/factory",
          revision: null,
          lease: { runId: "r1", live: 0 },
        }),
      ),
    ).resolves.toEqual({
      name: "core/factory",
      revision: 0,
      value: null,
      lease: { runId: "r1", live: true },
    });

    await expect(
      stateDocument(
        JSON.stringify({
          name: "core/factory",
          revision: 3,
          value: 0,
          lease: { runId: "r1", live: false },
        }),
      ),
    ).resolves.toMatchObject({ value: 0, lease: { runId: "r1", live: false } });
  });

  it("drops a malformed lease without refusing the document", async () => {
    for (const lease of [{ runId: 5 }, ["r1"], "r1", null]) {
      await expect(
        stateDocument(
          JSON.stringify({ name: "core/factory", revision: 1, lease }),
        ),
      ).resolves.toMatchObject({ lease: null });
    }
  });

  it("refuses a negative, fractional or textual revision", async () => {
    for (const revision of [-1, 1.5, "3"]) {
      await expect(
        stateDocument(JSON.stringify({ name: "core/factory", revision })),
      ).rejects.toThrow("Archon returned another state document");
    }
  });

  it("refuses a list that is not an array or holds a malformed entry", async () => {
    const list = (stdout: string) =>
      cliStateReader(factoryConfiguration({}), stdoutRunner(stdout)).list(
        "core/issues/",
      );

    await expect(list(JSON.stringify({ documents: {} }))).rejects.toThrow(
      "malformed state list",
    );
    await expect(
      list(
        JSON.stringify({
          documents: [{ name: "core/issues/1", revision: -1 }],
        }),
      ),
    ).rejects.toThrow("outside the prefix");
    await expect(
      list(JSON.stringify({ documents: [{ name: "core/issues/1" }] })),
    ).resolves.toEqual([
      { name: "core/issues/1", revision: 0, value: null, lease: null },
    ]);
  });
});

describe("engine node timing keeps only well-formed event fields", () => {
  it("ignores blank or non-text models, non-object usage and negative durations", async () => {
    const event = (
      id: string,
      eventType: string,
      data: EventData,
      createdAt: string,
    ) => ({
      id,
      workflow_run_id: "run-1",
      event_type: eventType,
      step_name: "build",
      created_at: createdAt,
      data,
    });

    const engine = new Archon(engineConfig, async (input) =>
      (input instanceof Request ? input.url : input.toString()).endsWith(
        "/health",
      )
        ? Response.json(engineHealth)
        : Response.json({
            run: {
              ...engineRun,
              nodes: [
                { node_id: "build", state: "running", error: "" },
                { node_id: "test", state: "failed", error: "broke" },
              ],
            },
            events: [
              event(
                "1",
                "node_started",
                {
                  model_usage: ["claude"],
                  model: "  ",
                  effort: 5,
                  provider: "anthropic",
                  duration_ms: 12,
                },
                "2026-11-10T00:00:00Z",
              ),
              event(
                "2",
                "node_completed",
                {
                  model_usage: { resolved: 7 },
                  model: "opus",
                  duration_ms: -1,
                },
                "2026-11-10T00:01:00Z",
              ),
            ],
          }),
    );

    const detail = await engine.detail("run-1");

    expect(detail.timings.build).toEqual({
      node: "build",
      startedAt: "2026-11-10T00:00:00Z",
      endedAt: "2026-11-10T00:01:00Z",
      lastEvent: "node_completed",
      attempts: 1,
      model: "opus",
      effort: null,
      provider: "anthropic",
      durationMs: 12,
    });
    expect(detail.nodes).toEqual([
      { node_id: "build", state: "running" },
      { node_id: "test", state: "failed", error: "broke" },
    ]);
  });
});

describe("control results keep their interpretation of loose fields", () => {
  it("reads the last JSON object line and treats a non-boolean ok as unreadable", async () => {
    await expect(
      interpreted("factory", '{"ok":true,"revision":7}\n[1]\nnot json\n'),
    ).resolves.toMatchObject({
      outcome: "applied",
      revision: 7,
      message: "Recorded at revision 7.",
    });
    await expect(
      interpreted("factory", '{"ok":true,"revision":7.5}\n'),
    ).resolves.toMatchObject({ revision: null, message: "Recorded." });
    await expect(
      interpreted("factory", '{"ok":"yes"}\n'),
    ).resolves.toMatchObject({ outcome: "unknown" });
    await expect(interpreted("factory", "[1]\n")).resolves.toMatchObject({
      outcome: "unknown",
    });
    await expect(
      interpreted("factory", '{"ok":true,"noop":1}\n'),
    ).resolves.toMatchObject({ outcome: "already-applied" });
  });

  it("counts every listed container and shows only well-formed ids", async () => {
    const result = await interpreted(
      "cancel-run",
      JSON.stringify({
        ok: false,
        status: 200,
        observed: "cancelled",
        containers: {
          removed: ["abcdef", 5, "XYZ"],
          remaining: ["0123456789abcdef", "nope"],
        },
        held: { issue: 7, ok: "true", code: 5 },
      }),
    );

    expect(result.outcome).toBe("incomplete");
    expect(result.message).toContain("Removed 3 executor containers.");
    expect(result.message).toContain(
      "2 executor containers remain: 0123456789ab.",
    );
    expect(result.message).toContain(
      "Issue #7 was not held; check its control",
    );
  });

  it("treats a container array as an unlisted result and ignores an invalid held issue", async () => {
    const result = await interpreted(
      "cancel-run",
      JSON.stringify({
        ok: false,
        status: 200,
        observed: "cancelled",
        containers: [],
        held: { issue: 0, ok: true },
      }),
    );

    expect(result.outcome).toBe("unknown");
    expect(result.message).toContain("could not be listed");
    expect(result.message).not.toContain("Issue #");
  });

  it("keeps a non-integer status unknown and an integer status as reported", async () => {
    await expect(
      interpreted(
        "cancel-run",
        '{"ok":false,"status":200.5,"message":"boom"}\n',
      ),
    ).resolves.toMatchObject({ outcome: "unknown" });
    await expect(
      interpreted("ask", '{"ok":false,"status":1e21}\n'),
    ).resolves.toMatchObject({
      outcome: "refused",
      message: "The engine refused the start (HTTP 1e+21).",
    });
  });
});
