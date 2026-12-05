import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import {
  deleteUser,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
  type AuthMailEnv,
} from "./helpers/auth-mail";
import { coreMailFor, pressCoreLink } from "./helpers/auth-mail-core";
import { readBrowserStores } from "./helpers/browser-stores";
import { proveStaffPassword } from "./helpers/staff-proof";
import { withOwner } from "./helpers/request-scope-reads";
import { DOORWAY_HEADERS } from "../../packages/api/src/auth/doorway-page";

const env = readAuthMailEnv();
const ADMIN_PORT = Number(process.env.AUTH_MAIL_ADMIN_PORT || 3130);
const MISSIONARY_PORT = Number(process.env.AUTH_MAIL_MISSIONARY_PORT || 4100);
const ADMIN_ORIGIN = `http://localhost:${ADMIN_PORT}`;
const MISSIONARY_ORIGIN = `http://localhost:${MISSIONARY_PORT}`;
const NOT_MAILED = {
  do_not_contact:
    "The invitation was created, but no email was sent: a donor with this address asked your organization not to contact them. Revoke it, and invite again once that request is lifted.",
  suppressed:
    "The invitation was created, but no email was sent: mail to this address bounced, was reported as spam, or was blocked by your organization. Revoke it, and invite again once the address can receive mail.",
  unavailable:
    "The invitation was created, but we couldn’t confirm its email was sent. Revoke it and invite again in a few minutes.",
} as const;
const NOT_MAILED_TITLE = {
  do_not_contact: "Invitation not sent",
  suppressed: "Invitation not sent",
  unavailable: "Invitation created",
} as const;

type ProofPerson = {
  userId: string;
  email: string;
  password: string;
  name: string;
  membershipId?: string;
};

async function createConfirmedLogin(
  stack: AuthMailEnv,
  label: string,
): Promise<ProofPerson> {
  const email = uniqueTestEmail(`wp3c-${label}`);
  const password = `${label}-${randomUUID().slice(0, 8)}`;
  const last = `${label} ${randomUUID().slice(0, 4)}`;
  const res = await fetch(`${stack.supabaseUrl}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: stack.serviceRoleKey,
      Authorization: `Bearer ${stack.serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email,
      password,
      email_confirm: true,
      user_metadata: { first_name: "Invite", last_name: last },
    }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const { id: userId } = (await res.json()) as { id: string };
  return { userId, email, password, name: `Invite ${last}` };
}

async function signInOnOrigin(
  page: Page,
  origin: string,
  email: string,
  password: string,
  nextPath?: string,
) {
  const loginUrl = nextPath
    ? `${origin}/login?next=${encodeURIComponent(nextPath)}`
    : `${origin}/login`;
  const away = (url: URL) => !url.pathname.startsWith("/login");
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await page.goto(loginUrl);
      await waitForHydratedForm(page);
      await page.getByLabel("Email").fill(email, { timeout: 60_000 });
      await page
        .getByLabel("Password", { exact: true })
        .fill(password, { timeout: 60_000 });
      await page
        .getByRole("button", { name: "Sign in" })
        .click({ timeout: 60_000 });
      await page.waitForURL(away, { timeout: 60_000 });
      return;
    } catch {
      if (away(new URL(page.url()))) return;
    }
  }
  await expect(page).toHaveURL(away);
}

