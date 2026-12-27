import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  readBoolean,
  readCommand,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { expect } from "vitest";

export type Answer = ReturnType<typeof readCommand>;

export type Login = { user: string; email: string };

export type Link = { selector: string; verifier: Buffer; surface: string };

export type StoredLink = {
  status: string;
  landing_digest: Buffer | null;
  sealed_credential: Buffer | null;
  seal_version: number | null;
};

export const CORE = 0;

export type Surface = "staff" | "missionary" | "donor_account";

const DEFAULT_CORE_HOSTS: Record<Surface, string> = {
  staff: "app.asymmetric.al",
  missionary: "field.asymmetric.al",
  donor_account: "give.asymmetric.al",
};

function isSurface(value: string): value is Surface {
  return Object.hasOwn(DEFAULT_CORE_HOSTS, value);
}

export const digest = (text: string) =>
  createHash("sha256").update(text).digest();

export const newSelector = () => randomBytes(32).toString("base64url");

const hexDigest = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest("hex");

function bytesOf(value: unknown, column: string): Buffer | null {
  if (value === null) {
    return null;
  }

  if (Buffer.isBuffer(value)) {
    return value;
  }

  throw new TypeError(`${column} is not a byte column`);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

function storedLinkOf(value: unknown): StoredLink {
  if (value === undefined) {
    throw new TypeError("no stored link");
  }

  const row = readRow(value);

  if (!isString(row.status)) {
    throw new TypeError("status is not text");
  }

  if (row.seal_version !== null && !isNumber(row.seal_version)) {
    throw new TypeError("seal_version is not a number");
  }

  return {
    status: row.status,
    landing_digest: bytesOf(row.landing_digest, "landing_digest"),
    sealed_credential: bytesOf(row.sealed_credential, "sealed_credential"),
    seal_version: row.seal_version,
  };
}

export function compareStatus(left: unknown, right: unknown) {
  const a = String(left);
  const b = String(right);

  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

export function protectedLinkFixtures(adminUrl: string, label: string) {
  const admin = new Client({ connectionString: adminUrl });
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantC = randomUUID();
  const tenants = [tenantA, tenantB, tenantC];
  const hostA = `${label}-a-${tenantA.slice(0, 8)}.example.test`;
  const hostA2 = `${label}-a2-${tenantA.slice(0, 8)}.example.test`;
  const hostB = `${label}-b-${tenantB.slice(0, 8)}.example.test`;
  const hostC = `${label}-c-${tenantC.slice(0, 8)}.example.test`;
  const hostClaimed = `${label}-k-${tenantA.slice(0, 8)}.example.test`;
  const users: string[] = [];
  const windowKeys = new Set<string>();
  const leaseAccounts = new Set<string>();
  const g = { A: 0, A2: 0, B: 0, C: 0, claimed: 0 };
  const core: Record<Surface, string> = { ...DEFAULT_CORE_HOSTS };

  const sites = {
    [tenantA]: randomUUID(),
    [tenantB]: randomUUID(),
    [tenantC]: randomUUID(),
  };

  async function name(
    host: string,
    tenant: string,
    surfaces: string[],
    state: "claimed" | "ready" | "active",
    home: boolean,
  ): Promise<number> {
    const proofs =
      state === "claimed"
        ? ""
        : `, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at${state === "active" ? ", activation_proved_at" : ""}`;

    const values =
      state === "claimed"
        ? ""
        : `, now(), now(), now(), now()${state === "active" ? ", now()" : ""}`;

    const row = await admin.query(
      `insert into public.site_domains (host, tenant_id, surfaces, expected_project, control_proved_at${proofs})
       values ($1, $2, $3, 'donor', now()${values}) returning generation`,
      [host, tenant, surfaces],
    );

    if (home) {
      await admin.query(
        `insert into public.donor_portal_hosts (tenant_id, primary_domain) values ($1, $2)
         on conflict (tenant_id) do update set primary_domain = excluded.primary_domain`,
        [tenant, host],
      );
    }

    return Number(readRow(row.rows[0]).generation);
  }

  async function login(options: { confirmed?: boolean } = {}): Promise<Login> {
    const user = randomUUID();
    const email = `${label}-${user}@example.test`;
    await admin.query(
      `insert into auth.users (id, email, email_confirmed_at)
       values ($1, $2, case when $3 then now() end)`,
      [user, email, options.confirmed ?? true],
    );
    users.push(user);

    return { user, email };
  }

  async function member(
    who: Login,
    tenant: string = tenantA,
    live = true,
    role: "staff" | "donor" | "missionary" = "staff",
  ): Promise<Login> {
    await admin.query(
      `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active, revoked_at)
       values ($1, $2, $4::authz.membership_role,
               case when $4 = 'staff' then 'development'::authz.staff_role end,
               $3, case when $3 then null else now() end)`,
      [who.user, tenant, live, role],
    );

    return who;
  }

  const staff = async (tenant = tenantA) => await member(await login(), tenant);

  async function assignmentOf(
    who: Login,
    tenant: string = tenantA,
  ): Promise<string> {
    const { rows } = await admin.query(
      `select id from authz.memberships where user_id = $1 and tenant_id = $2
        order by is_active desc, created_at desc limit 1`,
      [who.user, tenant],
    );

    const id = readRows(rows)[0]?.id;

    return id === null || id === undefined ? randomUUID() : readText(id);
  }

  async function asService<T>(run: (c: Client) => Promise<T>) {
    const c = new Client({ connectionString: adminUrl });
    await c.connect();

    try {
      await c.query("set role service_role");

      return await run(c);
    } finally {
      await c.end().catch(() => undefined);
    }
  }

  const call = (sql: string, params: unknown[]) =>
    asService(async (c) => readCommand((await c.query(sql, params)).rows[0]));

  const callAdmission = (sql: string, params: unknown[]) =>
    asService(async (c) =>
      readBoolean(readRow((await c.query(sql, params)).rows[0]).r),
    );

  const callCode = (sql: string, params: unknown[]) =>
    asService(async (c) => {
      try {
        await c.query(sql, params);

        return null;
      } catch (error) {
        if (error === null || error === undefined) {
          throw new TypeError("Missing link query error", { cause: error });
        }

        const code = isRecord(error) ? error.code : undefined;

        return code ?? "unknown";
      }
    });

  async function issue(
    who: Login,
    options: {
      tenant?: string;
      site?: string;
      membership?: string;
      surface?: string;
      kind?: string;
      lifetime?: number;
      email?: string;
    } = {},
  ) {
    const surface = options.surface ?? "staff";

    const link: Link = {
      selector: newSelector(),
      verifier: randomBytes(32),
      surface,
    };

    const anchored = options.membership !== undefined;

    const answer = await call(
      `select public.${anchored ? "issue_membership_protected_link" : "issue_site_protected_link"}($1, $2, $3, $4, $5, $6, $7, $8, $9) as r`,
      [
        anchored
          ? options.membership
          : (options.site ?? sites[options.tenant ?? tenantA]),
        surface,
        options.kind ?? "recovery",
        who.user,
        options.email ?? who.email,
        link.selector,
        digest(`v:${link.verifier.toString("hex")}`),
        randomBytes(60),
        options.lifetime ?? 1800,
      ],
    );

    return { ...link, answer };
  }

  const redeem = (
    link: Link,
    generation: number,
    fresh: Buffer,
    options: { existing?: Buffer; verifier?: Buffer; surface?: string } = {},
  ) =>
    call("select public.redeem_protected_link($1, $2, $3, $4, $5, $6) as r", [
      link.selector,
      options.surface ?? link.surface,
      digest(`v:${(options.verifier ?? link.verifier).toString("hex")}`),
      generation,
      options.existing ?? null,
      fresh,
    ]);

  const landingCall =
    (fn: string) =>
    (
      link: Link,
      mine: Buffer,
      generation: number,
      extra: unknown[] = [],
      options: { selector?: string; surface?: string } = {},
    ) =>
      call(
        `select public.${fn}(${[1, 2, 3, 4, ...extra.map((_, i) => i + 5)].map((n) => `$${n}`).join(", ")}) as r`,
        [
          options.selector ?? link.selector,
          options.surface ?? link.surface,
          mine,
          generation,
          ...extra,
        ],
      );

  const seal = landingCall("seal_protected_landing");
  const read = landingCall("read_protected_landing");
  const open = landingCall("open_protected_landing");
  const confirm = landingCall("confirm_protected_landing");
  const consume = landingCall("consume_protected_landing");

  const landing = () => digest(randomUUID());

  const stored = async (link: Link): Promise<StoredLink> =>
    storedLinkOf(
      (
        await admin.query(
          "select status, landing_digest, sealed_credential, seal_version from public.protected_action_links where selector = $1",
          [link.selector],
        )
      ).rows[0],
    );

  const press = (
    link: Link,
    fresh: Buffer,
    options: {
      generation?: number;
      sealed?: Buffer | null;
      existing?: Buffer;
      surface?: string;
      verifier?: Buffer;
    } = {},
  ) =>
    call(
      "select public.press_protected_link($1, $2, $3, $4, $5, $6, $7) as r",
      [
        link.selector,
        options.surface ?? link.surface,
        digest(`v:${(options.verifier ?? link.verifier).toString("hex")}`),
        options.generation ?? CORE,
        options.existing ?? null,
        fresh,
        options.sealed ?? null,
      ],
    );

  async function issueInvitation(
    who: Login,
    invitationSelector: string,
    options: {
      surface?: Surface;
      lifetime?: number;
      email?: string;
      recipient?: string | null;
    } = {},
  ) {
    const surface = options.surface ?? "staff";

    const link: Link = {
      selector: newSelector(),
      verifier: randomBytes(32),
      surface,
    };

    const answer = await call(
      "select public.issue_invitation_link($1, $2, $3, $4, $5, $6, $7, $8) as r",
      [
        surface,
        options.recipient === undefined ? who.user : options.recipient,
        options.email ?? who.email,
        invitationSelector,
        link.selector,
        digest(`v:${link.verifier.toString("hex")}`),
        randomBytes(60),
        options.lifetime ?? 3600,
      ],
    );

    return { ...link, answer };
  }

  async function issueAddressChange(
    who: Login,
    newEmail: string,
    options: {
      tenant?: string;
      membership?: string;
      surface?: string;
      lifetime?: number;
      current?: string;
      deliverNew?: boolean;
      epoch?: number;
    } = {},
  ) {
    const epoch =
      options.epoch ??
      Number(
        readRow(
          (
            await asService((c) =>
              c.query("select public.login_link_epoch($1) as r", [who.user]),
            )
          ).rows[0],
        ).r,
      );

    const surface = options.surface ?? "staff";

    const current: Link = {
      selector: newSelector(),
      verifier: randomBytes(32),
      surface,
    };

    const fresh: Link = {
      selector: newSelector(),
      verifier: randomBytes(32),
      surface,
    };

    const params = [
      options.membership ?? (await assignmentOf(who, options.tenant)),
      surface,
      who.user,
      options.current ?? who.email,
      newEmail,
      current.selector,
      digest(`v:${current.verifier.toString("hex")}`),
      randomBytes(60),
      fresh.selector,
      digest(`v:${fresh.verifier.toString("hex")}`),
      randomBytes(60),
      options.lifetime ?? 3600,
      options.deliverNew ?? true,
      epoch,
    ];

    const answer = await call(
      `select public.issue_address_change(${params.map((_, i) => `$${i + 1}`).join(", ")}) as r`,
      params,
    );

    return { current, fresh, answer };
  }

  const recordChange = (
    link: Link,
    mine: Buffer,
    kind: "address_change_current" | "address_change_new",
    who: Login,
    generation = CORE,
  ) =>
    call("select public.record_address_change($1, $2, $3, $4, $5, $6) as r", [
      link.selector,
      link.surface,
      mine,
      generation,
      kind,
      who.user,
    ]);

  const finishChange = (
    link: Link,
    mine: Buffer,
    kind: "address_change_current" | "address_change_new",
    who: Login,
    request: string,
    applied: boolean,
  ) =>
    call(
      "select public.finish_address_change($1, $2, $3, $4, $5, $6, $7, $8) as r",
      [
        link.selector,
        link.surface,
        mine,
        CORE,
        kind,
        who.user,
        request,
        applied,
      ],
    );

  const admit = (
    tenant: string,
    email: string,
    surface: Surface = "staff",
    kind = "recovery",
  ) =>
    asService(async (c) =>
      readBoolean(
        readRow(
          (
            await c.query(
              "select public.admit_site_link_recipient($1, $2, $3, $4) as r",
              [sites[tenant] ?? randomUUID(), surface, kind, email],
            )
          ).rows[0],
        ).r,
      ),
    );

  async function redeemedAndSealed(who: Login) {
    const link = await issue(who);
    const mine = landing();
    expect(await redeem(link, CORE, mine)).toMatchObject({
      status: "redeemed",
    });
    const resealed = randomBytes(70);
    expect(await seal(link, mine, CORE, [resealed])).toEqual({
      status: "sealed",
    });

    return { link, mine, resealed };
  }

  async function invitation(
    email: string,
    role: "staff" | "missionary",
    options: {
      tenant?: string;
      status?: "issued" | "revoked";
      delivery?: "email" | "operator_handoff";
      expiresIn?: string;
      createdAgo?: string;
    } = {},
  ) {
    const { rows } = await admin.query(
      `insert into public.membership_invitations
         (tenant_id, email, role, staff_role, is_tenant_admin, purpose, delivery_mode,
          selector, verifier_digest, reason, created_at, expires_at, status, revoked_at)
       values ($1, $2, $3::authz.membership_role,
               case when $3 = 'staff' then 'development'::authz.staff_role end,
               $4 = 'operator_handoff',
               case when $4 = 'operator_handoff' then 'operator_admin_invite' else 'member_invite' end,
               $4, $5, $6, 'n4 2b fixture', now() - $7::interval, now() + $8::interval, $9,
               case when $9 = 'revoked' then now() end)
       returning selector`,
      [
        options.tenant ?? tenantA,
        email,
        role,
        options.delivery ?? "email",
        newSelector(),
        randomBytes(32),
        options.createdAgo ?? "0 seconds",
        options.expiresIn ?? "3 days",
        options.status ?? "issued",
      ],
    );

    return readText(readRow(rows[0]).selector);
  }

  const trackWindowKey = (key: string) => windowKeys.add(key.trim());

  const trackLeaseAccount = (account: string) =>
    leaseAccounts.add(account.trim().toLowerCase());

  async function setup() {
    await admin.connect();

    for (const [tenant, tag] of [
      [tenantA, "a"],
      [tenantB, "b"],
      [tenantC, "c"],
    ] as const) {
      await admin.query(
        `insert into public.tenants (id, name, slug) values ($1::uuid, $2, '${label}-' || $1::text)`,
        [tenant, `${label} ${tag}`],
      );
    }

    g.A = await name(
      hostA,
      tenantA,
      ["donor_account", "staff", "missionary"],
      "active",
      true,
    );
    g.A2 = await name(
      hostA2,
      tenantA,
      ["donor_account", "staff", "missionary"],
      "active",
      false,
    );
    g.B = await name(
      hostB,
      tenantB,
      ["donor_account", "staff"],
      "active",
      true,
    );
    g.C = await name(
      hostC,
      tenantC,
      ["donor_account", "staff", "missionary"],
      "ready",
      true,
    );
    g.claimed = await name(hostClaimed, tenantA, ["staff"], "claimed", false);

    for (const [tenant, site] of Object.entries(sites)) {
      await admin.query(
        "insert into public.sites (id, tenant_id, name) values ($1, $2, $3)",
        [site, tenant, `${label} entry`],
      );
      await admin.query(
        `insert into public.site_domains (host, tenant_id, site_id, surfaces, expected_project, control_proved_at,
                                          attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
         values ($1, $2, $3, array['website'], 'donor', now(), now(), now(), now(), now(), now())`,
        [`${label}-w-${tenant.slice(0, 8)}.example.test`, tenant, site],
      );
    }

    for (const [surface, host] of Object.entries(DEFAULT_CORE_HOSTS)) {
      await admin.query(
        "insert into private.core_surface_hosts (surface, host) values ($1, $2) on conflict (surface) do nothing",
        [surface, host],
      );
    }

    const mapped = await admin.query(
      "select surface, host from private.core_surface_hosts",
    );

    for (const row of readRows(mapped.rows)) {
      const surface = readText(row.surface);

      if (!isSurface(surface)) {
        throw new TypeError("Unexpected core surface");
      }

      core[surface] = readText(row.host);
    }
  }

  async function teardown() {
    try {
      await admin.query(
        "delete from private.link_issuance_windows where key_digest = any($1::text[])",
        [[...windowKeys].map(hexDigest)],
      );
      await admin.query(
        "delete from private.link_issuance_leases where account_digest = any($1::text[])",
        [[...leaseAccounts].map(hexDigest)],
      );
      await admin.query(
        "delete from public.protected_action_links where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await admin.query(
        "delete from private.login_link_epochs where user_id = any($1::uuid[])",
        [users],
      );
      await admin.query(
        "delete from authz.platform_operators where user_id = any($1::uuid[])",
        [users],
      );
      await admin.query(
        "delete from public.membership_invitations where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await admin.query(
        "delete from authz.memberships where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await admin.query(
        "delete from public.donor_portal_hosts where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await admin.query(
        "delete from public.site_domains where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await admin.query(
        "delete from public.sites where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await admin.query("delete from auth.users where id = any($1::uuid[])", [
        users,
      ]);
      await admin.query(
        "delete from public.audit_logs where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await admin.query(
        "delete from public.tenants where id = any($1::uuid[])",
        [tenants],
      );
    } finally {
      await admin.end();
    }
  }

  return {
    admin,
    tenantA,
    tenantB,
    tenantC,
    tenants,
    hostA,
    hostA2,
    hostB,
    hostC,
    hostClaimed,
    users,
    g,
    core,
    sites,
    assignmentOf,
    name,
    login,
    member,
    staff,
    asService,
    call,
    callAdmission,
    callCode,
    issue,
    redeem,
    seal,
    read,
    open,
    confirm,
    consume,
    landing,
    invitation,
    issueInvitation,
    issueAddressChange,
    recordChange,
    finishChange,
    press,
    stored,
    admit,
    redeemedAndSealed,
    trackWindowKey,
    trackLeaseAccount,
    setup,
    teardown,
  };
}
