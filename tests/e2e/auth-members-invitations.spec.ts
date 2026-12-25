import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  deleteUser,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailEnv } from "./helpers/auth-mail";
import { coreMailFor, pressCoreLink } from "./helpers/auth-mail-core";
import {
  dispatchedLink,
  invitationRecorder,
} from "./helpers/member-invitation-recorder";
import { readBrowserStores } from "./helpers/browser-stores";
import { proveStaffPassword } from "./helpers/staff-proof";
import { withOwner } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const ADMIN_PORT = Number(process.env.AUTH_MAIL_ADMIN_PORT || 3130);
const MISSIONARY_PORT = Number(process.env.AUTH_MAIL_MISSIONARY_PORT || 4100);
const ADMIN_ORIGIN = `http://localhost:${ADMIN_PORT}`;
const MISSIONARY_ORIGIN = `http://localhost:${MISSIONARY_PORT}`;

const ENROLLMENT_ORIGINS = {
  staff: ADMIN_ORIGIN,
  missionary: MISSIONARY_ORIGIN,
};

test.use({ trace: "off", screenshot: "off", video: "off" });

const createdUserSchema = z.object({ id: z.string() });

const queuedInviteSchema = z.looseObject({
  delivery: z.string(),
  invitation: z.object({ invitation_id: z.string() }),
});

const workerInviteSchema = z.object({
  delivery: z.string(),
  invitation: z.object({ invitationId: z.string() }),
});

const mailpitMessagesSchema = z.object({
  messages: z
    .array(
      z.object({
        To: z.array(z.object({ Address: z.string().optional() })).optional(),
      }),
    )
    .optional(),
});

const errorCodeSchema = z.object({ code: z.string() });

const sessionUserSchema = z.object({
  user: z.object({ email: z.string().nullable() }).nullable(),
});

const handoffInviteSchema = z.object({
  delivery: z.string(),
  handoffUrl: z.string(),
  invitation: z.object({ invitation_id: z.string() }),
});

function execBun(
  args: string[],
  envOverrides: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("bun", args, { env: envOverrides }, (failure, stdout) => {
      if (failure) {
        reject(failure instanceof Error ? failure : new Error(failure.message));
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

type ProofPerson = {
  userId: string;
  email: string;
  password: string;
  name: string;
  membershipId?: string;
};

type MemberProofPerson = ProofPerson & { membershipId: string };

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
  const { id: userId } = createdUserSchema.parse(await res.json());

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
      if (away(new URL(page.url()))) {
        return;
      }
    }
  }

  await expect(page).toHaveURL(away);
}

type ProofWorker = {
  assignmentId: string;
  partyId: string;
  name: string;
  location: string;
};

async function addWorker(
  stack: AuthMailEnv,
  tenantId: string,
): Promise<ProofWorker> {
  const tag = randomUUID().slice(0, 8);

  const worker = {
    assignmentId: randomUUID(),
    partyId: randomUUID(),
    name: `Worker Plover ${tag}`,
    location: `Field station ${tag}`,
  };

  await withOwner(stack, async (db) => {
    await db.query(
      `insert into public.legal_entities (tenant_id, name, legal_name, country_code, currency)
       select $1, 'WP3c Members E2E Org', 'WP3c Members E2E Org', 'US', 'usd'
        where not exists (select 1 from public.legal_entities where tenant_id = $1)`,
      [tenantId],
    );
    await db.query(
      "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
      [worker.partyId, tenantId, worker.name],
    );

    const added = await db.query(
      `insert into public.missionaries (id, tenant_id, profile_id, legal_entity_id, party_id, location)
       select $1, tenant_id, null, id, $2, $4 from public.legal_entities where tenant_id = $3 limit 1`,
      [worker.assignmentId, worker.partyId, tenantId, worker.location],
    );

    expect(added.rowCount).toBe(1);
  });

  return worker;
}

async function inviteMissionaryFromMembersScreen(
  page: Page,
  input: { email: string; worker: ProofWorker; reason: string },
): Promise<string> {
  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Email address").fill(input.email);
  await dialog.getByLabel("Membership class").click();
  await page.getByRole("option", { name: "Missionary" }).click();

  const picker = dialog.getByRole("combobox", { name: "Worker record" });
  await expect(picker).toHaveText("Choose a worker");
  await picker.click();
  await page
    .getByRole("combobox", { name: "Search workers by name or alias" })
    .fill(input.worker.name);
  await page
    .getByRole("option", { name: new RegExp(input.worker.name) })
    .click();
  await expect(picker).toHaveText(input.worker.name);
  await dialog.getByLabel("Reason").fill(input.reason);

  const [inviteResponse] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        /\/(?:members\/invitations|workers\/[^/]+\/invite)$/.test(
          new URL(res.url()).pathname,
        ),
      { timeout: 60_000 },
    ),
    dialog.getByRole("button", { name: "Create invitation" }).click(),
  ]);

  expect(new URL(inviteResponse.url()).pathname).toBe(
    `/api/admin/workers/${input.worker.assignmentId}/invite`,
  );
  expect(inviteResponse.status()).toBe(201);
  expect(inviteResponse.headers()["cache-control"]).toContain("no-store");
  expect(inviteResponse.headers()["referrer-policy"]).toBe("no-referrer");
  const body = workerInviteSchema.parse(await inviteResponse.json());
  expect(body.delivery).toBe("mailed");

  await expect(dialog.getByText("Invitation sent")).toBeVisible();
  await expect(
    dialog.getByText(
      `We’ve emailed ${input.email} a link to accept the invitation.`,
    ),
  ).toBeVisible();
  const shown = await dialog.innerHTML();
  expect(shown, "staff never see the link").not.toContain("/auth/link/");
  expect(shown).not.toContain("/invite/");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  return body.invitation.invitationId;
}

async function createInviteFromMembersScreen(
  page: Page,
  input: { email: string; reason: string },
): Promise<string> {
  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Email address").fill(input.email);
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
  const body = queuedInviteSchema.parse(await inviteResponse.json());
  expect(body.delivery).toBe("queued");
  expect(body).not.toHaveProperty("invitePath");

  await expect(dialog.getByText("Invitation queued")).toBeVisible();
  await expect(
    page.getByText(`Invitation email queued for ${input.email}.`),
  ).toBeVisible();
  const shown = await dialog.innerHTML();
  expect(shown, "staff never see the link").not.toContain("/auth/link/");
  expect(shown).not.toContain("/invite/");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  return body.invitation.invitation_id;
}

async function linkStatus(stack: AuthMailEnv, path: string) {
  const selector = path.slice(path.lastIndexOf("/") + 1);

  return await withOwner(stack, async (db) => {
    const { rows } = await db.query<{ status: string }>(
      "select status from public.protected_action_links where selector = $1",
      [selector],
    );

    return rows[0]?.status ?? null;
  });
}

