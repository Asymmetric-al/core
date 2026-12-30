import { randomUUID } from "node:crypto";

import { DatabaseError } from "pg";
import type { Client } from "pg";

import { readColumn, readText } from "../../../fixtures/pg-results";
import { fixtureSessionId } from "../shared/provider-session";

const REQUESTED = new Set([
  "add_sealed_care_entry",
  "start_sealed_care_case",
  "start_sealed_care_emergency",
]);

export const PEOPLE = {
  LEAD: ["TA", "member_care", false, "Lee Lead"],
  COUN: ["TA", "member_care", false, "Cam Counselor"],
  OUT: ["TA", "member_care", false, "Ode Outsider"],
  SECOND: ["TA", "member_care", false, "Sol Second"],
  SELF: ["TA", "member_care", false, "Wyn Worker"],
  ADM: ["TA", "development", true, "Ari Admin"],
  UB: ["TB", "member_care", false, "Bo Bravo"],
} as const;

export type Person = keyof typeof PEOPLE;

export type FixtureIds = Record<string, string>;

export type Call = {
  schema?: "public" | "tenant_guard";
  proof?: boolean;
  tenant?: "TA" | "TB";
  assignment?: string;
  request?: string | null;
};

export type Answer = {
  code: string | null;
  message: string;
  hint: unknown;
  r: unknown;
};

export function fixture(): FixtureIds {
  const people = Object.keys(PEOPLE);

  const names = [
    "TA",
    "TB",
    "WORKER",
    "PLAIN",
    "WB",
    ...people,
    ...people.map((person) => `m${person}`),
  ];

  return Object.fromEntries(names.map((name) => [name, randomUUID()]));
}

export async function insertFixture(db: Client, id: FixtureIds) {
  for (const tenant of ["TA", "TB"]) {
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2899', 'acc2899-' || $1::uuid::text)",
      [id[tenant]],
    );
    await db.query(
      `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
       values ($1, $1, 'Entity', 'US', 'usd', 'Entity')`,
      [id[tenant]],
    );
  }

  for (const [person, [tenant, role, admin, name]] of Object.entries(PEOPLE)) {
    await db.query("insert into auth.users (id) values ($1)", [id[person]]);
    await db.query("delete from authz.memberships where user_id = $1", [
      id[person],
    ]);
    await db.query(
      "update public.profiles set display_name = $2 where user_id = $1",
      [id[person], name],
    );
    await db.query(
      `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
       values ($1, $2, $3, 'staff', $4, $5)`,
      [id[`m${person}`], id[person], id[tenant], role, admin],
    );
  }

  for (const [worker, tenant] of [
    ["WORKER", "TA"],
    ["PLAIN", "TA"],
    ["WB", "TB"],
  ] as const) {
    await db.query(
      "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Fixture')",
      [id[worker], id[tenant]],
    );
    await db.query(
      `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id)
       values ($1, $2, $2, $1)`,
      [id[worker], id[tenant]],
    );
  }

  await db.query(
    `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
     values ($1, $2, $3, 'account_claim')`,
    [id.TA, id.SELF, id.WORKER],
  );
}

export async function actAs(
  db: Client,
  id: FixtureIds,
  who: Person,
  opts: Call,
) {
  const user = readText(id[who]);
  const tenant = readText(id[opts.tenant ?? PEOPLE[who][0]]);
  const session = await fixtureSessionId(db, "authenticated", user, tenant);

  if (opts.proof === false) {
    await db.query(
      "delete from private.staff_session_proofs where session_id = $1",
      [session],
    );
  }

  await db.query("set local role authenticated");
  await db.query(
    `select set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true)`,
    [
      JSON.stringify({
        session_id: session,
        sub: user,
        role: "authenticated",
        aal: "aal1",
      }),
      JSON.stringify({
        "x-asym-tenant": tenant,
        "x-asym-assignment": opts.assignment ?? id[`m${who}`],
      }),
    ],
  );
}

export async function run(
  db: Client,
  id: FixtureIds,
  who: Person,
  fn: string,
  given: readonly unknown[],
  opts: Call = {},
): Promise<Answer> {
  const { request = randomUUID() } = opts;

  const args = REQUESTED.has(fn)
    ? [given[0], request, ...given.slice(1)]
    : given;

  await db.query("savepoint call");

  try {
    await actAs(db, id, who, opts);

    const all =
      opts.schema === "tenant_guard"
        ? [id[opts.tenant ?? PEOPLE[who][0]], ...args]
        : [...args];

    const result = await db.query(
      `select ${opts.schema ?? "public"}.${fn}(${all.map((_, index) => `$${index + 1}`).join(", ")}) as r`,
      all,
    );

    await db.query("reset role");
    await db.query(
      `select set_config('request.jwt.claims', '', true),
              set_config('request.headers', '', true),
              set_config('app.current_tenant_id', '', true)`,
    );
    await db.query("release savepoint call");

    return {
      code: null,
      message: "",
      hint: null,
      r: readColumn(result.rows[0], "r"),
    };
  } catch (error) {
    await db.query("rollback to savepoint call");

    if (!(error instanceof DatabaseError)) {
      throw error;
    }

    return {
      code: error.code ?? "?",
      message: error.message,
      hint: error.hint ?? null,
      r: null,
    };
  }
}
