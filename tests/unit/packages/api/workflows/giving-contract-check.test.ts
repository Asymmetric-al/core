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

const HOUR = 3_600_000;

const counts = { gifts: 3, lines: 4, entries: 0, dating_facts: 3 };

const passed = {
  ...counts,
  outcome: "ready",
  recorded: true,
  faults: [],
};

const FAULT = "rows:lines_do_not_add_up";

const broken = { ...passed, outcome: "fault_found", faults: [FAULT] };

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

  it("asks for at most 50 entities, checks each, and reports counts", async () => {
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
      failed: null,
    });
    expect(store.due).toHaveBeenCalledWith(50, expect.any(AbortSignal));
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

  it("fails when it can't learn who is due", async () => {
    const store = storeOf({});
    store.due.mockResolvedValueOnce(refused("42501"));
    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      due: 0,
      failed: "due_unavailable 42501",
    });
    store.due.mockResolvedValueOnce(told([{ legal_entity_id: "x" }]));
    await expect(checkPostedGifts(store)).resolves.toMatchObject({
      due: 0,
      failed: "due_unavailable answer_unknown",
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

  it("shows a failed run in Inngest only every other hour, and logs it each time", async () => {
    const result = {
      due: 1,
      recorded: 0,
      unchanged: 1,
      busy: 0,
      left: 0,
      gifts: 3,
      faults: [{ legalEntityId: ONE, broken: [FAULT] }],
      errors: [],
      failed: "faults 1, errors 0",
    };

    const run = async () => result;
    const at = 17 * 60_000;
    await expect(runContractTick(run, 2 * HOUR + at)).rejects.toThrow(
      "faults 1, errors 0",
    );
    await expect(runContractTick(run, 3 * HOUR + at)).resolves.toEqual(result);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[giving-contract-check] run_failed", result],
      ["[giving-contract-check] run_failed", result],
    ]);
  });

  it("keeps the same rhythm when the run can't even start", async () => {
    const run = async () => {
      throw new TypeError("Secret Name gave 5000");
    };

    await expect(runContractTick(run, 2 * HOUR)).rejects.toThrow(
      "giving_contract_check run_stopped TypeError",
    );
    await expect(runContractTick(run, 3 * HOUR)).resolves.toEqual({
      failed: "run_stopped TypeError",
    });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "Secret",
    );
  });

  it("calls only its two functions, as the service", async () => {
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

        return Response.json(
          pathname.endsWith("_due") ? [{ legal_entity_id: ONE }] : passed,
        );
      }),
    );

    const { givingContractCheck: configured } =
      await import("../../../../../packages/api/src/workflows/functions/giving-contract-check");

    const { result } = await new InngestTestEngine({
      function: configured,
    }).execute({ events: [{ name: "inngest/scheduled.timer", data: {} }] });

    expect(result).toMatchObject({ due: 1, recorded: 1, failed: null });
    expect(asked).toEqual([
      ["/rest/v1/rpc/posted_gifts_contract_due", { p_limit: 50 }],
      ["/rest/v1/rpc/check_posted_gifts_contract", { p_legal_entity_id: ONE }],
    ]);
  });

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
