import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSignInVisit, isSignedIn } from "./sign-in-visit";
import type { Browser } from "./sign-in-visit";
import { PASSWORD, TENANT_A } from "./sign-in-world";
import {
  CORE_COOKIE_NAMES,
  ownCookieName,
  withOwnCookieNames,
} from "../../../packages/auth/account-cookies";
import {
  CSRF_COOKIE,
  LANDING_COOKIE,
} from "../../../packages/api/src/auth/doorway-page";
import { POST as signOutPost } from "../../../packages/api/src/auth/signout";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const PRODUCT = /asym/i;

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;

const namesOf = (response: Response) =>
  response.headers.getSetCookie().map((line) => line.split("=")[0] ?? "");

const at = (tenant: string | null, cookie = "") =>
  new Request("https://hope.donor.asymmetric.al/login", {
    headers: {
      host: "hope.donor.asymmetric.al",
      cookie,
      ...(tenant === null ? undefined : { "x-asym-account-tenant": tenant }),
    },
  });

const answerWith = (...cookies: string[]) => {
  const response = new Response(null);

  for (const cookie of cookies) {
    response.headers.append("set-cookie", cookie);
  }

  return response;
};

beforeEach(() => {
  visit = createSignInVisit();
  visit.install();
  browser = new Map();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
});

afterEach(async () => {
  await visit.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the cookies on an organization's own donor address", () => {
  it.each(["link", "code", "password"])(
    "carry no name of the product from the sign-in by %s to the sign-out",
    async (way) => {
      visit.world.addLogin(EMAIL);
      visit.world.members.add(`${TENANT_A}|${EMAIL}`);
      const seen: string[] = [];

      const kept = async (answer: Promise<Response>) => {
        const response = await answer;
        seen.push(...namesOf(response));

        return response;
      };

      if (way === "password") {
        await kept(visit.enterPassword(EMAIL, PASSWORD, { browser }));
      } else {
        const mail = await visit.askForMail(EMAIL, { browser });

        if (way === "code") {
          await kept(visit.enterCode(mail.code, { browser }));
        } else {
          await kept(visit.openLink(mail, { browser }));
          await kept(visit.pressLink(mail, { browser }));
        }
      }

      expect(isSignedIn(browser)).toBe(true);
      expect(seen).toContain("__Host-session-mark");

      await kept(
        visit.sendJson("/api/auth/signout", {}, signOutPost, { browser }),
      );
      expect(browser.has("__Host-session-mark")).toBe(false);
      expect(seen).toContain("__Host-session-mark-out");
      expect(seen.filter((name) => PRODUCT.test(name))).toEqual([]);
    },
  );

  it("renames what a route sets there, attributes and values untouched, and leaves the shared mark out", () => {
    const response = answerWith(
      `${CSRF_COOKIE}=a.b=c; Path=/auth/link/x; Max-Age=5; Secure`,
      `${LANDING_COOKIE}=; Path=/; Max-Age=0`,
      "asym-entry-site=v1.x.y; Path=/",
      "asym-entry-gift=; Path=/",
      "asym_clipboard_reset=1; Path=/",
      "__Host-session-mark=s; Path=/",
    );

    expect(
      withOwnCookieNames(at(TENANT_A), response).headers.getSetCookie(),
    ).toEqual([
      "doorway-csrf=a.b=c; Path=/auth/link/x; Max-Age=5; Secure",
      "doorway-landing=; Path=/; Max-Age=0",
      "entry-site=v1.x.y; Path=/",
      "entry-gift=; Path=/",
      "__Host-session-mark=s; Path=/",
    ]);
  });

  it("gives every product cookie of the doorway another name there and no other one its name", () => {
    const own = CORE_COOKIE_NAMES.map((name) =>
      ownCookieName(at(TENANT_A), name),
    );

    expect(own.filter((name) => PRODUCT.test(name))).toEqual([]);
    expect(new Set(own).size).toBe(CORE_COOKIE_NAMES.length);
  });

  it.each([
    ["on the shared address", "donor.asymmetric.al", null],
    ["without the donor account addresses", undefined, TENANT_A],
  ])("keep the names they have %s", (_where, zone, tenant) => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", zone);

    const lines = [
      `${CSRF_COOKIE}=a; Path=/`,
      "asym_clipboard_reset=1; Path=/",
      "asym-entry-site=v; Path=/",
    ];

    const response = answerWith(...lines);

    expect(withOwnCookieNames(at(tenant), response)).toBe(response);
    expect(response.headers.getSetCookie()).toEqual(lines);
    expect(ownCookieName(at(tenant), CSRF_COOKIE)).toBe(CSRF_COOKIE);
  });
});
