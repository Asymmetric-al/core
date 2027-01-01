import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createSignInVisit, isSignedIn } from "./sign-in-visit";
import type { Browser } from "./sign-in-visit";
import { PASSWORD, TENANT_A, TENANT_B, VISITOR } from "./sign-in-world";
import { selectorOf } from "../../../packages/api/src/auth/sign-in-ask-cookie";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const ASK = "__Host-sign-in";
const VERIFY = "POST /auth/v1/verify";
const HISTORY = "/donor-dashboard/history";
const GIFTS = "/auth/monthly-gifts";

const FUND = "20000000-0000-4000-8000-0000000000f1";

const waitingGift = (): [string, string] => [
  "entry-gift",
  Buffer.from(`/checkout?fund_id=${FUND}&amount=25.00`).toString("base64url"),
];

const realTimeout = globalThis.setTimeout;

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;
const waits: number[] = [];
const logged: unknown[][] = [];

const codeOf = async (response: Response) => ({
  status: response.status,
  ...z.record(z.string(), z.unknown()).parse(await response.json()),
});

beforeEach(() => {
  visit = createSignInVisit();
  visit.install();
  browser = new Map();
  waits.length = 0;
  logged.length = 0;
  vi.stubGlobal("setTimeout", (run: () => void, milliseconds = 0) => {
    waits.push(milliseconds);

    return realTimeout(run, milliseconds >= 1000 ? 0 : milliseconds);
  });

  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...line: unknown[]) => {
      logged.push(line);
    });
  }
});

