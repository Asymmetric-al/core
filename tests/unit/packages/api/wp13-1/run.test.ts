import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseImportChunk } from "../../../../../packages/api/src/admin/crm/imports/parse";
import {
  IMPORT_RUN_BUDGET_MS,
  purgeImports,
  runImports,
} from "../../../../../packages/api/src/admin/crm/imports/run";
import type {
  Claim,
  ImportStore,
  PurgeDue,
  PurgeImports,
  WorkerImports,
} from "../../../../../packages/api/src/admin/crm/imports/contract";

const batch = randomUUID();

const claim: Claim = {
  batch_id: batch,
  attempt: 2,
  byte_offset: 12,
  cursor: 4,
  phase: "validate",
  object_key: `${randomUUID()}/${batch}/input.ndjson`,
};

const donor = { kind: "donor", source: "src", external_id: "A", name: "Zoë" };

const gift = {
  kind: "gift",
  source: "src",
  external_id: "B",
  donor_ref: "ext:A",
  amount: "1",
  gift_date: "2024-01-01",
  currency: "usd",
  is_anonymous: false,
  lines: [{ kind: "fund", target_ref: "ext:F", amount: "1" }],
};

const line = `${JSON.stringify(donor)}\n`;

function parse(input: string | Uint8Array, eof = true) {
  return parseImportChunk(claim, { bytes: Buffer.from(input), eof });
}

describe("bounded import decoding", () => {
  it("advances only by complete UTF-8 rows and rereads a partial row", () => {
    const data = Buffer.from(line + line);
    const result = parse(data.subarray(0, -4), false);
    expect(result).toMatchObject({
      p_offset: 12,
      p_next: 12 + Buffer.byteLength(line),
      p_eof: false,
      p_rows: [{ row_no: 5, row: donor, code: null }],
    });
  });

  it("retains only a hash and safe code for malformed, unknown, duplicate and unrepresentable fields", () => {
    const malformed = [
      "",
      "{",
      "[]",
      "null",
      line.replace('"name"', '"na\\u006de":"other","name"').trim(),
      JSON.stringify(gift).replace(
        '"target_ref"',
        '"kind":"worker","target_ref"',
      ),
      JSON.stringify({ ...donor, id: "injected" }),
      JSON.stringify({ ...donor, name: "\0" }),
      JSON.stringify({ ...donor, name: "\uD800" }),
      JSON.stringify({
        ...gift,
        lines: Array.from({ length: 21 }, () => gift.lines[0]),
      }),
      JSON.stringify({ ...gift, is_anonymous: "false" }),
      JSON.stringify({ ...donor, name: "a".repeat(16_384) }),
    ];

    const { p_rows } = parse(`${malformed.join("\n")}\n`);
    expect(p_rows).toHaveLength(malformed.length);

    const code: unknown = expect.stringMatching(/^[a-z_]+$/);
    const raw_hash: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);

    for (const row of p_rows) {
      expect(row).toMatchObject({
        row: null,
        code,
        raw_hash,
      });
    }

    expect(parse(Buffer.from([255, 10])).p_rows[0]?.code).toBeTruthy();
  });

  it("rejects a truncated last row and an oversized unterminated range without advancing into a partial row", () => {
    const code: unknown = expect.any(String);

    for (const result of [
      parse(line.trim()),
      parse("a".repeat(262_144), false),
    ]) {
      expect(result).toMatchObject({
        p_next: 12,
        p_eof: true,
        p_rows: [{ row: null, code }],
      });
    }

    expect(parse("")).toMatchObject({ p_next: 12, p_eof: true, p_rows: [] });
  });

  it("stops before row 26 or gift six even in the final range", () => {
    expect(parse(line.repeat(26)).p_rows).toHaveLength(25);
    const input = `${JSON.stringify(gift)}\n`;
    const result = parse(input.repeat(6));
    expect(result.p_rows).toHaveLength(5);
    expect(result).toMatchObject({
      p_next: 12 + 5 * input.length,
      p_eof: false,
    });
  });
});

