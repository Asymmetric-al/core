import type { Json } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { CHUNK_RETRIES } from "../../../../packages/api/src/workflows/chunk-job";
import { requestWaitingImports } from "../../../../packages/api/src/workflows/waiting-imports";
import { failureSchema, LEDGER } from "../issue-2547/database-world";
import { clientOf, deliver, outbox, recover } from "../issue-2547/harness";
import type { SentEvent } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { finishedImport } from "../issue-2555/sweep-world";
import { readImport, stage, toReview } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";
import type { RealWorld, Step } from "../issue-2557/real-world";
import { confirm } from "../issue-2571/steps";
import {
  personAt,
  preparing,
  REVERSALS,
  seedEffects,
  TURNS,
  wrote,
} from "../issue-2586/stored-reversals";

const PEOPLE_IN_FILE = 3;

export const asQueue =
  (tenant: string, task: (client: Client) => Promise<Json>): Step =>
  async (client) => {
    await client.query("savepoint queue");

    try {
      await client.query(
        "select set_config('app.current_tenant_id', $1, true)",
        [tenant],
      );
      await client.query("set local role tenant_guard");
      const data = await task(client);
      await client.query("reset role");
      await client.query("release savepoint queue");

      return { data };
    } catch (error) {
      await client.query("rollback to savepoint queue");

      return failureSchema.parse(error);
    }
  };

const answerOf = async (
  client: Client,
  sql: string,
  values: readonly unknown[],
) => {
  const { rows } = await client.query(sql, [...values]);

  return z.array(z.object({ answer: z.json() })).parse(rows)[0]?.answer ?? null;
};

export const ask = (tenant: string, sql: string, values: readonly unknown[]) =>
  asQueue(tenant, async (client) => await answerOf(client, sql, values));

export const blockerOf = (tenant: string, type: string, id: string) =>
  ask(
    tenant,
    "select to_jsonb(tenant_guard.heavy_blocker($1, $2, $3)) as answer",
    [tenant, type, id],
  );

export const headOf = (tenant: string) =>
  ask(
    tenant,
    "select to_jsonb(w) as answer from tenant_guard.first_waiting_job($1) w",
    [tenant],
  );

const lastTurn = `${TURNS} t where t.job_id = $1 and t.turn_no = (select max(l.turn_no) from ${TURNS} l where l.job_id = $1)`;

export async function confirmableReversal(db: Client, world: RealWorld) {
  const { A } = world;
  const done = await finishedImport(world);
  await seedEffects(db, done.id, [
    { row: 2, effects: [wrote(personAt(1), "city")] },
  ]);
  const { revision } = await readImport(done, done.id);

  const { reversalId: id } = await preparing(world, done.id).publish(revision);

  const hold = async (client: Client) => {
    await client.query(
      `select from ${REVERSALS} where reversal_id = $1 for update`,
      [id],
    );
  };

  const store = async (client: Client) => {
    await client.query(
      `insert into ${LEDGER} (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
       select a.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_reversal', a.reversal_id::text,
              concat_ws('/', 'workflow-chunk/import_reversal', a.reversal_id, a.generation, a.next_chunk),
              jsonb_build_object('planRevision', a.generation, 'chunk', a.next_chunk, 'actorId', a.acting_profile)
         from ${REVERSALS} a where a.reversal_id = $1`,
      [id],
    );
  };

  const open = async (client: Client) =>
    await answerOf(
      client,
      `select to_jsonb(tenant_guard.open_job_turn(a)) as answer from ${REVERSALS} a where a.reversal_id = $1`,
      [id],
    );

  const begin = async (client: Client) =>
    await answerOf(
      client,
      `select to_jsonb(tenant_guard.start_job_turn(t)) as answer from ${lastTurn}`,
      [id],
    );

  const move = async (client: Client, changes: string) => {
    await client.query(
      `update ${REVERSALS} set version = version + 1, ${changes} where reversal_id = $1`,
      [id],
    );
  };

  const release = async (client: Client, code: string) => {
    await client.query(
      `select tenant_guard.release_job_turn(t, $2) from ${lastTurn}`,
      [id, code],
    );
  };

  const run = async (client: Client, changes: string) => {
    await hold(client);
    await move(
      client,
      `state = 'running', next_chunk = 1, last_progress_at = clock_timestamp(), ${changes}`,
    );
    await open(client);
    await store(client);

    return await begin(client);
  };

  return {
    id,
    importId: done.id,
    open: asQueue(A, open),
    begin: asQueue(A, async (client) => {
      await hold(client);

      return await begin(client);
    }),
    confirm: asQueue(
      A,
      async (client) =>
        await run(
          client,
          `generation = 2, confirmed_at = clock_timestamp(), confirmed_by = prepared_by,
           confirm_profile = prepare_profile, confirm_assignment = prepare_assignment`,
        ),
    ),
    resume: asQueue(
      A,
      async (client) =>
        await run(
          client,
          `generation = generation + 1, stopped_by = null, stop_requested_at = null, stopped_at = null,
           failed_at = null, cause = null`,
        ),
    ),
    stop: asQueue(A, async (client) => {
      await hold(client);
      await move(
        client,
        "state = 'stopping', stopped_by = acting_user, stop_requested_at = clock_timestamp(), cause = 'asked'",
      );
      await move(client, "state = 'stopped', stopped_at = clock_timestamp()");
      await release(client, "stopped");

      return "stopped";
    }),
    release: (code: string) =>
      asQueue(A, async (client) => {
        await hold(client);
        await release(client, code);

        return "released";
      }),
  };
}

