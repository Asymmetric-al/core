import { InngestTestEngine } from "@inngest/test";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  CHECK_BUDGET_MS,
  checkPostedGifts,
} from "../../../../../packages/api/src/giving/posted-gifts-contract";
import type { ContractStore } from "../../../../../packages/api/src/giving/posted-gifts-contract";
import {
  givingContractCheck,
  runContractTick,
} from "../../../../../packages/api/src/workflows/functions/giving-contract-check";

const ONE = "11111111-1111-4111-8111-111111111111";

const TWO = "22222222-2222-4222-8222-222222222222";

const THREE = "33333333-3333-4333-8333-333333333333";

const SEEDED = "21defd40-9cf0-63c8-49c2-0605a0655607";

const HOUR = 3_600_000;

const counts = { gifts: 3, lines: 4, entries: 0, dating_facts: 3 };

const passed = {
  ...counts,
  outcome: "ready",
  recorded: true,
  faults: [],
};

const FAULT = "rows:lines_do_not_add_up";

const RULE = "rule:posted_gifts.posted_gifts_amount_check";

const broken = { ...passed, outcome: "fault_found", faults: [FAULT] };

type Capture = NonNullable<Parameters<typeof runContractTick>[2]>;

type Answer = Awaited<ReturnType<ContractStore["check"]>>;

const told = (data: Answer["data"]): Answer => ({ data, error: null });

const refused = (code: string, message = "Secret Name gave 5000"): Answer => ({
  data: null,
  error: { code, message },
});