function ports() {
  const tick = { state: "ready", cursor: 5, problem: null } as const;

  const db: WorkerImports & PurgeImports = {
    claim_import_chunk: vi.fn<WorkerImports["claim_import_chunk"]>(
      async ({ p_phase }) => ({
        ...claim,
        phase: p_phase,
      }),
    ),
    stage_import_chunk: vi.fn(async () => tick),
    apply_import_chunk: vi.fn(async () => tick),
    reverse_import_chunk: vi.fn(async () => tick),
    report_import_purge: vi.fn<PurgeImports["report_import_purge"]>(
      async () => ({ deletes: true, total: 0, due: [] }),
    ),
    claim_import_purge: vi.fn<PurgeImports["claim_import_purge"]>(
      async () => null,
    ),
    purge_import_chunk: vi.fn(async () => tick),
  };

  const store: ImportStore = {
    read: vi.fn(async () => ({ bytes: Buffer.from(line), eof: true })),
    sign: vi.fn(),
    remove: vi.fn(),
  };

  return { db, store };
}

const firstChunk = line.repeat(25);

const nextClaim: Claim = {
  ...claim,
  attempt: claim.attempt + 1,
  cursor: claim.cursor + 25,
  byte_offset: claim.byte_offset + Buffer.byteLength(firstChunk),
};

function validationQueue(...claims: Claim[]) {
  const { db, store } = ports();

  vi.mocked(db.claim_import_chunk).mockImplementation(async ({ p_phase }) =>
    p_phase === "validate" ? (claims.shift() ?? null) : null,
  );

  const stage = vi.mocked(db.stage_import_chunk);
  const read = vi.mocked(store.read);

  stage.mockImplementation(async ({ p_eof, p_rows }) => {
    const last = p_rows.at(-1);

    return {
      state: p_eof ? "ready" : "validating",
      cursor: last && "row_no" in last ? last.row_no : 0,
      problem: null,
    };
  });

  return { db, store, stage, read };
}

const giftLine = `${JSON.stringify(gift)}\r\n`;
const withTail = { bytes: Buffer.from(firstChunk + giftLine), eof: true };

