import { fixtureSessionId } from "../shared/provider-session";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import type pg from "pg";

import type { Caller, Outcome } from "../issue-2674/harness";
import {
  readColumn,
  readInteger,
  readText,
  readBoolean,
} from "../../../fixtures/pg-results";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

export {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  type Caller,
  type Outcome,
} from "../issue-2674/harness";

function optionalPgText(value: unknown) {
  return value === null || value === undefined ? undefined : readText(value);
}

export function readPgFailure(error: unknown) {
  if (!isRecord(error)) {
    return {};
  }

  const { code, message, hint, detail, constraint, where } = error;

  return {
    code: optionalPgText(code),
    message: optionalPgText(message),
    hint: optionalPgText(hint),
    detail: optionalPgText(detail),
    where: optionalPgText(where),
    constraint: optionalPgText(constraint),
  };
}

export function readResponse(value: unknown) {
  if (!isRecord(value)) {
    throw new TypeError("Expected a JSON object in the response");
  }

  return value;
}

function isResponseText(value: unknown): value is string {
  return typeof value === "string";
}

export function readResponseText(value: unknown, key: string) {
  const field = readResponse(value)[key];

  if (!isResponseText(field)) {
    throw new TypeError(`Expected text in response field ${key}`);
  }

  return field;
}

export function readResponseRows(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.includes(undefined) ||
    !value.every(isRecord)
  ) {
    throw new TypeError("Expected JSON objects in the response");
  }

  return value;
}

export function fixtureSetting(value: string | undefined) {
  if (value === undefined) {
    throw new Error("Missing local Supabase fixture setting");
  }

  return value;
}