function storeOf(answers: Record<string, Answer>) {
  const due = vi.fn<ContractStore["due"]>(async () =>
    told(Object.keys(answers).map((id) => ({ legal_entity_id: id }))),
  );

  const check = vi.fn<ContractStore["check"]>(
    async (id) => answers[id] ?? refused("P0002"),
  );

  return { due, check };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AL-695: Giving checks its posted gifts for accounting", () => {
  it("runs hourly, one at a time, without retries", () => {
    expect(givingContractCheck.opts).toMatchObject({
      id: "giving-contract-check",
      triggers: [{ cron: "17 * * * *" }],
      retries: 0,
      concurrency: [{ limit: 1 }],
    });
  });

  it("asks for at most 500 entities, checks each, and reports counts", async () => {
    const store = storeOf({
      [ONE]: told(passed),
      [TWO]: told({ ...passed, recorded: false }),
      [THREE]: told({ outcome: "unknown_anchor" }),
    });

    await expect(checkPostedGifts(store)).resolves.toEqual({
      due: 3,
      recorded: 1,
      unchanged: 2,
      busy: 0,
      left: 0,
      gifts: 6,
      faults: [],
      errors: [],
      dueError: null,
      failed: null,
    });
    expect(store.due).toHaveBeenCalledWith(500, expect.any(AbortSignal));
    expect(store.check.mock.calls.map(([id]) => id)).toEqual([ONE, TWO, THREE]);
  });

  it("goes on after a fault and an error, and ends as failed with neither a name nor an amount", async () => {
    const store = storeOf({
      [ONE]: told(broken),
      [TWO]: refused("57014"),
      [THREE]: told(passed),
    });

    const result = await checkPostedGifts(store);
    expect(result).toMatchObject({
      recorded: 2,
      faults: [{ legalEntityId: ONE, broken: [FAULT] }],
      errors: [{ legalEntityId: TWO, code: "57014" }],
      failed: "faults 1, errors 1",
    });
    expect(JSON.stringify(result)).not.toMatch(/Secret|5000/u);
  });

  it("fails while a fault lasts, although nothing new is recorded", async () => {
    const store = storeOf({ [ONE]: told({ ...broken, recorded: false }) });
    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      recorded: 0,
      unchanged: 1,
      failed: "faults 1, errors 0",
    });
  });

  it.each([true, false])(
    "counts a ready answer that names a broken rule as an error (recorded: %s)",
    async (recorded) => {
      const store = storeOf({
        [ONE]: told({ ...passed, recorded, faults: [FAULT] }),
        [TWO]: told(passed),
      });

      await expect(checkPostedGifts(store)).resolves.toMatchObject({
        recorded: 1,
        unchanged: 0,
        gifts: 3,
        faults: [],
        errors: [{ legalEntityId: ONE, code: "answer_unknown" }],
        failed: "faults 0, errors 1",
      });
    },
  );

  it.each([{ faults: [] }, { faults: [FAULT] }])(
    "leaves a withdrawn declaration withdrawn, with $faults.length faults",
    async ({ faults }) => {
      const store = storeOf({
        [ONE]: told({
          ...passed,
          outcome: "withdrawn",
          recorded: false,
          faults,
        }),
      });

      await expect(checkPostedGifts(store)).resolves.toMatchObject({
        recorded: 0,
        unchanged: 1,
        faults: [],
        errors: [],
        failed: null,
      });
    },
  );

  it("does not fail when a release was in the way", async () => {
    const store = storeOf({ [ONE]: refused("55P03"), [TWO]: told(passed) });
    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      busy: 1,
      recorded: 1,
      failed: null,
    });
  });

  it("says that a database without a marker can't be checked", async () => {
    const store = storeOf({
      [ONE]: refused("55000", "environment_not_marked"),
    });

    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      errors: [{ legalEntityId: ONE, code: "environment_not_marked" }],
      failed: "faults 0, errors 1",
    });
  });

  it.each([
    ["an answer it doesn't know", told({ outcome: "fine" })],
    ["no answer", told(null)],
  ])("counts %s as an error, never as ready", async (_, answer) => {
    const store = storeOf({ [ONE]: answer });
    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      recorded: 0,
      errors: [{ legalEntityId: ONE, code: "answer_unknown" }],
    });
  });

  it("checks every entity on the list, whatever version its id has", async () => {
    const store = storeOf({
      [SEEDED]: told(passed),
      "720b11ba-4287-cd78-10b8-4470f0de5ef4": told(passed),
      [ONE]: told(passed),
    });

    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      due: 3,
      recorded: 3,
      failed: null,
    });
  });

  it("fails when it can't learn who is due", async () => {
    const store = storeOf({});
    store.due.mockResolvedValueOnce(refused("42501"));
    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      due: 0,
      dueError: "42501",
      failed: "due_unavailable",
    });
    store.due.mockResolvedValueOnce(told([{ legal_entity_id: "x" }]));
    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      due: 0,
      dueError: "answer_unknown",
      failed: "due_unavailable",
    });
  });

  it("gives back only a database error code, and a fixed word for anything else", async () => {
    const store = storeOf({
      [ONE]: refused("", "Secret Name gave 5000"),
      [TWO]: refused("PGRST202"),
      [THREE]: refused("Secret Name"),
    });

    const result = await checkPostedGifts(store);
    expect(result.errors).toEqual([
      { legalEntityId: ONE, code: "no_answer" },
      { legalEntityId: TWO, code: "api_refused" },
      { legalEntityId: THREE, code: "api_refused" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/Secret|5000|PGRST/u);
  });

  it("doesn't pass on a fault that isn't the name of a rule", async () => {
    const store = storeOf({
      [ONE]: told({ ...broken, faults: ["Secret Name gave 5000"] }),
    });

    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      faults: [],
      errors: [{ legalEntityId: ONE, code: "answer_unknown" }],
    });
  });

  it("stops after 45 seconds and leaves the rest for the next hour", async () => {
    expect(CHECK_BUDGET_MS).toBe(45_000);
    let clock = 0;

    const store = storeOf({
      [ONE]: told(passed),
      [TWO]: told(passed),
      [THREE]: told(passed),
    });

    store.check.mockImplementation(async () => {
      clock += 23_000;

      return told(passed);
    });
    await expect(checkPostedGifts(store, () => clock)).resolves.toMatchObject({
      due: 3,
      recorded: 2,
      left: 1,
      failed: null,
    });
  });

  it("starts no check that its own 45 seconds would cut off, so a long run isn't a failed one", async () => {
    const allowed = new Map<AbortSignal, number>();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const { signal } = new AbortController();
      allowed.set(signal, ms);

      return signal;
    });
    let clock = 0;

    const ids = [1, 2, 3, 4, 5, 6].map(
      (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`,
    );

    const store = storeOf(
      Object.fromEntries(ids.map((id) => [id, told(passed)])),
    );

    store.check.mockImplementation(async (_, signal) => {
      const ms = allowed.get(signal) ?? 0;
      clock += Math.min(ms, 8000);

      return ms < 8000 ? refused("") : told(passed);
    });

    await expect(checkPostedGifts(store, () => clock)).resolves.toMatchObject({
      due: 6,
      recorded: 5,
      left: 1,
      errors: [],
      failed: null,
    });
  });

  const failedRun = async () =>
    await checkPostedGifts(
      storeOf({
        [ONE]: told({ ...broken, faults: [FAULT, RULE] }),
        [TWO]: told(broken),
        [THREE]: refused("57014"),
      }),
    );

  const EVEN = 2 * HOUR + 17 * 60_000;
  const ODD = EVEN + HOUR;
  const anyId = /[0-9a-f]{8}-[0-9a-f]{4}/u;

  it("shows a failed run in Inngest only every other hour, and logs it each time", async () => {
    const capture = vi.fn<Capture>();
    await expect(runContractTick(failedRun, EVEN, capture)).rejects.toThrow(
      /^giving_contract_check faults 2, errors 1$/u,
    );
    await expect(
      runContractTick(failedRun, ODD, capture),
    ).resolves.toMatchObject({
      faults: [{ legalEntityId: ONE }, { legalEntityId: TWO }],
      errors: [{ legalEntityId: THREE, code: "57014" }],
      failed: "faults 2, errors 1",
    });

    const logged = {
      failed: "faults 2, errors 1",
      due: 3,
      left: 0,
      faults: 2,
      errors: 1,
      rules: [FAULT, RULE],
      codes: ["57014"],
    };

    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[giving-contract-check] run_failed", logged],
      ["[giving-contract-check] run_failed", logged],
    ]);
  });

  it("sends Sentry one message for each failed run, always the same title, with counts and rule names only", async () => {
    const capture = vi.fn<Capture>();
    await expect(
      runContractTick(failedRun, EVEN, capture),
    ).rejects.toBeInstanceOf(Error);
    await runContractTick(failedRun, ODD, capture);

    const message = [
      "Giving contract check failed",
      "error",
      { due: 3, left: 0, faults: 2, errors: 1, rules: [FAULT, RULE] },
    ];

    expect(capture.mock.calls).toEqual([message, message]);
  });

  it("puts no entity ID into the log, the message or the thrown error", async () => {
    const capture = vi.fn<Capture>();

    const thrown = await runContractTick(failedRun, EVEN, capture).catch(
      String,
    );

    expect(thrown).toContain("faults 2");
    expect(
      JSON.stringify([
        thrown,
        capture.mock.calls,
        vi.mocked(console.error).mock.calls,
      ]),
    ).not.toMatch(anyId);
  });

  it("reports a ready answer that names a broken rule, without passing the rule on", async () => {
    const capture = vi.fn<Capture>();

    const run = async () =>
      await checkPostedGifts(
        storeOf({ [ONE]: told({ ...passed, faults: [FAULT] }) }),
      );

    await expect(runContractTick(run, EVEN, capture)).rejects.toThrow(
      /^giving_contract_check faults 0, errors 1$/u,
    );

    const reported = { due: 1, left: 0, faults: 0, errors: 1, rules: [] };
    expect(capture.mock.calls).toEqual([
      ["Giving contract check failed", "error", reported],
    ]);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      [
        "[giving-contract-check] run_failed",
        {
          failed: "faults 0, errors 1",
          ...reported,
          codes: ["answer_unknown"],
        },
      ],
    ]);
  });

  it.each([
    ["good", passed],
    [
      "withdrawn",
      { ...passed, outcome: "withdrawn", recorded: false, faults: [FAULT] },
    ],
  ])("sends nothing after a %s run", async (_, answer) => {
    const capture = vi.fn<Capture>();
    await runContractTick(
      async () => await checkPostedGifts(storeOf({ [ONE]: told(answer) })),
      EVEN,
      capture,
    );
    expect(capture).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("goes on when Sentry can't be reached", async () => {
    const capture = vi.fn<Capture>(() => {
      throw new Error("Secret Name gave 5000");
    });

    await expect(
      runContractTick(failedRun, ODD, capture),
    ).resolves.toMatchObject({ failed: "faults 2, errors 1" });
    expect(vi.mocked(console.error).mock.calls).toContainEqual([
      "[giving-contract-check] alarm_unavailable",
    ]);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "Secret",
    );
  });

  it("keeps the same rhythm when the run can't even start", async () => {
    const capture = vi.fn<Capture>();

    const run = async () => {
      throw new TypeError("Secret Name gave 5000");
    };

    await expect(runContractTick(run, EVEN, capture)).rejects.toThrow(
      /^giving_contract_check run_stopped$/u,
    );
    await expect(runContractTick(run, ODD, capture)).resolves.toEqual({
      failed: "run_stopped",
    });
    expect(capture).toHaveBeenCalledTimes(2);
    expect(
      JSON.stringify([capture.mock.calls, vi.mocked(console.error).mock.calls]),
    ).not.toContain("Secret");
  });

  const DUE = "/rest/v1/rpc/posted_gifts_contract_due";
  const CHECK = "/rest/v1/rpc/check_posted_gifts_contract";

  const offline = () =>
    Response.json(
      { code: "57014", message: "Secret Name gave 5000" },
      { status: 500 },
    );

  const listed = () => Response.json([{ legal_entity_id: ONE }]);

  it.each<[string, () => Response, () => Response, string[]]>([
    ["sound", listed, () => Response.json(passed), [DUE, CHECK]],
    ["at fault", listed, () => Response.json(broken), [DUE, CHECK]],
    ["not answered", listed, offline, [DUE, CHECK]],
    ["not listed", offline, offline, [DUE]],
  ])(
    "calls only its two functions, as the service, when the entity is %s",
    async (_, due, check, paths) => {
      vi.resetModules();
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
      const asked: [string, unknown][] = [];

      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input, init) => {
          const request = new Request(input, init);
          const { pathname } = new URL(request.url);
          expect(request.headers.get("authorization")).toBe(
            "Bearer offline-admin",
          );
          asked.push([pathname, await request.json()]);

          return pathname === DUE ? due() : check();
        }),
      );

      const { givingContractCheck: configured } =
        await import("../../../../../packages/api/src/workflows/functions/giving-contract-check");

      const { result } = await new InngestTestEngine({
        function: configured,
      }).execute({
        events: [{ name: "inngest/scheduled.timer", data: {}, ts: ODD }],
      });

      expect(result).toMatchObject({ due: paths.length - 1 });
      expect(JSON.stringify(result)).not.toContain("Secret");
      expect(asked).toEqual(
        paths.map((path) => [
          path,
          path === DUE ? { p_limit: 500 } : { p_legal_entity_id: ONE },
        ]),
      );
    },
  );

  it("is in the served function list", async () => {
    vi.resetModules();
    vi.stubEnv("INNGEST_SIGNING_KEY", `signkey-test-${"0f".repeat(32)}`);
    vi.stubEnv("INNGEST_EVENT_KEY", "made-up-event-key");
    vi.stubEnv("INNGEST_SERVE_ORIGIN", "http://localhost:3000");
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "local-test-proof");
    const captured: unknown[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        captured.push(await new Request(input, init).json());

        return Response.json({ ok: true, modified: true });
      }),
    );

    const { PUT } =
      await import("../../../../../packages/api/src/workflows/serve");

    const response = await PUT(
      new NextRequest("http://localhost:3000/api/inngest", {
        method: "PUT",
        headers: { "x-vercel-protection-bypass": "local-test-proof" },
      }),
      undefined,
    );

    expect(response.status, await response.text()).toBe(200);

    const registered = z
      .array(z.object({ functions: z.array(z.object({ id: z.string() })) }))
      .parse(captured)
      .flatMap(({ functions }) => functions.map(({ id }) => id));

    expect(registered).toContainEqual(
      expect.stringMatching(/giving-contract-check$/u),
    );
  });
});
