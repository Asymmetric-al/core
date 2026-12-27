import { createDocRaptorClient } from "@asym/docraptor-client";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { receiptRequests } from "./receipt-requests";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import {
  RECEIPT_FILE_FAILURE_STOP,
  RECEIPT_FILE_JOB_BUDGET_MS,
  receiptFileRenderingOn,
  resolveProductionReceiptRenderer,
  runReceiptFileJob,
} from "../../../../../packages/api/src/receipt-files/render-job";
import type { ReceiptRenderer } from "../../../../../packages/api/src/receipt-files/render-job";

const transportErrors: unknown[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected receipt file transport",
    );
  }
});

function unexpectedRequest(path: string): never {
  const error = new Error(`Unexpected receipt file request: ${path}`);
  transportErrors.push(error);
  throw error;
}

const outgoing = receiptRequests();

const TENANT = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";
const TOKEN = "33333333-3333-4333-8333-333333333333";
const KEY = `${TENANT}/${FILE}.pdf`;
const RENDERED = new TextEncoder().encode("%PDF-1.7 rendered bytes");
const STORED = new TextEncoder().encode("%PDF-1.7 bytes stored first");
const ON = { RECEIPT_FILE_RENDERING_ENABLED: "true" };
const PRODUCTION = { configured: true, mode: "production" };

const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function claimedRow(
  overrides: {
    id?: string;
    storage_key?: string;
    stored?: boolean;
    attempt?: number;
    template_version?: number;
    replaces_prior?: boolean;
  } = {},
) {
  return {
    id: FILE,
    tenant_id: TENANT,
    template_version: 1,
    storage_key: KEY,
    claim_token: TOKEN,
    attempt: 1,
    stored: false,
    facts: {
      receipt_number: 41,
      facts_version: 1,
      fact_reason: "initial",
      donor_legal_name: "Ada Donor",
      donor_address: null,
      issuer_legal_name: "Mission Org Inc.",
      issuer_country_code: "US",
      issuer_tax_id: "99-0011223",
      currency: "usd",
      gift_date: "2026-12-01",
      total_amount_cents: 2500,
      tax_deductible_amount_cents: 2500,
      issued_at: "2026-12-02T10:00:00+00:00",
    },
    lines: [
      {
        line_number: 1,
        amount_cents: 2500,
        kind: "worker",
        name: null,
        restriction_class: null,
      },
    ],
    ...overrides,
  };
}

type Call = {
  fn: string;
  args: {
    p_file_id?: string;
    p_reason?: string;
    p_limit?: number;
    p_claimed?: string[];
    p_sha256?: string;
    p_byte_size?: number;
    p_claim_token?: string;
  };
};

const lastWork = (fake: { rpcCalls: Call[] }) =>
  fake.rpcCalls.findLast((c) => c.fn !== "gift_receipt_file_claim");

function fileAt(index: number) {
  const id = `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`;

  return claimedRow({ id, storage_key: `${TENANT}/${id}.pdf` });
}

function loggingRenderer(log: string[], advance?: () => void) {
  const renderer: ReceiptRenderer = {
    render: async ({ fileId }) => {
      log.push(`render ${fileId}`);
      advance?.();

      return RENDERED;
    },
  };

  return renderer;
}

