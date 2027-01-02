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
  test,
} from "vitest";
import { z } from "zod";

import type { PeopleCorrection } from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { createReversalCommands } from "../../../../packages/api/src/admin/imports-migration/reversal-commands";
import { createReversalJob } from "../../../../packages/api/src/admin/imports-migration/reversal-job";
import { createReversalQueries } from "../../../../packages/api/src/admin/imports-migration/reversal-queries";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReversal } from "../../../../packages/api/src/identity/tenant-guard";
import type { ReviewPerson } from "../../../../packages/api/src/identity/tenant-guard";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { recordedTelemetry } from "../issue-2545/harness";
import { LEDGER } from "../issue-2547/database-world";
import { clientOf, drainOwn, outbox } from "../issue-2547/harness";
import { stage, turnOn } from "../issue-2557/harness";
import {
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";
import type { boundSources } from "../issue-2569/people";
import { EFFECTS, recordOf, REVERSALS } from "../issue-2586/stored-reversals";
import { WORKING_OWNERS, WORKING_ROUTES } from "../issue-2589/owners";
import { importedBy } from "../issue-2594/correction-world";
import { connectOwner, peopleOf, text } from "../issue-2594/people-owner";
import { fixtureSessionId } from "../shared/provider-session";

export const ALL_COUNT_KEYS = [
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

export type ReversalCounts = Record<CountKey, number>;

export interface Actor {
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

export const serviceRpc = async (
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

export const confirmRpc = async (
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

export const stopRpc = async (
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

export const resumeRpc = async (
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

export const readReversalsRpc = async (
  db: pg.Client,
  actor: Actor,
  importIds: readonly string[],
) =>
  await serviceRpc(
    db,
    "select public.read_import_reversals($1, $2, $3::uuid[]) as answer",
    [actor.assignmentId, actor.userId, [...importIds]],
  );

export const startWaitingRpc = async (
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

export const applyChunkRpc = async (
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

export const interruptRpc = async (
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

export const readNoticeRpc = async (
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

export const ackNoticeRpc = async (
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

export const claimChunkRpc = async (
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

export const runBatch = async (
  db: pg.Client,
  tenantId: string,
  request: string,
  size: number,
) => {
  const claim = await claimChunkRpc(db, tenantId, request, size);

  return await applyChunkRpc(
    db,
    tenantId,
    request,
    z.number().parse(claim.fencing_token),
  );
};

export const readHeader = async (db: pg.Client, reversalId: string) => {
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

export const countsFrom = (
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

const workflowSummaryRowSchema = z.object({
  dispatch_request_id: z.guid(),
  subject_type: z.string(),
  subject_id: z.string(),
  state: z.string(),
  last_error_code: z.string().nullable(),
});

export const readSummaries = async (db: pg.Client, member: Member) => {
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

const REVERSE = "imports.reverse";

export async function runStage(
  db: pg.Client,
  world: RealWorld,
  bindings?: ReturnType<typeof boundSources>,
) {
  const { A } = world;
  const s = stage(world, undefined, bindings);
  const people = peopleOf(db, A);
  const client = clientOf(world.work);
  const box = outbox();
  const reports = recordedTelemetry();

  const grant = () => {
    s.permissions.grant(world.personOf(A), REVERSE, { tenantId: A });
  };

  const seat = async (name: string | null) => {
    await s.seat(name);
    grant();
  };

  grant();
  s.answers.sight = (id) => ({
    sight: "seen",
    label: `Person ${id.slice(0, 8)}`,
    now: [],
  });

  const state = { isOwnerThere: true };

  const correction: PeopleCorrection = {
    ...WORKING_OWNERS.people,
    works: async () => await Promise.resolve(state.isOwnerThere),
    inspect: async (_, units) =>
      await Promise.resolve(units.map(() => ({ answer: "passes" }) as const)),
  };

  const ports = {
    people: correction,
    owners: s.owners,
    routes: WORKING_ROUTES,
    access: { ...s.permissions.ports, now: () => new Date() },
    openReversal: (person: ReviewPerson) => openImportReversal(person, client),
  };

  const commands = createReversalCommands(ports);
  const queries = createReversalQueries(ports);
  const job = createReversalJob({ ...ports, telemetry: reports.ports });

  const prepared = async (fields = 3) => {
    const imported = await importedBy(db, world, people);
    const effects: JsonObject[] = [];

    for (let index = 1; index <= fields; index += 1) {
      effects.push(
        await imported.writes.field(
          await people.record("person"),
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
      importId: imported.id,
      reversalId,
      header,
      counts: countsFrom(header),
    };
  };

  const personWith = async (importId: string, field: string) => {
    const [effect] = await recordOf(
      db,
      EFFECTS,
      "t.import_id = $1 and t.field_key = $2",
      [importId, field],
    );

    return z.guid().parse(effect?.record_id);
  };

  const page = async (importId: string) => {
    const answer = await queries.summary(s.caller(), importId, {
      hidden: false,
    });

    if (answer.outcome === "refused") {
      throw new Error(answer.code);
    }

    return answer.shown;
  };

  const press = async (
    button: "confirm" | "resume" | "stop",
    importId: string,
    operationId: string = randomUUID(),
  ) => {
    const { reversalId, version, stopVersion, revision, confirm } =
      await page(importId);

    const answer = await commands[button](s.caller(), {
      importId,
      operationId,
      reversalId,
      expectedVersion: button === "stop" ? stopVersion : version,
      expectedImportRevision: revision,
      ...(button === "confirm" && { counts: confirm?.counts ?? null }),
    });

    if (answer.outcome !== "refused" && answer.job !== undefined) {
      await sendJob(answer.job, box.dispatcher);
    }

    return answer;
  };

  const open = async (type: string, id: string) =>
    z
      .array(z.object({ id: z.guid() }))
      .parse(
        await recordOf(
          db,
          LEDGER,
          "t.subject_type = $1 and t.subject_id = $2 and t.lease_expires_at is not null",
          [type, id],
        ),
      )
      .map(({ id: request }) => request);

  const confirmed = async (fields = 1) => {
    const one = await prepared(fields);
    await press("confirm", one.importId);

    const [request] = await open("import_reversal", one.reversalId);

    if (request === undefined) {
      throw new Error("Confirm stored no request");
    }

    return { ...one, request };
  };

  return {
    s,
    state,
    people,
    box,
    job,
    commands,
    queries,
    reports,
    actor: world.assignmentOf(A),
    seat,
    personWith,
    prepared,
    confirmed,
    open,
    page,
    press,
    work: async () => await drainOwn(world.work, job, box),
    header: async (reversalId: string) => await readHeader(db, reversalId),
  };
}

export type RunStage = Awaited<ReturnType<typeof runStage>>;

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

export interface RunSuite {
  readonly db: pg.Client;
  readonly world: RealWorld;
  readonly r: RunStage;
}

export function describeRun(
  title: string,
  define: (suite: RunSuite, connect: () => Promise<pg.Client>) => void,
) {
  test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
    `${title}: the migrate job supplies the admin database URL`,
    () => {
      expect(ADMIN_URL).not.toBe("");
    },
  );

  describe.skipIf(!ADMIN_URL)(title, () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const others: pg.Client[] = [];
    let world: RealWorld;
    let r: RunStage;
    let before: Record<string, number>;
    let peopleOwner: Awaited<ReturnType<typeof connectOwner>>;

    beforeAll(async () => {
      await db.connect();
      peopleOwner = await connectOwner(db);
    });

    beforeEach(async () => {
      before = await committedRows(db);
      world = await realWorld(db, { commits: true });
      await turnOn(world);
      r = await runStage(db, world);
    });

    afterEach(async () => {
      for (const other of others.splice(0)) {
        await other.end();
      }

      await db.query("rollback");
      await removeWorld(db, world);
      const left = await committedRows(db);

      if (!isDeepStrictEqual(left, before)) {
        throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
      }
    });

    afterAll(async () => {
      await peopleOwner.remove();
      await db.end();
    });

    define(
      {
        db,
        get world() {
          return world;
        },
        get r() {
          return r;
        },
      },
      async () => {
        const other = new pg.Client({ connectionString: ADMIN_URL });
        others.push(other);
        await other.connect();

        return other;
      },
    );
  });
}
