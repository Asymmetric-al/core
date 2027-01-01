import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { execFile } from "node:child_process";
import type { ExecFileException } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";
import { afterDonorMoves } from "../issue-2674/harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./n5-2-signed-in-checkout-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const db = new Client({ connectionString: ADMIN_URL });
const tenant = randomUUID();
const returnedTenant = randomUUID();
const zone = "move.example.test";
const logins = Array.from({ length: 5 }, () => randomUUID()).toSorted();
const created = new Set<string>(logins);
const calls: string[] = [];

const applyFlags = [
  "--apply",
  "--actor",
  " Operator ",
  "--reason",
  " Migration ",
];

async function auditCount(organization: string = tenant) {
  const result = await db.query(
    "select 1 from public.audit_logs where tenant_id=$1 and action in ('donor_account_moved','donor_account_moved_back')",
    [organization],
  );

  return result.rowCount;
}

async function createSharedLogin(organization: string) {
  const original = randomUUID();
  created.add(original);
  await db.query(
    "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
    [original, `${original}@example.test`],
  );
  await db.query(
    "insert into authz.memberships(tenant_id,user_id,role,staff_role) values($1,$2,'donor',null),($1,$2,'staff','development')",
    [organization, original],
  );

  return original;
}

let address = "";
let origin = "";
let previous: string | null | undefined;
let response = 200;
let busy = false;

async function respond(request: IncomingMessage, reply: ServerResponse) {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }

  const body = z
    .object({
      id: z.string().optional(),
      email: z.string(),
      email_confirm: z.literal(true),
    })
    .strict()
    .parse(JSON.parse(Buffer.concat(chunks).toString()));

  const id = z.uuid().parse(body.id ?? request.url?.split("/").at(-1));
  calls.push(id);

  if (response !== 200) {
    reply
      .writeHead(response)
      .end(JSON.stringify({ error_code: "unexpected_failure" }));

    return;
  }

  if (busy) {
    busy = false;
    await db.query(
      "update auth.users set email_change='waiting@example.test' where id=$1",
      [logins[1]],
    );
  }

  if (body.id) {
    created.add(id);
    await db.query(
      "insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())",
      [id, body.email],
    );
  } else {
    await db.query("update auth.users set email=$2 where id=$1", [
      id,
      body.email,
    ]);
  }

  reply.end(JSON.stringify({ id, email: body.email }));
}

const server = createServer((request, reply) => {
  respond(request, reply).catch(() => {
    reply
      .writeHead(500)
      .end(JSON.stringify({ error_code: "unexpected_failure" }));
  });
});

async function run(
  args: string[],
  env: Record<string, string> = {},
  status = 0,
  organization: string = tenant,
) {
  const { output, code, errors } = await new Promise<{
    output: string;
    code: number | string | null | undefined;
    errors: string;
  }>((resolve) => {
    execFile(
      "bun",
      [
        "--no-env-file",
        "scripts/db/move-donor-accounts.mjs",
        "--tenant-id",
        organization,
        ...args,
      ],
      {
        encoding: "utf-8",
        timeout: 45_000,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          BACKFILL_DATABASE_URL: ADMIN_URL,
          DONOR_ACCOUNT_ZONE: zone,
          NEXT_PUBLIC_SUPABASE_URL: origin,
          SUPABASE_SECRET_KEY: "local-fixture",
          ...env,
        },
      },
      (error: ExecFileException | null, stdout: string, stderr: string) => {
        resolve({
          output: stdout,
          errors: stderr,
          code: error ? error.code : 0,
        });
      },
    );
  });

  expect(errors).toBe("");
  expect(output).toMatch(/^\{(?:"[a-z_]+":[0-9]+,?)+\}\n$/u);
  expect(code, output).toBe(status);

  return z.record(z.string(), z.number()).parse(JSON.parse(output));
}

