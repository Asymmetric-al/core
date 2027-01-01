import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSignInVisit, isSignedIn } from "./sign-in-visit";
import type { Browser } from "./sign-in-visit";
import { PASSWORD, TENANT_A, TENANT_B, VISITOR } from "./sign-in-world";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const TOKEN = "POST /auth/v1/token";
const realTimeout = globalThis.setTimeout;

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;
const waits: number[] = [];

const seen = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers],
  body: await response.text(),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T12:00:00Z") });
  visit = createSignInVisit();
  visit.install();
  browser = new Map();
  waits.length = 0;
  vi.stubGlobal("setTimeout", (run: () => void, milliseconds = 0) => {
    waits.push(milliseconds);

    return realTimeout(run, milliseconds >= 1000 ? 0 : milliseconds);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await visit.settle();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a password on an organization's donor address (AL-2671 FR-59)", () => {
  it("signs in the account of that organization and ends an open ask", async () => {
    visit.world.addLogin(EMAIL);
    visit.world.members.add(`${TENANT_A}|${EMAIL}`);
    await visit.askForMail(EMAIL, { browser });
    const answer = await visit.enterPassword(EMAIL, PASSWORD, { browser });

    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toEqual({ ok: true });
    expect(isSignedIn(browser)).toBe(true);
    expect(browser.has("__Host-sign-in")).toBe(false);
    expect(visit.world.settled).toEqual(["accepted"]);
    expect(visit.world.ended).toEqual([]);
  });

  it.each([
    ["an account that exists only elsewhere", "members", TENANT_B],
    ["a staff member here without a donor account", "staff", TENANT_A],
  ] as const)(
    "answers the right password of %s as a wrong one, and keeps no session",
    async (_who, role, tenant) => {
      visit.world.addLogin(EMAIL);
      visit.world[role].add(`${tenant}|${EMAIL}`);

      const wrong = await seen(await visit.enterPassword(EMAIL, "a wrong one"));

      const unknown = await seen(
        await visit.enterPassword("nobody@example.test", PASSWORD),
      );

      visit.world.calls.length = 0;

      const right = await seen(
        await visit.enterPassword(EMAIL, PASSWORD, { browser }),
      );

      expect(right).toEqual(wrong);
      expect(unknown).toEqual(wrong);
      expect(right.status).toBe(401);
      expect(browser.size).toBe(0);
      expect(visit.world.settled).toEqual(["refused", "refused", "refused"]);
      expect(
        visit.world.calls.indexOf("organization_account_membership"),
      ).toBeLessThan(visit.world.calls.indexOf(TOKEN));

      expect(visit.world.calls).toContain(TOKEN);
      await visit.settle();
      expect(visit.world.ended).toEqual([]);
    },
  );

  it("gives every refusal the same least time", async () => {
    visit.world.addLogin(EMAIL);

    for (const [email, password] of [
      [EMAIL, "a wrong one"],
      [EMAIL, PASSWORD],
      ["nobody@example.test", PASSWORD],
      ["dönor@example.test", PASSWORD],
    ] as const) {
      waits.length = 0;
      expect((await visit.enterPassword(email, password)).status).toBe(401);
      expect(waits).toContain(1000);
    }

    visit.world.limited.add("attempt");
    waits.length = 0;
    expect((await visit.enterPassword(EMAIL, PASSWORD)).status).toBe(401);
    expect(waits).toContain(1000);
  });

  it("counts tries for each organization by itself", async () => {
    await visit.enterPassword(EMAIL, "a wrong one");
    await visit.enterPassword(EMAIL, "a wrong one", { tenant: TENANT_B });
    await visit.enterPassword(EMAIL, "a wrong one", { tenant: null });

    const [a, b, shared] = visit.world.limitKeys;
    expect(a?.address).toBe(`${TENANT_A}|${VISITOR}`);
    expect(b?.address).toBe(`${TENANT_B}|${VISITOR}`);
    expect(a?.account).not.toBe(b?.account);
    expect(a?.account).not.toContain("@");
    expect(shared).toEqual({ account: EMAIL, address: VISITOR });
  });

  it("is unavailable when it cannot tell whose accounts there are, and asks the provider for nothing", async () => {
    visit.world.addLogin(EMAIL);
    visit.world.down.add("organization_account_membership");
    const answer = await visit.enterPassword(EMAIL, PASSWORD, { browser });
    expect(answer.status).toBe(503);
    expect(visit.world.calls).not.toContain(TOKEN);
    expect(visit.world.settled).toEqual(["provider_failed"]);
    expect(browser.size).toBe(0);
  });

  it("changes nothing on the shared address", async () => {
    visit.world.addLogin(EMAIL);

    const answer = await visit.enterPassword(EMAIL, PASSWORD, {
      browser,
      tenant: null,
    });

    expect(answer.status).toBe(200);
    expect(isSignedIn(browser)).toBe(true);
    expect(visit.world.calls).not.toContain("organization_account_membership");
    expect(waits).not.toContain(1000);
  });
});
