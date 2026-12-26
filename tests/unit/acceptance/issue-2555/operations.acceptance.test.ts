import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { runImportsSwitches } from "../../../../scripts/platform/imports-switches";

const TOKEN = "operator-token";

const ENVIRONMENT = {
  IMPORTS_SWITCHES_SUPABASE_URL: "http://127.0.0.1:54321",
  IMPORTS_SWITCHES_PUBLISHABLE_KEY: "test-anon-key",
  IMPORTS_SWITCHES_OPERATOR_TOKEN: TOKEN,
};

const LOCAL = ["--project-ref", "local"];

function setup(answer: () => Response) {
  const calls: { name: string; args: unknown; bearer: string | null }[] = [];
  const lines: string[] = [];

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    const body = await request.text();

    calls.push({
      name: new URL(request.url).pathname.split("/").at(-1) ?? "",
      args: body === "" ? {} : z.json().parse(JSON.parse(body)),
      bearer: request.headers.get("authorization"),
    });

    return answer();
  });

  const run = async (...argv: string[]) => ({
    status: await runImportsSwitches({
      argv,
      environment: ENVIRONMENT,
      write: (line) => {
        lines.push(line);
      },
      transport,
    }),
    line: lines.at(-1) ?? "",
  });

  return { calls, run };
}

const answering = (outcome: string, revision = 1) =>
  setup(() => Response.json({ outcome, revision }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#2555 the sweep commands of the operations script", () => {
  it.each([
    [["pause"], "sweep", "paused"],
    [["resume"], "sweep", "running"],
    [["report-only", "--target", "run_staging"], "run_staging", "report_only"],
    [["deleting", "--target", "run_staging"], "run_staging", "deleting"],
  ])("%s changes one setting as the operator", async (argv, target, state) => {
    const { calls, run } = answering("changed", 4);

    await expect(
      run("sweep", ...argv, ...LOCAL, "--reason", "AL-2610", "--revision", "3"),
    ).resolves.toEqual({
      status: 0,
      line: '{"outcome":"changed","revision":4}',
    });
    expect(calls).toEqual([
      {
        name: "change_imports_sweep",
        args: {
          p_target: target,
          p_state: state,
          p_reason: "AL-2610",
          p_expected_revision: 3,
        },
        bearer: `Bearer ${TOKEN}`,
      },
    ]);
  });

  it("reads the pause, each mode and whether a report covers it", async () => {
    const settings = [
      { target: "sweep", state: "running", revision: 0, reported: false },
      {
        target: "run_staging",
        state: "report_only",
        revision: 0,
        reported: true,
      },
    ];

    const { run } = setup(() => Response.json(settings));
    const { status, line } = await run("sweep", "status", ...LOCAL);

    expect(status).toBe(0);
    expect(JSON.parse(line)).toEqual(settings);
  });

  it.each([
    ["not_reported", "report_only_run_needed"],
    ["stale", "changed_elsewhere"],
  ] as const)("says %s with a code and its reason", async (outcome, code) => {
    const { run } = answering(outcome);

    const { status, line } = await run(
      "sweep",
      "deleting",
      ...LOCAL,
      "--target",
      "run_staging",
      "--reason",
      "AL-2610",
      "--revision",
      "0",
    );

    expect(status).toBe(1);
    expect(JSON.parse(line)).toEqual({
      outcome: "refused",
      code,
      reason: OUTCOMES[code].reason,
    });
  });

  it.each([
    ["42501", "operator_needed"],
    ["22023", "request_refused"],
    ["57014", "temporarily_unavailable"],
  ])(
    "turns database error %s into %s and shows no text of it",
    async (code, shown) => {
      const { run } = setup(() =>
        Response.json(
          { code, message: "secret text", details: null, hint: null },
          { status: 400 },
        ),
      );

      const { status, line } = await run(
        "sweep",
        "pause",
        ...LOCAL,
        "--reason",
        "AL-2610",
        "--revision",
        "0",
      );

      expect(status).toBe(1);
      expect(JSON.parse(line)).toMatchObject({
        outcome: "refused",
        code: shown,
      });
      expect(line).not.toContain("secret text");
    },
  );

  it.each([
    [["pause", "--revision", "0"]],
    [["pause", "--reason", "AL-2610"]],
    [["deleting", "--reason", "AL-2610", "--revision", "0"]],
    [
      [
        "pause",
        "--target",
        "run_staging",
        "--reason",
        "AL-2610",
        "--revision",
        "0",
      ],
    ],
    [
      [
        "deleting",
        "--target",
        "run_staging",
        "--tenant",
        "5e694d2e-e4b0-4438-9fa9-5f6e2564561e",
        "--reason",
        "AL-2610",
        "--revision",
        "0",
      ],
    ],
  ])("sends nothing for %j", async (argv) => {
    vi.spyOn(console, "error").mockReturnValue();
    const { calls, run } = answering("changed");
    const answer = await run("sweep", ...argv, ...LOCAL).catch(() => undefined);

    expect(answer?.status).not.toBe(0);
    expect(calls).toEqual([]);
  });
});
