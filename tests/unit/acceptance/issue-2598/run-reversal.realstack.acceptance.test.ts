import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { LEDGER } from "../issue-2547/database-world";
import { change as changeSwitch } from "../issue-2552/harness";
import { turnOn } from "../issue-2557/harness";
import {
  committedRows,
  realWorld,
  removeWorld,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";
import {
  IMPORTS,
  RESULTS,
  REVERSALS,
  STEPS,
  TURNS,
} from "../issue-2586/stored-reversals";
import { importedBy } from "../issue-2594/correction-world";
import { connectOwner, peopleOf, text } from "../issue-2594/people-owner";
import { fixtureSessionId } from "../shared/provider-session";
import { ask } from "./turns";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const ALL_COUNT_KEYS = [
  "total",
  "effects",
  "ready",
  "owner",
  "stays",
  "restores",
  "empties",
  "removals",
  "people",
  "households",
  "trashes",
  "revisions",
] as const;

type CountKey = (typeof ALL_COUNT_KEYS)[number];

type ReversalCounts = Record<CountKey, number>;

interface Actor {
  readonly assignmentId: string;
  readonly userId: string;
}

const countsSchema = z.object({
  total: z.number().int().nonnegative(),
  effects: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  owner: z.number().int().nonnegative(),
  stays: z.number().int().nonnegative(),
  restores: z.number().int().nonnegative(),
  empties: z.number().int().nonnegative(),
  removals: z.number().int().nonnegative(),
  people: z.number().int().nonnegative(),
  households: z.number().int().nonnegative(),
  trashes: z.number().int().nonnegative(),
  revisions: z.number().int().nonnegative(),
});

const jsonAnswer = z.object({ answer: z.record(z.string(), z.unknown()) });

const leaseClaimSchema = z.object({
  outcome: z.string(),
  fencing_token: z.number().int().positive().nullable().optional(),
});

const countRowSchema = z.object({ n: z.number().int() });
const stepRowSchema = z.object({ step: z.string() });

const turnRowSchema = z.object({
  turn_no: z.number().int(),
  release_code: z.string().nullable(),
});

const subjectRowSchema = z.object({ subject_type: z.string() });

const workflowSummaryRowSchema = z.object({
  dispatch_request_id: z.guid(),
  subject_type: z.string(),
  subject_id: z.string(),
  state: z.string(),
  last_error_code: z.string().nullable(),
});

const serviceRpc = async (
  db: pg.Client,
  sql: string,
  values: readonly unknown[],
) => {
  await db.query("begin");

  try {
    await db.query("set local role service_role");
    const { rows } = await db.query(sql, [...values]);
    await db.query("commit");

    return jsonAnswer.parse(rows[0]).answer;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
};

const confirmRpc = async (
  db: pg.Client,
  actor: Actor,
  params: {
    readonly operationId: string;
    readonly importId: string;
    readonly reversalId: string;
    readonly expectedVersion: number;
    readonly expectedImportRevision: number;
    readonly counts: ReversalCounts;
  },
) =>
  await serviceRpc(
    db,
    "select public.confirm_import_reversal($1, $2, $3, $4, $5, $6, $7, $8::jsonb) as answer",
    [
      actor.assignmentId,
      actor.userId,
      params.operationId,
      params.importId,
      params.reversalId,
      params.expectedVersion,
      params.expectedImportRevision,
      JSON.stringify(params.counts),
    ],
  );

const stopRpc = async (
  db: pg.Client,
  actor: Actor,
  params: {
    readonly operationId: string;
    readonly importId: string;
    readonly reversalId: string;
    readonly expectedVersion: number;
    readonly expectedImportRevision: number;
  },
) =>
  await serviceRpc(
    db,
    "select public.stop_import_reversal($1, $2, $3, $4, $5, $6, $7) as answer",
    [
      actor.assignmentId,
      actor.userId,
      params.operationId,
      params.importId,
      params.reversalId,
      params.expectedVersion,
      params.expectedImportRevision,
    ],
  );

const resumeRpc = async (
  db: pg.Client,
  actor: Actor,
  params: {
    readonly operationId: string;
    readonly importId: string;
    readonly reversalId: string;
    readonly expectedVersion: number;
    readonly expectedImportRevision: number;
  },
) =>
  await serviceRpc(
    db,
    "select public.resume_import_reversal($1, $2, $3, $4, $5, $6, $7) as answer",
    [
      actor.assignmentId,
      actor.userId,
      params.operationId,
      params.importId,
      params.reversalId,
      params.expectedVersion,
      params.expectedImportRevision,
    ],
  );

const readReversalsRpc = async (
  db: pg.Client,
  actor: Actor,
  importIds: readonly string[],
) =>
  await serviceRpc(
    db,
    "select public.read_import_reversals($1, $2, $3::uuid[]) as answer",
    [actor.assignmentId, actor.userId, [...importIds]],
  );

const startWaitingRpc = async (
  db: pg.Client,
  tenantId: string,
  dispatchRequestId: string,
  heldToken: number | null = null,
) =>
  await serviceRpc(
    db,
    "select public.start_waiting_reversal($1, $2, $3) as answer",
    [tenantId, dispatchRequestId, heldToken],
  );

const applyChunkRpc = async (
  db: pg.Client,
  tenantId: string,
  dispatchRequestId: string,
  fencingToken: number,
) =>
  await serviceRpc(
    db,
    "select public.apply_reversal_chunk($1, $2, $3) as answer",
    [tenantId, dispatchRequestId, fencingToken],
  );

const interruptRpc = async (
  db: pg.Client,
  tenantId: string,
  dispatchRequestId: string,
  fencingToken: number,
  code: string,
) =>
  await serviceRpc(
    db,
    "select public.interrupt_reversal($1, $2, $3, $4) as answer",
    [tenantId, dispatchRequestId, fencingToken, code],
  );

const readNoticeRpc = async (
  db: pg.Client,
  tenantId: string,
  dispatchRequestId: string,
  fencingToken: number,
) =>
  await serviceRpc(
    db,
    "select public.read_reversal_notice($1, $2, $3) as answer",
    [tenantId, dispatchRequestId, fencingToken],
  );

const ackNoticeRpc = async (
  db: pg.Client,
  tenantId: string,
  dispatchRequestId: string,
  fencingToken: number,
) =>
  await serviceRpc(
    db,
    "select public.ack_reversal_notice($1, $2, $3) as answer",
    [tenantId, dispatchRequestId, fencingToken],
  );

const claimChunkRpc = async (
  db: pg.Client,
  tenantId: string,
  dispatchRequestId: string,
  chunkSize: number,
) => {
  const answer = await serviceRpc(
    db,
    "select public.claim_workflow_chunk($1, $2, 60, null, 5, $3, false) as answer",
    [tenantId, dispatchRequestId, chunkSize],
  );

  return leaseClaimSchema.parse(answer);
};

const readSummaries = async (db: pg.Client, member: Member) => {
  const session = await fixtureSessionId(
    db,
    "authenticated",
    member.user,
    member.tenant,
  );

  await db.query("begin");

  try {
    await db.query(
      "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', '', true)",
      [
        JSON.stringify({
          sub: member.user,
          role: "authenticated",
          aal: "aal2",
          session_id: session,
        }),
        JSON.stringify({
          "x-asym-tenant": member.tenant,
          "x-asym-assignment": member.assignment,
        }),
      ],
    );
    await db.query("set local role authenticated");

    const { rows } = await db.query(
      "select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) as rows from public.admin_workflow_run_summaries() r",
    );

    await db.query("commit");

    return z.object({ rows: z.array(workflowSummaryRowSchema) }).parse(rows[0])
      .rows;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
};

const readHeader = async (db: pg.Client, reversalId: string) => {
  const { rows } = await db.query(
    `select state, version::integer as version, generation, next_chunk,
            total::integer as total, effects::integer as effects, ready::integer as ready,
            owner_count::integer as owner, stays::integer as stays,
            restores::integer as restores, empties::integer as empties,
            removals::integer as removals, people::integer as people,
            households::integer as households, trashes::integer as trashes,
            revisions::integer as revisions,
            confirmed_by, acting_user, stopped_by, cause,
            examined::integer as examined, applied::integer as applied, skipped::integer as skipped,
            finished_at, notice_accepted_at
       from ${REVERSALS}
      where reversal_id = $1`,
    [reversalId],
  );

  return z
    .object({
      state: z.string(),
      version: z.number().int(),
      generation: z.number().int(),
      next_chunk: z.number().int(),
      total: z.number().int(),
      effects: z.number().int(),
      ready: z.number().int(),
      owner: z.number().int(),
      stays: z.number().int(),
      restores: z.number().int(),
      empties: z.number().int(),
      removals: z.number().int(),
      people: z.number().int(),
      households: z.number().int(),
      trashes: z.number().int(),
      revisions: z.number().int(),
      confirmed_by: z.string().nullable(),
      acting_user: z.string(),
      stopped_by: z.string().nullable(),
      cause: z.string().nullable(),
      examined: z.number().int(),
      applied: z.number().int(),
      skipped: z.number().int(),
      finished_at: z.date().nullable(),
      notice_accepted_at: z.date().nullable(),
    })
    .parse(rows[0]);
};

const countsFrom = (
  header: Awaited<ReturnType<typeof readHeader>>,
): ReversalCounts =>
  countsSchema.parse({
    total: header.total,
    effects: header.effects,
    ready: header.ready,
    owner: header.owner,
    stays: header.stays,
    restores: header.restores,
    empties: header.empties,
    removals: header.removals,
    people: header.people,
    households: header.households,
    trashes: header.trashes,
    revisions: header.revisions,
  });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2598: the migrate job supplies the admin database URL for reversal runs",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2598 Confirm, run, stop, resume, close, and notify an import reversal on a real database",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const worlds: RealWorld[] = [];
    const counted: Record<string, number>[] = [];
    let restoreOwner: (() => Promise<void>) | undefined;
    let world: RealWorld;

    beforeAll(async () => {
      await db.connect();
      restoreOwner = await connectOwner(db);
    });

    beforeEach(async () => {
      counted.push(await committedRows(db));
      world = await realWorld(db, { commits: true });
      worlds.push(world);
      await turnOn(world);
    });

    afterEach(async () => {
      for (const each of worlds.splice(0)) {
        await removeWorld(db, each);
      }

      const left = await committedRows(db);
      const before = counted.pop();

      if (!isDeepStrictEqual(left, before)) {
        throw new Error(
          `Committed rows changed across test: ${JSON.stringify({ before, left })}`,
        );
      }
    });

    afterAll(async () => {
      await restoreOwner?.();
      await db.end();
    });

    const preparedPeopleImport = async (fieldCount = 3) => {
      const people = peopleOf(db, world.A);
      const imported = await importedBy(db, world, people);
      const effects: JsonObject[] = [];

      for (let index = 1; index <= fieldCount; index += 1) {
        const person = await people.record("person");

        effects.push(
          await imported.writes.field(
            person,
            `field_${index}`,
            text(`v${index}`),
          ),
        );
      }

      await imported.wrote(...effects);
      const reversalId = await imported.prepared(imported.revision);
      const header = await readHeader(db, reversalId);

      return {
        people,
        imported,
        reversalId,
        header,
        counts: countsFrom(header),
      };
    };

    const runStep = async (
      step: (client: pg.Client) => Promise<{ data?: unknown; code?: string }>,
    ) => {
      await db.query("begin");

      try {
        const out = await step(db);
        await db.query("commit");

        return out;
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    };

    it("confirms with exact counts, rejects tampered counts, replays safely, and enforces at-most-one confirmed across two sessions", async () => {
      const { imported, reversalId, header, counts } =
        await preparedPeopleImport(2);

      const owner = world.assignmentOf(world.A);

      for (const key of ALL_COUNT_KEYS) {
        const tampered: ReversalCounts = { ...counts, [key]: counts[key] + 1 };

        const refused = await confirmRpc(db, owner, {
          operationId: randomUUID(),
          importId: imported.id,
          reversalId,
          expectedVersion: header.version,
          expectedImportRevision: imported.revision,
          counts: tampered,
        });

        expect(refused.outcome).toBe("changed_elsewhere");
      }

      const sessionTwo = new pg.Client({ connectionString: ADMIN_URL });
      await sessionTwo.connect();

      try {
        const opOne = randomUUID();
        const opTwo = randomUUID();

        const [first, second] = await Promise.all([
          confirmRpc(db, owner, {
            operationId: opOne,
            importId: imported.id,
            reversalId,
            expectedVersion: header.version,
            expectedImportRevision: imported.revision,
            counts,
          }),
          confirmRpc(sessionTwo, owner, {
            operationId: opTwo,
            importId: imported.id,
            reversalId,
            expectedVersion: header.version,
            expectedImportRevision: imported.revision,
            counts,
          }),
        ]);

        const outcomes = [
          String(first.outcome),
          String(second.outcome),
        ].toSorted((left, right) => left.localeCompare(right));

        expect(outcomes).toEqual(["already_confirmed", "recorded"]);

        const winningOp = first.outcome === "recorded" ? opOne : opTwo;
        const winner = first.outcome === "recorded" ? first : second;
        expect(winner.request_id).toEqual(expect.any(String));

        const replayed = await confirmRpc(db, owner, {
          operationId: winningOp,
          importId: imported.id,
          reversalId,
          expectedVersion: header.version,
          expectedImportRevision: imported.revision,
          counts,
        });

        expect(replayed).toMatchObject({
          outcome: "existing",
          reversal_id: reversalId,
          request_id: null,
        });

        await expect(
          confirmRpc(db, owner, {
            operationId: winningOp,
            importId: imported.id,
            reversalId,
            expectedVersion: header.version,
            expectedImportRevision: imported.revision,
            counts: { ...counts, total: counts.total + 1 },
          }),
        ).rejects.toThrow("operation_id_is_used");
      } finally {
        await sessionTwo.end();
      }
    });

    it("expires at 25 hours or after the window closes, and blocks backward state updates", async () => {
      const { imported, reversalId, header, counts } =
        await preparedPeopleImport(1);

      const owner = world.assignmentOf(world.A);

      await withoutTriggers(db, [REVERSALS], async () => {
        await db.query(
          `update ${REVERSALS}
              set requested_at = clock_timestamp() - interval '26 hours',
                  prepared_at = clock_timestamp() - interval '25 hours',
                  expires_at = clock_timestamp() - interval '1 hour'
            where reversal_id = $1`,
          [reversalId],
        );
      });

      const expired = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: imported.id,
        reversalId,
        expectedVersion: header.version,
        expectedImportRevision: imported.revision,
        counts,
      });

      expect(expired.outcome).toBe("expired");

      const afterExpired = await readHeader(db, reversalId);
      expect(afterExpired.state).toBe("expired");

      await expect(
        db.query(
          `update ${REVERSALS} set state = 'prepared', version = version + 1 where reversal_id = $1`,
          [reversalId],
        ),
      ).rejects.toThrow("imports: the attempt cannot change like this");

      const freshId = await imported.prepared(imported.revision);
      const freshHeader = await readHeader(db, freshId);
      expect(freshId).not.toBe(reversalId);
      expect(freshHeader.state).toBe("prepared");

      await withoutTriggers(db, [IMPORTS], async () => {
        await db.query(
          `update ${IMPORTS}
              set reversal_deadline = clock_timestamp() - interval '1 minute'
            where id = $1`,
          [imported.id],
        );
      });

      const windowClosed = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: imported.id,
        reversalId: freshId,
        expectedVersion: freshHeader.version,
        expectedImportRevision: imported.revision,
        counts: countsFrom(freshHeader),
      });

      expect(windowClosed.outcome).toBe("window_closed");
    });

    it("runs across multiple pages, replays idempotently, finishes with notice, and ignores people_import switch off", async () => {
      const { imported, reversalId, header, counts } =
        await preparedPeopleImport(3);

      const owner = world.assignmentOf(world.A);

      await changeSwitch(world, world.A, "people_import", false);

      const confirmed = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: imported.id,
        reversalId,
        expectedVersion: header.version,
        expectedImportRevision: imported.revision,
        counts,
      });

      expect(confirmed.outcome).toBe("recorded");

      const request1 = z.guid().parse(confirmed.request_id);
      const start1 = await startWaitingRpc(db, world.A, request1);
      expect(start1.outcome).toBe("started");

      const claim1 = await claimChunkRpc(db, world.A, request1, 2);
      expect(claim1.outcome).toBe("claimed");
      const token1 = z.number().int().positive().parse(claim1.fencing_token);

      const page1 = await applyChunkRpc(db, world.A, request1, token1);

      expect(page1).toMatchObject({
        outcome: "recorded",
        processed: 2,
        applied: 2,
        skipped: 0,
        ended: false,
        has_next: true,
      });

      const replay1 = await applyChunkRpc(db, world.A, request1, token1);

      expect(replay1).toMatchObject({
        outcome: "replayed",
        processed: 2,
        applied: 2,
        skipped: 0,
        ended: false,
        has_next: true,
      });

      const request2 = z.guid().parse(page1.request_id);
      const claim2 = await claimChunkRpc(db, world.A, request2, 2);
      const token2 = z.number().int().positive().parse(claim2.fencing_token);

      const page2 = await applyChunkRpc(db, world.A, request2, token2);

      expect(page2).toMatchObject({
        outcome: "recorded",
        state: "finished",
        processed: 1,
        applied: 1,
        skipped: 0,
        ended: true,
        has_next: false,
      });

      const doneHeader = await readHeader(db, reversalId);
      expect(doneHeader.state).toBe("finished");
      expect(doneHeader.examined).toBe(3);
      expect(doneHeader.applied).toBe(3);
      expect(doneHeader.skipped).toBe(0);

      const { rows: outcomeRows } = await db.query(
        `select count(*)::integer as n from ${RESULTS} where reversal_id = $1`,
        [reversalId],
      );

      expect(countRowSchema.parse(outcomeRows[0]).n).toBe(3);

      const noticeRequestId = z.guid().parse(page2.notice_request_id);
      const noticeClaim = await claimChunkRpc(db, world.A, noticeRequestId, 1);

      const noticeToken = z
        .number()
        .int()
        .positive()
        .parse(noticeClaim.fencing_token);

      const notice = await readNoticeRpc(
        db,
        world.A,
        noticeRequestId,
        noticeToken,
      );

      expect(notice).toMatchObject({
        outcome: "found",
        import_id: imported.id,
        reversal_id: reversalId,
        recipient_user_id: owner.userId,
        end_state: "finished",
        occurrence: `import_reversal:${reversalId}:finished`,
      });

      const acked = await ackNoticeRpc(
        db,
        world.A,
        noticeRequestId,
        noticeToken,
      );

      expect(acked.outcome).toBe("accepted");

      const afterAck = await readHeader(db, reversalId);
      expect(afterAck.notice_accepted_at).not.toBeNull();

      const again = await readNoticeRpc(
        db,
        world.A,
        noticeRequestId,
        noticeToken,
      );

      expect(again.outcome).toBe("already_accepted");
    });

    it("stops even with import_reversal off using stopVersion across chunk progress, resumes under another holder, and keeps original confirmer on notice", async () => {
      const { imported, reversalId, header, counts } =
        await preparedPeopleImport(3);

      const owner = world.assignmentOf(world.A);
      const colleague = await world.addColleague(world.A);

      const confirmed = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: imported.id,
        reversalId,
        expectedVersion: header.version,
        expectedImportRevision: imported.revision,
        counts,
      });

      const confirmVersion = z.number().int().parse(confirmed.version);
      const request1 = z.guid().parse(confirmed.request_id);

      const claim1 = await claimChunkRpc(db, world.A, request1, 1);
      const token1 = z.number().int().positive().parse(claim1.fencing_token);
      const page1 = await applyChunkRpc(db, world.A, request1, token1);
      expect(page1.processed).toBe(1);

      const midHeader = await readHeader(db, reversalId);
      expect(midHeader.version).toBeGreaterThan(confirmVersion);

      await changeSwitch(world, world.A, "import_reversal", false);

      const stopOp = randomUUID();

      const stopped = await stopRpc(db, owner, {
        operationId: stopOp,
        importId: imported.id,
        reversalId,
        expectedVersion: confirmVersion,
        expectedImportRevision: imported.revision,
      });

      expect(stopped.outcome).toBe("stopped");

      const stoppedReplay = await stopRpc(db, owner, {
        operationId: stopOp,
        importId: imported.id,
        reversalId,
        expectedVersion: confirmVersion,
        expectedImportRevision: imported.revision,
      });

      expect(stoppedReplay.outcome).toBe("existing");

      const stoppedHeader = await readHeader(db, reversalId);
      expect(stoppedHeader.state).toBe("stopped");

      const resumeWhileOff = await resumeRpc(db, colleague, {
        operationId: randomUUID(),
        importId: imported.id,
        reversalId,
        expectedVersion: stoppedHeader.version,
        expectedImportRevision: imported.revision,
      });

      expect(resumeWhileOff.outcome).toBe("import_reversal_off");

      await changeSwitch(world, world.A, "import_reversal", true);

      const resumed = await resumeRpc(db, colleague, {
        operationId: randomUUID(),
        importId: imported.id,
        reversalId,
        expectedVersion: stoppedHeader.version,
        expectedImportRevision: imported.revision,
      });

      expect(resumed.outcome).toBe("resumed");

      const resumedHeader = await readHeader(db, reversalId);
      expect(resumedHeader.generation).toBe(3);
      expect(resumedHeader.confirmed_by).toBe(owner.userId);
      expect(resumedHeader.acting_user).toBe(colleague.userId);

      const resumeReq = z.guid().parse(resumed.request_id);
      const claim2 = await claimChunkRpc(db, world.A, resumeReq, 10);
      const token2 = z.number().int().positive().parse(claim2.fencing_token);
      const page2 = await applyChunkRpc(db, world.A, resumeReq, token2);

      expect(page2).toMatchObject({
        outcome: "recorded",
        state: "finished",
        processed: 2,
        applied: 2,
        ended: true,
      });

      const noticeReq = z.guid().parse(page2.notice_request_id);
      const noticeClaim = await claimChunkRpc(db, world.A, noticeReq, 1);

      const noticeToken = z
        .number()
        .int()
        .positive()
        .parse(noticeClaim.fencing_token);

      const notice = await readNoticeRpc(db, world.A, noticeReq, noticeToken);
      expect(notice.recipient_user_id).toBe(owner.userId);
    });

    it("closes original import writes, defers prior-value sweeps while unfinished, projects /workflows, and returns U6/U8 summary fields", async () => {
      const { imported, reversalId, header, counts } =
        await preparedPeopleImport(2);

      const owner = world.assignmentOf(world.A);
      const ownerMember = world.staffOf(world.A);

      const confirmed = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: imported.id,
        reversalId,
        expectedVersion: header.version,
        expectedImportRevision: imported.revision,
        counts,
      });

      const request1 = z.guid().parse(confirmed.request_id);

      const closedList = await serviceRpc(
        db,
        "select public.read_held_import_rows($1, $2, $3, $4, $5, $6, $7) as answer",
        [owner.assignmentId, owner.userId, imported.id, 1, null, 0, 10],
      );

      expect(closedList.outcome).toBe("import_reversal_confirmed");

      const closedEffects = await runStep(
        ask(
          world.A,
          `select to_jsonb(tenant_guard.store_import_effects(i, '[]'::jsonb, 'import', $2)) as answer
             from ${IMPORTS} i where i.id = $1`,
          [imported.id, owner.userId],
        ),
      );

      expect(closedEffects).toMatchObject({ code: "55000" });

      const sweepDuring = await runStep(
        ask(
          world.A,
          `select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) as answer
             from tenant_guard.list_sweep_artifacts($1, 'reversal_prior_values', null, 10, $2) s`,
          [world.A, imported.id],
        ),
      );

      expect(sweepDuring).toMatchObject({
        data: [
          expect.objectContaining({
            artifact_id: imported.id,
            due_at: null,
            kept_because: "in_use",
          }),
        ],
      });

      const runningRows = await readSummaries(db, ownerMember);

      expect(runningRows).toContainEqual(
        expect.objectContaining({
          subject_type: "import_reversal",
          subject_id: reversalId,
          state: "processing",
        }),
      );

      const readBack = await readReversalsRpc(db, owner, [imported.id]);

      const parsedRead = z
        .object({
          outcome: z.literal("found"),
          reversals: z.array(
            z.object({
              import_id: z.guid(),
              reversal_id: z.guid(),
              state: z.string(),
              import_status: z.string(),
              import_revision: z.number().int(),
              import_kind: z.string(),
              time_zone: z.string(),
              confirmed_by: z.guid().nullable(),
              acting_user: z.guid(),
              stop_version: z.number().int().nullable(),
              schedule: z.string().nullable(),
            }),
          ),
        })
        .parse(readBack);

      expect(parsedRead.reversals[0]).toMatchObject({
        import_id: imported.id,
        reversal_id: reversalId,
        state: "running",
        import_revision: imported.revision,
        import_kind: "people_import",
        confirmed_by: owner.userId,
        acting_user: owner.userId,
        stop_version: confirmed.version,
        schedule: "active",
      });

      const claim1 = await claimChunkRpc(db, world.A, request1, 2);
      const token1 = z.number().int().positive().parse(claim1.fencing_token);

      await interruptRpc(db, world.A, request1, token1, "owner_unavailable");

      const busyWithoutToken = await startWaitingRpc(db, world.A, request1);
      expect(busyWithoutToken.outcome).toBe("busy");

      const pausedRows = (await readSummaries(db, ownerMember)).filter(
        (row) =>
          row.subject_type === "import_reversal" &&
          row.subject_id === reversalId,
      );

      expect(
        pausedRows.find((row) => row.dispatch_request_id === request1),
      ).toMatchObject({
        state: "retrying",
        last_error_code: "paused",
      });

      const olderPrepareRows = pausedRows.filter(
        (row) => row.dispatch_request_id !== request1,
      );

      for (const older of olderPrepareRows) {
        expect(older.last_error_code).not.toBe("paused");
      }

      const restarted = await startWaitingRpc(db, world.A, request1, token1);
      expect(restarted.outcome).toBe("started");

      const finish = await applyChunkRpc(db, world.A, request1, token1);
      expect(finish.state).toBe("finished");

      const sweepAfter = await runStep(
        ask(
          world.A,
          `select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) as answer
             from tenant_guard.list_sweep_artifacts($1, 'reversal_prior_values', null, 10, $2) s`,
          [world.A, imported.id],
        ),
      );

      expect(sweepAfter).toMatchObject({
        data: [
          expect.objectContaining({
            artifact_id: imported.id,
            kept_because: null,
          }),
        ],
      });

      const dueAfter = z
        .object({
          data: z.array(z.object({ due_at: z.string().nullable() })),
        })
        .parse(sweepAfter).data[0]?.due_at;

      expect(dueAfter).not.toBeNull();

      const { rows: stepRows } = await db.query(
        `select step from ${STEPS} where reversal_id = $1 order by seq`,
        [reversalId],
      );

      expect(
        z
          .array(stepRowSchema)
          .parse(stepRows)
          .map((r) => r.step),
      ).toEqual(
        expect.arrayContaining([
          "confirm",
          "queued",
          "start",
          "pause",
          "finish",
        ]),
      );

      const { rows: turnRows } = await db.query(
        `select turn_no, release_code from ${TURNS} where job_id = $1 order by turn_no`,
        [reversalId],
      );

      expect(z.array(turnRowSchema).parse(turnRows)).toEqual([
        { turn_no: 1, release_code: "paused" },
        { turn_no: 2, release_code: "finished" },
      ]);

      const { rows: ledgerRows } = await db.query(
        `select subject_type from ${LEDGER} where subject_id = $1 and subject_type = 'import_reversal_notice'`,
        [reversalId],
      );

      expect(z.array(subjectRowSchema).parse(ledgerRows)).toHaveLength(1);
    });

    it("handles zero-total refusal, zero-ready finish with notice, skipped-item outcome_code, switch-off mid-run, and give_up_reversal on running and stopping", async () => {
      const owner = world.assignmentOf(world.A);
      const people = peopleOf(db, world.A);

      const emptyImport = await importedBy(db, world, people);
      await emptyImport.wrote();
      const emptyReversalId = await emptyImport.prepared(emptyImport.revision);
      const emptyHeader = await readHeader(db, emptyReversalId);
      expect(emptyHeader.total).toBe(0);

      const refusedEmpty = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: emptyImport.id,
        reversalId: emptyReversalId,
        expectedVersion: emptyHeader.version,
        expectedImportRevision: emptyImport.revision,
        counts: countsFrom(emptyHeader),
      });

      expect(refusedEmpty.outcome).toBe("nothing_to_reverse");

      const staysImport = await importedBy(db, world, people);
      const stayedPerson = await people.record("person");

      const stayedEffect = await staysImport.writes.field(
        stayedPerson,
        "field_stay",
        text("v1"),
      );

      await staysImport.wrote(stayedEffect);
      await people.write(stayedPerson, "field_stay", text("staff_edit"));
      const staysReversalId = await staysImport.prepared(staysImport.revision);
      const staysHeader = await readHeader(db, staysReversalId);
      expect(staysHeader.total).toBe(1);
      expect(staysHeader.ready).toBe(0);
      expect(staysHeader.stays).toBe(1);

      const confirmedZeroReady = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: staysImport.id,
        reversalId: staysReversalId,
        expectedVersion: staysHeader.version,
        expectedImportRevision: staysImport.revision,
        counts: countsFrom(staysHeader),
      });

      expect(confirmedZeroReady.outcome).toBe("recorded");
      const zeroReq = z.guid().parse(confirmedZeroReady.request_id);
      const zeroClaim = await claimChunkRpc(db, world.A, zeroReq, 50);

      const zeroToken = z
        .number()
        .int()
        .positive()
        .parse(zeroClaim.fencing_token);

      const zeroDone = await applyChunkRpc(db, world.A, zeroReq, zeroToken);

      expect(zeroDone).toMatchObject({
        outcome: "recorded",
        state: "finished_left",
        processed: 0,
        applied: 0,
        skipped: 0,
        ended: true,
        has_next: false,
      });

      expect(z.guid().parse(zeroDone.notice_request_id)).toEqual(
        expect.any(String),
      );

      const {
        people: p3,
        imported: imp3,
        reversalId: rev3,
        header: h3,
        counts: c3,
      } = await preparedPeopleImport(2);

      const conf3 = await confirmRpc(db, owner, {
        operationId: randomUUID(),
        importId: imp3.id,
        reversalId: rev3,
        expectedVersion: h3.version,
        expectedImportRevision: imp3.revision,
        counts: c3,
      });

      const req3 = z.guid().parse(conf3.request_id);

      await changeSwitch(world, world.A, "import_reversal", false);
      const claim3 = await claimChunkRpc(db, world.A, req3, 50);
      const token3 = z.number().int().positive().parse(claim3.fencing_token);
      const stoppedByOff = await applyChunkRpc(db, world.A, req3, token3);

      expect(stoppedByOff).toMatchObject({
        outcome: "stopped",
        code: "import_reversal_off",
      });

      const afterOff = await readHeader(db, rev3);
      expect(afterOff.state).toBe("stopped");
      expect(afterOff.cause).toBe("import_reversal_off");

      await changeSwitch(world, world.A, "import_reversal", true);

      const resumed3 = await resumeRpc(db, owner, {
        operationId: randomUUID(),
        importId: imp3.id,
        reversalId: rev3,
        expectedVersion: afterOff.version,
        expectedImportRevision: imp3.revision,
      });

      const req3b = z.guid().parse(resumed3.request_id);
      const claim3b = await claimChunkRpc(db, world.A, req3b, 50);
      const token3b = z.number().int().positive().parse(claim3b.fencing_token);

      const gaveUpRunning = await serviceRpc(
        db,
        "select public.give_up_reversal($1, $2, $3) as answer",
        [world.A, req3b, token3b],
      );

      expect(gaveUpRunning).toMatchObject({
        outcome: "given_up",
        failure: {
          import_id: imp3.id,
          reversal_id: rev3,
          code: "repeated_failure",
        },
      });

      const failedHeader = await readHeader(db, rev3);
      expect(failedHeader.state).toBe("failed");

      const resumed3c = await resumeRpc(db, owner, {
        operationId: randomUUID(),
        importId: imp3.id,
        reversalId: rev3,
        expectedVersion: failedHeader.version,
        expectedImportRevision: imp3.revision,
      });

      const req3c = z.guid().parse(resumed3c.request_id);
      const claim3c = await claimChunkRpc(db, world.A, req3c, 50);
      const token3c = z.number().int().positive().parse(claim3c.fencing_token);

      await db.query("begin");

      try {
        await db.query(
          `select tenant_guard.stop_reversal(a, $2, 'asked')
             from ${REVERSALS} a where a.reversal_id = $1`,
          [rev3, owner.userId],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }

      const gaveUpStopping = await serviceRpc(
        db,
        "select public.give_up_reversal($1, $2, $3) as answer",
        [world.A, req3c, token3c],
      );

      expect(gaveUpStopping).toMatchObject({
        outcome: "given_up",
        failure: {
          import_id: imp3.id,
          reversal_id: rev3,
          code: "asked",
        },
      });

      const settledHeader = await readHeader(db, rev3);
      expect(settledHeader.state).toBe("stopped");

      const resumed3d = await resumeRpc(db, owner, {
        operationId: randomUUID(),
        importId: imp3.id,
        reversalId: rev3,
        expectedVersion: settledHeader.version,
        expectedImportRevision: imp3.revision,
      });

      const firstPersonId = z.object({ record_id: z.guid() }).parse(
        (
          await db.query(
            `select record_id from public.imports_migration_import_effects
                where import_id = $1 order by row_number, ordinal limit 1`,
            [imp3.id],
          )
        ).rows[0],
      ).record_id;

      await p3.write(firstPersonId, "field_1", text("changed_after_confirm"));

      const req3d = z.guid().parse(resumed3d.request_id);
      const claim3d = await claimChunkRpc(db, world.A, req3d, 50);
      const token3d = z.number().int().positive().parse(claim3d.fencing_token);
      const done3d = await applyChunkRpc(db, world.A, req3d, token3d);

      expect(done3d).toMatchObject({
        outcome: "recorded",
        state: "finished_left",
        processed: 2,
        applied: 1,
        skipped: 1,
        ended: true,
      });

      const finalHeader = await readHeader(db, rev3);

      const itemsRead = await serviceRpc(
        db,
        "select public.read_reversal_items($1, $2, $3, $4, $5, null, null, null, null, 50) as answer",
        [owner.assignmentId, owner.userId, imp3.id, rev3, finalHeader.version],
      );

      const parsedItems = z
        .object({
          outcome: z.literal("found"),
          items: z.array(
            z.object({
              outcome_code: z.string(),
              outcome_applied: z.boolean(),
            }),
          ),
        })
        .parse(itemsRead);

      expect(parsedItems.items).toContainEqual({
        outcome_code: "edited",
        outcome_applied: false,
      });
      expect(parsedItems.items).toContainEqual({
        outcome_code: "restored",
        outcome_applied: true,
      });
    });
  },
);