async function verifyAcceptedLanding(
  stack: AuthMailEnv,
  acceptPage: Page,
  tenantId: string,
  originalTenant: string,
  person: ProofPerson,
  isStaffInvitee: boolean,
) {
  if (!isStaffInvitee) {
    await expect(acceptPage).toHaveURL(new RegExp(`/${tenantId}`));

    return;
  }

  await expect
    .poll(() =>
      withOwner(
        stack,
        async (db) =>
          (
            await db.query(
              "select id from authz.memberships where tenant_id=$1 and user_id=$2 and role='staff' and is_active and revoked_at is null",
              [tenantId, person.userId],
            )
          ).rowCount,
      ),
    )
    .toBe(1);
  await withOwner(stack, async (db) =>
    expect(
      (
        await db.query(
          "select is_tenant_admin from authz.memberships where tenant_id=$1 and user_id=$2 and is_active",
          [originalTenant, person.userId],
        )
      ).rows,
    ).toEqual([{ is_tenant_admin: true }]),
  );

  const session = await fetch(
    `${stack.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: {
        apikey: stack.anonKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: person.email,
        password: person.password,
      }),
    },
  );

  expect(session.status).toBe(200);
}

async function enrolledLoginId(stack: AuthMailEnv, email: string) {
  return await withOwner(stack, async (db) => {
    const { rows } = await db.query(
      "select id from auth.users where email=$1",
      [email],
    );

    return z.array(createdUserSchema).parse(rows)[0]?.id;
  });
}

async function advanceRevokedInvitationUntilRefused(revokedPage: Page) {
  for (const step of ["Continue", "Accept invitation"]) {
    const button = revokedPage.getByRole("button", { name: step });

    const refused = revokedPage.getByRole("heading", {
      name: /can’t be (used|accepted)/,
    });

    await expect(button.or(refused).first()).toBeVisible();

    if (await refused.isVisible()) {
      break;
    }

    await button.click();
  }
}

test("a private invitation offers sign-in only while the full link is present", async ({
  page,
}, testInfo) => {
  test.skip(
    !["auth-mail-admin", "auth-mail-missionary"].includes(
      testInfo.project.name,
    ),
    "only staff and missionaries have a private invitation page",
  );
  const path = `/invite/${randomUUID()}`;
  await page.goto(`${path}#${randomUUID()}`);
  const accept = page.getByRole("button", { name: "Accept invitation" });
  const signIn = page.getByRole("link", { name: /sign in/i });
  const feedback = page.getByRole("main").getByRole("alert");
  await expect(accept).toBeEnabled();
  expect(new URL(page.url()).hash).toBe("");
  await expect(page.getByText(/your signed-in account/i)).toHaveCount(0);
  await expect(signIn).toHaveAttribute(
    "href",
    `/login?next=${encodeURIComponent(path)}`,
  );

  await accept.press("Enter");
  await expect(feedback).toContainText(/reopen your full invitation link/i);
  await expect(signIn).toHaveAccessibleName("Sign in");

  await page.reload();
  await expect(feedback).toContainText(/invitation link is incomplete/i);
  await expect(accept).toBeDisabled();
  await expect(signIn).toHaveCount(0);
});

const PRIVATE_INVITATIONS = new Map([
  [
    "auth-mail-admin",
    { role: "staff", staffRole: "hr", tenantId: AUTH_MAIL_TENANT_ID } as const,
  ],
  [
    "auth-mail-missionary",
    { role: "missionary", tenantId: AUTH_MAIL_TENANT_ID } as const,
  ],
]);

function requirePrivateInvitationRun(
  projectName: string,
  baseURL: string | undefined,
) {
  const surface = PRIVATE_INVITATIONS.get(projectName);
  test.skip(
    !surface,
    "only staff and missionaries have a private invitation page",
  );
  test.skip(!env?.dbUrl, "requires local Supabase stack");

  if (!surface || !env || !baseURL) {
    throw new Error("Expected skipped private invitation context.");
  }

  return { surface, stack: env, originBaseURL: baseURL };
}

test("a private invitation opened by somebody signed in with another account is accepted after signing out there and signing in as the invited person, and its secret leaves the browser only then (AL-2671, FR-136)", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, stack, originBaseURL } = requirePrivateInvitationRun(
    testInfo.project.name,
    baseURL,
  );

  const { origin } = new URL(originBaseURL);
  const tenant = AUTH_MAIL_TENANT_ID;
  const selector = randomBytes(24).toString("hex");
  const verifier = randomBytes(32).toString("base64url");
  const invitationId = randomUUID();
  const path = `/invite/${selector}`;

  const digest = createHash("sha256")
    .update(`asym-membership-invitation:v1:${selector}:${verifier}`)
    .digest();

  const invited = await createConfirmedLogin(stack, "private-invitee");
  const otherEmail = uniqueTestEmail("private-other");
  const otherPassword = `other-${randomUUID().slice(0, 8)}`;

  const otherUserId = await createConfirmedUser(stack, {
    email: otherEmail,
    password: otherPassword,
    membership: surface,
  });

  const invitation = () =>
    withOwner(stack, async (db) => {
      const { rows } = await db.query<{
        status: string;
        accepted_by: string | null;
        touched: boolean;
      }>(
        `select status, accepted_by, updated_at <> created_at as touched
           from public.membership_invitations where id=$1`,
        [invitationId],
      );

      return rows[0];
    });

  const carriesTheSecret: string[] = [];
  page.context().on("request", (request) => {
    const sent = [
      request.url(),
      request.postData() ?? "",
      ...Object.values(request.headers()),
    ];

    if (sent.some((part) => part.includes(verifier))) {
      carriesTheSecret.push(new URL(request.url()).pathname);
    }
  });

  const expectTheSecretKept = async () => {
    expect(carriesTheSecret).toEqual([]);
    expect(page.url()).not.toContain(verifier);
    const stores = await page.evaluate(readBrowserStores);
    expect(stores.unreadable).toEqual([]);
    expect(JSON.stringify(stores)).not.toContain(verifier);
    expect(
      await page.evaluate(() => JSON.stringify(window.history.state)),
    ).not.toContain(verifier);
    expect(await invitation()).toEqual({
      status: "issued",
      accepted_by: null,
      touched: false,
    });
  };

  try {
    await withOwner(stack, (db) =>
      db.query(
        `insert into public.membership_invitations
           (id, tenant_id, email, role, staff_role, purpose, delivery_mode, selector, verifier_digest, reason, expires_at)
         values ($1, $2, $3, $4, $5, 'member_invite', 'email', $6, $7, 'FR-136 journey', now() + interval '1 hour')`,
        [
          invitationId,
          tenant,
          invited.email,
          surface.role,
          "staffRole" in surface ? surface.staffRole : null,
          selector,
          digest,
        ],
      ),
    );

    const accept = page.getByRole("button", { name: "Accept invitation" });

    const signOut = page.getByRole("button", {
      name: "Sign out and continue",
    });

    await signInOnOrigin(page, origin, otherEmail, otherPassword);
    await page.goto(`${path}#${verifier}`);
    await expect(accept).toBeEnabled();
    await expect(signOut).toBeEnabled();
    await expect(page.getByRole("link", { name: /sign in/i })).toHaveCount(0);
    await expectTheSecretKept();

    await signOut.press("Enter");
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/login" && url.searchParams.get("next") === path,
    );
    await expect(
      page
        .getByText("You signed out in this browser.")
        .filter({ visible: true }),
    ).toBeVisible();
    expect(
      (await page.context().cookies()).filter(
        ({ name }) =>
          name === "asym-session" || /^sb-.+-auth-token(\.\d+)?$/.test(name),
      ),
    ).toEqual([]);
    await expectTheSecretKept();

    await waitForHydratedForm(page);
    await page.getByLabel("Email").fill(invited.email);
    await page.getByLabel("Password", { exact: true }).fill(invited.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      /open the full link you received/i,
    );
    await expect(accept).toBeDisabled();
    await expectTheSecretKept();

    await page.goto("/login");
    await page.goto(`${path}#${verifier}`);
    await expect(accept).toBeEnabled();
    await accept.click();
    await expect(page).toHaveURL((url) => !url.pathname.startsWith("/invite"));
    expect(carriesTheSecret).toEqual(["/api/invitations/accept"]);
    expect(await invitation()).toMatchObject({
      status: "accepted",
      accepted_by: invited.userId,
    });
  } finally {
    await withOwner(stack, (db) =>
      db.query("delete from public.membership_invitations where id=$1", [
        invitationId,
      ]),
    );
    await deleteUser(stack, invited.userId);
    await deleteUser(stack, otherUserId);
  }
});