export function compareText(left: string, right: string) {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

export const MIG = "supabase/migrations";

export function migration(suffix: string) {
  const name = readdirSync(MIG).find(
    (f) => /^\d{14}_/.test(f) && f.endsWith(`${suffix}.sql`),
  );

  if (!name) {
    throw new Error(`no migration ends with ${suffix}.sql`);
  }

  return `${MIG}/${name}`;
}

export function preflight(file: string, tag: string) {
  const text = readFileSync(file, "utf-8");
  const start = text.indexOf(`DO $$\n-- preflight: ${tag}\n`);

  if (start === -1) {
    throw new Error(`${file} has no preflight "${tag}"`);
  }

  const end = text.indexOf("$$;", start + "DO $$".length);

  return text.slice(start, end + "$$;".length);
}

export function migrationLines(file: string, from: number, to: number) {
  return readFileSync(`${MIG}/${file}`, "utf-8")
    .split(/\r?\n/)
    .slice(from - 1, to)
    .join("\n");
}

export function downSql(file: string) {
  const text = readFileSync(file, "utf-8").replaceAll("\r\n", "\n");
  const start = text.indexOf("-- Down begins\n");
  const end = text.indexOf("-- Down ends\n");

  if (start === -1 || end < start) {
    throw new Error(`${file} has no Down block`);
  }

  return text
    .slice(start, end)
    .split(/\r?\n/)
    .filter((line) => line.startsWith("--   ") || line === "--")
    .map((line) => (line === "--" ? "" : line.slice("--   ".length)))
    .map((line) => {
      const include = /^\\lines (\d+)-(\d+) of (\S+)$/.exec(line);

      return include
        ? migrationLines(
            readText(include[3]),
            Number(include[1]),
            Number(include[2]),
          )
        : line;
    })
    .join("\n");
}

export function checkSql(file: string) {
  const text = readFileSync(file, "utf-8").replaceAll("\r\n", "\n");
  const start = text.indexOf("-- Check begins\n");
  const end = text.indexOf("-- Check ends\n");

  if (start === -1 || end < start) {
    throw new Error(`${file} has no Check block`);
  }

  return text
    .slice(start, end)
    .split(/\r?\n/)
    .filter((line) => line.startsWith("--   "))
    .map((line) => line.slice("--   ".length))
    .join("\n");
}

export const KEYS = [
  "TA",
  "TB",
  "UDA",
  "UDC",
  "UD2",
  "UM",
  "UM2",
  "US",
  "UBS",
  "mDA",
  "mDAB",
  "mDC",
  "mD2",
  "mM",
  "mMB",
  "mM2",
  "mS",
  "mBS",
  "pDA",
  "pDAB",
  "pDC",
  "pD2",
  "pMA",
  "pMB",
  "pM2",
  "dA",
  "dAB",
  "dC",
  "d2",
  "mA",
  "mB",
  "m2",
  "gA",
  "gC",
  "g2",
  "gB",
  "plA",
  "plC",
  "pl2",
  "plB",
  "aA",
  "aC",
  "a2",
  "aB",
  "fA",
  "fC",
  "f2",
  "fB",
  "pfA",
  "pfC",
  "pf2",
  "pfB",
] as const;

export type Ids = Record<(typeof KEYS)[number], string>;

export function fixtureIds(): Ids {
  return {
    TA: randomUUID(),
    TB: randomUUID(),
    UDA: randomUUID(),
    UDC: randomUUID(),
    UD2: randomUUID(),
    UM: randomUUID(),
    UM2: randomUUID(),
    US: randomUUID(),
    UBS: randomUUID(),
    mDA: randomUUID(),
    mDAB: randomUUID(),
    mDC: randomUUID(),
    mD2: randomUUID(),
    mM: randomUUID(),
    mMB: randomUUID(),
    mM2: randomUUID(),
    mS: randomUUID(),
    mBS: randomUUID(),
    pDA: randomUUID(),
    pDAB: randomUUID(),
    pDC: randomUUID(),
    pD2: randomUUID(),
    pMA: randomUUID(),
    pMB: randomUUID(),
    pM2: randomUUID(),
    dA: randomUUID(),
    dAB: randomUUID(),
    dC: randomUUID(),
    d2: randomUUID(),
    mA: randomUUID(),
    mB: randomUUID(),
    m2: randomUUID(),
    gA: randomUUID(),
    gC: randomUUID(),
    g2: randomUUID(),
    gB: randomUUID(),
    plA: randomUUID(),
    plC: randomUUID(),
    pl2: randomUUID(),
    plB: randomUUID(),
    aA: randomUUID(),
    aC: randomUUID(),
    a2: randomUUID(),
    aB: randomUUID(),
    fA: randomUUID(),
    fC: randomUUID(),
    f2: randomUUID(),
    fB: randomUUID(),
    pfA: randomUUID(),
    pfC: randomUUID(),
    pf2: randomUUID(),
    pfB: randomUUID(),
  };
}

export const USERS = ["UDA", "UDC", "UD2", "UM", "UM2", "US", "UBS"] as const;

export function fixtureSql(id: Ids) {
  const q = (k: keyof Ids) => `'${id[k]}'`;
  const users = USERS.map(q).join(", ");

  return `insert into public.tenants (id, name, slug) values (${q("TA")}, 'acc2678 A', 'acc2678-' || ${q("TA")}), (${q("TB")}, 'acc2678 B', 'acc2678-' || ${q("TB")});
    insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values (${q("TA")}, ${q("TA")}, 'A', 'US', 'usd', 'A'), (${q("TB")}, ${q("TB")}, 'B', 'US', 'usd', 'B');
    insert into auth.users (id, email, email_confirmed_at) select u, 'acc2678-' || u || '@example.test', now() from unnest(array[${users}]::uuid[]) u;
    delete from authz.memberships where user_id = any(array[${users}]::uuid[]);
    insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values
      (${q("mDA")}, ${q("UDA")}, ${q("TA")}, 'donor', null, true),
      (${q("mDAB")}, ${q("UDA")}, ${q("TB")}, 'donor', null, true),
      (${q("mDC")}, ${q("UDC")}, ${q("TA")}, 'donor', null, true),
      (${q("mD2")}, ${q("UD2")}, ${q("TA")}, 'donor', null, true),
      (${q("mM")}, ${q("UM")}, ${q("TA")}, 'missionary', null, true),
      (${q("mMB")}, ${q("UM")}, ${q("TB")}, 'missionary', null, true),
      (${q("mM2")}, ${q("UM2")}, ${q("TA")}, 'missionary', null, true),
      (${q("mS")}, ${q("US")}, ${q("TA")}, 'staff', 'development', true),
      (${q("mBS")}, ${q("UBS")}, ${q("TB")}, 'staff', 'development', true);
    insert into public.parties (id, tenant_id, display_name) values
      (${q("pDA")}, ${q("TA")}, 'Donor A'), (${q("pDAB")}, ${q("TB")}, 'Donor A in B'),
      (${q("pDC")}, ${q("TA")}, 'Claimed donor'), (${q("pD2")}, ${q("TA")}, 'Second donor'),
      (${q("pMA")}, ${q("TA")}, 'Missionary A'), (${q("pMB")}, ${q("TB")}, 'Missionary A in B'),
      (${q("pM2")}, ${q("TA")}, 'Second missionary');
    insert into public.donors (id, tenant_id, party_id, profile_id, name, email) values
      (${q("dA")}, ${q("TA")}, ${q("pDA")}, ${q("UDA")}, 'Donor A', 'acc2678-a-' || ${q("dA")} || '@example.test'),
      (${q("dAB")}, ${q("TB")}, ${q("pDAB")}, ${q("UDA")}, 'Donor A in B', 'acc2678-ab-' || ${q("dAB")} || '@example.test'),
      (${q("dC")}, ${q("TA")}, ${q("pDC")}, null, 'Claimed donor', 'acc2678-c-' || ${q("dC")} || '@example.test'),
      (${q("d2")}, ${q("TA")}, ${q("pD2")}, ${q("UD2")}, 'Second donor', 'acc2678-2-' || ${q("d2")} || '@example.test');
    insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values
      (${q("mA")}, ${q("TA")}, ${q("pMA")}, ${q("UM")}, ${q("TA")}),
      (${q("mB")}, ${q("TB")}, ${q("pMB")}, ${q("UM")}, ${q("TB")}),
      (${q("m2")}, ${q("TA")}, ${q("pM2")}, ${q("UM2")}, ${q("TA")});
    insert into public.account_links (tenant_id, user_id, party_id, linked_via) values
      (${q("TA")}, ${q("UDA")}, ${q("pDA")}, 'profile_backfill'),
      (${q("TB")}, ${q("UDA")}, ${q("pDAB")}, 'profile_backfill'),
      (${q("TA")}, ${q("UDC")}, ${q("pDC")}, 'account_claim'),
      (${q("TA")}, ${q("UD2")}, ${q("pD2")}, 'profile_backfill'),
      (${q("TA")}, ${q("UM")}, ${q("pMA")}, 'profile_backfill'),
      (${q("TB")}, ${q("UM")}, ${q("pMB")}, 'profile_backfill'),
      (${q("TA")}, ${q("UM2")}, ${q("pM2")}, 'profile_backfill');
    insert into public.donations (id, tenant_id, donor_id, missionary_id, amount) values
      (${q("gA")}, ${q("TA")}, ${q("dA")}, ${q("mA")}, 100),
      (${q("gC")}, ${q("TA")}, ${q("dC")}, ${q("m2")}, 200),
      (${q("g2")}, ${q("TA")}, ${q("d2")}, ${q("m2")}, 300),
      (${q("gB")}, ${q("TB")}, ${q("dAB")}, ${q("mB")}, 400);
    insert into public.donor_pledges (id, tenant_id, donor_id, missionary_id, amount) values
      (${q("plA")}, ${q("TA")}, ${q("dA")}, ${q("mA")}, 10),
      (${q("plC")}, ${q("TA")}, ${q("dC")}, ${q("m2")}, 20),
      (${q("pl2")}, ${q("TA")}, ${q("d2")}, ${q("m2")}, 30),
      (${q("plB")}, ${q("TB")}, ${q("dAB")}, ${q("mB")}, 40);
    insert into public.donor_activities (id, tenant_id, donor_id, type, title) values
      (${q("aA")}, ${q("TA")}, ${q("dA")}, 'note', 'A'),
      (${q("aC")}, ${q("TA")}, ${q("dC")}, 'note', 'C'),
      (${q("a2")}, ${q("TA")}, ${q("d2")}, 'note', '2'),
      (${q("aB")}, ${q("TB")}, ${q("dAB")}, 'note', 'B');
    insert into public.follows (id, tenant_id, donor_id, ministry_assignment_id) values
      (${q("fA")}, ${q("TA")}, ${q("dA")}, ${q("mA")}),
      (${q("fC")}, ${q("TA")}, ${q("dC")}, ${q("mA")}),
      (${q("f2")}, ${q("TA")}, ${q("d2")}, ${q("mA")}),
      (${q("fB")}, ${q("TB")}, ${q("dAB")}, ${q("mB")});
    insert into public.donor_feed_preferences (id, tenant_id, donor_id) values
      (${q("pfA")}, ${q("TA")}, ${q("dA")}),
      (${q("pfC")}, ${q("TA")}, ${q("dC")}),
      (${q("pf2")}, ${q("TA")}, ${q("d2")}),
      (${q("pfB")}, ${q("TB")}, ${q("dAB")});`;
}

export function caller(
  id: Ids,
  user: keyof Ids,
  membership: keyof Ids,
  tenant: keyof Ids,
) {
  return {
    sub: user,
    headers: {
      "x-asym-tenant": id[tenant],
      "x-asym-assignment": id[membership],
    },
  };
}

export function keepAs(db: pg.Client, id: Record<string, string>) {
  return async (role: string, who: Caller, sql: string): Promise<Outcome> => {
    await db.query("savepoint keep_as");

    try {
      const sessionId = await fixtureSessionId(
        db,
        role,
        who.sub ? id[who.sub] : null,
        who.headers?.["x-asym-tenant"],
      );

      await db.query(`set local role ${role}`);
      const sub = who.sub ? id[who.sub] : "";
      await db.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [
          who.sub
            ? JSON.stringify({
                session_id: sessionId,
                sub,
                role,
                aal: who.aal || undefined,
              })
            : "",
          who.headers ? JSON.stringify(who.headers) : "",
        ],
      );
      const r = await db.query<Outcome["rows"][number]>(sql);
      await db.query("reset role");
      await db.query(
        "select set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
      );
      await db.query("release savepoint keep_as");

      return {
        rows: r.rows,
        code: null,
        message: "",
      };
    } catch (error) {
      await db.query("rollback to savepoint keep_as");
      const err = readPgFailure(error);

      return {
        rows: [],
        code: err.code ?? "?",
        message: err.message ?? String(error),
      };
    }
  };
}