function fakeClient(options: {
  rows?: {
    id: string;
    lines?: unknown;
    facts?: unknown;
    template_version?: number;
    replaces_prior?: unknown;
    claim_token?: unknown;
  }[];
  objects?: Record<string, Uint8Array>;
  finish?: { outcome: string };
  claimError?: { message: string };
  standing?: { due: number; oldest_due_seconds: number };
}) {
  const objects = new Map(Object.entries(options.objects ?? {}));
  const queue = [...(options.rows ?? [])];
  const log: string[] = [];
  const rpcCalls: Call[] = [];

  const storageCalls: {
    op: string;
    bucket: string;
    key: string;
    options?: unknown;
  }[] = [];

  const tables: string[] = [];

  const { storage } = createFakeSupabaseClient(async (input, init) => {
    const { origin, pathname } = postgrestRequestUrl(input);

    if (
      origin !== FAKE_SUPABASE_URL ||
      (init?.method !== "GET" && init?.method !== "POST") ||
      !/^\/storage\/v1\/object\/(?:authenticated\/)?gift-files\//u.test(
        pathname,
      )
    ) {
      unexpectedRequest(pathname);
    }

    const key = pathname.replace(
      /^\/storage\/v1\/object\/(?:authenticated\/)?[^/]+\//u,
      "",
    );

    if (init?.method === "POST") {
      if (objects.has(key)) {
        return Response.json(
          { statusCode: "409", message: "The resource already exists" },
          { status: 409 },
        );
      }

      objects.set(
        key,
        new Uint8Array(await new Response(init.body).arrayBuffer()),
      );

      return Response.json({ Key: key });
    }

    const found = objects.get(key);

    return found
      ? new Response(new Uint8Array(found))
      : Response.json(
          { statusCode: "404", message: "Object not found" },
          { status: 404 },
        );
  });

  const openBucket = storage.from.bind(storage);
  storage.from = (bucket) => {
    const files = openBucket(bucket);
    const upload = files.upload.bind(files);
    const download = files.download.bind(files);
    files.upload = (key, body, opts) => {
      storageCalls.push({ op: "upload", bucket, key, options: opts });

      return upload(key, body, opts);
    };

    files.download = (key, ...args) => {
      storageCalls.push({ op: "download", bucket, key });

      return download(key, ...args);
    };

    return files;
  };

  const client = {
    from: (table: string) => {
      tables.push(table);
      unexpectedRequest(table);
    },
    rpc: vi.fn(async (fn: string, args: Call["args"] = {}) => {
      rpcCalls.push({ fn, args });

      if (fn === "gift_receipt_file_hold") {
        return { data: { held: 3 }, error: null };
      }

      if (fn === "gift_receipt_file_claim") {
        if (options.claimError) {
          return { data: null, error: options.claimError };
        }

        if (args.p_limit === 0) {
          return { data: { rows: [], ...options.standing }, error: null };
        }

        const taken = queue.splice(0, Number(args.p_limit));
        const ids = taken.map((row) => row.id);
        log.push(`claim ${String(args.p_limit)} -> ${ids.join(",") || "none"}`);

        return { data: { rows: taken }, error: null };
      }

      if (fn === "gift_receipt_file_finish") {
        log.push(`finish ${String(args.p_file_id)}`);

        return { data: options.finish ?? { outcome: "ready" }, error: null };
      }

      if (fn === "gift_receipt_file_fail") {
        return { data: { outcome: "pending" }, error: null };
      }

      return unexpectedRequest(fn);
    }),
    storage,
  };

  return {
    client,
    rpcCalls,
    storageCalls,
    objects,
    tables,
    queue,
    log,
  };
}

function countingRenderer(bytes: Uint8Array = RENDERED) {
  const calls: { html: string; title: string; fileId: string }[] = [];

  const renderer: ReceiptRenderer = {
    render: async (input) => {
      calls.push(input);

      return bytes;
    },
  };

  return { renderer, calls };
}

function htmlAt(calls: { html: string }[], index: number) {
  const call = calls.at(index);

  if (!call) {
    throw new Error(`No render call ${index}`);
  }

  return call.html;
}

