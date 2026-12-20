import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";

const cli = String.raw`
  const { appendFileSync, readFileSync } = require("node:fs");
  const [file, ...args] = process.argv.slice(1);
  const calls = readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
  appendFileSync(file, JSON.stringify(args) + "\n");
  const reply = JSON.parse(process.env.ARCHON_REPLIES)[calls.length];
  if (!reply) process.exit(1);
  process.stdout.write(JSON.stringify(reply));
`;

const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["pending", "stored", "unavailable", "clear"])(
  "retains mount-owned views unless cleanup is confirmed: %s",
  async (mode) => {
    vi.resetModules();
    const root = mkdtempSync(path.join(os.tmpdir(), "archon-record-views-"));
    roots.push(root);
    const views = path.join(root, "views").replaceAll("\\", "/");
    const runId = "run-view-123";
    mkdirSync(`${views}/${runId}`, { recursive: true });
    writeFileSync(`${views}/${runId}/candidate.txt`, "mounted candidate");
    const outcomes = path.join(root, "outcomes.json");
    writeFileSync(
      outcomes,
      JSON.stringify({ run_id: runId, first_failed_node: null, nodes: [] }),
    );
    vi.stubEnv("NODE_OUTCOMES_FILE", outcomes);
    const factory = path.posix.dirname(views).replace(/^[A-Za-z]:/, "");
    expect(path.resolve(factory)).toBe(path.resolve(root));
    const config = path.join(root, "factory.json");
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        root: factory,
        repository: {
          slug: "fixture/core",
          remote: "fixture",
          targetBranch: "develop",
          mergeMethod: "squash",
        },
        archon: {
          executable: `${factory}/archon`,
          home: factory,
          hostId: "fixture",
        },
        git: {
          executable: `${factory}/git`,
          authorName: "Fixture",
          authorEmail: "fixture@example.invalid",
        },
        github: { executable: `${factory}/gh`, configDir: factory },
        owners: { fixture: { profile: factory, githubLogin: "fixture" } },
        executor: {
          docker: `${factory}/docker`,
          image: `sha256:${"a".repeat(64)}`,
        },
        defaultEndState: "PR_READY",
      }),
    );
    const name = "core/issues/12";
    const trace = path.join(root, "calls.jsonl");
    writeFileSync(trace, "");
    const empty = { name, revision: 0, value: null, lease: null };

    const latest =
      mode === "unavailable"
        ? null
        : {
            name,
            revision: 1,
            value: mode === "stored" ? { cleanup: { receipt: {} } } : {},
          };

    const pending = mode === "pending";

    if (pending) {
      mkdirSync(path.join(root, "round"));
      writeFileSync(
        path.join(root, "round", "freeze.json"),
        JSON.stringify({ blocked: { code: "cleanup-unconfirmed" } }),
      );
    }

    vi.stubEnv(
      "ARCHON_REPLIES",
      JSON.stringify([
        { id: runId, status: "completed", metadata: {}, events: [] },
        empty,
        empty,
        latest,
      ]),
    );

    vi.stubEnv(
      "ARCHON_CLI_COMMAND",
      JSON.stringify([process.execPath, "-e", cli, trace]),
    );
    vi.stubEnv("WORKFLOW_ID", runId);
    vi.stubEnv("ARTIFACTS_DIR", root);
    vi.stubEnv("CORE_FACTORY_CONFIG", config);
    vi.stubEnv("INPUTS_ISSUE", "12");
    vi.stubEnv("INPUTS_ASSIGNMENT", "a12");

    await import("../../../scripts/archon-factory/pack/deliver/scripts/record.ts");
    const get = ["state", "get", name];
    expect(readFileSync(trace, "utf-8").trim().split("\n")).toEqual(
      [
        ["workflow", "get", runId, "--json", "--verbose", "--events"],
        get,
        get,
        ...(pending ? [] : [get]),
      ].map((args) => JSON.stringify(args)),
    );
    expect(
      JSON.parse(
        readFileSync(path.join(root, "round", "record.json"), "utf-8"),
      ),
    ).toMatchObject({
      outcome: pending ? "unrecorded" : "not-claimed",
    });
    expect(existsSync(`${views}/${runId}/candidate.txt`)).toBe(
      mode !== "clear",
    );
  },
);
