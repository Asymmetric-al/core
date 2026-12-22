import { readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";

import {
  assertNoReleaseBlockers,
  evaluateReleaseBlockers,
  queryReleaseBlockers,
} from "../../../scripts/release/release-blockers.mjs";

import { spawnFixture } from "./support/spawn-fixture";

type Reply = { status: number | null; stdout?: string; stderr?: string };

const LABEL_OK: Reply = { status: 0, stdout: '{"name":"release-blocker"}' };

function fakeRun(...replies: Reply[]) {
  const calls: string[][] = [];

  const run = (command: string, args: string[]) => {
    calls.push([command, ...args]);

    const reply = replies[calls.length - 1];
    assert.isDefined(reply);

    return reply;
  };

  return { run: spawnFixture(run), calls };
}

interface IssueRowFields {
  number?: number | string;
  title?: string;
  state?: string | null;
  pull_request?: string | null | { url: string } | readonly never[];
}

const issue = (fields: IssueRowFields) =>
  JSON.stringify({
    number: 1,
    title: "Hold",
    html_url: "https://github.com/Asymmetric-al/core/issues/1",
    state: "open",
    pull_request: null,
    ...fields,
  });

describe("release blockers query edge cases", () => {
  it("treats a 404 on the list call as a failure, not a missing label", () => {
    const { run } = fakeRun(LABEL_OK, {
      status: 1,
      stderr: "gh: Not Found (HTTP 404)",
    });

    const result = queryReleaseBlockers({ run });
    expect(result).toEqual({
      ok: false,
      reason: "gh api failed: gh: Not Found (HTTP 404)",
    });
    expect(evaluateReleaseBlockers(result).message).toContain(
      "could not verify release blockers",
    );
  });

  it("keeps the reason to one line when gh prints multi-line stderr", () => {
    const { run } = fakeRun({
      status: 1,
      stderr: '\nHTTP 401: Bad credentials\n{"message":"Bad credentials"}\n',
    });

    expect(queryReleaseBlockers({ run })).toEqual({
      ok: false,
      reason: "gh api failed: HTTP 401: Bad credentials",
    });
  });

  it.each([
    ["a missing number", { number: undefined }],
    ["a string number", { number: "12" }],
    ["a missing title", { title: undefined }],
    ["a JSON array line", null],
  ])("fails closed on an item with %s", (_name, fields) => {
    const line = fields === null ? "[1,2]" : issue(fields);
    const { run } = fakeRun(LABEL_OK, { status: 0, stdout: `${line}\n` });
    const result = queryReleaseBlockers({ run });
    expect(result.ok).toBe(false);
    expect(evaluateReleaseBlockers(result).allowed).toBe(false);
  });

  it.each<[string, IssueRowFields]>([
    ["no state", { state: undefined }],
    ["a null state", { state: null }],
    ["an empty state", { state: "" }],
    ["no pull_request field", { pull_request: undefined }],
    [
      "a pull_request that is neither null nor an object",
      { pull_request: "yes" },
    ],
  ])(
    "refuses a labelled row with %s, as it refuses an API error",
    (_label, fields) => {
      const { run } = fakeRun(LABEL_OK, { status: 0, stdout: issue(fields) });
      const result = queryReleaseBlockers({ run });
      expect(result).toEqual({ ok: false, reason: "unexpected gh output" });
      expect(evaluateReleaseBlockers(result).allowed).toBe(false);
    },
  );

  it("still ignores a row that says it is closed or a pull request", () => {
    const { run } = fakeRun(LABEL_OK, {
      status: 0,
      stdout: [
        issue({ number: 2, state: "closed" }),
        issue({ number: 3, pull_request: { url: "https://example.invalid" } }),
      ].join("\n"),
    });

    expect(queryReleaseBlockers({ run })).toEqual({ ok: true, blockers: [] });
  });

  it("asks github.com by name whatever host the environment names", () => {
    const source = readFileSync(
      "scripts/release/release-blockers.mjs",
      "utf-8",
    );

    expect(source).toMatch(/GH_HOST: RELEASE_HOST/);
    expect(source).toMatch(/export const RELEASE_HOST = "github\.com";/);
  });

  it("refuses a malformed or absent query result", () => {
    for (const result of [undefined, null, {}, { ok: false }]) {
      const verdict = evaluateReleaseBlockers(result);
      expect(verdict.allowed).toBe(false);
      expect(verdict.message).toContain("(unknown error)");
    }
  });
});

describe("assertNoReleaseBlockers", () => {
  it("throws on a failed query without logging the pass line", () => {
    const { run, calls } = fakeRun({ status: null, stderr: "" });
    const logged: string[] = [];

    const options = {
      run,
      log: (line: string) => {
        logged.push(line);
      },
      stage: "pre-push",
    };

    expect(() => assertNoReleaseBlockers(options)).toThrow(
      /could not verify release blockers \(gh api failed: exit null\)/u,
    );
    expect(logged).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe("the blocker lookup refuses what it cannot read (AL-2671, fix round 2, R7)", () => {
  it.each<[string, Reply]>([
    ["a blank answer", { status: 0, stdout: "" }],
    ["an answer that is not the label", { status: 0, stdout: "{}" }],
    [
      "the answer for another label",
      { status: 0, stdout: '{"name":"release-blocker-old"}' },
    ],
    ["an answer that is not JSON", { status: 0, stdout: "<html></html>" }],
  ])(
    "refuses when the label lookup succeeds with %s, and does not list",
    (_label, reply) => {
      const { run, calls } = fakeRun(reply, { status: 0, stdout: "" });
      const result = queryReleaseBlockers({ run });
      expect(result.ok).toBe(false);
      expect(calls).toHaveLength(1);
      expect(evaluateReleaseBlockers(result).message).toContain(
        "could not verify release blockers",
      );
    },
  );

  it("takes the label whatever its capitals, as GitHub does", () => {
    const { run } = fakeRun(
      { status: 0, stdout: '{"name":"Release-Blocker"}' },
      { status: 0, stdout: "" },
    );

    expect(queryReleaseBlockers({ run })).toEqual({ ok: true, blockers: [] });
  });

  it.each([
    ["a state it does not know", { state: "draft" }],
    ["a state in other capitals", { state: "OPEN" }],
    ["a pull request marker that is a list", { pull_request: [] }],
    ["a pull request marker that is a text", { pull_request: "yes" }],
  ])("refuses a row with %s instead of dropping it", (_label, fields) => {
    const { run } = fakeRun(LABEL_OK, {
      status: 0,
      stdout: `${issue({ number: 7, ...fields })}\n`,
    });

    const result = queryReleaseBlockers({ run });
    expect(result).toEqual({ ok: false, reason: "unexpected gh output" });
    expect(evaluateReleaseBlockers(result).allowed).toBe(false);
  });

  it("still leaves out a closed issue and a pull request, and counts the open issue", () => {
    const { run } = fakeRun(LABEL_OK, {
      status: 0,
      stdout: [
        issue({ number: 3, state: "closed" }),
        issue({ number: 9, pull_request: { url: "x" } }),
        issue({ number: 5 }),
      ].join("\n"),
    });

    expect(queryReleaseBlockers({ run })).toMatchObject({
      ok: true,
      blockers: [{ number: 5 }],
    });
  });
});

describe("the blocker lookup refuses an answer of the wrong shape (AL-2671, the last cut, L3)", () => {
  it.each<[string, string]>([
    ["a list that holds the label's name", '{"name":["release-blocker"]}'],
    ["a list inside a list", '{"name":[["Release-Blocker"]]}'],
    ["a number", '{"name":7}'],
    ["an object", '{"name":{"name":"release-blocker"}}'],
    ["null", '{"name":null}'],
  ])(
    "refuses a label whose name is %s and not a text, and does not list",
    (_label, stdout) => {
      const { run, calls } = fakeRun(
        { status: 0, stdout },
        { status: 0, stdout: "" },
      );

      const result = queryReleaseBlockers({ run });
      expect(result).toEqual({ ok: false, reason: "unexpected gh output" });
      expect(calls).toHaveLength(1);
      expect(evaluateReleaseBlockers(result).message).toContain(
        "could not verify release blockers",
      );
    },
  );

  it.each<[string, string]>([
    ["an empty object", "{}"],
    ["a list", "[]"],
    ["null", "null"],
    ["a text", '"release-blocker"'],
    ["a number", "0"],
    ["a row in a list", `[${issue({ number: 4 })}]`],
  ])(
    "refuses a list answer whose line is %s and not an issue row",
    (_label, stdout) => {
      const { run } = fakeRun(LABEL_OK, { status: 0, stdout: `${stdout}\n` });
      const result = queryReleaseBlockers({ run });
      expect(result).toEqual({ ok: false, reason: "unexpected gh output" });
      expect(evaluateReleaseBlockers(result).allowed).toBe(false);
    },
  );
});