describe("AL-2681 WP8b P4a: the receipt-file job", () => {
  it.each([
    ["JPY", "¥6,000"],
    ["KWD", "KWD 6.000"],
  ])(
    "uses the recorded %s minor units in the file handed to the renderer",
    async (currency, expected) => {
      const row = claimedRow();
      row.facts.currency = currency.toLowerCase();
      row.facts.total_amount_cents = 6000;
      const fake = fakeClient({ rows: [row] });
      const { renderer, calls } = countingRenderer();
      await expect(
        runReceiptFileJob({
          client: fake.client,
          resolveRenderer: async () => renderer,
        }),
      ).resolves.toMatchObject({ ready: 1 });
      const call1 = calls[0];
      assert.isDefined(call1);
      expect(call1.html).toContain(expected);
    },
  );

  it("with no production renderer it holds the waiting files and claims nothing", async () => {
    const fake = fakeClient({ rows: [claimedRow()] });

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => null,
    });

    expect(result).toEqual({ outcome: "held", held: 3 });
    expect(fake.rpcCalls.map((c) => c.fn)).toEqual(["gift_receipt_file_hold"]);
    expect(fake.storageCalls).toEqual([]);
  });

  it("renders a claimed file once, stores it in gift-files at the row's own key without overwriting, and finishes with the hash and size of the bytes read back from the store (D-18 AL-2681: the claim also names the highest template this build renders)", async () => {
    const fake = fakeClient({ rows: [claimedRow()] });
    const { renderer, calls } = countingRenderer();

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => renderer,
    });

    expect(result).toEqual({
      outcome: "ran",
      claimed: 1,
      ready: 1,
      failed: 0,
      skipped: 0,
    });
    expect(calls).toHaveLength(1);
    const call2 = calls[0];
    assert.isDefined(call2);
    expect(call2.fileId).toBe(FILE);
    const call3 = calls[0];
    assert.isDefined(call3);
    expect(call3.html).toContain("Project");
    expect(fake.rpcCalls[0]).toEqual({
      fn: "gift_receipt_file_claim",
      args: { p_limit: 1, p_max_template: 4, p_claimed: [] },
    });
    const projectionDigest: unknown = expect.stringMatching(/^[a-f0-9]{64}$/);

    expect(fake.storageCalls).toEqual([
      {
        op: "upload",
        bucket: "gift-files",
        key: KEY,
        options: {
          contentType: "application/pdf",
          upsert: false,
          metadata: {
            receiptProjection: projectionDigest,
          },
        },
      },
      { op: "download", bucket: "gift-files", key: KEY },
    ]);
    expect(lastWork(fake)).toEqual({
      fn: "gift_receipt_file_finish",
      args: {
        p_file_id: FILE,
        p_claim_token: TOKEN,
        p_sha256: sha(RENDERED),
        p_byte_size: RENDERED.byteLength,
      },
    });
  });

  it("(d) a claimed file whose object is already stored is finished from the stored bytes, with no call to the renderer", async () => {
    const fake = fakeClient({
      rows: [claimedRow({ stored: true, attempt: 4 })],
      objects: { [KEY]: STORED },
    });

    const { renderer, calls } = countingRenderer();

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => renderer,
    });

    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({ outcome: "ran", ready: 1, failed: 0 });
    expect(fake.storageCalls.map((c) => c.op)).toEqual(["download"]);
    expect(lastWork(fake)?.args).toMatchObject({
      p_sha256: sha(STORED),
      p_byte_size: STORED.byteLength,
    });
  });

  it("when another run stored the object first, the upload is refused and the job finishes with the stored bytes, not its own", async () => {
    const fake = fakeClient({
      rows: [claimedRow()],
      objects: { [KEY]: STORED },
    });

    const { renderer, calls } = countingRenderer();

    await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => renderer,
    });

    expect(calls).toHaveLength(1);
    expect(fake.objects.get(KEY)).toEqual(STORED);
    expect(lastWork(fake)?.args).toMatchObject({
      p_sha256: sha(STORED),
    });
  });

  it("(e) a template version this build does not know is refused as template_unknown, never rendered (D-18 AL-2681: this build knows template 4, so the unknown version is 5)", async () => {
    const fake = fakeClient({
      rows: [claimedRow({ template_version: 5, replaces_prior: true })],
    });

    const { renderer, calls } = countingRenderer();

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => renderer,
    });

    expect(calls).toHaveLength(0);
    expect(fake.storageCalls).toEqual([]);
    expect(result).toMatchObject({ failed: 1, ready: 0 });
    expect(lastWork(fake)).toEqual({
      fn: "gift_receipt_file_fail",
      args: {
        p_file_id: FILE,
        p_claim_token: TOKEN,
        p_reason: "template_unknown",
      },
    });
  });

  it("(bot 4) a claimed row whose facts or lines do not parse is given back as render_failed and never rendered; one with no id or claim token is skipped", async () => {
    const base = claimedRow();

    const fake = fakeClient({
      rows: [
        { ...fileAt(1), lines: [{ ...base.lines[0], kind: "missionary" }] },
        { ...fileAt(2), facts: { ...base.facts, total_amount_cents: "2500" } },
        { ...fileAt(3), facts: { ...base.facts, donor_legal_name: null } },
        { ...fileAt(4), claim_token: 7 },
      ],
    });

    const { renderer, calls } = countingRenderer();

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => renderer,
    });

    expect(calls).toHaveLength(0);
    expect(fake.storageCalls).toEqual([]);
    expect(result).toMatchObject({
      claimed: 4,
      ready: 0,
      failed: 3,
      skipped: 1,
    });
    expect(
      fake.rpcCalls
        .filter((c) => c.fn === "gift_receipt_file_fail")
        .map((c) => [c.args.p_file_id, c.args.p_reason]),
    ).toEqual([1, 2, 3].map((n) => [fileAt(n).id, "render_failed"]));
  });

  it("a renderer failure, or bytes that are not a PDF, give the claim back as render_failed and store nothing", async () => {
    for (const renderer of [
      {
        render: async () => {
          throw new Error("renderer down");
        },
      },
      countingRenderer(new TextEncoder().encode("<html>error</html>")).renderer,
    ] satisfies ReceiptRenderer[]) {
      const fake = fakeClient({ rows: [claimedRow()] });

      const result = await runReceiptFileJob({
        client: fake.client,
        resolveRenderer: async () => renderer,
      });

      expect(result).toMatchObject({ failed: 1, ready: 0 });
      expect(fake.storageCalls).toEqual([]);
      expect(lastWork(fake)).toEqual({
        fn: "gift_receipt_file_fail",
        args: {
          p_file_id: FILE,
          p_claim_token: TOKEN,
          p_reason: "render_failed",
        },
      });
    }
  });

  it("a claim another run took over is skipped, and a refused claim fails the run", async () => {
    const stale = fakeClient({
      rows: [claimedRow()],
      finish: { outcome: "stale_claim" },
    });

    await expect(
      runReceiptFileJob({
        client: stale.client,
        resolveRenderer: async () => countingRenderer().renderer,
      }),
    ).resolves.toMatchObject({ ready: 0, failed: 0, skipped: 1 });
    expect(stale.rpcCalls.map((c) => c.fn)).not.toContain(
      "gift_receipt_file_fail",
    );

    const refused = fakeClient({
      claimError: { message: "permission denied" },
    });

    await expect(
      runReceiptFileJob({
        client: refused.client,
        resolveRenderer: async () => countingRenderer().renderer,
      }),
    ).rejects.toThrow("gift_receipt_file_claim: permission denied");
  });

  it("the pin: across a held run, a rendered file, a stored file, an unknown template and a failed render, the service client is reached only through the four receipt-file functions and the gift-files bucket, and no table (D-18 AL-2681: the unknown template, sent without replaces_prior, must also be given back as template_unknown, because the template is decided before replaces_prior is required)", async () => {
    const fns = new Set<string>();
    const buckets = new Set<string>();
    const tables: string[] = [];

    const runs: [Parameters<typeof fakeClient>[0], ReceiptRenderer | null][] = [
      [{ rows: [claimedRow()] }, null],
      [{ rows: [claimedRow()] }, countingRenderer().renderer],
      [
        { rows: [claimedRow({ stored: true })], objects: { [KEY]: STORED } },
        countingRenderer().renderer,
      ],
      [
        { rows: [claimedRow({ template_version: 9 })] },
        countingRenderer().renderer,
      ],
      [
        { rows: [claimedRow()] },
        {
          render: async () => {
            throw new Error("down");
          },
        },
      ],
    ];

    const reasons: unknown[] = [];

    for (const [options, renderer] of runs) {
      const fake = fakeClient(options);
      await runReceiptFileJob({
        client: fake.client,
        resolveRenderer: async () => renderer,
      });
      reasons.push(
        fake.rpcCalls
          .filter((c) => c.fn === "gift_receipt_file_fail")
          .map((c) => c.args.p_reason),
      );
      fake.rpcCalls.forEach((c) => {
        fns.add(c.fn);
      });
      fake.storageCalls.forEach((c) => {
        buckets.add(c.bucket);
      });
      tables.push(...fake.tables);
      expect(outgoing).not.toHaveBeenCalled();
    }

    expect([...fns].sort()).toEqual([
      "gift_receipt_file_claim",
      "gift_receipt_file_fail",
      "gift_receipt_file_finish",
      "gift_receipt_file_hold",
    ]);
    expect([...buckets]).toEqual(["gift-files"]);
    expect(tables).toEqual([]);
    expect(reasons).toEqual([
      [],
      [],
      [],
      ["template_unknown"],
      ["render_failed"],
    ]);
  });

  it("sends no mail and names no storage key of its own", () => {
    const source = readFileSync(
      "packages/api/src/receipt-files/render-job.ts",
      "utf-8",
    );

    expect(source).not.toMatch(/mail/i);
    expect(source).not.toMatch(/\.pdf["'`]/);
    expect(outgoing).not.toHaveBeenCalled();
  });

  it("(note 6) claims one file just before each render, so an attempt is counted only for a file whose render begins; a run goes on until nothing is due (AL-2671 FR-33: no fixed count ends it)", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => fileAt(i));
    const fake = fakeClient({ rows });

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => loggingRenderer(fake.log),
    });

    expect(result).toEqual({
      outcome: "ran",
      claimed: 12,
      ready: 12,
      failed: 0,
      skipped: 0,
    });
    expect(fake.log).toEqual([
      ...rows.flatMap((row) => [
        `claim 1 -> ${row.id}`,
        `render ${row.id}`,
        `finish ${row.id}`,
      ]),
      "claim 1 -> none",
    ]);
    expect(fake.queue).toEqual([]);
  });

  it("(AL-2671 FR-33) stopped by its time budget, a run claims nothing more and reads how many files are still due and how old the oldest is", async () => {
    const rows = Array.from({ length: 3 }, (_, i) => fileAt(i));

    const fake = fakeClient({
      rows,
      standing: { due: 2, oldest_due_seconds: 5400 },
    });

    let clock = 0;

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () =>
        loggingRenderer(fake.log, () => {
          clock += RECEIPT_FILE_JOB_BUDGET_MS;
        }),
      now: () => clock,
    });

    expect(result).toMatchObject({
      claimed: 1,
      due: 2,
      oldestDueSeconds: 5400,
    });
    expect(fake.rpcCalls.at(-1)).toEqual({
      fn: "gift_receipt_file_claim",
      args: { p_limit: 0, p_max_template: 4, p_claimed: [fileAt(0).id] },
    });
    expect(fake.queue).toEqual(rows.slice(1));
  });

  it("(AL-2671 FR-33) each claim names the files this run has claimed so far, whether their render worked or not", async () => {
    const rows = [
      fileAt(1),
      { ...fileAt(2), lines: "unreadable" },
      { ...fileAt(3), claim_token: null },
    ];

    const fake = fakeClient({ rows });

    await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => loggingRenderer(fake.log),
    });

    const [first, second, third] = rows.map((row) => row.id);

    expect(
      fake.rpcCalls
        .filter((c) => c.fn === "gift_receipt_file_claim")
        .map((c) => c.args.p_claimed),
    ).toEqual([[], [first], [first, second], [first, second, third]]);
  });

  it("(AL-2671 FR-33) ten failed renders in a row end the run, so a provider that is down uses an attempt of no more files than before; one that works in between starts the count again", async () => {
    expect(RECEIPT_FILE_FAILURE_STOP).toBe(10);
    const rows = Array.from({ length: 25 }, (_, i) => fileAt(i));
    const down = fakeClient({ rows });

    const refuse = async () => {
      throw new Error("the provider is down");
    };

    await expect(
      runReceiptFileJob({
        client: down.client,
        resolveRenderer: async () => ({ render: refuse }),
      }),
    ).resolves.toMatchObject({ claimed: 10, ready: 0, failed: 10 });
    expect(down.queue).toEqual(rows.slice(10));

    const flaky = fakeClient({ rows });
    const healthy = loggingRenderer(flaky.log);

    await expect(
      runReceiptFileJob({
        client: flaky.client,
        resolveRenderer: async () => ({
          render: (input) =>
            input.fileId === fileAt(9).id ? healthy.render(input) : refuse(),
        }),
      }),
    ).resolves.toMatchObject({ claimed: 20, ready: 1, failed: 19 });
  });

  it("(note 6) stops claiming once its time budget is spent: with a renderer that takes 70 seconds, a run claims three of ten files and leaves seven untouched", async () => {
    expect(RECEIPT_FILE_JOB_BUDGET_MS).toBe(180_000);
    const rows = Array.from({ length: 10 }, (_, i) => fileAt(i));
    const fake = fakeClient({ rows });
    let clock = 1_000_000;

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () =>
        loggingRenderer(fake.log, () => {
          clock += 70_000;
        }),
      now: () => clock,
    });

    expect(result).toEqual({
      outcome: "ran",
      claimed: 3,
      ready: 3,
      failed: 0,
      skipped: 0,
    });
    expect(fake.log.filter((entry) => entry.startsWith("claim"))).toEqual(
      rows.slice(0, 3).map((row) => `claim 1 -> ${row.id}`),
    );
    expect(fake.queue).toEqual(rows.slice(3));
  });

  it("claims with the highest template it can render on every call, and never more", async () => {
    const fake = fakeClient({ rows: [fileAt(1), fileAt(2)] });

    await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => loggingRenderer(fake.log),
    });

    const claims = fake.rpcCalls.filter(
      (c) => c.fn === "gift_receipt_file_claim",
    );

    expect(claims).toHaveLength(3);

    for (const c of claims) {
      expect(c.args).toEqual({
        p_limit: 1,
        p_max_template: 4,
        p_claimed: c.args.p_claimed,
      });
    }
  });

  it("renders a template-2 file with the replacement sentence only when its frozen delivery proof says so", async () => {
    const version2 = (id: number, replaces: boolean) => ({
      ...fileAt(id),
      template_version: 2,
      replaces_prior: replaces,
      facts: {
        ...claimedRow().facts,
        facts_version: 2,
        fact_reason: "refund",
        total_amount_cents: 1750,
        tax_deductible_amount_cents: 1750,
      },
      lines: [{ ...claimedRow().lines[0], amount_cents: 1750 }],
    });

    const fake = fakeClient({ rows: [version2(1, true), version2(2, false)] });
    const { renderer, calls } = countingRenderer();

    await expect(
      runReceiptFileJob({
        client: fake.client,
        resolveRenderer: async () => renderer,
      }),
    ).resolves.toMatchObject({ claimed: 2, ready: 2, failed: 0 });

    expect(calls.map((c) => c.fileId)).toEqual([fileAt(1).id, fileAt(2).id]);
    expect(htmlAt(calls, 0)).toContain("Receipt #41 · Version 2");
    expect(htmlAt(calls, 0)).toContain(
      "This receipt replaces any earlier receipt for this gift.",
    );
    expect(htmlAt(calls, 1)).toContain("Receipt #41 · Version 2");
    expect(htmlAt(calls, 1)).not.toContain("replaces");
    expect(htmlAt(calls, 1)).toContain("$17.50");
  });

  it("gives back a template-2 file with no frozen delivery proof, or for a void, as render_failed, and renders or stores nothing", async () => {
    const base = claimedRow();

    const fake = fakeClient({
      rows: [
        { ...fileAt(1), template_version: 2 },
        { ...fileAt(2), template_version: 2, replaces_prior: "yes" },
        {
          ...fileAt(3),
          template_version: 2,
          replaces_prior: false,
          facts: {
            ...base.facts,
            facts_version: 3,
            fact_reason: "void",
            total_amount_cents: 0,
            tax_deductible_amount_cents: 0,
          },
          lines: [],
        },
      ],
    });

    const { renderer, calls } = countingRenderer();

    await expect(
      runReceiptFileJob({
        client: fake.client,
        resolveRenderer: async () => renderer,
      }),
    ).resolves.toMatchObject({ claimed: 3, ready: 0, failed: 3 });

    expect(calls).toHaveLength(0);
    expect(fake.storageCalls).toEqual([]);
    expect(
      fake.rpcCalls
        .filter((c) => c.fn === "gift_receipt_file_fail")
        .map((c) => [c.args.p_file_id, c.args.p_reason]),
    ).toEqual([1, 2, 3].map((n) => [fileAt(n).id, "render_failed"]));
  });

  it("renders layouts 3 and 4 with the answer each line keeps, and gives back a claim without one", async () => {
    const [line] = claimedRow().lines;

    const statement = {
      source: "fund",
      holder: "fund:clinic",
      policy: "has_goods_services",
      value_cents: 1000,
      received: "A mug",
      item: null,
      is_confirmed: true,
    };

    const stated = (id: number, version: number, extra = {}) => ({
      ...fileAt(id),
      template_version: version,
      lines: [{ ...line, statement }],
      ...(version === 4 && { replaces_prior: false }),
      ...extra,
    });

    const flags = { replaces_prior: false, follows_a_receipt: false };

    const fake = fakeClient({
      rows: [
        stated(1, 3, flags),
        stated(2, 4, {
          ...flags,
          facts: {
            ...claimedRow().facts,
            facts_version: 2,
            fact_reason: "correction",
          },
        }),
        stated(3, 3, { ...flags, lines: claimedRow().lines }),
        stated(4, 4),
        stated(5, 3, {
          ...flags,
          lines: [{ ...line, statement: { ...statement, policy: "other" } }],
        }),
      ],
    });

    const { renderer, calls } = countingRenderer();

    await expect(
      runReceiptFileJob({
        client: fake.client,
        resolveRenderer: async () => renderer,
      }),
    ).resolves.toMatchObject({ claimed: 5, ready: 2, failed: 3 });

    expect(calls.map((c) => c.fileId)).toEqual([fileAt(1).id, fileAt(2).id]);
    expect(htmlAt(calls, 0)).toContain("following: A mug. Our good faith");
    expect(htmlAt(calls, 1)).toContain("<h1>Gift receipt</h1>");
    expect(
      fake.rpcCalls
        .filter((c) => c.fn === "gift_receipt_file_fail")
        .map((c) => c.args.p_reason),
    ).toEqual(["render_failed", "render_failed", "render_failed"]);
  });

  it("finishes a stored template-2 file from its stored bytes with no render", async () => {
    const fake = fakeClient({
      rows: [
        claimedRow({
          template_version: 2,
          replaces_prior: false,
          stored: true,
          attempt: 2,
        }),
      ],
      objects: { [KEY]: STORED },
    });

    const { renderer, calls } = countingRenderer();

    await expect(
      runReceiptFileJob({
        client: fake.client,
        resolveRenderer: async () => renderer,
      }),
    ).resolves.toMatchObject({ ready: 1, failed: 0 });

    expect(calls).toHaveLength(0);
    expect(fake.storageCalls.map((c) => c.op)).toEqual(["download"]);
    expect(lastWork(fake)?.args).toMatchObject({
      p_sha256: sha(STORED),
      p_byte_size: STORED.byteLength,
    });
  });

  it("(note 6) an empty claim ends the run", async () => {
    const rows: [ReturnType<typeof fileAt>, ReturnType<typeof fileAt>] = [
      fileAt(0),
      fileAt(1),
    ];

    const fake = fakeClient({ rows });

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: async () => loggingRenderer(fake.log),
    });

    expect(result).toMatchObject({ outcome: "ran", claimed: 2, ready: 2 });
    expect(fake.log.filter((entry) => entry.startsWith("claim"))).toEqual([
      `claim 1 -> ${rows[0].id}`,
      `claim 1 -> ${rows[1].id}`,
      "claim 1 -> none",
    ]);
  });
});

