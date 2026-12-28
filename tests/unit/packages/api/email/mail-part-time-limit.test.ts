import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  MAIL_PART_BUDGET_MS,
  MAIL_PART_FAILURE_STOP,
  MAIL_PART_LIMIT,
  MAIL_PART_REQUEST_LIMIT,
  runMailPart,
} from "../../../../../packages/api/src/email/mail-part";
import type { MailDependencies } from "../../../../../packages/api/src/email/gateway";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  RESEND_LIMITS,
  RETRY_CONFIG,
} from "../../../../../packages/email/constants";
import type { Json } from "@asym/database/types";

type List = "rows" | "reissues" | "receipt_requests" | "targets";

type Sweep = Partial<Record<List, Json[]>> & {
  expired_receipt_requests?: number;
};

const TENANT = "26710000-0000-4000-8000-000000000001";
const OTHER_ID = "26710000-0000-4000-8000-000000000002";
const SECOND = 1000;
const UNREADABLE = 900;

const giftId = (n: number) =>
  `26711111-0000-4000-8000-${String(n).padStart(12, "0")}`;

const due = (n: number) => ({ tenant_id: TENANT, staged_gift_id: giftId(n) });
const request = (n: number) => ({ ...due(n), dispatch_id: giftId(n) });
const reissue = (n: number) => ({ ...due(n), facts_id: giftId(n) });

const target = (n: number) => ({
  ...reissue(n),
  donor_id: OTHER_ID,
  facts_version: 1,
  file_id: OTHER_ID,
  template_version: 1,
  sha256: "a".repeat(64),
});

const unfinished = (n: number) => ({
  id: giftId(n),
  tenant_id: TENANT,
  purpose: "receipt",
  source_kind: "staged_gift",
  source_id: giftId(n),
  staged_gift_id: giftId(n),
  recipient_kind: "donor",
  recipient_id: OTHER_ID,
  submission_key: `donation-receipt/${giftId(n)}`,
  resend_of: null,
});

const from = <T>(first: number, last: number, mail: (n: number) => T) =>
  Array.from({ length: last - first + 1 }, (_, n) => mail(first + n));

const asked = z.object({ p_source_id: z.string() });
const swept = z.object({ p_limit: z.number() });

function mailbox(sweeps: (Sweep | "refused")[], secondsPerMail = 0) {
  let time = 0;
  const limits: number[] = [];
  const touched: number[] = [];

  const touch = (gift: string) => {
    const n = Number(gift.slice(-12));

    if (touched.at(-1) !== n) {
      touched.push(n);
      time += secondsPerMail * SECOND;
    }
  };

  const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/rpc/mail_delivery_sweep") {
      const { p_limit } = await parsePostgrestJsonBody(init, swept);
      limits.push(p_limit);
      const answer = sweeps.shift() ?? {};

      return answer === "refused"
        ? Response.json({ message: "canceling statement" }, { status: 400 })
        : Response.json({ expired: 1, rows: [], ...answer });
    }

    if (pathname === "/rest/v1/rpc/mail_receipt_clock") {
      return Response.json("2026-12-27T10:00:00.000Z");
    }

    if (pathname.startsWith("/rest/v1/rpc/")) {
      const { p_source_id } = await parsePostgrestJsonBody(init, asked);
      touch(p_source_id);

      if (Number(p_source_id.slice(-12)) > UNREADABLE) {
        return Response.json({ message: "unreadable" }, { status: 400 });
      }

      return Response.json(
        pathname.endsWith("mail_delivery_defer_target_anchored")
          ? { deferred: true }
          : { outcome: "not_due" },
      );
    }

    touch((searchParams.get("id") ?? "").slice("eq.".length));

    return Response.json({ message: "unreadable" }, { status: 400 });
  });

  const deps = {
    sendEmail: vi.fn<MailDependencies["sendEmail"]>(),
    readSender: vi.fn<MailDependencies["readSender"]>(),
    evaluateConsent: vi.fn<MailDependencies["evaluateConsent"]>(),
  } satisfies MailDependencies;

  const run = (options: { limit?: number; budgetMs?: number } = {}) =>
    runMailPart({ supabaseAdmin, deps, now: () => time, ...options });

  return { limits, run, touched };
}