afterEach(async () => {
  await visit.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signing in with the code of a sign-in mail (AL-2671 FR-59, FR-87)", () => {
  it.each([
    ["an account here", "here"],
    ["an account only at another organization", "elsewhere"],
    ["a login whose confirmation was lost", "waiting"],
    ["an address nobody knows", "nobody"],
  ])(
    "gives %s a session here, once, and claims its record at this organization alone",
    async (_who, kind) => {
      if (kind !== "nobody") {
        visit.world.addLogin(EMAIL, { confirmed: kind !== "waiting" });
      }

      visit.world.members.add(
        `${kind === "elsewhere" ? TENANT_B : TENANT_A}|${EMAIL}`,
      );
      const { code } = await visit.askForMail(EMAIL, { browser });
      const answer = await visit.enterCode(code, { browser });

      await expect(codeOf(answer)).resolves.toEqual({
        status: 200,
        ok: true,
        to: "/donor-dashboard",
      });
      expect(answer.headers.get("cache-control")).toContain("no-store");
      expect(isSignedIn(browser)).toBe(true);
      expect(browser.has(ASK)).toBe(false);
      expect(visit.world.row().status).toBe("opened");
      expect(visit.world.row().user).toBe(
        visit.world.loginAt(TENANT_A, EMAIL)?.id,
      );
      expect(visit.world.claimed).toEqual([TENANT_A]);
      expect(visit.world.settled).toEqual(["accepted"]);

      const later: Browser = new Map();
      expect((await visit.enterCode(code, { browser: later })).status).toBe(
        401,
      );
    },
  );

  it("takes away the password that was set before the address was confirmed", async () => {
    const login = visit.world.addDonorLogin(TENANT_A, EMAIL, {
      confirmed: false,
    });

    const { code } = await visit.askForMail(EMAIL, { browser });
    expect((await visit.enterCode(code, { browser })).status).toBe(200);

    expect(login.password).toBeNull();
    expect(visit.world.calls).toContain("POST /auth/v1/logout");
  });

  it("leaves the password of a confirmed login alone", async () => {
    const login = visit.world.addDonorLogin(TENANT_A, EMAIL);
    const { code } = await visit.askForMail(EMAIL, { browser });
    expect((await visit.enterCode(code, { browser })).status).toBe(200);
    expect(login.password).toBe(PASSWORD);
  });

  it("takes the code with spaces and hyphens, and asks again for anything that is no code, without counting it", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser });

    for (const typed of ["", "1234567", "123456789", "1234567a", 7, null]) {
      const answer = await codeOf(await visit.enterCode(typed, { browser }));
      expect(answer).toMatchObject({
        status: 400,
        ok: false,
        code: "SIGN_IN_CODE_INVALID",
      });
    }

    expect(visit.world.limitKeys).toEqual([]);

    const spaced = ` ${code.slice(0, 4)} ${code.slice(4, 6)}-${code.slice(6)} `;
    expect((await visit.enterCode(spaced, { browser })).status).toBe(200);
  });

  it("refuses a wrong code, a used one, an operator's, a limited try and one without the ask in the same words, and keeps the ask", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser });
    const kept = browser.get(ASK);
    const wrong = code === "00000000" ? "00000001" : "00000000";
    const refusal = await visit.enterCode(wrong, { browser });
    expect(refusal.headers.getSetCookie()).toEqual([]);
    const words = await codeOf(refusal);
    expect(words).toMatchObject({ status: 401, code: "SIGN_IN_CODE_REFUSED" });
    expect(visit.world.settled).toEqual(["refused"]);
    expect(visit.world.row().tries).toBe(1);
    expect(browser.get(ASK)).toBe(kept);

    visit.world.operators.add(EMAIL);
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toEqual(words);
    visit.world.operators.clear();

    visit.world.limited.add("attempt");
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toEqual(words);
    visit.world.limited.clear();

    await expect(codeOf(await visit.enterCode(code))).resolves.toEqual(words);

    expect((await visit.enterCode(code, { browser })).status).toBe(200);
    await expect(
      codeOf(
        await visit.enterCode(code, { browser: new Map([[ASK, kept ?? ""]]) }),
      ),
    ).resolves.toEqual(words);
  });

  it("takes a code only for the account its request was made for", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser });
    const kept = browser.get(ASK) ?? "";
    const otherAccount = "0".repeat(64);

    const moved: Browser = new Map([
      [ASK, `${otherAccount}${kept.slice(otherAccount.length)}`],
    ]);

    await expect(
      codeOf(await visit.enterCode(code, { browser: moved })),
    ).resolves.toMatchObject({ status: 401, code: "SIGN_IN_CODE_REFUSED" });
    expect(visit.world.limitKeys.at(-1)?.account).toBe(otherAccount);
    expect((await visit.enterCode(code, { browser })).status).toBe(200);

    const secret = "s".repeat(43);
    expect(selectorOf({ account: otherAccount }, secret)).not.toBe(
      selectorOf({ account: "1".repeat(64) }, secret),
    );
  });

  it("takes only the newest mail's code, and still that one after an ask that sent no mail", async () => {
    const first = await visit.askForMail(EMAIL, { browser });
    const second = await visit.askForMail(EMAIL, { browser });
    visit.world.limited.add("mail");
    await visit.askForMail(EMAIL, { browser });
    visit.world.limited.clear();

    expect(first.code).not.toBe(second.code);
    expect((await visit.enterCode(first.code, { browser })).status).toBe(401);

    expect((await visit.enterCode(second.code, { browser })).status).toBe(200);
  });

  it("counts codes for each organization and address, apart from passwords", async () => {
    const other: Browser = new Map();
    await visit.askForMail(EMAIL, { browser });
    await visit.askForMail(EMAIL, { browser: other, tenant: TENANT_B });
    await visit.enterCode("00000000", { browser });
    await visit.enterCode("00000000", { browser: other, tenant: TENANT_B });
    await visit.enterPassword(EMAIL, "a wrong phrase", { browser });

    const [a, b, password] = visit.world.limitKeys;
    expect(a?.address).toBe(`${TENANT_A}|${VISITOR}`);
    expect(b?.address).toBe(`${TENANT_B}|${VISITOR}`);
    expect(new Set([a?.account, b?.account, password?.account]).size).toBe(3);
  });

  it("uses nothing up while another person is signed in in this browser", async () => {
    visit.world.addLogin("other@example.test");
    const first = await visit.askForMail("other@example.test", { browser });
    expect((await visit.enterCode(first.code, { browser })).status).toBe(200);

    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.settled.length = 0;
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject({ status: 409, code: "SIGN_IN_OTHER_ACCOUNT" });
    expect(visit.world.row().status).toBe("issued");
    expect(visit.world.settled).toEqual(["provider_failed"]);
    expect(browser.has(ASK)).toBe(true);
  });

  it("waits one second, then two, with the same token while the provider is busy", async () => {
    visit.world.addLogin(EMAIL);
    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.verify.push("busy", "busy");
    waits.length = 0;
    expect((await visit.enterCode(code, { browser })).status).toBe(200);
    expect(waits.filter((milliseconds) => milliseconds >= 1000)).toEqual([
      1000, 2000,
    ]);
    expect(visit.world.verified).toHaveLength(3);
    expect(new Set(visit.world.verified).size).toBe(1);
  });

  it("waits a second for a place among the codes entered at the same moment from one address", async () => {
    visit.world.addLogin(EMAIL);
    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.crowdedAttempts = 1;
    waits.length = 0;
    expect((await visit.enterCode(code, { browser })).status).toBe(200);
    expect(waits.filter((milliseconds) => milliseconds >= 1000)).toEqual([
      1000,
    ]);
    expect(visit.world.row().tries).toBe(0);
  });

  it("gives the code back when the provider stays busy, holding no attempt meanwhile", async () => {
    visit.world.addLogin(EMAIL);
    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.verify.push("busy", "busy", "busy");
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject({ status: 503, code: "SIGN_IN_BUSY" });
    expect(visit.world.verified).toHaveLength(3);
    expect(visit.world.settled).toEqual(["accepted"]);
    expect(visit.world.calls.indexOf("settle_sign_in_attempt")).toBeLessThan(
      visit.world.calls.indexOf(VERIFY),
    );
    expect(visit.world.row().status).toBe("issued");
    expect(browser.has(ASK)).toBe(true);
    expect((await visit.enterCode(code, { browser })).status).toBe(200);
  });

  it.each(["waiting", "nobody"])(
    "finishes for %s after the provider confirmed the address and its answer was lost",
    async (kind) => {
      if (kind === "waiting") {
        visit.world.addLogin(EMAIL, { confirmed: false });
      }

      const { code } = await visit.askForMail(EMAIL, { browser });
      visit.world.verify.push("lost");
      await expect(
        codeOf(await visit.enterCode(code, { browser })),
      ).resolves.toMatchObject({ status: 503, code: "SIGN_IN_UNAVAILABLE" });
      expect(visit.world.row().status).toBe("issued");
      expect(isSignedIn(browser)).toBe(false);
      expect((await visit.enterCode(code, { browser })).status).toBe(200);
      expect(isSignedIn(browser)).toBe(true);
    },
  );

  it("asks for a new mail when the code could not be given back", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.down.add("provider");
    visit.world.limited.add("release");
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject({ status: 503, code: "SIGN_IN_UNFINISHED" });

    visit.world.down.clear();
    visit.world.limited.clear();
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject({ status: 401, code: "SIGN_IN_CODE_REFUSED" });
  });

  it("leaves the request of another tab alone when an older code could not be finished", async () => {
    const older = await visit.askForMail(EMAIL, { browser });
    visit.world.down.add("provider");
    visit.world.limited.add("release");

    const late = await visit.enterCode(older.code, {
      browser: new Map(browser),
    });

    expect(late.status).toBe(503);
    visit.world.down.clear();
    visit.world.limited.clear();

    const newer = await visit.askForMail(EMAIL, { browser });
    expect(late.headers.getSetCookie()).toEqual([]);
    expect((await visit.enterCode(newer.code, { browser })).status).toBe(200);
  });

  it.each([
    ["was taken and its answer lost", "lost", false, "SIGN_IN_UNAVAILABLE"],
    ["was never taken", "not taken", false, "SIGN_IN_UNAVAILABLE"],
    [
      "was taken and could not be given back",
      "lost",
      true,
      "SIGN_IN_UNFINISHED",
    ],
  ] as const)(
    "says whether the same code still works when it %s",
    async (_what, take, stuck, said) => {
      const { code } = await visit.askForMail(EMAIL, { browser });
      visit.world.takes.push(take);

      if (stuck) {
        visit.world.down.add("release_sign_in");
      }

      await expect(
        codeOf(await visit.enterCode(code, { browser })),
      ).resolves.toMatchObject({ status: 503, code: said });
      expect(visit.world.settled).toEqual(["provider_failed"]);
      visit.world.down.clear();

      expect((await visit.enterCode(code, { browser })).status).toBe(
        stuck ? 401 : 200,
      );
    },
  );

  it("asks the provider once more after an answer that says nothing, before it gives the code back", async () => {
    visit.world.addLogin(EMAIL);
    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.verify.push("down");
    expect((await visit.enterCode(code, { browser })).status).toBe(200);
    expect(visit.world.verified).toHaveLength(2);
    expect(new Set(visit.world.verified).size).toBe(1);
    expect(visit.world.calls).not.toContain("release_sign_in");
  });

  it("gives no session and nothing back when the proven mailbox is not the login's", async () => {
    visit.world.addLogin(EMAIL);
    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.limited.add("bind");
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject({ status: 503, code: "SIGN_IN_UNFINISHED" });
    expect(isSignedIn(browser)).toBe(false);
    expect(visit.world.ended).toEqual([EMAIL]);
    expect(visit.world.calls).not.toContain("release_sign_in");
  });

  it("signs in although the record could not be claimed, after a second try", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser });
    visit.world.claimFailures = 1;
    expect((await visit.enterCode(code, { browser })).status).toBe(200);
    expect(visit.world.claimed).toEqual([TENANT_A]);

    const second: Browser = new Map();
    const again = await visit.askForMail(EMAIL, { browser: second });
    visit.world.claimFailures = 2;
    expect(
      (await visit.enterCode(again.code, { browser: second })).status,
    ).toBe(200);
    expect(JSON.stringify(logged)).toContain("sign_in_claim_not_finished");
  });

  it("leads on to where the person was going", async () => {
    const { code } = await visit.askForMail(EMAIL, {
      browser,
      next: "/donor-dashboard/history",
    });

    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject({ to: "/donor-dashboard/history" });
  });

  it("leads to where the request of the entered code was going, not a later one that sent no mail", async () => {
    const sent = await visit.askForMail(EMAIL, { browser, next: GIFTS });
    visit.world.limited.add("mail");
    await visit.askMail(EMAIL, { browser, next: HISTORY });
    await visit.settle();

    await expect(
      codeOf(await visit.enterCode(sent.code, { browser })),
    ).resolves.toMatchObject({ status: 200, to: GIFTS });
  });

  it("leads to a gift that waits in this browser before anywhere else, and ends its cookie", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser, next: HISTORY });
    const [name, value] = waitingGift();
    browser.set(name, value);
    const answer = await codeOf(await visit.enterCode(code, { browser }));
    expect(answer).toHaveProperty(
      "to",
      expect.stringMatching(new RegExp(`^/checkout\\?fund_id=${FUND}&`)),
    );
    expect(browser.has(name)).toBe(false);
  });

  it.each([
    ["no record is found", "none", undefined, "/no-access"],
    [
      "no record is found on the way into the portal",
      "none",
      "/donor-dashboard/history",
      "/no-access",
    ],
    [
      "no record is found on the way elsewhere",
      "none",
      "/auth/monthly-gifts",
      "/auth/monthly-gifts",
    ],
    [
      "the record is already on the account",
      "already linked",
      undefined,
      "/donor-dashboard",
    ],
  ] as const)(
    "leads to the right page when %s",
    async (_what, record, next, to) => {
      visit.world.records.set(TENANT_A, record);
      const { code } = await visit.askForMail(EMAIL, { browser, next });
      const answer = await codeOf(await visit.enterCode(code, { browser }));
      expect(answer).toMatchObject({ status: 200, to });
      expect(isSignedIn(browser)).toBe(true);
    },
  );

  it.each([
    ["here, so the portal can say so", TENANT_A, HISTORY],
    ["elsewhere", TENANT_B, "/no-access"],
  ])(
    "leads a donor without a record on when the organization is suspended %s",
    async (_where, tenant, to) => {
      visit.world.records.set(TENANT_A, "none");
      visit.world.suspendedAt.add(tenant);

      const { code } = await visit.askForMail(EMAIL, {
        browser,
        next: HISTORY,
      });

      await expect(
        codeOf(await visit.enterCode(code, { browser })),
      ).resolves.toMatchObject({ status: 200, to });
    },
  );

  it("is unavailable, and counts nothing against the person, when its own records are", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser });
    const unavailable = { status: 503, code: "SIGN_IN_UNAVAILABLE" };

    visit.world.down.add("reserve_sign_in_attempt");
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject(unavailable);
    visit.world.down.clear();

    visit.world.down.add("redeem_sign_in");
    await expect(
      codeOf(await visit.enterCode(code, { browser })),
    ).resolves.toMatchObject(unavailable);
    expect(visit.world.settled).toEqual(["provider_failed"]);
    visit.world.down.clear();
    expect((await visit.enterCode(code, { browser })).status).toBe(200);
  });

  it("does not exist where no organization's donor address was asked, and writes no secret to a log", async () => {
    const { code } = await visit.askForMail(EMAIL, { browser });
    const answer = await visit.enterCode(code, { browser, tenant: null });
    expect(answer.status).toBe(404);
    await expect(answer.text()).resolves.toBe("");

    visit.world.down.add("provider");
    await visit.enterCode(code, { browser });
    const lines = JSON.stringify(logged);
    expect(lines).not.toContain(code);
    expect(lines).not.toContain(EMAIL);
  });
});