export type Reversal = Awaited<ReturnType<typeof confirmableReversal>>;

export async function confirmableImport(
  world: RealWorld,
  s: Stage = stage(world),
  tenant = world.A,
) {
  const { id, revision } = await toReview({
    ...s,
    caller: () => s.caller(tenant),
  });

  return { id, confirm: confirm(world.staffOf(tenant), id, revision) };
}

const subjectOf = ({ data }: SentEvent) =>
  z
    .object({ subject: z.object({ type: z.string(), id: z.string() }) })
    .parse(data).subject;

export async function runImports(
  world: RealWorld,
  job: Parameters<typeof deliver>[1],
  box: ReturnType<typeof outbox>,
) {
  const others: ReturnType<typeof subjectOf>[] = [];

  while (box.events.length > 0) {
    for (const event of box.events.splice(0)) {
      const subject = subjectOf(event);

      if (subject.type === "import") {
        await deliver(world.work, job, box, event);
      } else {
        others.push(subject);
      }
    }
  }

  return others;
}

export function peopleWorker(world: RealWorld, s: Stage) {
  const job = createPeopleImportJob({
    owners: s.owners,
    access: s.ports.access,
    registry: REGISTRY,
  });

  const box = outbox();

  const keepImports = async () => {
    const imports = new Set(
      (await world.work.requests())
        .filter(({ subject_type: type }) => type === "import")
        .map(({ id }) => id),
    );

    const again = box.events.filter(({ data }) =>
      imports.has(z.string().parse(data.dispatchRequestId)),
    );

    box.events.splice(0, box.events.length, ...again);
  };

  const wake = async () => {
    await world.work.expireLeases();
    await scan(world, box);
    await recover(world.work, box);

    return await requestWaitingImports({
      client: clientOf(world.work),
      dispatcher: box.dispatcher,
    });
  };

  const handOver = async (event: SentEvent) => {
    try {
      await deliver(world.work, job, box, event);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== "workflow_chunk_paused"
      ) {
        throw error;
      }

      await deliver(world.work, job, box, event, CHUNK_RETRIES);
    }
  };

  const round = async () => {
    await wake();
    await keepImports();

    while (box.events.length > 0) {
      for (const event of box.events.splice(0)) {
        await handOver(event);
      }

      await keepImports();
    }
  };

  const written = async (id: string) => (await world.outcomes(id)).length;

  return { job, box, wake, round, written, whole: PEOPLE_IN_FILE };
}