describe("import schedule", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      name: "25 complete CRLF lines before a partial row",
      rest: line.replace("\n", "\r\n").repeat(25) + "x".repeat(262_144),
      reads: 1,
    },
    {
      name: "24 lines with a partial 25th row",
      rest: line.padStart(10_700).repeat(24) + line.padStart(4000),
      reads: 2,
    },
    {
      name: "an unterminated oversized row",
      rest: "x".repeat(262_145),
      reads: 2,
    },
    {
      name: "an invalid, an oversized and a truncated row at EOF",
      rest: `{\n${"x".repeat(16_385)}\n${line.trim()}`,
      reads: 1,
    },
  ])(
    "matches fresh staging for $name with $reads read(s)",
    async ({ rest, reads }) => {
      const { db, store, stage, read } = validationQueue(claim, nextClaim);
      const data = Buffer.from(firstChunk + rest);

      const range = (start: number) => ({
        bytes: data.subarray(start, start + 262_144),
        eof: start + 262_144 >= data.length,
      });

      read.mockImplementation(async ({ byte_offset }) =>
        range(byte_offset - claim.byte_offset),
      );

      await expect(runImports(db, store)).resolves.toEqual({
        chunks: 2,
        failed: 0,
      });
      expect(stage.mock.calls).toEqual([
        [parseImportChunk(claim, range(0))],
        [parseImportChunk(nextClaim, range(Buffer.byteLength(firstChunk)))],
      ]);
      expect(read).toHaveBeenCalledTimes(reads);
      expect(read).toHaveBeenCalledWith(claim, 262_144);
    },
  );

  it("resumes with a slow read, then stages the last gift under its own claim", async () => {
    const first = giftLine.repeat(5);

    const last = {
      ...nextClaim,
      cursor: claim.cursor + 5,
      byte_offset: claim.byte_offset + Buffer.byteLength(first),
    };

    const { db, store, stage, read } = validationQueue(claim, last);
    const file = { bytes: Buffer.from(first + giftLine), eof: true };

    read.mockImplementation(async () => {
      vi.advanceTimersByTime(7500);

      return file;
    });

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 2,
      failed: 0,
    });
    expect(stage.mock.calls).toEqual([
      [parseImportChunk(claim, file)],
      [parseImportChunk(last, { bytes: Buffer.from(giftLine), eof: true })],
    ]);
    expect(read).toHaveBeenCalledExactlyOnceWith(claim, 262_144);
  });

  it.each([
    ["batch", { batch_id: randomUUID() }],
    ["object", { object_key: `${randomUUID()}/${batch}/input.ndjson` }],
    ["cursor", { cursor: nextClaim.cursor + 1 }],
    ["byte offset", { byte_offset: nextClaim.byte_offset + 1 }],
    ["old attempt", { attempt: claim.attempt }],
    ["skipped attempt", { attempt: nextClaim.attempt + 1 }],
  ] as const)("reads again after a mismatched %s", async (_, change) => {
    const resumed = { ...nextClaim, ...change };
    const { db, store, stage, read } = validationQueue(claim, resumed);
    read.mockResolvedValueOnce(withTail);

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 2,
      failed: 0,
    });
    expect(read.mock.calls).toEqual([
      [claim, 262_144],
      [resumed, 262_144],
    ]);
    expect(stage).toHaveBeenLastCalledWith(
      parseImportChunk(resumed, { bytes: Buffer.from(line), eof: true }),
    );
  });

  it.each([
    { state: "paused", cursor: claim.cursor, problem: "authority_revoked" },
    { state: "validating", cursor: claim.cursor, problem: null },
    { state: "validating", cursor: nextClaim.cursor, problem: "stopped" },
    { state: "ready", cursor: nextClaim.cursor, problem: null },
  ] as const)(
    "discards the tail after a $state response with cursor $cursor and problem $problem",
    async (tick) => {
      const { db, store, stage, read } = validationQueue(claim, nextClaim);
      read.mockResolvedValueOnce(withTail);
      stage.mockResolvedValueOnce(tick);
      await runImports(db, store);
      expect(read).toHaveBeenLastCalledWith(nextClaim, 262_144);
    },
  );

  it("recovers on the next tick after a lost stage response and a dropped read", async () => {
    const { db, store, stage, read } = validationQueue(claim, nextClaim);
    read
      .mockResolvedValueOnce(withTail)
      .mockRejectedValueOnce(new Error("dropped"));
    stage.mockRejectedValueOnce(new Error("response lost"));

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 0,
      failed: 2,
    });
    expect(stage).toHaveBeenCalledExactlyOnceWith(
      parseImportChunk(claim, withTail),
    );
    const retry = { ...nextClaim, attempt: nextClaim.attempt + 1 };
    vi.mocked(db.claim_import_chunk).mockResolvedValueOnce(retry);

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 1,
      failed: 0,
    });
    expect(read).toHaveBeenLastCalledWith(retry, 262_144);
    expect(stage).toHaveBeenLastCalledWith(
      parseImportChunk(retry, { bytes: Buffer.from(line), eof: true }),
    );
  });

  it("discards the first tenant's tail even when the second tenant's read fails", async () => {
    const otherBatch = randomUUID();

    const other = {
      ...nextClaim,
      batch_id: otherBatch,
      object_key: `${randomUUID()}/${otherBatch}/input.ndjson`,
    };

    const { db, store, stage, read } = validationQueue(claim, other, nextClaim);
    read
      .mockResolvedValueOnce(withTail)
      .mockRejectedValueOnce(new Error("dropped"));

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 2,
      failed: 1,
    });
    expect(read.mock.calls).toEqual([
      [claim, 262_144],
      [other, 262_144],
      [nextClaim, 262_144],
    ]);
    expect(stage.mock.calls).toEqual([
      [parseImportChunk(claim, withTail)],
      [parseImportChunk(nextClaim, { bytes: Buffer.from(line), eof: true })],
    ]);
  });

  it.each([
    { failed: 0, wait: IMPORT_RUN_BUDGET_MS - 12_000, chunks: 2 },
    { failed: 0, wait: IMPORT_RUN_BUDGET_MS - 11_999, chunks: 1 },
    { failed: 1, wait: 18_000, chunks: 2 },
    { failed: 1, wait: 18_001, chunks: 1 },
  ])(
    "honors the read deadline with buffered input after $failed failures and a $wait ms claim",
    async ({ failed, wait, chunks }) => {
      const { db, store, stage, read } = validationQueue();
      const claimChunk = vi.mocked(db.claim_import_chunk);

      if (failed) {
        claimChunk
          .mockResolvedValueOnce({ ...claim, batch_id: randomUUID() })
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
        read.mockRejectedValueOnce(new Error("dropped"));
      }

      read.mockResolvedValueOnce(withTail);
      claimChunk
        .mockResolvedValueOnce(claim)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockImplementationOnce(async () => {
          vi.advanceTimersByTime(wait);

          return nextClaim;
        });

      await expect(runImports(db, store)).resolves.toEqual({ chunks, failed });
      expect(read).toHaveBeenCalledTimes(failed + 1);
      expect(stage).toHaveBeenCalledTimes(2);
      expect(stage).toHaveBeenLastCalledWith(
        chunks === 2
          ? parseImportChunk(nextClaim, {
              bytes: Buffer.from(giftLine),
              eof: true,
            })
          : {
              p_batch_id: batch,
              p_attempt: nextClaim.attempt,
              p_offset: nextClaim.byte_offset,
              p_next: nextClaim.byte_offset,
              p_rows: [],
              p_eof: false,
            },
      );
    },
  );

  it("never carries an unread tail over to the next invocation", async () => {
    const { db, store, read } = validationQueue(claim);
    read.mockResolvedValueOnce(withTail);
    await runImports(db, store);
    vi.mocked(db.claim_import_chunk).mockResolvedValueOnce(nextClaim);
    await runImports(db, store);
    expect(read.mock.calls).toEqual([
      [claim, 262_144],
      [nextClaim, 262_144],
    ]);
  });

  it("takes validate, apply and reverse in turns past twenty chunks until its three minutes are used, without returning input", async () => {
    const { db, store } = ports();
    const started = Date.now();
    vi.mocked(db.claim_import_chunk).mockImplementation(async ({ p_phase }) => {
      vi.advanceTimersByTime(500);

      return { ...claim, phase: p_phase };
    });

    const result = await runImports(db, store);
    const elapsed = Date.now() - started;

    expect(result.failed).toBe(0);
    expect(result.chunks).toBeGreaterThan(300);
    expect(elapsed).toBeGreaterThan(170_000);
    expect(elapsed).toBeLessThanOrEqual(180_000);
    expect(
      vi
        .mocked(db.claim_import_chunk)
        .mock.calls.slice(0, 6)
        .map(([arg]) => arg.p_phase),
    ).toEqual(["validate", "apply", "reverse", "validate", "apply", "reverse"]);
    expect(db.reverse_import_chunk).toHaveBeenCalledWith({
      p_batch_id: batch,
      p_attempt: 2,
    });
    expect(store.read).toHaveBeenCalledWith(claim, 262_144);
    expect(store.remove).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("Zoë");
  });

  it("reports a missing upload without inventing an input row or losing a lease", async () => {
    const { db, store } = ports();
    vi.mocked(db.claim_import_chunk)
      .mockResolvedValue(null)
      .mockResolvedValueOnce({
        ...claim,
        cursor: 0,
        byte_offset: 0,
      });
    vi.mocked(store.read).mockResolvedValue({ problem: "upload_missing" });
    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 1,
      failed: 0,
    });
    expect(db.stage_import_chunk).toHaveBeenCalledExactlyOnceWith({
      p_batch_id: batch,
      p_attempt: 2,
      p_offset: 0,
      p_next: 0,
      p_eof: true,
      p_rows: [{ problem: "upload_missing" }],
    });
  });

  it("stops on an idle rotation", async () => {
    const { db, store } = ports();
    vi.mocked(db.claim_import_chunk).mockResolvedValue(null);
    await runImports(db, store);
    expect(db.claim_import_chunk).toHaveBeenCalledTimes(3);
  });

  it("finishes the fenced stage when a successful read crosses the deadline", async () => {
    const { db, store } = ports();
    vi.mocked(store.read).mockImplementation(async () => {
      vi.advanceTimersByTime(IMPORT_RUN_BUDGET_MS + 1000);

      return { bytes: Buffer.from(line), eof: true };
    });
    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 1,
      failed: 0,
    });
    expect(db.stage_import_chunk).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        p_batch_id: batch,
        p_attempt: 2,
        p_offset: 12,
        p_next: 12 + Buffer.byteLength(line),
      }),
    );
    expect(db.claim_import_chunk).toHaveBeenCalledOnce();
  });

  it("keeps applying and reversing after yielding a late read with time to write", async () => {
    const { db, store } = ports();
    vi.mocked(db.claim_import_chunk)
      .mockResolvedValue(null)
      .mockImplementationOnce(async () => {
        vi.advanceTimersByTime(IMPORT_RUN_BUDGET_MS - 11_000);

        return claim;
      })
      .mockResolvedValueOnce({ ...claim, phase: "apply", object_key: null })
      .mockResolvedValueOnce({ ...claim, phase: "reverse", object_key: null });

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 2,
      failed: 0,
    });
    expect(store.read).not.toHaveBeenCalled();
    expect(db.stage_import_chunk).toHaveBeenCalledOnce();
    expect(db.apply_import_chunk).toHaveBeenCalledOnce();
    expect(db.reverse_import_chunk).toHaveBeenCalledOnce();
    expect(
      vi.mocked(db.claim_import_chunk).mock.calls.map(([arg]) => arg.p_phase),
    ).toEqual(["validate", "apply", "reverse", "apply", "reverse"]);
  });

  it.each([
    [9000, ["validate", "apply", "reverse"]],
    [-1, ["validate"]],
  ])(
    "yields a validation claim returned with %i ms left without reading or recording progress",
    async (left, phases) => {
      const { db, store } = ports();
      vi.mocked(db.claim_import_chunk)
        .mockResolvedValue(null)
        .mockImplementationOnce(async () => {
          vi.advanceTimersByTime(IMPORT_RUN_BUDGET_MS - left);

          return claim;
        });
      await expect(runImports(db, store)).resolves.toEqual({
        chunks: 0,
        failed: 0,
      });
      expect(store.read).not.toHaveBeenCalled();
      expect(db.stage_import_chunk).toHaveBeenCalledExactlyOnceWith({
        p_batch_id: batch,
        p_attempt: 2,
        p_offset: 12,
        p_next: 12,
        p_rows: [],
        p_eof: false,
      });
      expect(
        vi.mocked(db.claim_import_chunk).mock.calls.map(([arg]) => arg.p_phase),
      ).toEqual(phases);
    },
  );

  it.each(["apply", "reverse"] as const)(
    "finishes an admitted %s claim even when the claim response is late",
    async (phase) => {
      const { db, store } = ports();
      vi.mocked(db.claim_import_chunk).mockImplementation(async (args) => {
        if (args.p_phase !== phase) {
          return null;
        }

        vi.advanceTimersByTime(IMPORT_RUN_BUDGET_MS + 1);

        return { ...claim, phase, object_key: null };
      });
      await expect(runImports(db, store)).resolves.toEqual({
        chunks: 1,
        failed: 0,
      });
      expect(db[`${phase}_import_chunk`]).toHaveBeenCalledExactlyOnceWith({
        p_batch_id: batch,
        p_attempt: 2,
      });
      expect(store.read).not.toHaveBeenCalled();
    },
  );

  it("does not claim another validation without time for a full storage read", async () => {
    const { db, store } = ports();
    vi.mocked(db.stage_import_chunk).mockImplementationOnce(async () => {
      vi.advanceTimersByTime(IMPORT_RUN_BUDGET_MS - 9000);

      return { state: "validating", cursor: 5, problem: null };
    });
    vi.mocked(db.claim_import_chunk).mockImplementation(async (args) =>
      args.p_phase === "validate" ? claim : null,
    );
    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 1,
      failed: 0,
    });
    expect(store.read).toHaveBeenCalledOnce();
    expect(db.claim_import_chunk).toHaveBeenCalledTimes(3);
  });

  it("leaves a failed claim unacknowledged and still validates the next organization's batch", async () => {
    const { db, store } = ports();

    const other: Claim = {
      ...claim,
      batch_id: randomUUID(),
      object_key: `${randomUUID()}/${randomUUID()}/input.ndjson`,
    };

    const queue = [claim, other];

    vi.mocked(db.claim_import_chunk).mockImplementation(async ({ p_phase }) =>
      p_phase === "validate" ? (queue.shift() ?? null) : null,
    );
    vi.mocked(store.read).mockRejectedValueOnce(new Error("raw signed URL"));

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 1,
      failed: 1,
    });
    expect(store.read).toHaveBeenCalledWith(other, 262_144);
    expect(db.stage_import_chunk).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ p_batch_id: other.batch_id }),
    );
  });

  it.each([
    ["answers at once", 0],
    ["waits ten seconds for the database", 10_000],
  ])(
    "claims a batch whose chunk failed once in a run, and still works for the other organization, when a later claim %s",
    async (_case, wait) => {
      const { db, store } = ports();
      const started = Date.now();
      const failing = { id: randomUUID(), due: started, claims: 0, chunks: 0 };
      const healthy = { id: randomUUID(), due: started, claims: 0, chunks: 0 };
      const queue = [failing, healthy];

      vi.mocked(db.claim_import_chunk).mockImplementation(
        async ({ p_phase }) => {
          if (p_phase !== "apply") {
            return null;
          }

          if (failing.claims > 0) {
            vi.advanceTimersByTime(wait);
          }

          const [next] = queue
            .filter(({ due }) => due <= Date.now())
            .toSorted((a, b) => a.due - b.due);

          if (!next) {
            return null;
          }

          next.claims++;
          next.due = Date.now() + 60_000;

          return {
            ...claim,
            batch_id: next.id,
            phase: p_phase,
            object_key: null,
          };
        },
      );
      vi.mocked(db.apply_import_chunk).mockImplementation(
        async ({ p_batch_id }) => {
          vi.advanceTimersByTime(500);

          if (p_batch_id === failing.id) {
            throw new Error("raw database text");
          }

          healthy.chunks++;
          healthy.due = Date.now();

          return { state: "committing", cursor: 5, problem: null };
        },
      );

      const result = await runImports(db, store);

      expect(result).toEqual({ chunks: healthy.chunks, failed: 1 });
      expect(failing.claims).toBe(1);
      expect(healthy.chunks).toBeGreaterThanOrEqual(2);
      expect(Date.now() - started).toBeLessThan(60_000);
    },
  );

  it("starts no read after a failed claim that could outlast the shortened run", async () => {
    const { db, store } = ports();
    const started = Date.now();
    const reads: number[] = [];

    vi.mocked(db.claim_import_chunk).mockImplementation(async ({ p_phase }) =>
      p_phase === "validate" ? { ...claim, batch_id: randomUUID() } : null,
    );
    vi.mocked(store.read).mockImplementation(async () => {
      reads.push(Date.now() - started);
      vi.advanceTimersByTime(4000);

      if (reads.length === 1) {
        throw new Error("raw signed URL");
      }

      return { bytes: Buffer.from(line), eof: true };
    });

    const { failed } = await runImports(db, store);

    expect(failed).toBe(1);
    expect(reads.length).toBeGreaterThan(1);
    expect((reads.at(-1) ?? 0) + 10_000 + 2000).toBeLessThanOrEqual(30_000);
    expect(Date.now() - started).toBeLessThanOrEqual(30_000);
  });

  it("a second failure cannot extend the first claim's deadline", async () => {
    const { db, store } = ports();
    vi.mocked(db.claim_import_chunk)
      .mockResolvedValue(null)
      .mockResolvedValueOnce(claim)
      .mockResolvedValueOnce({ ...claim, phase: "apply", object_key: null });
    vi.mocked(store.read).mockImplementationOnce(async () => {
      vi.advanceTimersByTime(9000);
      throw new Error("read failed");
    });
    vi.mocked(db.apply_import_chunk).mockImplementationOnce(async () => {
      vi.advanceTimersByTime(21_000);
      throw new Error("write failed");
    });

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 0,
      failed: 2,
    });
    expect(db.claim_import_chunk).toHaveBeenCalledTimes(2);
  });

  it("stops after three failed claims without throwing or returning provider details", async () => {
    const { db, store } = ports();
    vi.mocked(store.read).mockRejectedValue(new Error("raw signed URL"));
    vi.mocked(db.apply_import_chunk).mockRejectedValue(new Error("raw"));
    vi.mocked(db.reverse_import_chunk).mockRejectedValue(new Error("raw"));

    await expect(runImports(db, store)).resolves.toEqual({
      chunks: 0,
      failed: 3,
    });
    expect(db.claim_import_chunk).toHaveBeenCalledTimes(3);
    expect(db.stage_import_chunk).not.toHaveBeenCalled();
  });
});

