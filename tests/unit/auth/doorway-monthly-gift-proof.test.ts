import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import { z } from "zod";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  assert,
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST } from "../../../packages/api/src/auth/doorway";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  landingDigest,
  newLandingId,
  newLinkSecrets,
  sealWithLanding,
  sealWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";
import type { LandingRead } from "../../../packages/api/src/identity/protected-links";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-links-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://links.example.test");
});

let sessionUser: { id: string; email: string } | null = null;
let sessionDown = false;
let pressed: string | null = null;

const h = {
  press: vi.fn<(args: unknown) => Record<string, string | number | null>>(),
  read: vi.fn<() => LandingRead>(),
  open: vi.fn<() => Promise<ReturnType<typeof opening> | { status: string }>>(),
  assignments: vi.fn<() => { data: unknown; error: unknown }>(),
  answer:
    vi.fn<(name: string, args: unknown) => { data: unknown; error: unknown }>(),
  order: new Array<string>(),
  calls: new Array<{
    name: string;
    args: unknown;
    headers: Record<string, string>;
  }>(),
};

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const OTHER_TENANT = "9c8b7a6d-5e4f-4321-8765-432109876543";
const ASSIGNMENT = "2a2b2c2d-2e2f-4a3b-8c4d-5e6f7a8b9c0d";
const STAFF_ASSIGNMENT = "3a3b3c3d-3e3f-4a3b-8c4d-5e6f7a8b9c0e";
const OTHER_DONOR_ASSIGNMENT = "4a4b4c4d-4e4f-4a3b-8c4d-5e6f7a8b9c0f";

const USER = {
  id: "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d",
  email: "giver@example.test",
};

const SOMEONE = {
  id: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
  email: "else@example.test",
};

const OTHER_ACCOUNT_MESSAGE =
  "This link is for another account. Sign out, sign in with the account it was sent to, then open the link in your email again.";

const TOKEN = "t".repeat(43);
const SELECTOR = "s".repeat(43);
const CSRF = "c".repeat(43);
const HOST = "give.asymmetric.al";
const LANDING = newLandingId();

function context(cookie = "") {
  return {
    request: new Request(`https://donor.example.test/auth/link/${SELECTOR}`, {
      method: "POST",
      headers: { "x-asym-front-visitor": "198.51.100.40", cookie },
    }),
    selector: SELECTOR,
    path: `/auth/link/${SELECTOR}`,
    recoveryPath: "/donor-dashboard/pledges",
    tenantId: TENANT,
    nameGeneration: 0,
    surface: "donor_account" as const,
    landingId: LANDING,
    csrf: CSRF,
  };
}

const opening = (awaitsConfirmation = false) => ({
  status: "sealed",
  recipientUserId: USER.id,
  sealed: sealWithLanding(TOKEN, LANDING, {
    tenantId: TENANT,
    nameGeneration: 0,
    surface: "donor_account",
    kind: "monthly_gift_proof",
    selector: SELECTOR,
  }),
  awaitsConfirmation,
});

const form = (fields: Record<string, string>) => new URLSearchParams(fields);

function postStep(
  selector: string,
  fields: Record<string, string>,
  landingId?: string,
) {
  return POST(
    new Request(`https://${HOST}/auth/link/${selector}`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: `https://${HOST}`,
        "x-asym-role-class": "donor",
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
        cookie: [
          `asym_doorway_csrf=${CSRF}`,
          ...(landingId === undefined ? [] : [`asym_landing=${landingId}`]),
        ].join("; "),
      },
      body: new URLSearchParams({ csrf: CSRF, ...fields }).toString(),
    }),
    { params: Promise.resolve({ selector }) },
  );
}

function producer() {
  const result = doorwayProducer("monthly_gift_proof");
  assert.isDefined(result);

  return result;
}

const clearsLanding = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith("asym_landing=;"));

const session = Buffer.from(
  JSON.stringify({
    access_token: "unit-session",
    refresh_token: "unit-refresh",
    expires_at: 4_102_444_800,
  }),
).toString("base64url");