describe.skipIf(!ADMIN_URL)("the donor account command", () => {
  beforeAll(async () => {
    await db.connect();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`;

    const prior = await db.query<{ account_zone: unknown }>(
      "select account_zone from private.core_surface_hosts where surface='donor_account'",
    );

    previous = z.string().nullish().parse(prior.rows[0]?.account_zone);
    await db.query(
      "insert into private.core_surface_hosts(surface,host,account_zone) values('donor_account','move.core.test',$1) on conflict(surface) do update set account_zone=$1",
      [zone],
    );
    await db.query(
      "insert into public.tenants(id,name,slug,status) values ($1,'Example',$2,'active')",
      [tenant, `org-${tenant}`],
    );

    const site = await db.query<{ label: unknown }>(
      "select label from private.donor_account_names where tenant_id=$1 and is_current",
      [tenant],
    );

    address = `${z.string().parse(site.rows[0]?.label)}.${zone}`;

    for (const id of logins) {
      await db.query(
        "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
        [id, `${id}@example.test`],
      );
      await db.query(
        "insert into authz.memberships(tenant_id,user_id,role) values($1,$2,'donor')",
        [tenant, id],
      );
    }

    await db.query(
      "insert into public.parties(id,tenant_id,display_name) values($1,$2,'Person')",
      [logins[0], tenant],
    );
    await db.query(
      "insert into public.donors(tenant_id,party_id,profile_id,name) values($1,$2,$2,'Person')",
      [tenant, logins[0]],
    );
    await db.query(
      "insert into public.account_links(tenant_id,party_id,user_id,linked_via) values($1,$2,$2,'account_claim')",
      [tenant, logins[0]],
    );
    await db.query(
      "insert into authz.memberships(tenant_id,user_id,role,staff_role) values ($1,$2,'staff','development')",
      [tenant, logins[0]],
    );
    await db.query(
      "update auth.users set email_confirmed_at=null where id=$1",
      [logins.at(-1)],
    );
  });

  afterAll(async () => {
    server.close();
    await removeTenantsAndLogins(db, {
      tenants: [tenant, returnedTenant],
      users: [...created],
    });

    await (previous === undefined
      ? db.query(
          "delete from private.core_surface_hosts where surface='donor_account'",
        )
      : db.query(
          "update private.core_surface_hosts set account_zone=$1 where surface='donor_account'",
          [previous],
        ));

    await db.end();
  });

  it("previews without provider calls or writes and rejects mismatched inputs", async () => {
    const apply = [...applyFlags, "--address", address];
    await expect(run(["--address", address])).resolves.toMatchObject({
      left: 5,
      completed: 0,
      no_mailbox: 1,
    });
    await expect(run(applyFlags, {}, 1)).resolves.toMatchObject({
      address_differs: 1,
    });
    await expect(
      run([...applyFlags, "--address", "wrong.example.test"], {}, 1),
    ).resolves.toMatchObject({ address_differs: 1 });
    await expect(
      run(apply, { DONOR_ACCOUNT_ZONE: "wrong.example.test" }, 1),
    ).resolves.toMatchObject({ zone_differs: 1 });
    await expect(
      run(apply, { NEXT_PUBLIC_SUPABASE_URL: "http://localhost:1" }, 1),
    ).resolves.toMatchObject({ provider_differs: 1 });
    await expect(
      run(apply, { SUPABASE_SECRET_KEY: "" }, 1),
    ).resolves.toMatchObject({ provider_differs: 1 });
    expect(calls).toEqual([]);
    await expect(
      db.query("select 1 from private.donor_logins where tenant_id=$1", [
        tenant,
      ]),
    ).resolves.toMatchObject({ rowCount: 0 });
  }, 60_000);

  it("reports an empty organization, a wrong setting and a refused database without inventing accounts", async () => {
    const absent = randomUUID();
    await expect(run([], {}, 1, absent)).resolves.toMatchObject({
      no_address: 1,
      left: 0,
      single: 0,
      several: 0,
      other_role: 0,
    });
    await expect(
      run([], { BACKFILL_DATABASE_URL: "invalid" }, 1),
    ).resolves.toMatchObject({ settings_refused: 1, database_refused: 0 });
    await expect(
      run(
        [],
        { BACKFILL_DATABASE_URL: "postgresql://postgres@127.0.0.1:1/none" },
        1,
      ),
    ).resolves.toMatchObject({ settings_refused: 0, database_refused: 1 });
  });

  it("preserves stale reservations in preview and clears them on apply before handling outages and changed accounts", async () => {
    const apply = [...applyFlags, "--address", address];
    calls.length = 0;
    const source = logins[2];
    await db.query(
      "select private.prepare_donor_move($1,$2,false,'Operator','Migration')",
      [tenant, source],
    );
    await db.query("update auth.users set email=$1 where id=$2", [
      `${randomUUID()}@example.test`,
      source,
    ]);

    const reservation = async () =>
      (
        await db.query<{ snapshot: string; version: string }>(
          "select to_jsonb(d)::text as snapshot, xmin::text as version from private.donor_logins d where tenant_id=$1 and move_source=$2",
          [tenant, source],
        )
      ).rows;

    const before = await reservation();
    expect(before).toHaveLength(1);
    await expect(run([])).resolves.toMatchObject({
      unfinished_move: 1,
      completed: 0,
      left: 5,
    });
    await expect(reservation()).resolves.toEqual(before);
    await expect(auditCount()).resolves.toBe(0);
    expect(calls).toHaveLength(0);

    response = 503;
    await expect(run(apply, {}, 1)).resolves.toMatchObject({
      stopped: 1,
      provider_unavailable: 1,
      left: 5,
    });
    expect(calls).toHaveLength(1);
    await expect(reservation()).resolves.toEqual([]);
    response = 422;
    calls.length = 0;
    await expect(run(apply, {}, 1)).resolves.toMatchObject({
      provider_refused: 3,
      changed: 3,
      stopped: 1,
    });
    expect(calls).toHaveLength(3);
    await expect(auditCount()).resolves.toBe(0);
    calls.length = 0;
    response = 200;
    busy = true;
    await expect(run(apply, {}, 1)).resolves.toMatchObject({
      changed: 1,
      completed: 3,
      no_mailbox: 1,
      left: 2,
    });
    expect(calls).toHaveLength(3);
    expect(calls).not.toContain(logins.at(-1));
    await expect(auditCount()).resolves.toBe(3);
    await expect(
      db.query("select profile_id from public.donors where tenant_id=$1", [
        tenant,
      ]),
    ).resolves.toMatchObject({ rows: [{ profile_id: calls[0] }] });
    await expect(run([...apply, "--back"])).resolves.toMatchObject({
      left: 0,
      completed: 3,
    });
    await expect(
      db.query("select profile_id from public.donors where tenant_id=$1", [
        tenant,
      ]),
    ).resolves.toMatchObject({ rows: [{ profile_id: logins[0] }] });
    await expect(auditCount()).resolves.toBe(6);
    await expect(
      db.query(
        "select 1 from public.audit_logs where tenant_id=$1 and action in ('donor_account_moved','donor_account_moved_back') and details->>'actor'='Operator' and details->>'reason'='Migration' and user_id is null",
        [tenant],
      ),
    ).resolves.toMatchObject({ rowCount: 6 });
    await expect(
      db.query(
        "select 1 from public.audit_logs where tenant_id=$1 and action in ('donor_account_moved','donor_account_moved_back') and resource_type='donor' and resource_id is null",
        [tenant],
      ),
    ).resolves.toMatchObject({ rowCount: 4 });
  }, 60_000);

  it("reapplies after the returned login is deleted during rollback", async () => {
    await db.query(
      "insert into public.tenants(id,name,slug,status) values ($1,'Returned',$2,'active')",
      [returnedTenant, `org-${returnedTenant}`],
    );

    const site = await db.query<{ label: unknown }>(
      "select label from private.donor_account_names where tenant_id=$1 and is_current",
      [returnedTenant],
    );

    const apply = [
      ...applyFlags,
      "--address",
      `${z.string().parse(site.rows[0]?.label)}.${zone}`,
    ];

    const command = (args: string[]) => run(args, {}, 0, returnedTenant);
    const original = await createSharedLogin(returnedTenant);
    await expect(command(apply)).resolves.toMatchObject({
      completed: 1,
      left: 0,
    });
    const target = z.uuid().parse(calls.at(-1));
    await expect(command([...apply, "--back"])).resolves.toMatchObject({
      completed: 1,
      left: 0,
    });

    const migrate = (name: string) =>
      db.query(
        readFileSync(
          new URL(
            `../../../../supabase/migrations/${name}.sql`,
            import.meta.url,
          ),
          "utf-8",
        ).replaceAll(/^(?:BEGIN|COMMIT);$/gmu, ""),
      );

    const up = "20270357366801_al2671_donor_account_move";
    const validate = "20270357366802_al2671_validate_donor_moves";
    await db.query("begin");

    try {
      await db.query(afterDonorMoves.back);
      await migrate(`rollback_${validate}`);
      await migrate(`rollback_${up}`);
      await db.query("delete from authz.memberships where user_id=$1", [
        original,
      ]);
      await db.query("delete from auth.users where id=$1", [original]);
      await migrate(up);
      await migrate(validate);
      await db.query(afterDonorMoves.forward);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }

    const before = calls.length;
    await expect(command([])).resolves.toMatchObject({ completed: 0, left: 0 });

    for (const args of [["--back"], [...apply, "--back"]]) {
      await expect(command(args)).resolves.toMatchObject({
        previous_login_deleted: 1,
        left: 1,
        completed: 0,
        stopped: 0,
      });
    }

    expect(calls).toHaveLength(before);
    await expect(
      db.query(
        "select d.user_id,d.move_target,d.move_source,d.moved_from,d.move_applied,m.is_active from private.donor_logins d join authz.memberships m using (tenant_id,user_id) where d.tenant_id=$1 and m.role='donor'",
        [returnedTenant],
      ),
    ).resolves.toMatchObject({
      rows: [
        {
          user_id: target,
          move_target: target,
          move_source: null,
          moved_from: null,
          move_applied: false,
          is_active: false,
        },
      ],
    });
    await expect(auditCount(returnedTenant)).resolves.toBe(2);
  }, 60_000);

  it("counts a deleted previous login as held on return", async () => {
    const original = await createSharedLogin(tenant);

    const step = z
      .object({ target_id: z.string(), address: z.string() })
      .parse(
        (
          await db.query(
            "select * from private.prepare_donor_move($1,$2,false,'Operator','Migration')",
            [tenant, original],
          )
        ).rows[0],
      );

    created.add(step.target_id);
    await db.query(
      "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
      [step.target_id, step.address],
    );
    await db.query(
      "select private.move_donor_account($1,$2,$3,'Operator','Migration')",
      [tenant, original, step.target_id],
    );
    await db.query("delete from authz.memberships where user_id=$1", [
      original,
    ]);
    await db.query("delete from auth.users where id=$1", [original]);
    const count = await auditCount();
    const before = calls.length;

    for (const args of [
      ["--back"],
      [...applyFlags, "--address", address, "--back"],
    ]) {
      await expect(run(args)).resolves.toMatchObject({
        previous_login_deleted: 1,
        left: 1,
        completed: 0,
        stopped: 0,
      });
    }

    expect(calls).toHaveLength(before);
    await expect(auditCount()).resolves.toBe(count);
  }, 60_000);
});