async function createInviteFromMembersScreen(
  page: Page,
  input: {
    email: string;
    role: "staff" | "missionary";
    reason: string;
  },
): Promise<void> {
  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Email address").fill(input.email);
  if (input.role === "missionary") {
    await dialog.getByLabel("Membership class").click();
    await page.getByRole("option", { name: "Missionary" }).click();
  }
  await dialog.getByLabel("Reason").fill(input.reason);
  const [inviteResponse] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        res.url().includes("/api/admin/members/invitations"),
      { timeout: 60_000 },
    ),
    dialog.getByRole("button", { name: "Create invitation" }).click(),
  ]);
  expect(inviteResponse.status()).toBe(201);
  const cacheControl = inviteResponse.headers()["cache-control"] ?? "";
  expect(cacheControl).toContain("private");
  expect(cacheControl).toContain("no-store");
  expect(inviteResponse.headers()["cdn-cache-control"]).toBe("no-store");
  expect(inviteResponse.headers()["vercel-cdn-cache-control"]).toBe("no-store");
  expect(inviteResponse.headers()["referrer-policy"]).toBe("no-referrer");
  const body = (await inviteResponse.json()) as Record<string, unknown>;
  expect(body.delivery).toBe("mailed");
  expect(body).not.toHaveProperty("invitePath");

  await expect(dialog.getByText("Invitation sent")).toBeVisible();
  await expect(
    page.getByText(
      `We’ve emailed ${input.email} a link to accept the invitation.`,
    ),
  ).toBeVisible();
  const shown = await dialog.innerHTML();
  expect(shown, "staff never see the link").not.toContain("/auth/link/");
  expect(shown).not.toContain("/invite/");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
}

async function linkStatus(stack: AuthMailEnv, path: string) {
  const selector = path.slice(path.lastIndexOf("/") + 1);
  return withOwner(stack, async (db) => {
    const { rows } = await db.query<{ status: string }>(
      "select status from public.protected_action_links where selector = $1",
      [selector],
    );
    return rows[0]?.status ?? null;
  });
}