test.describe("AL-2676 WP3c: Members screen, invitations, doorway, and role changes", () => {
  const tenantId = randomUUID();
  const originalTenant = randomUUID();
  const enrollmentEmails: string[] = [];

  type SuiteState = {
    stack: AuthMailEnv;
    recorder: Awaited<ReturnType<typeof invitationRecorder>>;
    adminUser: MemberProofPerson;
    regularStaff: MemberProofPerson;
    staffInvitee: ProofPerson;
    missionaryInvitee: ProofPerson;
    revokedInvitee: ProofPerson;
    wrongTarget: ProofPerson;
    switchInvitee: ProofPerson;
    reasonAdmin: ProofPerson;
    enrollmentAdmin: ProofPerson;
  };

  let state: SuiteState | null = null;
  let partialPeople: ProofPerson[] = [];

  function requireState(): SuiteState {
    if (!state) {
      throw new Error(
        "Members invitation suite fixtures were not initialized.",
      );
    }

    return state;
  }

  test.beforeAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    const createdAdmin = await createConfirmedLogin(env, "admin");
    const createdStaff = await createConfirmedLogin(env, "staff");
    const staffInvitee = await createConfirmedLogin(env, "staff-invitee");

    const missionaryInvitee = await createConfirmedLogin(
      env,
      "missionary-invitee",
    );

    const revokedInvitee = await createConfirmedLogin(env, "revoked-invitee");
    const wrongTarget = await createConfirmedLogin(env, "wrong-target");
    const switchInvitee = await createConfirmedLogin(env, "switch-invitee");
    const reasonAdmin = await createConfirmedLogin(env, "reason-admin");
    const enrollmentAdmin = await createConfirmedLogin(env, "enrollment-admin");

    partialPeople = [
      createdAdmin,
      createdStaff,
      staffInvitee,
      missionaryInvitee,
      revokedInvitee,
      wrongTarget,
      switchInvitee,
      reasonAdmin,
      enrollmentAdmin,
    ];

    const membershipIds = await withOwner(env, async (db) => {
      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1, 'WP3c Members E2E Org', $2, 'active')",
          [tenantId, `wp3c-e2e-${tenantId.slice(0, 8)}`],
        );
        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [[createdAdmin.userId, createdStaff.userId]],
        );

        const insertedAdmin = await db.query<{ id: string }>(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           values ($1, $2, 'staff', 'development', true) returning id`,
          [createdAdmin.userId, tenantId],
        );

        const adminMembershipId = insertedAdmin.rows[0]?.id;

        if (!adminMembershipId) {
          throw new Error("Expected admin membership insert to return an id.");
        }

        const insertedStaff = await db.query<{ id: string }>(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           values ($1, $2, 'staff', 'hr', false) returning id`,
          [createdStaff.userId, tenantId],
        );

        const staffMembershipId = insertedStaff.rows[0]?.id;

        if (!staffMembershipId) {
          throw new Error("Expected staff membership insert to return an id.");
        }

        await db.query(
          "insert into public.tenants(id,name,slug,status) values($1,'Original organization',$2,'active')",
          [originalTenant, `origin-${originalTenant}`],
        );
        await db.query(
          "insert into authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin) values($1,$2,'staff','hr',true)",
          [staffInvitee.userId, originalTenant],
        );
        await db.query("commit");

        return { adminMembershipId, staffMembershipId };
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });

    await warmUpRoutes(ADMIN_ORIGIN, [
      "/login",
      `/${tenantId}/settings/teams`,
      "/api/admin/workers",
      "/auth/link/warmup-selector",
    ]);
    await warmUpRoutes(MISSIONARY_ORIGIN, [
      "/login",
      `/${tenantId}/profile`,
      "/auth/link/warmup-selector",
    ]);
    const recorder = await invitationRecorder();
    state = {
      stack: env,
      recorder,
      adminUser: {
        ...createdAdmin,
        membershipId: membershipIds.adminMembershipId,
      },
      regularStaff: {
        ...createdStaff,
        membershipId: membershipIds.staffMembershipId,
      },
      staffInvitee,
      missionaryInvitee,
      revokedInvitee,
      wrongTarget,
      switchInvitee,
      reasonAdmin,
      enrollmentAdmin,
    };
  });

  const mail = coreMailFor(env, () =>
    test.info().project.name === "auth-mail-admin" && env?.dbUrl
      ? [tenantId]
      : [],
  );

  const dispatchStatus = (id: string) =>
    withOwner(requireState().stack, async (db) => {
      const { rows } = await db.query<{ status: string }>(
        "select status from public.workflow_dispatch_requests where tenant_id=$1 and subject_id=$2 and workflow_name='membership/invitation.requested'",
        [tenantId, id],
      );

      return rows[0]?.status;
    });

  async function deliverQueued(id: string, uncertain = false) {
    const { recorder } = requireState();
    await expect.poll(() => recorder.events.has(id)).toBe(true);
    const event = recorder.events.get(id);

    if (!event) {
      throw new Error(`Missing queued invitation event for ${id}.`);
    }

    expect(event.data).toEqual({
      tenantId,
      schemaVersion: 1,
      workflowName: "membership/invitation.requested",
      subject: { type: "membership_invitation", id },
      dispatchRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    await expect
      .poll(() => dispatchStatus(id), {
        message: "Core records the dispatch after the event is accepted",
      })
      .toBe("dispatched");

    const run = async () => {
      try {
        return await execBun(
          [
            "tests/e2e/helpers/consume-member-invitation.ts",
            event.id,
            JSON.stringify(event.data),
          ],
          {
            ...process.env,
            SKIP_ENV_VALIDATION: "1",
            RESEND_BASE_URL: uncertain
              ? recorder.origin
              : `http://localhost:${process.env.AUTH_MAIL_MAIL_PORT || 3199}`,
            RESEND_ENCRYPTION_KEY: process.env.AUTH_MAIL_RESEND_ENCRYPTION_KEY,
            CORE_SERVE_UNDER_PATHS: "0",
          },
        );
      } catch (error) {
        throw new Error("Local invitation consumer failed.", { cause: error });
      }
    };

    const first = await run();
    expect(await run()).toBe(first);

    return first;
  }

  async function inviteAndDeliver(
    page: Page,
    role: "staff" | "missionary",
    invitation: { email: string; reason: string },
  ) {
    if (role === "missionary") {
      const worker = await addWorker(requireState().stack, tenantId);
      await inviteMissionaryFromMembersScreen(page, { ...invitation, worker });

      return;
    }

    const invitationId = await createInviteFromMembersScreen(page, invitation);
    expect(await deliverQueued(invitationId)).toBe("sent");
  }

  async function invitationMail(role: "staff" | "missionary", email: string) {
    return await (role === "missionary"
      ? mail.link(email)
      : dispatchedLink(mail, email));
  }

  async function removeProofRecords() {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    const people = partialPeople;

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
        "account_links",
        "missionaries",
        "legal_entities",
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
      await db.query(
        "delete from public.workflow_dispatch_requests where tenant_id=$1",
        [tenantId],
      );
      await db.query(
        "delete from public.workflow_work_claims where tenant_id=$1",
        [tenantId],
      );
      await db.query("delete from public.tenants where id = any($1::uuid[])", [
        [tenantId, originalTenant],
      ]);
    });

    for (const email of enrollmentEmails) {
      const id = await enrolledLoginId(env, email);

      if (id !== undefined) {
        await deleteUser(env, id);
      }
    }

    for (const person of people) {
      await deleteUser(env, person.userId);
    }
  }

  test.afterAll(async () => {
    try {
      await state?.recorder.close();
    } finally {
      await removeProofRecords();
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

    const {
      stack,
      adminUser,
      regularStaff,
      staffInvitee,
      missionaryInvitee,
      revokedInvitee,
      wrongTarget,
      switchInvitee,
    } = requireState();

    const adminConsoleLogs: string[] = [];
    page.on("console", (msg) => {
      adminConsoleLogs.push(msg.text());
    });

    await signInOnOrigin(
      page,
      ADMIN_ORIGIN,
      adminUser.email,
      adminUser.password,
    );

    const oldRouteResponse = await page.request.get(
      `${ADMIN_ORIGIN}/${tenantId}/admin/teams`,
      { maxRedirects: 0 },
    );

    expect(oldRouteResponse.status()).toBe(404);
    expect(oldRouteResponse.headers().location).toBeUndefined();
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
    await expect(page.getByText(adminUser.email)).toBeVisible();
    await expect(page.getByText(regularStaff.email)).toBeVisible();

    await proveStaffPassword(page, adminUser.password);

    const invited = [
      { person: staffInvitee, role: "staff" as const, origin: ADMIN_ORIGIN },
      {
        person: missionaryInvitee,
        role: "missionary" as const,
        origin: MISSIONARY_ORIGIN,
      },
      { person: revokedInvitee, role: "staff" as const, origin: ADMIN_ORIGIN },
      { person: wrongTarget, role: "staff" as const, origin: ADMIN_ORIGIN },
      { person: switchInvitee, role: "staff" as const, origin: ADMIN_ORIGIN },
    ] as const;

    for (const { person, role } of invited) {
      await inviteAndDeliver(page, role, {
        email: person.email,
        reason: `Browser ${role} invitation proof`,
      });
    }

    const readLinkFor = async (entry: (typeof invited)[number]) => {
      const sent = await invitationMail(entry.role, entry.person.email);
      expect(sent.subject).toMatch(/invit/i);
      expect(new URL(sent.link).origin, entry.person.email).toBe(entry.origin);

      return sent;
    };

    const [staffLink, missionaryLink, revokedLink, wrongLink, switchLink] =
      await Promise.all([
        readLinkFor(invited[0]),
        readLinkFor(invited[1]),
        readLinkFor(invited[2]),
        readLinkFor(invited[3]),
        readLinkFor(invited[4]),
      ]);

    const issuedSecrets = [
      staffLink,
      missionaryLink,
      revokedLink,
      wrongLink,
      switchLink,
    ].flatMap(({ link, path }) => [
      new URL(link).hash.slice("#v1.".length),
      path,
    ]);

    const mailpitRes = await fetch(
      `${stack.mailUrl.replace(/\/$/, "")}/api/v1/messages`,
    );

    expect(mailpitRes.status).toBe(200);

    const mailpitBody = mailpitMessagesSchema.parse(await mailpitRes.json());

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

      const dispatches = await db.query<{ text: string }>(
        "select to_jsonb(r)::text as text from public.workflow_dispatch_requests r where r.tenant_id=$1",
        [tenantId],
      );

      const mailLogs = await db.query<{ text: string }>(
        "select to_jsonb(l)::text as text from public.email_send_logs l where l.tenant_id=$1",
        [tenantId],
      );

      return {
        dispatches: dispatches.rows.map((r) => r.text).join(""),
        mailLogs: mailLogs.rows.map((r) => r.text).join(""),
        auditBlob: audits.rows.map((r) => r.text).join("\n"),
        inviteBlob: invites.rows.map((r) => r.text).join("\n"),
        linkBlob: links.rows.map((r) => r.text).join("\n"),
      };
    });

    for (const secret of issuedSecrets.filter((_, i) => i % 2 === 0)) {
      expect(
        Object.values(dbChecks).some((text) => text.includes(secret)),
      ).toBe(false);
    }

    await page.reload();
    await expect(
      page.getByRole("heading", { level: 1, name: "Members" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Revoke invitation for ${revokedInvitee.email}`,
      }),
    ).toBeVisible();
    const reloadedHtml = await page.content();
    const stores = await page.evaluate(readBrowserStores);
    expect(stores.unreadable, "every browser store was read").toEqual([]);
    const clientStorage = JSON.stringify(stores);
    const consoleBlob = adminConsoleLogs.join("\n");

    const placesWithSecret = Object.entries({
      page: reloadedHtml,
      storage: clientStorage,
      console: consoleBlob,
    }).flatMap(([place, text]) =>
      issuedSecrets.some((secret) => text.includes(secret)) ? [place] : [],
    );

    expect(
      placesWithSecret,
      "names each place that still shows an issued secret, never the secret",
    ).toEqual([]);

    for (const sent of [staffLink, missionaryLink]) {
      const origin = new URL(sent.link).origin;

      for (const method of ["GET", "HEAD"] as const) {
        const res = await fetch(`${origin}${sent.path}`, {
          method,
          redirect: "manual",
        });

        expect(res.status, `${method} ${origin}${sent.path}`).toBe(200);

        for (const [name, value] of Object.entries({
          "Cache-Control": "private, no-store, no-transform, max-age=0",
          "CDN-Cache-Control": "no-store",
          "Vercel-CDN-Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        })) {
          expect(res.headers.get(name), `${method} ${name}`).toBe(value);
        }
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
          [staffInvitee.email, missionaryInvitee.email].map((e) =>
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
        name: `Revoke invitation for ${revokedInvitee.email}`,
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
        regularStaff.email,
        regularStaff.password,
      );
      expect(
        await pressCoreLink(
          wrongPage,
          wrongLink.link,
          wrongLink.path.replace("/invite/", "/auth/link/"),
        ),
      ).toBe(401);
      await expect(
        wrongPage.getByRole("heading", {
          name: "You’re signed in with a different account",
        }),
      ).toBeVisible();
      await expect(
        wrongPage.getByRole("button", { name: "Accept invitation" }),
      ).toHaveCount(0);
      expect(
        await linkStatus(stack, wrongLink.path),
        "another account's press binds nothing",
      ).toBe("issued");
    } finally {
      await wrongAccountCtx.close();
    }

    const rightAccountCtx = await browser.newContext({ baseURL: ADMIN_ORIGIN });

    try {
      const rightPage = await rightAccountCtx.newPage();
      await signInOnOrigin(
        rightPage,
        ADMIN_ORIGIN,
        wrongTarget.email,
        wrongTarget.password,
      );
      expect(
        await pressCoreLink(
          rightPage,
          wrongLink.link,
          wrongLink.path.replace("/invite/", "/auth/link/"),
        ),
        "the invitee opens it in their own browser afterwards",
      ).toBe(200);
      await rightPage
        .getByRole("button", { name: "Accept invitation" })
        .click();
      await expect(rightPage).toHaveURL(new RegExp(`/${tenantId}`));
    } finally {
      await rightAccountCtx.close();
    }

    const switchCtx = await browser.newContext({ baseURL: ADMIN_ORIGIN });

    try {
      const switchPage = await switchCtx.newPage();
      const switchPath = switchLink.path.replace("/invite/", "/auth/link/");
      await signInOnOrigin(
        switchPage,
        ADMIN_ORIGIN,
        regularStaff.email,
        regularStaff.password,
      );
      expect(await pressCoreLink(switchPage, switchLink.link, switchPath)).toBe(
        401,
      );

      const signedOut = switchPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === switchPath,
      );

      await switchPage
        .getByRole("button", { name: "Sign out and continue" })
        .click();
      expect((await signedOut).status()).toBe(303);
      await expect(switchPage).toHaveURL(
        `${ADMIN_ORIGIN}/login?reason=signed_out`,
      );
      await expect(switchPage.getByLabel("Email")).toBeVisible();
      expect(await linkStatus(stack, switchLink.path)).toBe("issued");
      await signInOnOrigin(
        switchPage,
        ADMIN_ORIGIN,
        switchInvitee.email,
        switchInvitee.password,
      );
      expect(await pressCoreLink(switchPage, switchLink.link, switchPath)).toBe(
        200,
      );
      await switchPage
        .getByRole("button", { name: "Accept invitation" })
        .click();
      await expect(switchPage).toHaveURL(new RegExp(`/${tenantId}`));
    } finally {
      await switchCtx.close();
    }

    for (const { person, sent, origin, isStaffInvitee } of [
      {
        person: staffInvitee,
        sent: staffLink,
        origin: ADMIN_ORIGIN,
        isStaffInvitee: true,
      },
      {
        person: missionaryInvitee,
        sent: missionaryLink,
        origin: MISSIONARY_ORIGIN,
        isStaffInvitee: false,
      },
    ]) {
      const acceptCtx = await browser.newContext({ baseURL: origin });

      try {
        const acceptPage = await acceptCtx.newPage();
        expect(
          await pressCoreLink(
            acceptPage,
            sent.link,
            sent.path.replace("/invite/", "/auth/link/"),
          ),
        ).toBe(401);
        await expect(
          acceptPage.getByRole("heading", {
            name: "Sign in to accept your invitation",
          }),
        ).toBeVisible();
        await expect(acceptPage.locator('input[type="password"]')).toHaveCount(
          0,
        );
        await expect(
          acceptPage.getByRole("button", { name: "Accept invitation" }),
        ).toHaveCount(0);
        await acceptPage.getByRole("link", { name: "Sign in" }).click();
        await expect(acceptPage).toHaveURL(
          (url) => url.origin === origin && url.pathname === "/login",
        );
        await signInOnOrigin(acceptPage, origin, person.email, person.password);
        expect(
          await pressCoreLink(
            acceptPage,
            sent.link,
            sent.path.replace("/invite/", "/auth/link/"),
          ),
        ).toBe(200);
        expect(new URL(acceptPage.url()).hash).toBe("");
        await expect(
          acceptPage.getByRole("heading", { name: "Accept your invitation" }),
        ).toBeVisible();
        await expect(acceptPage.locator('input[type="password"]')).toHaveCount(
          0,
        );
        await acceptPage
          .getByRole("button", { name: "Accept invitation" })
          .click();

        await verifyAcceptedLanding(
          stack,
          acceptPage,
          tenantId,
          originalTenant,
          person,
          isStaffInvitee,
        );

        const replay = await acceptCtx.newPage();
        expect(
          await pressCoreLink(
            replay,
            sent.link,
            sent.path.replace("/invite/", "/auth/link/"),
          ),
        ).toBe(409);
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
        revokedInvitee.email,
        revokedInvitee.password,
      );
      await revokedPage.goto(revokedLink.link);
      await advanceRevokedInvitationUntilRefused(revokedPage);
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
            staffInvitee.userId,
            missionaryInvitee.userId,
            revokedInvitee.userId,
            wrongTarget.userId,
            switchInvitee.userId,
          ],
        ],
      );

      return rows;
    });

    expect(createdMemberships).toEqual(
      expect.arrayContaining([
        {
          user_id: staffInvitee.userId,
          role: "staff",
          staff_role: "development",
        },
        {
          user_id: missionaryInvitee.userId,
          role: "missionary",
          staff_role: null,
        },
        {
          user_id: wrongTarget.userId,
          role: "staff",
          staff_role: "development",
        },
        {
          user_id: switchInvitee.userId,
          role: "staff",
          staff_role: "development",
        },
      ]),
    );
    expect(createdMemberships).toHaveLength(4);

    const readOnlyCtx = await browser.newContext({ baseURL: ADMIN_ORIGIN });

    try {
      const staffPage = await readOnlyCtx.newPage();
      await signInOnOrigin(
        staffPage,
        ADMIN_ORIGIN,
        regularStaff.email,
        regularStaff.password,
      );
      await staffPage.goto(`${ADMIN_ORIGIN}/${tenantId}/settings/teams`);
      await expect(
        staffPage.getByRole("heading", { level: 1, name: "Members" }),
      ).toBeVisible();
      await expect(staffPage.getByText(adminUser.email)).toBeVisible();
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
          aId: regularStaff.membershipId,
          targetId: adminUser.membershipId,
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
      name: new RegExp(adminUser.email),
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
      name: new RegExp(regularStaff.email),
    });

    await regularRow.getByRole("button", { name: /change role/i }).click();

    const promoteDialog = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("button", { name: "Save role" }) });

    await expect(promoteDialog).toBeVisible();
    await promoteDialog
      .getByRole("checkbox", { name: "Organization administrator" })
      .click();
    await promoteDialog.getByLabel("Reason").fill("Promote second admin");
    await withOwner(stack, async (db) => {
      const aged = await db.query(
        "update private.staff_session_proofs p set proved_at=clock_timestamp()-interval '11 minutes' from auth.sessions s where p.session_id=s.id and p.tenant_id=$1 and s.user_id=$2",
        [tenantId, adminUser.userId],
      );

      expect(aged.rowCount).toBeGreaterThan(0);
    });

    const denial = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname.endsWith("/api/admin/members/role"),
    );

    await promoteDialog.getByRole("button", { name: "Save role" }).click();
    const denied = await denial;
    expect(denied.status()).toBe(403);
    expect(errorCodeSchema.parse(await denied.json()).code).toBe(
      "FRESH_PROOF_REQUIRED",
    );
    await withOwner(stack, async (db) =>
      expect(
        (
          await db.query(
            "select is_tenant_admin from authz.memberships where id=$1",
            [regularStaff.membershipId],
          )
        ).rows,
      ).toEqual([{ is_tenant_admin: false }]),
    );
    const prompt = page.getByRole("dialog", { name: "Confirm your identity" });
    await prompt.getByLabel("Current password").fill(adminUser.password);
    await prompt.getByRole("button", { name: "Confirm identity" }).click();
    await page
      .getByRole("dialog", { name: "Identity confirmed" })
      .getByRole("button", { name: "Done" })
      .click();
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

    await expect(page.getByText("Read-only directory")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Invite member" }),
    ).toHaveCount(0);
  });

  test("queues invitations and records delivery refusals, then mails a new invitation once consent permits it (AL-2681 P3b-2a)", async ({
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
    const { stack, recorder, reasonAdmin } = requireState();
    const noContact = uniqueTestEmail("p3b2a-no-contact");
    const bounced = uniqueTestEmail("p3b2a-bounced");
    const spam = uniqueTestEmail("p3b2a-spam");
    const uncertain = uniqueTestEmail("p3b2a-unanswered");
    const failing = uniqueTestEmail("p3b2a-failing");
    const party = randomUUID();
    await withOwner(stack, async (db) => {
      await db.query(
        `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $2, 'staff', 'development', true)`,
        [reasonAdmin.userId, tenantId],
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
        "insert into public.email_suppressions (tenant_id, email, suppression_type, source) values ($1, $2, 'bounce', 'resend'),($1,$3,'spam','resend')",
        [tenantId, bounced, spam],
      );
    });
    mail.stub().refuseTo.add(failing);

    await signInOnOrigin(
      page,
      ADMIN_ORIGIN,
      reasonAdmin.email,
      reasonAdmin.password,
    );
    await page.goto(`${ADMIN_ORIGIN}/${tenantId}/settings/teams`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Members" }),
    ).toBeVisible();
    await proveStaffPassword(page, reasonAdmin.password);

    for (const [email, reason, expectedDelivery] of [
      [noContact, "do_not_contact", "suppressed"],
      [bounced, "suppressed", "suppressed"],
      [spam, "suppressed", "suppressed"],
      [uncertain, "uncertain", "uncertain"],
      [failing, "unavailable", "failed"],
    ] as const) {
      const invitationId = await createInviteFromMembersScreen(page, {
        email,
        reason: "Invitation with a reason",
      });

      expect(await deliverQueued(invitationId, reason === "uncertain")).toBe(
        expectedDelivery,
      );
    }

    expect(
      mail
        .stub()
        .sent.filter((sent) =>
          [noContact, bounced, spam, uncertain, failing].includes(
            sent.body.to[0] ?? "",
          ),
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
        "select to_jsonb(l)::text as text, l.status, l.error_code, l.recipient_kind, l.recipient_id from public.email_send_logs as l where l.tenant_id = $1 and l.purpose = 'auth_invitation' and l.recipient_id = (select p.id from public.profiles p where p.user_id=$2) order by l.requested_at",
        [tenantId, reasonAdmin.userId],
      ),
    );

    await page.reload();

    for (const [email, description] of [
      [noContact, "asked not to be contacted"],
      [bounced, "This address bounced."],
      [spam, "reported mail as spam"],
    ] as const) {
      const row = page
        .getByRole("listitem")
        .filter({ has: page.getByText(email, { exact: true }) });

      await expect(row).toContainText(description);
      await expect(row).toContainText(
        "Revoke this invitation and invite again",
      );
    }

    const uncertainRow = page
      .getByRole("listitem")
      .filter({ has: page.getByText(uncertain, { exact: true }) });

    await expect(uncertainRow).toContainText("Delivery could not be confirmed");
    await expect(uncertainRow).toContainText(
      /private link.*unavailable.*even after revocation/i,
    );
    await expect(uncertainRow).toContainText(
      /revoke this invitation and invite again when your email sender is ready/i,
    );

    expect(recorder.uncertainKeys).toHaveLength(1);
    expect(records.rows.map(({ status }) => status)).toEqual([
      "suppressed",
      "suppressed",
      "suppressed",
      "unknown",
      "failed",
    ]);
    expect(
      records.rows.slice(0, 3).map(({ error_code }) => error_code),
    ).toEqual(["do_not_contact", "suppressed", "suppressed"]);

    for (const row of records.rows) {
      expect(row.recipient_kind).toBe("typed");

      for (const address of [noContact, bounced, spam, uncertain, failing]) {
        expect(row.text).not.toContain(address);
      }
    }

    await withOwner(stack, (db) =>
      db.query(
        "update public.donors set do_not_contact = false, do_not_email = true where tenant_id = $1 and party_id = $2",
        [tenantId, party],
      ),
    );
    const noSender = uniqueTestEmail("disconnected-sender");

    const disconnectedInvite = await createInviteFromMembersScreen(page, {
      email: noSender,
      reason: "Sender changes after queueing",
    });

    try {
      await withOwner(stack, async (db) =>
        expect(
          (
            await db.query(
              "update public.tenant_email_settings set is_connected=false where tenant_id=$1",
              [tenantId],
            )
          ).rowCount,
        ).toBe(1),
      );
      expect(await deliverQueued(disconnectedInvite)).toBe("reissue_required");
      await withOwner(stack, async (db) =>
        expect(
          (
            await db.query(
              "select minted_at is null as unminted from public.membership_invitations where tenant_id=$1 and id=$2",
              [tenantId, disconnectedInvite],
            )
          ).rows,
        ).toEqual([{ unminted: true }]),
      );
      await page.reload();
      await expect(
        page
          .getByRole("listitem")
          .filter({ has: page.getByText(noSender, { exact: true }) }),
      ).toContainText("Check the organization’s email settings");

      await uncertainRow
        .getByRole("button", { name: `Revoke invitation for ${uncertain}` })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Reason").fill("Replace unconfirmed invitation");
      await dialog.getByRole("button", { name: "Revoke invitation" }).click();
      await expect(dialog).toBeHidden();
      await expect(uncertainRow).toContainText("Revoked");

      await page.getByRole("button", { name: "Invite member" }).click();
      await dialog.getByLabel("Email address").fill(uncertain);
      await dialog.getByLabel("Reason").fill("Request a replacement");

      const refusal = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/api/admin/members/invitations"),
      );

      await dialog.getByRole("button", { name: "Create invitation" }).click();
      const response = await refusal;
      expect(response.status()).toBe(409);
      expect(await response.json()).not.toHaveProperty("handoffUrl");
      await expect(dialog.getByRole("alert")).toContainText(
        /private link.*unavailable.*even after revocation.*email sender is ready/i,
      );
      await expect(dialog.getByLabel("Private invitation link")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    } finally {
      await withOwner(stack, (db) =>
        db.query(
          "update public.tenant_email_settings set is_connected=true where tenant_id=$1",
          [tenantId],
        ),
      );
    }

    const replacement = await createInviteFromMembersScreen(page, {
      email: uncertain,
      reason: "Replace by email once the sender is ready",
    });

    await expect.poll(() => recorder.events.has(replacement)).toBe(true);
    expect(recorder.uncertainKeys).toHaveLength(1);
    recorder.transport.available = false;

    const reissued = await createInviteFromMembersScreen(page, {
      email: noContact,
      reason: "Invite again once the request is lifted",
    });

    await expect.poll(() => dispatchStatus(reissued)).toBe("failed");
    expect(recorder.events.has(reissued)).toBe(false);
    await withOwner(stack, async (db) =>
      expect(
        (
          await db.query(
            "update public.workflow_dispatch_requests set next_attempt_at=now() where tenant_id=$1 and subject_id=$2 and status='failed'",
            [tenantId, reissued],
          )
        ).rowCount,
      ).toBe(1),
    );
    recorder.transport.available = true;

    for (let scan = 0; scan < 2; scan++) {
      try {
        await execBun(
          ["tests/e2e/helpers/consume-member-invitation.ts", "recover"],
          {
            ...process.env,
            SKIP_ENV_VALIDATION: "1",
            INNGEST_BASE_URL: recorder.origin,
            INNGEST_EVENT_KEY: "local-invitation-events",
            INNGEST_DEV: "0",
            RESEND_BASE_URL: recorder.origin,
          },
        );
      } catch {
        throw new Error("Local dispatch recovery failed.");
      }
    }

    expect(recorder.accepted.filter((id) => id === reissued)).toHaveLength(1);
    expect(await deliverQueued(reissued)).toBe("sent");
    await page.reload();
    await expect(
      page
        .getByRole("listitem")
        .filter({ has: page.getByText(noContact, { exact: true }) })
        .filter({ hasText: "Email sent." }),
    ).toHaveCount(1);
    expect((await dispatchedLink(mail, noContact)).subject).toMatch(/invit/i);

    await withOwner(stack, (db) =>
      db.query(
        "delete from authz.memberships where tenant_id = $1 and user_id = $2",
        [tenantId, reasonAdmin.userId],
      ),
    );
  });

  test("enrolls new staff and missionaries on Core and shows an issuer-only handoff once when the sender is disconnected", async ({
    page,
    browser,
  }) => {
    test.skip(
      test.info().project.name !== "auth-mail-admin" || !env?.dbUrl,
      "requires local auth and mail",
    );

    const { stack, enrollmentAdmin, revokedInvitee, regularStaff } =
      requireState();

    await withOwner(stack, (db) =>
      db.query(
        "insert into authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin) values($1,$2,'staff','hr',true)",
        [enrollmentAdmin.userId, tenantId],
      ),
    );
    await signInOnOrigin(
      page,
      ADMIN_ORIGIN,
      enrollmentAdmin.email,
      enrollmentAdmin.password,
    );
    await page.goto(`${ADMIN_ORIGIN}/${tenantId}/settings/teams`);
    await proveStaffPassword(page, enrollmentAdmin.password);

    for (const role of ["staff", "missionary"] as const) {
      const email = uniqueTestEmail(`enroll-${role}`);
      enrollmentEmails.push(email);

      await inviteAndDeliver(page, role, { email, reason: "New membership" });
      const sent = await invitationMail(role, email);
      const origin = ENROLLMENT_ORIGINS[role];
      expect(new URL(sent.link).origin, email).toBe(origin);
      const ctx = await browser.newContext();

      try {
        const join = await ctx.newPage();
        expect(
          await pressCoreLink(
            join,
            sent.link,
            sent.path.replace("/invite/", "/auth/link/"),
          ),
        ).toBe(200);
        await expect(
          join.getByRole("heading", { name: "Accept your invitation" }),
        ).toBeVisible();
        await join.getByLabel("Password").fill(`${randomUUID()}aA1!`);
        await join.getByRole("button", { name: "Accept invitation" }).click();
        await expect(join).toHaveURL(`${origin}/${tenantId}`);
        const session = await ctx.request.get(`${origin}/api/auth/session`);
        expect(session.status()).toBe(200);
        expect(sessionUserSchema.parse(await session.json())).toEqual({
          user: { email },
        });
        await expect
          .poll(() =>
            withOwner(
              stack,
              async (db) =>
                (
                  await db.query(
                    "select m.user_id from authz.memberships m join auth.users u on u.id=m.user_id where u.email=$1 and m.tenant_id=$2 and m.role=$3 and m.is_active",
                    [email, tenantId, role],
                  )
                ).rowCount,
            ),
          )
          .toBe(1);
        expect(await enrolledLoginId(stack, email)).toBeDefined();
      } finally {
        await ctx.close();
      }

      const replaying = await browser.newContext();

      try {
        const replay = await replaying.newPage();
        expect(
          await pressCoreLink(
            replay,
            sent.link,
            sent.path.replace("/invite/", "/auth/link/"),
          ),
        ).toBe(409);
        await expect(
          replay.getByRole("heading", { name: "This link was already opened" }),
        ).toBeVisible();
      } finally {
        await replaying.close();
      }
    }

    await withOwner(stack, async (db) =>
      expect(
        (
          await db.query(
            "update public.tenant_email_settings set is_connected=false where tenant_id=$1",
            [tenantId],
          )
        ).rowCount,
      ).toBe(1),
    );
    const person = revokedInvitee;

    try {
      await page.getByRole("button", { name: "Invite member" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Email address").fill(person.email);
      await dialog.getByLabel("Reason").fill("Private handoff");

      const receipt = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url().endsWith("/api/admin/members/invitations"),
      );

      await dialog.getByRole("button", { name: "Create invitation" }).click();
      const answer = await receipt;
      expect(answer.headers()["cache-control"]).toContain("no-store");
      const data = handoffInviteSchema.parse(await answer.json());
      expect(data.delivery).toBe("handoff");

      const link = await dialog
        .getByLabel("Private invitation link")
        .inputValue();

      expect(new URL(link).origin).toBe(ADMIN_ORIGIN);
      const isSameLink = data.handoffUrl === link;
      expect(isSameLink, "the answer carries the link shown").toBe(true);
      await dialog.getByRole("button", { name: "Done" }).click();
      await page.reload();
      const html = await page.content();
      const isLinkShown = html.includes(new URL(link).hash);
      expect(isLinkShown, "the link survives a reload").toBe(false);
      await withOwner(stack, async (db) =>
        expect(
          (
            await db.query<{ n: string }>(
              "select (select count(*) from public.workflow_dispatch_requests where subject_id=$1::text)+(select count(*) from public.email_send_logs where source_id=$1::uuid) as n",
              [data.invitation.invitation_id],
            )
          ).rows[0]?.n,
        ).toBe("0"),
      );

      for (const invitee of [regularStaff, person]) {
        const ctx = await browser.newContext();

        try {
          const receive = await ctx.newPage();
          await signInOnOrigin(
            receive,
            ADMIN_ORIGIN,
            invitee.email,
            invitee.password,
          );
          await receive.goto(link);

          const accepted = receive.waitForResponse(
            (r) =>
              r.request().method() === "POST" &&
              r.url().endsWith("/api/invitations/accept"),
          );

          await receive
            .getByRole("button", { name: "Accept invitation" })
            .click();
          expect((await accepted).status() === 200).toBe(invitee === person);
        } finally {
          await ctx.close();
        }
      }
    } finally {
      await withOwner(stack, (db) =>
        db.query(
          "update public.tenant_email_settings set is_connected=true where tenant_id=$1",
          [tenantId],
        ),
      );
    }
  });

  test("opens a missionary invited from Members on their own worker record as soon as they accept (FR-109; base: no worker record was named, so none was connected)", async ({
    page,
    browser,
  }) => {
    test.skip(
      test.info().project.name !== "auth-mail-admin" || !env?.dbUrl,
      "requires local auth and mail",
    );

    const { stack } = requireState();
    const admin = await createConfirmedLogin(stack, "worker-admin");
    partialPeople.push(admin);
    await withOwner(stack, (db) =>
      db.query(
        "insert into authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin) values($1,$2,'staff','hr',true)",
        [admin.userId, tenantId],
      ),
    );
    const worker = await addWorker(stack, tenantId);
    const email = uniqueTestEmail("own-record");
    enrollmentEmails.push(email);
    await signInOnOrigin(page, ADMIN_ORIGIN, admin.email, admin.password);
    await page.goto(`${ADMIN_ORIGIN}/${tenantId}/settings/teams`);
    await proveStaffPassword(page, admin.password);

    const invitationId = await inviteMissionaryFromMembersScreen(page, {
      email,
      worker,
      reason: "Joining the field team",
    });

    await expect(
      page
        .getByRole("listitem")
        .filter({ has: page.getByText(email, { exact: true }) }),
      "the invitation is listed with the others",
    ).toBeVisible();

    const invitations = await withOwner(stack, (db) =>
      db.query(
        "select id, role::text as role, status, party_id from public.membership_invitations where tenant_id = $1 and email_normalized = $2",
        [tenantId, email.toLowerCase()],
      ),
    );

    expect(invitations.rows).toEqual([
      {
        id: invitationId,
        role: "missionary",
        status: "issued",
        party_id: worker.partyId,
      },
    ]);

    const sent = await mail.link(email);
    expect(new URL(sent.link).origin).toBe(MISSIONARY_ORIGIN);
    const joining = await browser.newContext({ baseURL: MISSIONARY_ORIGIN });

    try {
      const workspace = await joining.newPage();
      expect(await pressCoreLink(workspace, sent.link, sent.path)).toBe(200);
      await workspace.getByLabel("Password").fill(`${randomUUID()}aA1!`);
      await workspace
        .getByRole("button", { name: "Accept invitation" })
        .click();
      await expect(workspace).toHaveURL(`${MISSIONARY_ORIGIN}/${tenantId}`);

      await workspace.goto(`${MISSIONARY_ORIGIN}/${tenantId}/profile`);
      await expect(
        workspace.getByRole("textbox", { name: "Location" }),
        "the workspace shows the record the invitation named",
      ).toHaveValue(worker.location, { timeout: 120_000 });
      await expect(
        workspace.getByTestId("worker-record-not-set-up"),
      ).toHaveCount(0);
    } finally {
      await joining.close();
    }

    const links = await withOwner(stack, (db) =>
      db.query(
        "select l.party_id, l.linked_via from public.account_links l join auth.users u on u.id = l.user_id where l.tenant_id = $1 and u.email = $2",
        [tenantId, email],
      ),
    );

    expect(links.rows).toEqual([
      { party_id: worker.partyId, linked_via: "invitation" },
    ]);
  });

  test("an only administrator takes Member Care access, opens it through the role choice and gives it up (AL-2899)", async ({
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
    test.setTimeout(270_000);
    const { stack } = requireState();
    const careTenant = randomUUID();
    const careOrganization = `Care Org ${careTenant.slice(0, 8)}`;
    const administrator = await createConfirmedLogin(stack, "care-admin");
    const plain = `${ADMIN_ORIGIN}/${careTenant}`;
    const asAdministrator = `${ADMIN_ORIGIN}/${careTenant}~development`;
    const asMemberCare = `${ADMIN_ORIGIN}/${careTenant}~member_care`;

    try {
      await withOwner(stack, async (db) => {
        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1, $2, $3, 'active')",
          [careTenant, careOrganization, `care-${careTenant}`],
        );
        await db.query(
          "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin) values ($1, $2, 'staff', 'development', true)",
          [administrator.userId, careTenant],
        );
      });
      await signInOnOrigin(
        page,
        ADMIN_ORIGIN,
        administrator.email,
        administrator.password,
      );
      await page.goto(`${plain}/care`);
      await expect(
        page.getByText("No access to Member Care", { exact: true }),
      ).toBeVisible();

      await page.goto(`${plain}/settings/teams`);
      const access = page.getByRole("region", { name: "Member Care access" });
      await expect(access.getByRole("status")).toHaveText(
        "Nobody has Member Care access",
      );
      await proveStaffPassword(page, administrator.password);
      await access
        .getByRole("button", { name: "Give me Member Care access" })
        .click();
      const give = page.getByRole("dialog");
      await give.getByLabel("Reason").fill("I look after our families");
      await give.getByRole("button", { name: "Give me access" }).click();

      await expect(page).toHaveURL(`${asAdministrator}/settings/teams`);
      await expect(access.getByRole("status")).toHaveText(
        "1 person has Member Care access",
      );
      await expect(access.getByRole("listitem")).toHaveText(
        `${administrator.name} (you)`,
      );
      await page
        .getByRole("link", { name: "Contributions", exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`${asAdministrator}/`));
      await expect(page).not.toHaveURL(/settings\/teams/);

      await page.goto("/choose-organization");
      await page
        .getByRole("link", { name: `${careOrganization}: Member care` })
        .click();
      await expect(page).toHaveURL(new RegExp(asMemberCare));
      await page.goto(`${asMemberCare}/care`);
      await expect(
        page.getByRole("link", { name: "Open directory" }),
      ).toBeVisible();

      await page.goto("/choose-organization");
      await page
        .getByRole("link", { name: `${careOrganization}: Development` })
        .click();
      await expect(page).toHaveURL(new RegExp(asAdministrator));
      await page.goto(`${asAdministrator}/settings/teams`);
      await page.getByRole("button", { name: "Give up Member Care" }).click();
      const giveUp = page.getByRole("dialog");
      await giveUp.getByLabel("Reason").fill("A colleague serves now");
      await giveUp.getByRole("button", { name: "Give up Member Care" }).click();
      await expect(page).toHaveURL(`${plain}/settings/teams`);
      await expect(access.getByRole("status")).toHaveText(
        "Nobody has Member Care access",
      );
      await page.goto(`${plain}/care`);
      await expect(
        page.getByText("No access to Member Care", { exact: true }),
      ).toBeVisible();
      await withOwner(stack, async (db) =>
        expect(
          (
            await db.query(
              "select action, details->>'reason' as reason from public.audit_logs where tenant_id = $1 and user_id = $2 and action like 'membership_%' order by created_at",
              [careTenant, administrator.userId],
            )
          ).rows,
        ).toEqual([
          { action: "membership_granted", reason: "I look after our families" },
          { action: "membership_revoked", reason: "A colleague serves now" },
        ]),
      );
    } finally {
      await withOwner(stack, async (db) => {
        for (const table of [
          "authz.memberships",
          "public.audit_logs",
          "private.staff_session_proofs",
        ]) {
          await db.query(`delete from ${table} where tenant_id = $1`, [
            careTenant,
          ]);
        }

        await db.query("delete from public.tenants where id = $1", [
          careTenant,
        ]);
      });
      await deleteUser(stack, administrator.userId);
    }
  });
});
