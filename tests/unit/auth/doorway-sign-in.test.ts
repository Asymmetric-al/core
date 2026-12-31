import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSignInVisit, isSignedIn } from "./sign-in-visit";
import type { Browser } from "./sign-in-visit";
import { TENANT_A, TENANT_B } from "./sign-in-world";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const ASK = "__Host-sign-in";
const NOTICE = "__Host-signed-in";
const realTimeout = globalThis.setTimeout;

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;

beforeEach(() => {
  visit = createSignInVisit();
  visit.install();
  browser = new Map();
  vi.stubGlobal("setTimeout", (run: () => void, milliseconds = 0) =>
    realTimeout(run, milliseconds >= 1000 ? 0 : milliseconds),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await visit.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("pressing the link of a sign-in mail (AL-2671 FR-59, FR-87)", () => {
  it("signs in the browser that asked, and says nothing about it afterwards", async () => {
    const link = await visit.askForMail(EMAIL, {
      browser,
      next: "/donor-dashboard/history",
    });

    const answer = await visit.pressLink(link, { browser });

    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe("/donor-dashboard/history");
    expect(isSignedIn(browser)).toBe(true);
    expect(browser.has(ASK)).toBe(false);
    expect(browser.has(NOTICE)).toBe(false);
    expect(visit.world.row().status).toBe("opened");
    expect(visit.world.claimed).toEqual([TENANT_A]);
    expect((await visit.enterCode(link.code, { browser })).status).toBe(401);
  });

  it("signs in only the browser it is pressed in, which then has to say who is signed in", async () => {
    const link = await visit.askForMail(EMAIL, {
      browser,
      next: "/donor-dashboard/history",
    });

    const other: Browser = new Map();
    const answer = await visit.pressLink(link, { browser: other });

    expect(answer.headers.get("location")).toBe("/donor-dashboard");
    expect(isSignedIn(other)).toBe(true);
    expect(other.has(NOTICE)).toBe(true);

    const notice = answer.headers
      .getSetCookie()
      .find((line) => line.startsWith(NOTICE));

    expect(notice?.split("; ")).toEqual(
      expect.arrayContaining([`${NOTICE}=1`, "Path=/", "Max-Age=600"]),
    );
    expect(notice).toMatch(/SameSite=lax/i);
    expect(notice).toContain("Secure");
    expect(notice).not.toMatch(/Domain|HttpOnly/i);
    expect(isSignedIn(browser)).toBe(false);
  });

  it("leads to where the request of the pressed link was going, not a later one that sent no mail", async () => {
    const link = await visit.askForMail(EMAIL, {
      browser,
      next: "/auth/monthly-gifts",
    });

    visit.world.limited.add("mail");
    await visit.askMail(EMAIL, { browser, next: "/donor-dashboard/history" });
    await visit.settle();

    const answer = await visit.pressLink(link, { browser });
    expect(answer.headers.get("location")).toBe("/auth/monthly-gifts");
  });

  it("asks for a new email when the link was taken and could not be given back", async () => {
    const link = await visit.askForMail(EMAIL, { browser });
    visit.world.takes.push("lost");
    visit.world.down.add("release_sign_in");
    const answer = await visit.pressLink(link, { browser });
    expect(answer.status).toBe(503);
    const page = await answer.text();
    expect(page).toContain("finish signing you in");
    expect(page).toContain("Ask for a new email");

    visit.world.down.clear();
    expect((await visit.pressLink(link, { browser })).status).toBe(410);
  });

  it("answers that the link can't be opened now while the organization's name is unreadable, uses nothing up, and works afterwards", async () => {
    const link = await visit.askForMail(EMAIL, { browser });
    const name = visit.world.names.get(TENANT_A) ?? "";
    await visit.openLink(link, { browser });
    visit.world.names.set(TENANT_A, "");

    for (const answer of [
      await visit.openLink(link, { browser: new Map() }),
      await visit.submitStep(
        link.selector,
        { step: "redeem", verifier: link.verifier },
        { browser },
      ),
    ]) {
      expect(answer.status).toBe(503);
      const page = await answer.text();
      expect(page).toContain("We can’t open this link right now");
      expect(page).toContain("Your link may still work");
      expect(page).not.toContain("<form");
      expect(page).not.toContain(link.verifier);
    }

    expect(visit.world.calls).not.toContain("redeem_sign_in");
    expect(visit.world.row().status).toBe("issued");
    expect(isSignedIn(browser)).toBe(false);

    visit.world.names.set(TENANT_A, name);
    expect((await visit.pressLink(link, { browser })).status).toBe(303);
  });

  it("does not read as asked here when the browser asked for another address", async () => {
    const link = await visit.askForMail(EMAIL, { browser });
    const other: Browser = new Map();
    await visit.askForMail("other@example.test", { browser: other });
    await visit.pressLink(link, { browser: other });
    expect(other.has(NOTICE)).toBe(true);
  });

  it("ends the link with the code, and the older mail with the newer", async () => {
    const first = await visit.askForMail(EMAIL, { browser });
    const second = await visit.askForMail(EMAIL, { browser });
    expect((await visit.pressLink(first)).status).toBe(410);
    expect((await visit.enterCode(second.code, { browser })).status).toBe(200);
    expect((await visit.pressLink(second)).status).toBe(410);
    expect(visit.world.verified).toHaveLength(1);
  });

  it("asks a person with another account to sign out first, and uses nothing up", async () => {
    visit.world.addLogin("other@example.test");
    const theirs = await visit.askForMail("other@example.test", { browser });
    await visit.enterCode(theirs.code, { browser });

    const link = await visit.askForMail(EMAIL);
    const answer = await visit.pressLink(link, { browser });
    expect(answer.status).toBe(401);
    await expect(answer.text()).resolves.toContain("signs in another account");
    expect(visit.world.row().status).toBe("issued");
    expect((await visit.pressLink(link)).status).toBe(303);
  });

  it("asks to wait while the provider is busy, and the same link works afterwards", async () => {
    const link = await visit.askForMail(EMAIL, { browser });
    visit.world.verify.push("busy", "busy", "busy");
    const answer = await visit.pressLink(link, { browser });
    expect(answer.status).toBe(503);
    const page = await answer.text();
    expect(page).toContain("Many people are signing in from here right now");
    expect(page).toContain("open the link in your email again");
    expect(page).not.toContain(link.verifier);
    expect(browser.has(ASK)).toBe(true);
    expect((await visit.pressLink(link, { browser })).status).toBe(303);
  });

  it("gives the link back when no session came of it, and says so when it could not", async () => {
    const link = await visit.askForMail(EMAIL, { browser });
    visit.world.down.add("provider");
    expect((await visit.pressLink(link, { browser })).status).toBe(503);
    expect(visit.world.row().status).toBe("issued");

    visit.world.limited.add("release");
    const answer = await visit.pressLink(link, { browser });
    expect(answer.status).toBe(503);
    await expect(answer.text()).resolves.toContain("finish signing you in");
    expect(isSignedIn(browser)).toBe(false);
  });

  it("leaves a link of another kind to its own press, and another organization's link alone", async () => {
    const link = await visit.askForMail(EMAIL, { browser });
    const wrong = { ...link, verifier: `${link.verifier.slice(0, -4)}AAAA` };
    await visit.pressLink(wrong);
    expect(visit.world.calls).toContain("press_protected_link");

    visit.world.calls.length = 0;
    await visit.pressLink(link, { tenant: TENANT_B });
    await visit.pressLink(link, { tenant: null });
    expect(visit.world.calls).not.toContain("redeem_sign_in");
    expect(visit.world.row().status).toBe("issued");
  });
});