const BLOCKED =
  "select $2::int = any(pg_catalog.pg_blocking_pids($1::int)) as blocked";

const tick = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 25);
  });

export async function backendPid(client: pg.Client) {
  return readInteger(
    readColumn(
      (await client.query("select pg_catalog.pg_backend_pid() as pid")).rows[0],
      "pid",
    ),
  );
}

export async function waitsOn(
  observer: pg.Client,
  waiter: number,
  holder: number,
  ms = 10_000,
) {
  const end = Date.now() + ms;

  for (;;) {
    const r = await observer.query(BLOCKED, [waiter, holder]);

    if (readBoolean(readColumn(r.rows[0], "blocked"))) {
      return;
    }

    if (Date.now() > end) {
      throw new Error(
        `backend ${waiter} was never seen waiting on backend ${holder} within ${ms} ms`,
      );
    }

    await tick();
  }
}

export async function waitsOrSettles(
  observer: pg.Client,
  call: Promise<unknown>,
  waiter: number,
  holder: number,
  ms = 10_000,
) {
  let settled = false;
  void call.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const end = Date.now() + ms;

  for (;;) {
    if (settled) {
      return "settled" as const;
    }

    const r = await observer.query(BLOCKED, [waiter, holder]);

    if (readBoolean(readColumn(r.rows[0], "blocked"))) {
      return "waiting" as const;
    }

    if (Date.now() > end) {
      throw new Error(
        `backend ${waiter} neither waited on backend ${holder} nor settled within ${ms} ms`,
      );
    }

    await tick();
  }
}

export async function settlesWithoutWaiting<T>(
  observer: pg.Client,
  call: Promise<T>,
  waiter: number,
  holder: number,
  ms = 10_000,
) {
  let settled = false;

  const tracked = call.finally(() => {
    settled = true;
  });

  tracked.catch(() => undefined);
  const end = Date.now() + ms;

  for (;;) {
    if (settled) {
      return await tracked;
    }

    const r = await observer.query(BLOCKED, [waiter, holder]);

    if (readBoolean(readColumn(r.rows[0], "blocked"))) {
      throw new Error(`backend ${waiter} waited on backend ${holder}`);
    }

    if (Date.now() > end) {
      throw new Error(`backend ${waiter} did not settle within ${ms} ms`);
    }

    await tick();
  }
}
