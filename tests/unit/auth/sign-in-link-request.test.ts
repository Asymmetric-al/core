import { createHash } from "node:crypto";

import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createAuthRequests } from "./next-auth-request";
import {
  createSignInWorld,
  HOST_A,
  HOST_B,
  TENANT_A,
  TENANT_B,
  VISITOR,
} from "./sign-in-world";
import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import { issuanceLimitKeys } from "../../../packages/api/src/auth/issuance-keys";
import type { LinkMail } from "../../../packages/api/src/auth/link-request";
import { signInLinkRoute } from "../../../packages/api/src/auth/sign-in-link-request";
import { isBareMailbox } from "../../../packages/api/src/email/address";
import { unaddressableMail } from "../../../packages/api/src/email/gateway";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const { inRequest, settle } = createAuthRequests();

let at: ReturnType<typeof createSignInWorld>;
const consent = vi.fn<LinkMail["authMailConsent"]>();
const deliver = vi.fn<LinkMail["deliverAuthMail"]>();

const route = signInLinkRoute({
  authMailConsent: consent,
  deliverAuthMail: deliver,
});

const logged: unknown[][] = [];

function ask(
  body: unknown,
  options: {
    tenant?: string | null;
    host?: string;
    cookie?: string;
    role?: string;
  } = {},
) {
  const tenant = options.tenant === undefined ? TENANT_A : options.tenant;
  const host = options.host ?? HOST_A;

  const headers = new Headers({
    host,
    "content-type": "application/json",
    "x-asym-role-class": options.role ?? "donor",
    "x-forwarded-for": VISITOR,
  });

  if (tenant !== null) {
    headers.set("x-asym-account-tenant", tenant);
  }

  if (options.cookie) {
    headers.set("cookie", options.cookie);
  }

  return inRequest(
    new Request(`https://${host}/api/auth/sign-in-link`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    route,
  );
}

const seen = async (response: Response) => ({
  status: response.status,
  body: await response.text(),
  headers: [...response.headers.keys()],
});

function askCookie(response: Response): string {
  const [line] = response.headers.getSetCookie();
  assert.isDefined(line);
  const [pair] = line.split(";");
  assert.isDefined(pair);

  return pair;
}

const requestsOf = (cookie: string) =>
  (cookie.split("=")[1]?.split(".") ?? []).slice(1).map((kept) => ({
    secret: kept.slice(0, 43),
    next: Buffer.from(kept.slice(43), "base64url").toString(),
  }));

const secretsOf = (cookie: string) =>
  requestsOf(cookie).map(({ secret }) => secret);

const lastMail = (): AuthMail => {
  const mail = deliver.mock.calls.at(-1)?.[1];
  assert.isDefined(mail);

  return mail;
};

beforeEach(() => {
  at = createSignInWorld();
  at.install();
  consent.mockReset().mockResolvedValue({ allowed: true });
  deliver.mockReset().mockResolvedValue({ status: "sent" });
  logged.length = 0;

  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...line: unknown[]) => {
      logged.push(line);
    });
  }
});