test.describe("AL-2676 WP3c: Members screen, invitations, doorway, and role changes", () => {
  const tenantId = randomUUID();
  let adminUser: ProofPerson | null = null;
  let regularStaff: ProofPerson | null = null;
  let staffInvitee: ProofPerson | null = null;
  let missionaryInvitee: ProofPerson | null = null;
  let revokedInvitee: ProofPerson | null = null;
  let wrongTarget: ProofPerson | null = null;
  let reasonAdmin: ProofPerson | null = null;

  test.beforeAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") return;

    adminUser = await createConfirmedLogin(env, "admin");
    regularStaff = await createConfirmedLogin(env, "staff");
    staffInvitee = await createConfirmedLogin(env, "staff-invitee");
    missionaryInvitee = await createConfirmedLogin(env, "missionary-invitee");
    revokedInvitee = await createConfirmedLogin(env, "revoked-invitee");
    wrongTarget = await createConfirmedLogin(env, "wrong-target");
    reasonAdmin = await createConfirmedLogin(env, "reason-admin");

    await withOwner(env, async (db) => {
      await db.query("begin");
      try {
        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1, 'WP3c Members E2E Org', $2, 'active')",
          [tenantId, `wp3c-e2e-${tenantId.slice(0, 8)}`],
        );
        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [[adminUser!.userId, regularStaff!.userId]],
        );
        const insertedAdmin = await db.query<{ id: string }>(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           values ($1, $2, 'staff', 'development', true) returning id`,
          [adminUser!.userId, tenantId],
        );
        adminUser!.membershipId = insertedAdmin.rows[0]!.id;

        const insertedStaff = await db.query<{ id: string }>(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           values ($1, $2, 'staff', 'hr', false) returning id`,
          [regularStaff!.userId, tenantId],
        );
        regularStaff!.membershipId = insertedStaff.rows[0]!.id;
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });

    await warmUpRoutes(ADMIN_ORIGIN, [
      "/login",
      `/${tenantId}/settings/teams`,
      "/auth/link/warmup-selector",
    ]);
    await warmUpRoutes(MISSIONARY_ORIGIN, [
      "/login",
      "/auth/link/warmup-selector",
    ]);
  });

  const mail = coreMailFor(env, () =>
    test.info().project.name === "auth-mail-admin" && env?.dbUrl
      ? [tenantId]
      : [],
  );

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") return;
    const people = [
      adminUser,
      regularStaff,
      staffInvitee,
      missionaryInvitee,
      revokedInvitee,
      wrongTarget,
      reasonAdmin,
    ].filter((p): p is ProofPerson => p !== null);
    const ids = people.map((p) => p.userId);
    await withOwner(env, async (db) => {
      await db.query(
        "delete from public.protected_action_links where tenant_id = $1",
        [tenantId],
      );
      await db.query(
        "delete from public.membership_invitations where tenant_id = $1",
        [tenantId],
      );
      await db.query(
        "delete from authz.memberships where tenant_id = $1 or user_id = any($2::uuid[])",
        [tenantId, ids],
      );
      for (const table of [
        "email_events",
        "email_send_logs",
        "email_suppressions",
        "donors",
        "parties",
      ]) {
        await db.query(`delete from public.${table} where tenant_id = $1`, [
          tenantId,
        ]);
      }
      await db.query("delete from public.audit_logs where tenant_id = $1", [
        tenantId,
      ]);
      await db.query(
        "delete from private.staff_session_proofs where tenant_id = $1",
        [tenantId],
      );
      await db.query("delete from public.tenants where id = $1", [tenantId]);
    });
    for (const person of people) {
      await deleteUser(env, person.userId);
    }
  });

  test("covers admin invite mailed by the organization + scanner-safe Core doorway + staff and missionary acceptance + wrong account + read-only staff + revoke + self-demotion (AL-2671: base, a copied link)", async ({
    browser,
    page,
  }) => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "runs once on the admin project against both admin and missionary servers",
    );
    test.skip(
      !env?.dbUrl,
      "requires local Supabase stack (bun run test:e2e:auth-mail)",
    );
    const stack = env!;

    const adminConsoleLogs: string[] = [];
    page.on("console", (msg) => {
      adminConsoleLogs.push(msg.text());
    });

    await signInOnOrigin(
      page,
      ADMIN_ORIGIN,
      adminUser!.email,
      adminUser!.password,
    );
    const oldRouteResponse = await page.request.get(
      `${ADMIN_ORIGIN}/${tenantId}/admin/teams`,
      { maxRedirects: 0 },
    );
    expect(oldRouteResponse.status()).toBe(404);
    expect(oldRouteResponse.headers()["location"]).toBeUndefined();
    await page.goto(`${ADMIN_ORIGIN}/${tenantId}/admin/teams`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeVisible();

    const membersResponse = await page.goto(
      `${ADMIN_ORIGIN}/${tenantId}/settings/teams`,
    );
    expect(membersResponse?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: "Members" }),
    ).toBeVisible();
    await expect(page.getByText(adminUser!.email)).toBeVisible();
    await expect(page.getByText(regularStaff!.email)).toBeVisible();

    await proveStaffPassword(page, adminUser!.password);
    const invited = [
      { person: staffInvitee!, role: "staff" as const, origin: ADMIN_ORIGIN },
      {
        person: missionaryInvitee!,
        role: "missionary" as const,
        origin: MISSIONARY_ORIGIN,
      },
      { person: revokedInvitee!, role: "staff" as const, origin: ADMIN_ORIGIN },
      { person: wrongTarget!, role: "staff" as const, origin: ADMIN_ORIGIN },
    ];
    for (const { person, role } of invited) {
      await createInviteFromMembersScreen(page, {
        email: person.email,
        role,
        reason: `Browser ${role} invitation proof`,
      });
    }
    const [staffLink, missionaryLink, revokedLink, wrongLink] =
      await Promise.all(
        invited.map(async ({ person, origin }) => {
          const sent = await mail.link(person.email);
          expect(sent.subject).toMatch(/invit/i);
          expect(new URL(sent.link).origin, person.email).toBe(origin);
          return sent;
        }),
      );

    const issuedSecrets = [
      staffLink!,
      missionaryLink!,
      revokedLink!,
      wrongLink!,
    ].flatMap(({ link, path }) => [new URL(link).hash.slice(1), path]);

    const mailpitRes = await fetch(
      `${stack.mailUrl.replace(/\/$/, "")}/api/v1/messages`,
    );
    expect(mailpitRes.status).toBe(200);
    const mailpitBody = (await mailpitRes.json()) as {
      messages?: Array<{ To?: Array<{ Address?: string }> }>;
    };
    const inviteeEmails = new Set(
      invited.map(({ person }) => person.email.toLowerCase()),
    );
    const sentToInvitees = (mailpitBody.messages ?? []).filter((m) =>
      (m.To ?? []).some((to) =>
        inviteeEmails.has((to.Address ?? "").toLowerCase()),
      ),
    );
    expect(
      sentToInvitees,
      "the provider's own mail sends nothing",
    ).toHaveLength(0);

    const dbChecks = await withOwner(stack, async (db) => {
      const audits = await db.query<{ text: string }>(
        "select details::text as text from public.audit_logs where tenant_id = $1",
        [tenantId],
      );
      const invites = await db.query<{ text: string }>(
        "select to_jsonb(i)::text as text from public.membership_invitations as i where i.tenant_id = $1",
        [tenantId],
      );
      const links = await db.query<{ text: string }>(
        "select to_jsonb(l)::text as text from public.protected_action_links as l where l.tenant_id = $1",
        [tenantId],
      );
      return {
        auditBlob: audits.rows.map((r) => r.text).join("\n"),
        inviteBlob: invites.rows.map((r) => r.text).join("\n"),
        linkBlob: links.rows.map((r) => r.text).join("\n"),
      };
    });
    for (const secret of issuedSecrets.filter((_, i) => i % 2 === 0)) {
      expect(dbChecks.auditBlob).not.toContain(secret);
      expect(dbChecks.inviteBlob).not.toContain(secret);
      expect(dbChecks.linkBlob).not.toContain(secret);
    }

    await page.reload();
    await expect(
      page.getByRole("heading", { level: 1, name: "Members" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Revoke invitation for ${revokedInvitee!.email}`,
      }),
    ).toBeVisible();
    const reloadedHtml = await page.content();
    const stores = await page.evaluate(readBrowserStores);
    expect(stores.unreadable, "every browser store was read").toEqual([]);
    const clientStorage = JSON.stringify(stores);
    const consoleBlob = adminConsoleLogs.join("\n");
    for (const secret of issuedSecrets) {
      expect(reloadedHtml).not.toContain(secret);
      expect(clientStorage).not.toContain(secret);
      expect(consoleBlob).not.toContain(secret);
    }

    for (const sent of [staffLink!, missionaryLink!]) {
      const origin = new URL(sent.link).origin;
      for (const method of ["GET", "HEAD"] as const) {
        const res = await fetch(`${origin}${sent.path}`, {
          method,
          redirect: "manual",
        });
        expect(res.status, `${method} ${origin}${sent.path}`).toBe(200);
        for (const name of [
          "Cache-Control",
          "CDN-Cache-Control",
          "Vercel-CDN-Cache-Control",
          "Referrer-Policy",
        ])
          expect(res.headers.get(name), `${method} ${name}`).toBe(
            DOORWAY_HEADERS[name],
          );
      }
      expect(
        await linkStatus(stack, sent.path),
        "GET and HEAD change nothing",
      ).toBe("issued");
    }
    const statusAfterScan = await withOwner(stack, async (db) => {
      const { rows } = await db.query<{ status: string; accepted_at: unknown }>(
        "select status, accepted_at from public.membership_invitations where tenant_id = $1 and email_normalized = any($2::text[])",
        [
          tenantId,
          [staffInvitee!.email, missionaryInvitee!.email].map((e) =>
            e.toLowerCase(),
          ),
        ],
      );
      return rows;
    });
    expect(statusAfterScan).toHaveLength(2);
    for (const row of statusAfterScan) {
      expect(row.status).toBe("issued");
      expect(row.accepted_at).toBeNull();
    }

    await page
      .getByRole("button", {
        name: `Revoke invitation for ${revokedInvitee!.email}`,
      })
      .click();
    const revokeInvDialog = page.getByRole("dialog");
    await expect(revokeInvDialog).toBeVisible();
    await revokeInvDialog.getByLabel("Reason").fill("Withdrawn before use");
    await revokeInvDialog
      .getByRole("button", { name: "Revoke invitation" })
      .click();
    await expect(revokeInvDialog).toBeHidden();

    const wrongAccountCtx = await browser.newContext({ baseURL: ADMIN_ORIGIN });
    try {
      const wrongPage = await wrongAccountCtx.newPage();
      await signInOnOrigin(
        wrongPage,
        ADMIN_ORIGIN,
        regularStaff!.email,
        regularStaff!.password,
      );
      await pressCoreLink(wrongPage, wrongLink!.link, wrongLink!.path);
      await expect(
        wrongPage.getByRole("heading", {
          name: "Sign in to accept your invitation",
        }),
      ).toBeVisible();
      await expect(
        wrongPage.getByRole("button", { name: "Accept invitation" }),
      ).toHaveCount(0);
    } finally {
      await wrongAccountCtx.close();
    }

    for (const { person, sent, origin } of [
      { person: staffInvitee!, sent: staffLink!, origin: ADMIN_ORIGIN },
      {
        person: missionaryInvitee!,
        sent: missionaryLink!,
        origin: MISSIONARY_ORIGIN,
      },
    ]) {
      const acceptCtx = await browser.newContext({ baseURL: origin });
      try {
        const acceptPage = await acceptCtx.newPage();
        await signInOnOrigin(acceptPage, origin, person.email, person.password);
        expect(await pressCoreLink(acceptPage, sent.link, sent.path)).toBe(200);
        expect(new URL(acceptPage.url()).hash).toBe("");
        await expect(
          acceptPage.getByRole("heading", { name: "Accept your invitation" }),
        ).toBeVisible();
        await acceptPage
          .getByRole("button", { name: "Accept invitation" })
          .click();
        await expect(acceptPage).toHaveURL(new RegExp(`/${tenantId}`), {
          timeout: 120_000,
        });

        const replay = await acceptCtx.newPage();
        expect(await pressCoreLink(replay, sent.link, sent.path)).toBe(409);
      } finally {
        await acceptCtx.close();
      }
    }

    const revokedCtx = await browser.newContext({ baseURL: ADMIN_ORIGIN });
    try {
      const revokedPage = await revokedCtx.newPage();
      await signInOnOrigin(
        revokedPage,
        ADMIN_ORIGIN,
        revokedInvitee!.email,
        revokedInvitee!.password,
      );
      await revokedPage.goto(revokedLink!.link);
      for (const step of ["Continue", "Accept invitation"]) {
        const button = revokedPage.getByRole("button", { name: step });
        const refused = revokedPage.getByRole("heading", {
          name: /can’t be (used|accepted)/,
        });
        await expect(button.or(refused).first()).toBeVisible();
        if (await refused.isVisible()) break;
        await button.click();
      }
      await expect(
        revokedPage.getByRole("heading", { name: /can’t be (used|accepted)/ }),
      ).toBeVisible();
    } finally {
      await revokedCtx.close();
    }

    const createdMemberships = await withOwner(stack, async (db) => {
      const { rows } = await db.query<{
        user_id: string;
        role: string;
        staff_role: string | null;
      }>(
        "select user_id, role::text as role, staff_role::text as staff_role from authz.memberships where tenant_id = $1 and user_id = any($2::uuid[]) and is_active and revoked_at is null",
        [
          tenantId,
          [
            staffInvitee!.userId,
            missionaryInvitee!.userId,
            revokedInvitee!.userId,
            wrongTarget!.userId,
          ],
        ],
      );
      return rows;
    });
    expect(createdMemberships).toEqual(
      expect.arrayContaining([
        {
          user_id: staffInvitee!.userId,
          role: "staff",
          staff_role: "development",
        },
        {
          user_id: missionaryInvitee!.userId,
          role: "missionary",
          staff_role: null,
        },
      ]),
    );
    expect(createdMemberships).toHaveLength(2);

    const readOnlyCtx = await browser.newContext({ baseURL: ADMIN_ORIGIN });
    try {
      const staffPage = await readOnlyCtx.newPage();
      await signInOnOrigin(
        staffPage,
        ADMIN_ORIGIN,
        regularStaff!.email,
        regularStaff!.password,
      );
      await staffPage.goto(`${ADMIN_ORIGIN}/${tenantId}/settings/teams`);
      await expect(
        staffPage.getByRole("heading", { level: 1, name: "Members" }),
      ).toBeVisible();
      await expect(staffPage.getByText(adminUser!.email)).toBeVisible();
      await expect(staffPage.getByText("Read-only directory")).toBeVisible();
      await expect(
        staffPage.getByRole("button", { name: "Invite member" }),
      ).toHaveCount(0);
      await expect(
        staffPage.getByRole("button", { name: /change role/i }),
      ).toHaveCount(0);
      await expect(
        staffPage.getByRole("button", { name: /revoke/i }),
      ).toHaveCount(0);
      await expect(
        staffPage.getByRole("button", { name: "Give up admin" }),
      ).toHaveCount(0);

      const directStatuses = await staffPage.evaluate(
        async ({ tId, aId, targetId }) => {
          const headers = {
            "Content-Type": "application/json",
            "x-asym-tenant": tId,
            "x-asym-assignment": aId,
          };
          const inviteRes = await fetch("/api/admin/members/invitations", {
            method: "POST",
            credentials: "same-origin",
            headers,
            body: JSON.stringify({
              email: "blocked@example.test",
              role: "staff",
              staffRole: "hr",
              isTenantAdmin: false,
              reason: "Should be 403",
            }),
          });
          const roleRes = await fetch("/api/admin/members/role", {
            method: "POST",
            credentials: "same-origin",
            headers,
            body: JSON.stringify({
              membershipId: targetId,
              role: "staff",
              staffRole: "hr",
              isTenantAdmin: true,
              reason: "Should be 403",
              expectedUpdatedAt: new Date().toISOString(),
            }),
          });
          const revokeRes = await fetch("/api/admin/members/revoke", {
            method: "POST",
            credentials: "same-origin",
            headers,
            body: JSON.stringify({
              membershipId: targetId,
              reason: "Should be 403",
            }),
          });
          return [inviteRes.status, roleRes.status, revokeRes.status];
        },
        {
          tId: tenantId,
          aId: regularStaff!.membershipId!,
          targetId: adminUser!.membershipId!,
        },
      );
      expect(directStatuses).toEqual([403, 403, 403]);
    } finally {
      await readOnlyCtx.close();
    }

    await page.reload();
    await expect(
      page.getByRole("heading", { level: 1, name: "Members" }),
    ).toBeVisible();

    const adminRow = page.getByRole("row", {
      name: new RegExp(adminUser!.email),
    });
    await adminRow.getByRole("button", { name: "Give up admin" }).click();
    const lastAdminDialog = page.getByRole("dialog");
    await expect(lastAdminDialog).toBeVisible();
    await lastAdminDialog.getByLabel("Reason").fill("Try leaving zero admins");
    await lastAdminDialog
      .getByRole("button", { name: "Give up administrator role" })
      .click();
    await expect(lastAdminDialog.getByRole("alert")).toBeVisible();
    await lastAdminDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(lastAdminDialog).toBeHidden();

    const regularRow = page.getByRole("row", {
      name: new RegExp(regularStaff!.email),
    });
    await regularRow.getByRole("button", { name: /change role/i }).click();
    const promoteDialog = page.getByRole("dialog");
    await expect(promoteDialog).toBeVisible();
    await promoteDialog
      .getByRole("checkbox", { name: "Organization administrator" })
      .click();
    await promoteDialog.getByLabel("Reason").fill("Promote second admin");
    await promoteDialog.getByRole("button", { name: "Save role" }).click();
    await expect(promoteDialog).toBeHidden();

    await adminRow.getByRole("button", { name: "Give up admin" }).click();
    const selfDemoteDialog = page.getByRole("dialog");
    await expect(selfDemoteDialog).toBeVisible();
    await selfDemoteDialog
      .getByLabel("Reason")
      .fill("Hand off admin responsibility");
    await selfDemoteDialog
      .getByRole("button", { name: "Give up administrator role" })
      .click();
    await expect(selfDemoteDialog).toBeHidden();

    await page.reload();
    await expect(page.getByText("Read-only directory")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Invite member" }),
    ).toHaveCount(0);
  });

  test("says why an invitation was not mailed (a donor's request for no contact, a suppressed address, mail that could not be sent) and mails a new one once the request is lifted (AL-2681 P3b-2a)", async ({
    page,
  }) => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "runs once on the admin project",
    );
    test.skip(
      !env?.dbUrl,
      "requires local Supabase stack (bun run test:e2e:auth-mail)",
    );
    const stack = env!;
    const noContact = uniqueTestEmail("p3b2a-no-contact");
    const bounced = uniqueTestEmail("p3b2a-bounced");
    const failing = uniqueTestEmail("p3b2a-failing");
    const party = randomUUID();
    await withOwner(stack, async (db) => {
      await db.query(
        `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $2, 'staff', 'development', true)`,
        [reasonAdmin!.userId, tenantId],
      );
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'P3b-2a donor')",
        [party, tenantId],
      );
      await db.query(
        "insert into public.donors (tenant_id, party_id, name, email, do_not_contact) values ($1, $2, 'P3b-2a donor', $3, true)",
        [tenantId, party, noContact],
      );
      await db.query(
        "insert into public.email_suppressions (tenant_id, email, suppression_type, source) values ($1, $2, 'bounce', 'resend')",
        [tenantId, bounced],
      );
    });
    mail.stub().refuseTo.add(failing);

    await signInOnOrigin(
      page,
      ADMIN_ORIGIN,
      reasonAdmin!.email,
      reasonAdmin!.password,
    );
    await page.goto(`${ADMIN_ORIGIN}/${tenantId}/settings/teams`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Members" }),
    ).toBeVisible();
    await proveStaffPassword(page, reasonAdmin!.password);

    for (const [email, reason] of [
      [noContact, "do_not_contact"],
      [bounced, "suppressed"],
      [failing, "unavailable"],
    ] as const) {
      await page.getByRole("button", { name: "Invite member" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Email address").fill(email);
      await dialog.getByLabel("Reason").fill("Invitation with a reason");
      const [answer] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === "POST" &&
            res.url().includes("/api/admin/members/invitations"),
        ),
        dialog.getByRole("button", { name: "Create invitation" }).click(),
      ]);
      expect(answer.status(), reason).toBe(201);
      expect(await answer.json(), reason).toMatchObject({
        delivery: "not-mailed",
        reason,
      });
      await expect(
        dialog.getByText(NOT_MAILED_TITLE[reason], { exact: true }),
      ).toBeVisible();
      await expect(dialog.getByRole("alert")).toHaveText(NOT_MAILED[reason]);
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(dialog).toBeHidden();
    }
    expect(
      mail
        .stub()
        .sent.filter((sent) =>
          [noContact, bounced, failing].includes(sent.body.to[0]!),
        ),
    ).toEqual([]);

    const records = await withOwner(stack, (db) =>
      db.query<{
        text: string;
        status: string;
        error_code: string | null;
        recipient_kind: string;
        recipient_id: string;
      }>(
        "select to_jsonb(l)::text as text, l.status, l.error_code, l.recipient_kind, l.recipient_id from public.email_send_logs as l where l.tenant_id = $1 and l.purpose = 'auth_invitation' and l.recipient_id = $2 order by l.requested_at",
        [tenantId, reasonAdmin!.userId],
      ),
    );
    expect(records.rows.map(({ status }) => status)).toEqual([
      "suppressed",
      "suppressed",
      "failed",
    ]);
    expect(
      records.rows.slice(0, 2).map(({ error_code }) => error_code),
    ).toEqual(["do_not_contact", "suppressed"]);
    for (const row of records.rows) {
      expect(row.recipient_kind).toBe("typed");
      for (const address of [noContact, bounced, failing])
        expect(row.text).not.toContain(address);
    }

    await withOwner(stack, (db) =>
      db.query(
        "update public.donors set do_not_contact = false where tenant_id = $1 and party_id = $2",
        [tenantId, party],
      ),
    );
    await createInviteFromMembersScreen(page, {
      email: noContact,
      role: "staff",
      reason: "Invite again once the request is lifted",
    });
    expect((await mail.link(noContact)).subject).toMatch(/invit/i);

    await withOwner(stack, (db) =>
      db.query(
        "delete from authz.memberships where tenant_id = $1 and user_id = $2",
        [tenantId, reasonAdmin!.userId],
      ),
    );
  });
});
