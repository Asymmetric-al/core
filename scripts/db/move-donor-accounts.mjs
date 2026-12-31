import { parseArgs } from "node:util";
import {
  createReservedLogin,
  isAuthLinkKeyConfigured,
  setLoginAddress,
} from "../../packages/api/src/auth/auth-links.ts";
import { Client } from "pg";
import { z } from "zod";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { admitDatabase, UsageError } from "./backfill-donor-giving.mjs";

const id = z.string().regex(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u);

const auditText = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((value) => !/\p{Cc}/u.test(value));

const cases = ["single", "several", "other_role"];

const reasons = [
  "zone_unset",
  "no_address",
  "worker_party",
  "operator",
  "invited",
  "unfinished_move",
  "no_mailbox",
  "unfinished_link",
  "another_login",
  "previous_login_deleted",
  "open_address_change",
  "open_gift",
  "open_upload",
];

const candidates = z.array(
  z.object({
    source_id: id,
    kind: z.enum(cases),
    held: z.enum(reasons).nullable(),
  }),
);

const reservation = z.tuple([
  z.object({
    target_id: id,
    address: z.string().min(3),
    action: z.enum(["create", "change", "transfer"]),
  }),
]);

function checkProvider(databaseUrl) {
  const origin = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const project = process.env.BACKFILL_SUPABASE_PROJECT_REF?.trim();

  if (isLoopbackDatabaseUrl(databaseUrl)) {
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(origin)) {
      return false;
    }
  } else if (origin !== `https://${project}.supabase.co`) {
    return false;
  }

  return isAuthLinkKeyConfigured();
}

function changeLogin(step) {
  return step.action === "create"
    ? createReservedLogin(step.target_id, step.address)
    : setLoginAddress(step.target_id, step.address, true);
}