function pdfClient(test: boolean) {
  const client = createDocRaptorClient({
    apiKey: "offline-pdf",
    mode: test ? "test" : "production",
    fetch: async (input, init) => {
      if (
        String(input) !== "https://api.docraptor.com/docs" ||
        init?.method !== "POST"
      ) {
        unexpectedRequest("PDF render");
      }

      return new Response(new Uint8Array(RENDERED), {
        headers: { "content-type": "application/pdf" },
      });
    },
  });

  return client;
}

describe("AL-2681 WP8b P4a: the one production renderer", () => {
  const client = pdfClient;

  it("is absent when the PDF provider is not configured or not in production mode, without building a client", async () => {
    for (const runtime of [
      { configured: false, mode: "production" },
      { configured: true, mode: "test" },
      { configured: true, mode: null },
    ]) {
      const getClient = vi.fn(async () => client(false));
      await expect(
        resolveProductionReceiptRenderer({
          runtime,
          getClient,
          env: ON,
        }),
      ).resolves.toBeNull();
      expect(getClient).not.toHaveBeenCalled();
    }
  });

  it("renders through the existing client in production, keyed by the file, and refuses a test-mode document", async () => {
    const good = client(false);
    const render = vi.spyOn(good, "renderSync");

    const renderer = await resolveProductionReceiptRenderer({
      runtime: { configured: true, mode: "production" },
      getClient: async () => good,
      env: ON,
    });

    assert.isNotNull(renderer);
    await expect(
      renderer.render({
        html: "<p>x</p>",
        title: "Gift receipt 41",
        fileId: FILE,
        tenantId: TENANT,
      }),
    ).resolves.toEqual(RENDERED);
    expect(render).toHaveBeenCalledWith({
      html: "<p>x</p>",
      media: "print",
      name: "Gift receipt 41",
      tag: `gift-receipt-file/${TENANT}/${FILE}`,
      idempotency: {
        key: `gift-receipt-file/${TENANT}/${FILE}`,
        scope: "gift-receipt-file",
        recordId: FILE,
      },
    });

    const watermarked = await resolveProductionReceiptRenderer({
      runtime: { configured: true, mode: "production" },
      getClient: async () => client(true),
      env: ON,
    });

    assert.isNotNull(watermarked);
    await expect(
      watermarked.render({
        html: "<p>x</p>",
        title: "t",
        fileId: FILE,
        tenantId: TENANT,
      }),
    ).rejects.toThrow(/test mode/);
  });
});