afterEach(async () => {
  await settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("asking for a sign-in mail on an organization's address (AL-2671 FR-59, FR-87)", () => {
  it("answers, works and mails the same for every address, and asks the provider for nothing", async () => {
    at.world.addLogin("here@example.test");
    at.world.members.add(`${TENANT_A}|here@example.test`);
    at.world.addLogin("elsewhere@example.test");
    at.world.members.add(`${TENANT_B}|elsewhere@example.test`);
    at.world.addLogin("waiting@example.test", { confirmed: false });
    at.world.addLogin("operator@example.test");
    at.world.operators.add("operator@example.test");

    const seenByCase: unknown[] = [];

    for (const email of [
      "here@example.test",
      "elsewhere@example.test",
      "waiting@example.test",
      "operator@example.test",
      "nobody@example.test",
    ]) {
      at.world.calls.length = 0;
      const answer = await ask({ email });
      expect(at.world.calls, "work before the answer").toEqual([]);
      const cookie = askCookie(answer);
      await settle();
      const { subject, text } = lastMail();

      seenByCase.push({
        ...(await seen(answer)),
        cookie: cookie.split("=")[0],
        calls: [...at.world.calls],
        mail: [
          subject,
          text
            .replace(/\/auth\/link\/\S+/, "/auth/link/…")
            .replace(/\d{4} \d{4}/, "0000 0000"),
        ],
      });
    }

    const [first] = seenByCase;
    expect(first).toMatchObject({ status: 200, cookie: "__Host-sign-in" });

    for (const other of seenByCase) {
      expect(other).toEqual(first);
    }

    expect(at.world.calls.filter((call) => call.includes("/auth/v1/"))).toEqual(
      [],
    );
    expect(at.world.rows).toHaveLength(5);
  });

  it("mails one link and one code from that organization, and names no code in the subject", async () => {
    const answer = await ask({ email: EMAIL });
    const [secret] = secretsOf(askCookie(answer));
    await settle();

    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({
      tenantId: TENANT_A,
      purpose: "auth_sign_in",
      recipient: { kind: "link", email: EMAIL },
    });

    const { subject, text, html } = lastMail();
    const { selector, code } = at.world.row();
    expect(subject).toBe("Sign in to Hope Mission");
    expect(text).toContain(`https://${HOST_A}/auth/link/${selector}#v1.`);
    const shown = /(\d{4}) (\d{4})/.exec(text);
    assert.isNotNull(shown);
    expect(html).toContain(shown[0]);

    assert.isDefined(secret);

    const withTheSecretOfThisBrowser = createHash("sha256")
      .update(`asym.sign-in.code.v1|${secret}|${shown[1]}${shown[2]}`)
      .digest("hex");

    expect(code).toBe(`\\x${withTheSecretOfThisBrowser}`);
  });

  it("mails an address typed in full-width letters or capitals once, in the one form the records keep", async () => {
    deliver.mockImplementation(async ({ recipient }) =>
      isBareMailbox(recipient.email) ? { status: "sent" } : unaddressableMail(),
    );

    for (const typed of [
      "ｄｏｎｏｒ＠ｅｘａｍｐｌｅ．ｔｅｓｔ",
      " Donor@Example.test ",
    ]) {
      const plain = askCookie(await ask({ email: EMAIL }));
      await settle();
      deliver.mockClear();
      consent.mockClear();
      const answer = await ask({ email: typed }, { cookie: plain });
      await settle();

      expect(secretsOf(askCookie(answer))).toHaveLength(2);
      expect(consent.mock.calls.map(([{ email }]) => email)).toEqual([EMAIL]);
      expect(
        deliver.mock.calls.map(([{ recipient }]) => recipient.email),
      ).toEqual([EMAIL]);
      expect(at.world.row()).toMatchObject({ email: EMAIL, status: "issued" });
    }
  });

  it("counts mails for each organization by itself, the mailbox together with its other mails", async () => {
    await ask({ email: EMAIL });
    await ask({ email: EMAIL }, { tenant: TENANT_B, host: HOST_B });
    await settle();

    const [a, b] = at.world.mailKeys;
    expect(a).toEqual({
      account: issuanceLimitKeys(TENANT_A, EMAIL, VISITOR)[0],
      address: `${TENANT_A}|${VISITOR}|sign_in`,
    });
    expect(b?.account).not.toBe(a?.account);
    expect(b?.address).toBe(`${TENANT_B}|${VISITOR}|sign_in`);
    expect(at.world.calls).not.toContain("take_link_issuance");
  });

  it("looks the same when no mail may go out, and then leaves no live link", async () => {
    const plain = await seen(await ask({ email: EMAIL }));
    await settle();
    at.world.rows.length = 0;
    deliver.mockClear();

    at.world.limited.add("mail");
    await expect(seen(await ask({ email: EMAIL }))).resolves.toEqual(plain);
    await settle();
    at.world.limited.clear();

    consent.mockResolvedValueOnce({ allowed: false });
    await expect(seen(await ask({ email: EMAIL }))).resolves.toEqual(plain);
    await settle();

    at.world.names.delete(TENANT_A);
    await expect(seen(await ask({ email: EMAIL }))).resolves.toEqual(plain);
    await settle();
    at.world.names.set(TENANT_A, "Hope Mission");

    at.world.down.add("issue_sign_in");
    await expect(seen(await ask({ email: EMAIL }))).resolves.toEqual(plain);
    await settle();
    at.world.down.clear();

    expect(at.world.rows).toEqual([]);
    expect(deliver).not.toHaveBeenCalled();

    deliver.mockResolvedValueOnce({ status: "failed" });
    await expect(seen(await ask({ email: EMAIL }))).resolves.toEqual(plain);
    await settle();
    expect(at.world.row().status).toBe("ended");
  });

  it("sends nothing in a name it cannot read", async () => {
    at.world.names.set(TENANT_A, "");
    await ask({ email: EMAIL });
    await settle();

    expect(deliver).not.toHaveBeenCalled();
    expect(at.world.rows).toEqual([]);
  });

  it("keeps the last five requests for one address in the browser, and starts anew for another", async () => {
    let cookie = askCookie(await ask({ email: EMAIL }));
    const [first] = secretsOf(cookie);
    assert.isDefined(first);

    for (let i = 0; i < 4; i += 1) {
      cookie = askCookie(await ask({ email: EMAIL }, { cookie }));
    }

    expect(secretsOf(cookie)).toHaveLength(5);
    expect(secretsOf(cookie)).toContain(first);
    cookie = askCookie(await ask({ email: EMAIL }, { cookie }));
    expect(secretsOf(cookie)).toHaveLength(5);
    expect(secretsOf(cookie)).not.toContain(first);

    expect(
      secretsOf(askCookie(await ask({ email: "b@example.test" }, { cookie }))),
    ).toHaveLength(1);
  });

  it("keeps the ask for thirty minutes, for this host alone and out of the page's reach", async () => {
    const [line] = (await ask({ email: EMAIL })).headers.getSetCookie();
    expect(line?.split("; ").slice(1)).toEqual([
      "Path=/",
      "Max-Age=1800",
      "SameSite=Lax",
      "Secure",
      "HttpOnly",
    ]);
    expect(line).not.toContain(EMAIL);
  });

  it("keeps where the person was going only when it is a safe path of this app", async () => {
    const kept = async (next: string) =>
      requestsOf(askCookie(await ask({ email: EMAIL, next })))[0]?.next;

    await expect(kept("/donor-dashboard/history")).resolves.toBe(
      "/donor-dashboard/history",
    );
    await expect(kept("https://elsewhere.example.test/")).resolves.toBe("");
    await expect(kept("//elsewhere.example.test")).resolves.toBe("");
    await expect(kept(`/${"a".repeat(2048)}`)).resolves.toBe("");
    await expect(kept(`/${"é".repeat(1000)}`)).resolves.toBe("");
  });

  it("keeps where each request was going with that request", async () => {
    const first = askCookie(await ask({ email: EMAIL, next: "/a" }));

    const cookie = askCookie(
      await ask({ email: EMAIL, next: "/b" }, { cookie: first }),
    );

    expect(requestsOf(cookie).map(({ next }) => next)).toEqual(["/b", "/a"]);
    expect(secretsOf(cookie)[1]).toBe(secretsOf(first)[0]);
  });

  it("stays small enough for a browser by leaving out the oldest requests, never the newest", async () => {
    const long = (mark: string) => `/${mark.repeat(1200)}`;
    let cookie = "";
    let line = "";

    for (const mark of ["a", "b", "c", "d"]) {
      const answer = await ask({ email: EMAIL, next: long(mark) }, { cookie });
      cookie = askCookie(answer);
      line = answer.headers.getSetCookie()[0] ?? "";
      expect(line.length).toBeLessThan(3700);
    }

    expect(requestsOf(cookie).map(({ next }) => next)).toEqual([
      long("d"),
      long("c"),
    ]);

    const longest = `/${"z".repeat(2047)}`;
    const answer = await ask({ email: EMAIL, next: longest }, { cookie });
    expect(requestsOf(askCookie(answer)).map(({ next }) => next)).toEqual([
      longest,
    ]);
  });

  it("asks for a usable address, and sets nothing without one", async () => {
    for (const email of [
      "",
      " ",
      "a".repeat(321),
      7,
      ` ${"b".repeat(32)}@Donor-Login.invalid `,
      `${"b".repeat(32)}＠ｄｏｎｏｒ－ｌｏｇｉｎ．ｉｎｖａｌｉｄ`,
    ]) {
      const answer = await ask({ email });
      expect(answer.status).toBe(400);
      await expect(answer.json()).resolves.toMatchObject({
        ok: false,
        code: "SIGN_IN_LINK_INVALID",
      });
      expect(answer.headers.getSetCookie()).toEqual([]);
    }

    await settle();
    expect(at.world.calls).toEqual([]);
  });

  it("does not exist where no organization's donor address was asked", async () => {
    for (const options of [
      { tenant: null },
      { tenant: "not-an-organization" },
      { role: "staff" },
      { role: "missionary" },
    ]) {
      const answer = await ask({ email: EMAIL }, options);
      expect(answer.status).toBe(404);
      await expect(answer.text()).resolves.toBe("");
      expect(answer.headers.getSetCookie()).toEqual([]);
    }

    await settle();
    expect(at.world.calls).toEqual([]);
  });

  it("writes neither the address nor the code to a log", async () => {
    at.world.down.add("issue_sign_in");
    await ask({ email: EMAIL });
    await settle();
    at.world.down.clear();
    deliver.mockRejectedValueOnce(new Error(`failed for ${EMAIL}`));
    await ask({ email: EMAIL });
    await settle();

    const lines = JSON.stringify(logged);
    expect(lines).toContain("sign_in_link_unavailable");
    expect(lines).not.toContain(EMAIL);
    expect(lines).not.toMatch(/\d{8}/);
  });
});