aroundEach(async (runTest) => {
  const request = new NextRequest("https://donor.example.test/", {
    headers: {
      host: "donor.example.test",
      cookie: `__Host-sb-example-auth-token=base64-${session}`,
    },
  });

  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: "/page",
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: {
        default: { stale: 300, revalidate: 900, expire: 3600 },
      },
      staticPageGenerationTimeout: 60,
      cacheComponents: true,
      validationLevel: "warning",
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 50,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: () => {},
      onAfterTaskError: undefined,
    },
  });

  await workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, runTest),
  );
});

const unexpected: string[] = [];

const landing = z.strictObject({
  p_selector: z.literal(SELECTOR),
  p_surface: z.literal("donor_account"),
  p_landing_digest: z.literal(`\\x${landingDigest(LANDING).toString("hex")}`),
  p_name_generation: z.literal(0),
  p_kind: z.literal("monthly_gift_proof"),
});

const RPC = "POST https://links.example.test/rest/v1/rpc/";

const pressedLanding = z.strictObject({
  p_selector: z.string().refine((selector) => selector === pressed),
  p_surface: z.literal("donor_account"),
  p_landing_digest: z.string().startsWith("\\x"),
  p_name_generation: z.literal(0),
  p_kind: z.literal("monthly_gift_proof"),
});

async function linkResponse(endpoint: string, args: unknown) {
  if (endpoint === `${RPC}protected_link_origin`) {
    return Response.json([
      { tenant_id: TENANT, host: HOST, surface: "donor_account" },
    ]);
  }

  if (endpoint === `${RPC}press_protected_link`) {
    return Response.json(h.press(args));
  }

  if (
    endpoint === `${RPC}read_protected_landing` &&
    landing.omit({ p_kind: true }).safeParse(args).success
  ) {
    return Response.json(h.read());
  }

  if (
    endpoint === `${RPC}open_protected_landing` &&
    (landing.safeParse(args).success || pressedLanding.safeParse(args).success)
  ) {
    const opened = await h.open();

    return "sealed" in opened
      ? Response.json({
          status: opened.status,
          recipient_user_id: opened.recipientUserId,
          sealed_credential: opened.sealed.toString("base64"),
          awaits_confirmation: opened.awaitsConfirmation,
        })
      : Response.json(opened);
  }

  unexpected.push(endpoint);
  throw new Error("Unexpected landing request");
}

async function send(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const endpoint = `${request.method} ${request.url}`;

  if (
    request.headers.get("apikey") === "fixture-links-key" &&
    request.headers.get("authorization") === "Bearer fixture-links-key" &&
    endpoint.startsWith(RPC)
  ) {
    return await linkResponse(endpoint, await request.json());
  }

  if (
    request.headers.get("apikey") === "anon-key" &&
    request.headers.get("authorization") === "Bearer unit-session"
  ) {
    if (endpoint === "GET https://example.supabase.co/auth/v1/user") {
      if (sessionDown) {
        return Response.json({ message: "Unavailable" }, { status: 503 });
      }

      return sessionUser
        ? Response.json(sessionUser)
        : Response.json({ message: "Signed out" }, { status: 403 });
    }

    if (
      endpoint ===
      "POST https://example.supabase.co/rest/v1/rpc/current_user_assignments"
    ) {
      const { data, error } = h.assignments();

      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 500 });
    }

    if (
      endpoint ===
      "POST https://example.supabase.co/rest/v1/rpc/redeem_recurring_proof"
    ) {
      const name = "redeem_recurring_proof";
      const args: unknown = await request.json();

      const headers = Object.fromEntries(
        [...request.headers].filter(([key]) => key.startsWith("x-asym-")),
      );

      h.calls.push({ name, args, headers });
      h.order.push(name);
      const { data, error } = h.answer(name, args);

      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 500 });
    }
  }

  unexpected.push(endpoint);
  throw new Error(`Unexpected provider request: ${endpoint}`);
}

const donorAssignment = (
  id = ASSIGNMENT,
  tenantId = TENANT,
  userId = USER.id,
) => ({
  id,
  user_id: userId,
  tenant_id: tenantId,
  role: "donor",
  staff_role: null,
  is_tenant_admin: false,
  updated_at: "2026-12-26T00:00:00Z",
});