describe("AL-2681 WP8b P4a fix: the receipt-file rendering switch", () => {
  const provider = () => pdfClient(false);

  it("is on only when RECEIPT_FILE_RENDERING_ENABLED is exactly true and the PDF provider is configured in production mode", () => {
    for (const env of [
      {},
      { RECEIPT_FILE_RENDERING_ENABLED: "" },
      { RECEIPT_FILE_RENDERING_ENABLED: "false" },
      { RECEIPT_FILE_RENDERING_ENABLED: "1" },
    ]) {
      expect(receiptFileRenderingOn({ env, runtime: PRODUCTION })).toBe(false);
    }

    for (const runtime of [
      { configured: false, mode: "production" },
      { configured: true, mode: "test" },
      { configured: true, mode: null },
    ]) {
      expect(receiptFileRenderingOn({ env: ON, runtime })).toBe(false);
    }

    expect(receiptFileRenderingOn({ env: ON, runtime: PRODUCTION })).toBe(true);
  });

  it("with the switch off or unset, no renderer is built, even where the PDF provider is configured in production", async () => {
    for (const env of [{}, { RECEIPT_FILE_RENDERING_ENABLED: "false" }]) {
      const getClient = vi.fn(async () => provider());
      await expect(
        resolveProductionReceiptRenderer({
          runtime: PRODUCTION,
          getClient,
          env,
        }),
      ).resolves.toBeNull();
      expect(getClient).not.toHaveBeenCalled();
    }

    vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", "");

    try {
      const getClient = vi.fn(async () => provider());
      await expect(
        resolveProductionReceiptRenderer({
          runtime: PRODUCTION,
          getClient,
        }),
      ).resolves.toBeNull();
      expect(getClient).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("with the switch off, the job holds the waiting files, claims nothing and calls no provider, exactly as with no renderer", async () => {
    const fake = fakeClient({ rows: [claimedRow()] });
    const getClient = vi.fn(async () => provider());

    const result = await runReceiptFileJob({
      client: fake.client,
      resolveRenderer: () =>
        resolveProductionReceiptRenderer({
          runtime: PRODUCTION,
          getClient,
          env: {},
        }),
    });

    expect(result).toEqual({ outcome: "held", held: 3 });
    expect(fake.rpcCalls.map((c) => c.fn)).toEqual(["gift_receipt_file_hold"]);
    expect(fake.storageCalls).toEqual([]);
    expect(getClient).not.toHaveBeenCalled();
  });

  it("is a server-only switch of its own: an optional boolean in the server schema, false in .env.example", () => {
    const schema = readFileSync("packages/env/src/schema.ts", "utf-8");

    const server = schema.slice(
      schema.indexOf("  server: {"),
      schema.indexOf("  client: {"),
    );

    expect(server).toContain(
      "RECEIPT_FILE_RENDERING_ENABLED: optionalBoolean,",
    );
    expect(schema).toContain(
      "RECEIPT_FILE_RENDERING_ENABLED: process.env.RECEIPT_FILE_RENDERING_ENABLED,",
    );
    expect(schema).not.toContain("NEXT_PUBLIC_RECEIPT_FILE");
    expect(readFileSync(".env.example", "utf-8")).toMatch(
      /^RECEIPT_FILE_RENDERING_ENABLED=false$/m,
    );
  });
});