async function transfer(db, tenant, source, target, back, audit) {
  await db.query("BEGIN ISOLATION LEVEL READ COMMITTED");

  try {
    const result = back
      ? await db.query(
          "SELECT private.move_donor_account_back($1,$2,$3,$4) AS state",
          [tenant, source, audit.actor, audit.reason],
        )
      : await db.query(
          "SELECT private.move_donor_account($1,$2,$3,$4,$5) AS state",
          [tenant, source, target, audit.actor, audit.reason],
        );

    z.tuple([z.object({ state: z.literal(back ? "back" : "moved") })]).parse(
      result.rows,
    );

    if (source !== target) {
      const column = await db.query(
        "SELECT 1 FROM pg_attribute WHERE attrelid='public.donors'::regclass AND attname='profile_id' AND NOT attisdropped",
      );

      if (column.rowCount === 1) {
        await db.query(
          `UPDATE public.donors d SET profile_id=$3 FROM public.account_links a
          WHERE a.tenant_id=$1 AND a.user_id=$3 AND d.tenant_id=a.tenant_id
            AND d.party_id=a.party_id AND d.profile_id=$2`,
          [tenant, source, target],
        );
      }
    }

    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function readPlan(db, tenant, back) {
  const answer = await db.query(
    "SELECT * FROM private.donor_move_plan($1,$2) ORDER BY source_id",
    [tenant, back],
  );

  return candidates.parse(answer.rows);
}

function stop(counts, reason) {
  counts[reason] += 1;
  counts.stopped = 1;
}

async function moveOne(db, tenant, source, back, audit) {
  const answer = await db.query(
    "SELECT * FROM private.prepare_donor_move($1,$2,$3,$4,$5)",
    [tenant, source, back, audit.actor, audit.reason],
  );

  const [step] = reservation.parse(answer.rows);

  if (step.action !== "transfer") {
    const result = await changeLogin(step);

    if (result === "unavailable") {
      return "provider_unavailable";
    }

    if (result !== "changed") {
      const check = await db.query(
        `SELECT 1 FROM authz.memberships m JOIN private.donor_logins d ON d.tenant_id=m.tenant_id
         WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.is_active AND m.role='donor'
         AND CASE WHEN $3 THEN d.user_id=m.user_id AND d.moved_from=$4
                  ELSE d.move_source=m.user_id AND d.move_target=$4 AND d.moved_from IS NULL AND d.user_id IS NULL END`,
        [tenant, source, back, step.target_id],
      );

      return check.rowCount === 1 ? "provider_refused" : "provider_unavailable";
    }
  }

  await transfer(db, tenant, source, step.target_id, back, audit);

  return "completed";
}

async function applyPlan(db, tenant, back, plan, counts, audit) {
  let refused = 0;

  for (const row of plan) {
    if (row.held) {
      continue;
    }

    try {
      const result = await moveOne(db, tenant, row.source_id, back, audit);

      if (result === "provider_unavailable") {
        stop(counts, result);

        return;
      }

      counts[result] += 1;

      if (result === "provider_refused") {
        counts.changed += 1;
        refused += 1;

        if (refused >= 3) {
          counts.stopped = 1;

          return;
        }
      } else {
        refused = 0;
      }
    } catch (error) {
      if (
        ![
          "P0002",
          "P0001",
          "P0003",
          "40P01",
          "40001",
          "55P03",
          "57014",
          "23505",
          "23503",
          "23514",
        ].includes(error?.code)
      ) {
        throw error;
      }

      refused = 0;
      counts.changed += 1;
    }
  }
}

async function run(db, tenant, options, databaseUrl, counts) {
  const { back, apply, address } = options;

  const status = await db.query(
    `SELECT private.donor_move_site($1) AS problem,
    (SELECT account_zone FROM private.core_surface_hosts WHERE surface='donor_account') AS zone,
    (SELECT label FROM private.donor_account_names WHERE tenant_id=$1 AND is_current) AS label`,
    [tenant],
  );

  const [site] = z
    .tuple([
      z.object({
        problem: z.enum(["zone_unset", "no_address"]).nullable(),
        zone: z.string().nullable(),
        label: z.string().nullable(),
      }),
    ])
    .parse(status.rows);

  const blocked =
    site.problem ??
    (site.zone === process.env.DONOR_ACCOUNT_ZONE ? null : "zone_differs");

  if (apply && !blocked) {
    if (address?.length !== 1 || address[0] !== `${site.label}.${site.zone}`) {
      stop(counts, "address_differs");

      return;
    }

    if (!checkProvider(databaseUrl)) {
      stop(counts, "provider_differs");

      return;
    }

    await db.query("SELECT private.finish_donor_reservations($1,$2)", [
      tenant,
      back,
    ]);
  }

  const plan = await readPlan(db, tenant, back);
  counts.left = plan.length;

  for (const row of plan) {
    counts[row.kind] += 1;

    if (row.held) {
      counts[row.held] += 1;
    }
  }

  if (blocked) {
    counts[blocked] = Math.max(counts[blocked], 1);
    counts.stopped = 1;

    return;
  }

  if (!apply) {
    return;
  }

  try {
    await applyPlan(db, tenant, back, plan, counts, apply);
  } finally {
    counts.left = (await readPlan(db, tenant, back)).length;
  }
}

async function main() {
  const counts = Object.fromEntries(
    [
      ...cases,
      ...reasons,
      "changed",
      "address_differs",
      "zone_differs",
      "provider_differs",
      "provider_refused",
      "provider_unavailable",
      "settings_refused",
      "database_refused",
      "left",
      "completed",
      "stopped",
    ].map((key) => [key, 0]),
  );

  let db;
  let parsed = false;

  try {
    const { values } = parseArgs({
      options: {
        "tenant-id": { type: "string", multiple: true },
        actor: { type: "string", multiple: true },
        reason: { type: "string", multiple: true },
        address: { type: "string", multiple: true },
        back: { type: "boolean", default: false },
        apply: { type: "boolean", default: false },
      },
    });

    const [tenant] = z.tuple([id]).parse(values["tenant-id"]);

    const apply = values.apply
      ? {
          actor: z.tuple([auditText]).parse(values.actor)[0],
          reason: z.tuple([auditText]).parse(values.reason)[0],
        }
      : null;

    parsed = true;

    const databaseUrl = admitDatabase();

    db = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 10_000,
      lock_timeout: 5000,
      statement_timeout: 30_000,
    });
    await db.connect();
    await run(
      db,
      tenant,
      { back: values.back, address: values.address, apply },
      databaseUrl,
      counts,
    );
  } catch (error) {
    if (!parsed) {
      throw new Error("invalid command", { cause: error });
    }

    stop(
      counts,
      error instanceof UsageError ? "settings_refused" : "database_refused",
    );
  } finally {
    await db?.end();
  }

  process.stdout.write(`${JSON.stringify(counts)}\n`);

  return counts.stopped || Number(counts.changed > 0);
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch {
    process.stdout.write('{"stopped":1}\n');
    process.exitCode = 1;
  }
}