const staffAssignment = (
  id = STAFF_ASSIGNMENT,
  tenantId = TENANT,
  userId = USER.id,
) => ({
  id,
  user_id: userId,
  tenant_id: tenantId,
  role: "staff",
  staff_role: "finance",
  is_tenant_admin: true,
  updated_at: "2026-12-26T00:00:00Z",
});

const assignmentsRow = [donorAssignment()];

beforeEach(() => {
  vi.stubGlobal("fetch", send);
  stubSupabasePublicEnv();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  h.calls.length = 0;
  h.order.length = 0;

  for (const fn of [h.press, h.read, h.open, h.assignments, h.answer]) {
    fn.mockReset();
  }

  sessionUser = USER;
  sessionDown = false;
  pressed = null;
  h.open.mockResolvedValue(opening());
  h.assignments.mockReturnValue({ data: assignmentsRow, error: null });
  h.answer.mockReturnValue({
    data: { status: "proven" },
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
  vi.unstubAllEnvs();
});

describe("AL-3339 ISM-29: the monthly gift proof link's landing step", () => {
  it("is a doorway kind of its own", () => {
    expect(producer()).toBeDefined();
    expect(producer().kind).toBe("monthly_gift_proof");
  });

  it("asks the login signed in here only to confirm, with no password, a signed-out browser to sign in, and anyone else to sign out and continue", async () => {
    const view = await producer().landing(context());
    expect(view.title).toBe("Confirm your monthly gift");
    expect(view.form).toMatchObject({
      step: "prove",
      button: "Confirm your monthly gift",
    });
    expect(view.form?.password).toBeUndefined();

    sessionUser = null;
    const signIn = await producer().landing(context());
    expect(signIn.form).toBeUndefined();
    expect(signIn.link).toEqual({ href: "/login", label: "Sign in" });

    sessionUser = SOMEONE;
    await expect(producer().landing(context())).resolves.toEqual({
      title: "You’re signed in with a different account",
      message: OTHER_ACCOUNT_MESSAGE,
      form: {
        action: `/auth/link/${SELECTOR}`,
        csrf: CSRF,
        step: "switch",
        button: "Sign out and continue",
      },
    });

    sessionDown = true;
    const down = await producer().landing(context());
    expect(down.title).toBe("We can’t open this link right now");
    expect(h.calls).toEqual([]);
  });

  it("refuses a landing the store refuses, or one that still awaits its login's confirmation", async () => {
    for (const refused of [{ status: "refused" }, opening(true)]) {
      h.open.mockResolvedValue(refused);
      const view = await producer().landing(context());
      expect(view.title).toBe("This link can’t be used");
      expect(
        (await producer().act(context(), form({ step: "prove" }))).status,
      ).toBe(410);
    }

    expect(h.calls).toEqual([]);
  });

  it.each([
    { reason: "the landing cookie is missing", landingId: undefined, reads: 0 },
    { reason: "the landing expires", landingId: LANDING, reads: 1 },
  ])(
    "offers a new link from pledges when $reason",
    async ({ landingId, reads }) => {
      h.read.mockReturnValue({ status: "refused" });
      const response = await postStep(SELECTOR, { step: "prove" }, landingId);

      expect(response.status).toBe(410);
      expect(response.headers.get("location")).toBeNull();
      expect(clearsLanding(response)).toBe(true);
      const html = await response.text();
      expect(html).toContain("<h1>This link can’t be used</h1>");
      expect(html).toContain(
        '<a href="/donor-dashboard/pledges">Ask for a new link</a>',
      );
      expect(html).not.toMatch(/forgot-password|<form/);
      expect(h.read).toHaveBeenCalledTimes(reads);
      expect(h.open).not.toHaveBeenCalled();
      expect(h.assignments).not.toHaveBeenCalled();
      expect(h.calls).toEqual([]);
    },
  );

  it("offers a new link from pledges when the doorway landing lookup fails during prove", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      h.read.mockImplementationOnce(() => {
        throw new Error("store down");
      });
      const response = await postStep(SELECTOR, { step: "prove" }, LANDING);

      expect(response.status).toBe(503);
      const html = await response.text();
      expect(html).toContain(
        '<a href="/donor-dashboard/pledges">Ask for a new link</a>',
      );
      expect(html).not.toContain("forgot-password");
    } finally {
      logged.mockRestore();
    }
  });

  it("redeems the sealed token as the signed-in login, in the link's own organization, and goes to the pledges page", async () => {
    h.read.mockReturnValue({
      status: "live",
      state: "redeemed",
      kind: "monthly_gift_proof",
      surface: "donor_account",
    });
    const response = await postStep(SELECTOR, { step: "prove" }, LANDING);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.name).toBe("redeem_recurring_proof");
    expect(h.calls[0]?.args).toMatchObject({
      p_tenant_id: TENANT,
      p_token: TOKEN,
      p_selector: SELECTOR,
    });
    expect(h.calls[0]?.headers).toMatchObject({
      "x-asym-tenant": TENANT,
      "x-asym-assignment": ASSIGNMENT,
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard/pledges");
    expect(clearsLanding(response)).toBe(true);
  });

  it("carries the link's organization donor assignment when the login also holds staff and other-organization donor assignments", async () => {
    h.assignments.mockReturnValue({
      data: [
        staffAssignment(),
        donorAssignment(OTHER_DONOR_ASSIGNMENT, OTHER_TENANT),
        donorAssignment(),
      ],
      error: null,
    });

    const response = await producer().act(context(), form({ step: "prove" }));
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.headers).toMatchObject({
      "x-asym-tenant": TENANT,
      "x-asym-assignment": ASSIGNMENT,
    });
    expect(response.status).toBe(303);
    expect(clearsLanding(response)).toBe(true);
  });

  it("refuses without calling redeem_recurring_proof when the login has no live donor assignment in the link's organization", async () => {
    h.assignments.mockReturnValue({
      data: [
        staffAssignment(),
        donorAssignment(OTHER_DONOR_ASSIGNMENT, OTHER_TENANT),
      ],
      error: null,
    });

    const response = await producer().act(context(), form({ step: "prove" }));
    expect(response.status).toBe(410);
    expect(clearsLanding(response)).toBe(true);
    expect(h.calls).toEqual([]);
  });

  it("answers unavailable without clearing the landing when active assignments cannot be read", async () => {
    h.assignments.mockReturnValue({
      data: null,
      error: { message: "database unavailable" },
    });

    const response = await producer().act(context(), form({ step: "prove" }));
    expect(response.status).toBe(503);
    expect(clearsLanding(response)).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("answers a refused redemption with the neutral refusal, proving nothing", async () => {
    h.answer.mockReturnValue({
      data: { status: "refused" },
      error: null,
    });
    const response = await producer().act(context(), form({ step: "prove" }));
    expect(response.status).toBe(410);
    expect(response.headers.get("location")).toBeNull();
  });

  it("answers 42501 as refused without a retry, and a non-42501 error as unavailable", async () => {
    h.answer.mockReturnValueOnce({
      data: null,
      error: { code: "42501", message: "Donor assignment required" },
    });
    const refused = await producer().act(context(), form({ step: "prove" }));
    expect(refused.status).toBe(410);
    expect(clearsLanding(refused)).toBe(true);

    h.answer.mockReturnValueOnce({
      data: null,
      error: { code: "57014", message: "canceling statement" },
    });
    const outage = await producer().act(context(), form({ step: "prove" }));
    expect(outage.status).toBe(503);
    expect(clearsLanding(outage)).toBe(false);
  });

  it("redeems nothing for a browser signed in as anyone else or not at all, or for another step", async () => {
    for (const [someone, control] of [
      [null, '<a href="/login">Sign in</a>'],
      [SOMEONE, 'name="step" value="switch"'],
    ] as const) {
      sessionUser = someone;
      const response = await producer().act(context(), form({ step: "prove" }));
      expect(response.status).toBe(401);
      expect(clearsLanding(response)).toBe(false);
      await expect(response.text()).resolves.toContain(control);
    }

    sessionDown = true;
    const down = await producer().act(context(), form({ step: "prove" }));
    expect(down.status).toBe(503);
    expect(clearsLanding(down)).toBe(false);
    sessionDown = false;

    sessionUser = USER;
    expect(
      (await producer().act(context(), form({ step: "password" }))).status,
    ).toBe(410);
    expect(h.calls).toEqual([]);
  });
});

describe("AL-3339 ISM-29: a press binds the proof link only when the account it was sent to is signed in", () => {
  const pressArgs = z.looseObject({
    p_selector: z.string(),
    p_verifier_digest: z.string(),
    p_landing_sealed: z.string().nullable(),
  });

  function mailed(answer: Record<string, string | number | null> = {}) {
    const { selector, verifier } = newLinkSecrets();
    pressed = selector;

    const sealed = sealWithVerifier(TOKEN, verifier, {
      tenantId: TENANT,
      nameGeneration: 0,
      surface: "donor_account",
      kind: "monthly_gift_proof",
      selector,
    });

    const link = { kind: "monthly_gift_proof", surface: "donor_account" };

    h.press.mockImplementation((args) => {
      const key = pressArgs.parse(args);
      expect(key.p_selector).toBe(selector);
      expect(key.p_verifier_digest).toBe(
        `\\x${verifierDigest(selector, verifier).toString("hex")}`,
      );

      return key.p_landing_sealed === null
        ? {
            ...link,
            status: "sealable",
            sealed_credential: sealed.toString("base64"),
            recipient_user_id: USER.id,
            ...answer,
          }
        : { ...link, status: "redeemed", landing_seconds: 900 };
    });

    const press = (landingId?: string) =>
      postStep(selector, { step: "redeem", verifier }, landingId);

    return { selector, verifier, press };
  }

  function expectUnbound(response: Response) {
    expect(h.press).toHaveBeenCalledOnce();
    expect(h.press).toHaveBeenCalledWith(
      expect.objectContaining({ p_landing_sealed: null }),
    );
    expect(h.open).not.toHaveBeenCalled();
    expect(
      response.headers
        .getSetCookie()
        .filter((cookie) => /^asym_landing=[^;]/.test(cookie)),
    ).toEqual([]);
  }

  it("leaves the link unbound for someone else's session and offers to sign out and continue", async () => {
    sessionUser = SOMEONE;
    const { selector, verifier, press } = mailed();
    const response = await press();
    expect(response.status).toBe(401);
    expectUnbound(response);
    const html = await response.text();
    expect(html).toContain(
      "<h1>You’re signed in with a different account</h1>",
    );
    expect(html).toContain(`<p>${OTHER_ACCOUNT_MESSAGE}</p>`);
    expect(html).toContain(
      `<form method="post" action="/auth/link/${selector}">`,
    );
    expect(html).toContain('name="step" value="switch"');
    expect(html).not.toContain(verifier);

    for (const { id, email } of [USER, SOMEONE]) {
      expect(html).not.toContain(id);
      expect(html).not.toContain(email);
    }
  });

  it("leaves the link unbound for a signed-out browser and asks it to sign in", async () => {
    sessionUser = null;
    const { press } = mailed();
    const response = await press();
    expect(response.status).toBe(401);
    expectUnbound(response);
    const html = await response.text();
    expect(html).toContain("<h1>Sign in to confirm your monthly gift</h1>");
    expect(html).toContain('<a href="/login">Sign in</a>');
    expect(html).not.toContain("<form");
  });

  it("binds the link for the account it was sent to", async () => {
    const { press } = mailed();
    const response = await press();
    expect(response.status).toBe(200);
    expect(h.press).toHaveBeenCalledTimes(2);
    await expect(response.text()).resolves.toContain(
      'name="step" value="prove"',
    );
  });

  it("answers 503 and binds nothing while the session cannot be read", async () => {
    sessionDown = true;
    const { press } = mailed();
    const response = await press();
    expect(response.status).toBe(503);
    expectUnbound(response);
  });

  it("refuses a link that names no account, and binds nothing", async () => {
    const { press } = mailed({ recipient_user_id: null });
    const response = await press();
    expect(response.status).toBe(410);
    expectUnbound(response);
  });

  it("resumes a link this browser already holds, so its account can sign in and go on", async () => {
    sessionUser = SOMEONE;
    const { press } = mailed({ status: "resumed", landing_seconds: 600 });
    const response = await press(LANDING);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(new RegExp(`^asym_landing=${LANDING};`)),
    ]);
    await expect(response.text()).resolves.toContain(
      'name="step" value="switch"',
    );
  });
});