describe("expired import purge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function expired(): Claim {
    const id = randomUUID();

    return {
      batch_id: id,
      attempt: 3,
      byte_offset: 40,
      cursor: 4,
      phase: "purge",
      object_key: `${randomUUID()}/${id}/input.ndjson`,
    };
  }

  it("purges at most ten batches a run and leaves the rest for the next run", async () => {
    const { db, store } = ports();
    vi.mocked(db.claim_import_purge).mockImplementation(async () => expired());

    await expect(purgeImports(db, store)).resolves.toMatchObject({
      chunks: 10,
      unremoved: 0,
      failed: 0,
    });
    expect(db.claim_import_purge).toHaveBeenCalledTimes(10);
    expect(store.remove).toHaveBeenCalledTimes(10);
    expect(
      vi.mocked(db.purge_import_chunk).mock.calls.map(([arg]) => arg.p_problem),
    ).toEqual(Array.from({ length: 10 }, () => null));
    expect(db.claim_import_chunk).not.toHaveBeenCalled();
  });

  it("removes the file before it deletes the rows", async () => {
    const { db, store } = ports();
    const due = expired();
    vi.mocked(db.claim_import_purge)
      .mockResolvedValueOnce(due)
      .mockResolvedValue(null);

    await expect(purgeImports(db, store)).resolves.toMatchObject({
      chunks: 1,
      unremoved: 0,
      failed: 0,
    });
    expect(store.remove).toHaveBeenCalledExactlyOnceWith(due);
    expect(db.purge_import_chunk).toHaveBeenCalledExactlyOnceWith({
      p_batch_id: due.batch_id,
      p_attempt: 3,
      p_problem: null,
    });
    expect(vi.mocked(store.remove).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(db.purge_import_chunk).mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("records a file that cannot be removed on its batch and goes on to the next batch", async () => {
    const { db, store } = ports();
    const stuck = expired();
    const next = expired();
    vi.mocked(db.claim_import_purge)
      .mockResolvedValueOnce(stuck)
      .mockResolvedValueOnce(next)
      .mockResolvedValue(null);
    vi.mocked(store.remove).mockRejectedValueOnce(new Error("raw provider"));

    const result = await purgeImports(db, store);

    expect(result).toMatchObject({ chunks: 1, unremoved: 1, failed: 0 });
    expect(JSON.stringify(result)).not.toContain("raw provider");
    expect(vi.mocked(db.purge_import_chunk).mock.calls).toEqual([
      [
        {
          p_batch_id: stuck.batch_id,
          p_attempt: 3,
          p_problem: "file_not_removed",
        },
      ],
      [{ p_batch_id: next.batch_id, p_attempt: 3, p_problem: null }],
    ]);
  });

  it("stops after three failed steps without throwing or returning provider details", async () => {
    const { db, store } = ports();
    vi.mocked(db.claim_import_purge).mockImplementation(async () => expired());
    vi.mocked(db.purge_import_chunk).mockRejectedValue(new Error("raw"));

    await expect(purgeImports(db, store)).resolves.toMatchObject({
      chunks: 0,
      unremoved: 0,
      failed: 3,
    });
    expect(db.claim_import_purge).toHaveBeenCalledTimes(3);
  });

  it("removes nothing for a claim of another phase", async () => {
    const { db, store } = ports();
    vi.mocked(db.claim_import_purge).mockImplementation(async () => ({
      ...expired(),
      phase: "validate",
    }));

    await expect(purgeImports(db, store)).resolves.toMatchObject({
      chunks: 0,
      unremoved: 0,
      failed: 3,
    });
    expect(store.remove).not.toHaveBeenCalled();
    expect(db.purge_import_chunk).not.toHaveBeenCalled();
  });

  it("stops at an empty queue and when no time is left to write", async () => {
    const { db, store } = ports();

    await expect(purgeImports(db, store)).resolves.toMatchObject({
      chunks: 0,
      unremoved: 0,
      failed: 0,
    });
    expect(db.claim_import_purge).toHaveBeenCalledOnce();
    expect(store.remove).not.toHaveBeenCalled();

    vi.mocked(db.claim_import_purge).mockClear();
    vi.mocked(db.claim_import_purge).mockImplementation(async () => {
      vi.advanceTimersByTime(9000);

      return expired();
    });

    await expect(purgeImports(db, store)).resolves.toMatchObject({
      chunks: 1,
      unremoved: 0,
      failed: 0,
    });
    expect(db.claim_import_purge).toHaveBeenCalledOnce();
  });

  it("reports what it would purge and claims nothing until the owner turns deletion on", async () => {
    const { db, store } = ports();

    const due: PurgeDue[] = [
      {
        batch_id: randomUUID(),
        tenant_id: randomUUID(),
        state: "committed",
        purge_at: "2027-01-01T00:00:00.000Z",
        problem: null,
      },
    ];

    vi.mocked(db.report_import_purge).mockResolvedValue({
      deletes: false,
      total: 1,
      due,
    });
    vi.mocked(db.claim_import_purge).mockImplementation(async () => expired());

    await expect(purgeImports(db, store)).resolves.toEqual({
      deletes: false,
      total: 1,
      due,
      chunks: 0,
      unremoved: 0,
      failed: 0,
    });
    expect(db.claim_import_purge).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
    expect(db.purge_import_chunk).not.toHaveBeenCalled();
  });

  it("purges once deletion is on and returns the report it started from", async () => {
    const { db, store } = ports();
    const first = expired();

    const due: PurgeDue[] = [
      {
        batch_id: first.batch_id,
        tenant_id: randomUUID(),
        state: "rejected",
        purge_at: "2027-01-01T00:00:00.000Z",
        problem: null,
      },
    ];

    vi.mocked(db.report_import_purge).mockResolvedValue({
      deletes: true,
      total: 1,
      due,
    });
    vi.mocked(db.claim_import_purge)
      .mockResolvedValueOnce(first)
      .mockResolvedValue(null);

    await expect(purgeImports(db, store)).resolves.toEqual({
      deletes: true,
      total: 1,
      due,
      chunks: 1,
      unremoved: 0,
      failed: 0,
    });
    expect(store.remove).toHaveBeenCalledExactlyOnceWith(first);
  });

  it("claims nothing and keeps the tick when the report cannot be read", async () => {
    const { db, store } = ports();
    vi.mocked(db.report_import_purge).mockRejectedValue(new Error("raw"));

    const result = await purgeImports(db, store);

    expect(result).toEqual({
      deletes: false,
      total: 0,
      due: [],
      chunks: 0,
      unremoved: 0,
      failed: 1,
    });
    expect(JSON.stringify(result)).not.toContain("raw");
    expect(db.claim_import_purge).not.toHaveBeenCalled();
  });
});