describe("AL-2671: the mail run works until a time limit, not a count", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockReturnValue();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("works through more mails than one list once held, and leaves the rest when its time is up", async () => {
    const { limits, run, touched } = mailbox(
      from(0, 7, (page) => ({
        receipt_requests: from(25 * page + 1, 25 * page + 25, request),
      })),
      1,
    );

    await expect(run()).resolves.toMatchObject({
      listed: 120,
      skipped: 120,
      left: 5,
    });
    expect(touched).toEqual(from(1, 120, Number));
    expect(limits).toEqual(from(1, 5, () => MAIL_PART_LIMIT));
  });

  it("starts no mail after its time, and leaves room inside the host's 300 seconds for one that the provider never answers", async () => {
    const attempts = RETRY_CONFIG.maxRetries + 1;

    const waits = from(1, RETRY_CONFIG.maxRetries, (n) =>
      Math.min(
        RETRY_CONFIG.maxDelayMs,
        RETRY_CONFIG.baseDelayMs *
          2 ** (n - 1) *
          (1 + RETRY_CONFIG.jitterRatio),
      ),
    );

    const slowest = waits.reduce(
      (sum, wait) => sum + wait,
      attempts * RESEND_LIMITS.requestTimeoutMs,
    );

    expect(slowest).toBeGreaterThan(120 * SECOND);
    expect(MAIL_PART_BUDGET_MS + slowest).toBeLessThan(250 * SECOND);

    const { run, touched } = mailbox(
      [{ receipt_requests: from(1, 3, request) }],
      40,
    );

    await expect(run({ budgetMs: 60 * SECOND })).resolves.toMatchObject({
      listed: 2,
      left: 1,
    });
    expect(touched).toEqual([1, 2]);
  });

  it("takes the four lists by turns, so a long one holds up no other", async () => {
    const { run, touched } = mailbox([
      {
        rows: from(1, 3, unfinished),
        reissues: from(11, 12, reissue),
        receipt_requests: from(21, 23, request),
        targets: from(31, 31, target),
      },
    ]);

    await expect(run()).resolves.toMatchObject({ left: 0 });
    expect(touched).toEqual([21, 1, 11, 31, 22, 2, 12, 23, 3]);
  });

  it("asks again after a full list, tries no mail twice, and ends when a list is not full", async () => {
    const { limits, run, touched } = mailbox([
      { receipt_requests: from(1, 3, request) },
      { receipt_requests: from(3, 5, request) },
      { receipt_requests: from(5, 6, request) },
      { receipt_requests: from(7, 9, request) },
    ]);

    await expect(run({ limit: 3 })).resolves.toMatchObject({
      expired: 3,
      listed: 6,
      left: 0,
    });
    expect(touched).toEqual([1, 2, 3, 4, 5, 6]);
    expect(limits).toEqual([3, 3, 3]);
  });

  it("asks again when the shorter list of requests was full", async () => {
    const { limits, run } = mailbox([
      { receipt_requests: from(1, MAIL_PART_REQUEST_LIMIT, request) },
      { receipt_requests: from(26, 27, request) },
    ]);

    await expect(run()).resolves.toMatchObject({ listed: 27, left: 0 });
    expect(MAIL_PART_REQUEST_LIMIT).toBe(25);
    expect(limits).toEqual([MAIL_PART_LIMIT, MAIL_PART_LIMIT]);
  });

  it("counts expirations as turns but never tries expired requests", async () => {
    const { limits, run, touched } = mailbox([
      { expired_receipt_requests: 3 },
      { expired_receipt_requests: 2, receipt_requests: [request(1)] },
      { expired_receipt_requests: 1, receipt_requests: [request(2)] },
      { receipt_requests: [request(3)] },
    ]);

    await expect(run({ limit: 3 })).resolves.toMatchObject({
      listed: 2,
      expired: 3,
      left: 0,
    });
    expect(limits).toEqual([3, 3, 3]);
    expect(touched).toEqual([1, 2]);
  });

  it("ends when a full list holds only mails that it has tried", async () => {
    const same = { receipt_requests: from(1, 3, request) };
    const { limits, run, touched } = mailbox([same, same, same]);

    await expect(run({ limit: 3 })).resolves.toMatchObject({ listed: 3 });
    expect(touched).toEqual([1, 2, 3]);
    expect(limits).toHaveLength(2);
  });

  it.each([
    ["can't be read", { rows: from(1, 40, unfinished) }],
    ["can't be issued again", { reissues: from(1, 40, reissue) }],
    ["can't be prepared", { targets: from(1, 40, target) }],
    ["can't be taken up", { receipt_requests: from(901, 940, request) }],
  ])(
    "stops after 25 mails in a row that %s, and asks for no more",
    async (_, sweep) => {
      const { limits, run, touched } = mailbox([sweep, sweep]);

      await expect(run({ limit: 40 })).resolves.toMatchObject({
        failures: MAIL_PART_FAILURE_STOP,
        left: 15,
      });
      expect(touched.map((n) => n % UNREADABLE)).toEqual(
        from(1, MAIL_PART_FAILURE_STOP, Number),
      );
      expect(MAIL_PART_FAILURE_STOP).toBe(25);
      expect(limits).toEqual([40]);
    },
  );

  it("goes on counting when mails that are no longer due come between the failures", async () => {
    const { run, touched } = mailbox([
      {
        rows: from(1, 40, unfinished),
        receipt_requests: from(101, 140, request),
      },
    ]);

    await expect(run()).resolves.toMatchObject({
      failures: MAIL_PART_FAILURE_STOP,
      left: 30,
    });
    expect(touched).toHaveLength(2 * MAIL_PART_FAILURE_STOP);
  });

  it("reports a list that the database refuses later in the run", async () => {
    const { run } = mailbox([
      { receipt_requests: from(1, 3, request) },
      "refused",
    ]);

    await expect(run({ limit: 3 })).resolves.toMatchObject({
      listed: 3,
      left: 0,
      error:
        "mail_delivery_sweep after 3 tried, 0 sent, 0 left on earlier pages (current page unknown): canceling statement",
    });
  });

  it("asks for more mails of each kind than a run usually sends, so most runs need one list", () => {
    expect(MAIL_PART_LIMIT).toBe(100);
  });
});
