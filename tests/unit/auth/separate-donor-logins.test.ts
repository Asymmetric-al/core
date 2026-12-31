import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createSignInVisit, isSignedIn } from "./sign-in-visit";
import type { Browser } from "./sign-in-visit";
import { PASSWORD, TENANT_A, TENANT_B } from "./sign-in-world";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const GENERATED = /^[0-9a-f]{32}@donor-login\.invalid$/;
const TOKEN = "POST /auth/v1/token";
const realTimeout = globalThis.setTimeout;

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T12:00:00Z") });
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
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ways = [
  [
    "the code",
    async (tenant: string, held: Browser) => {
      const mail = await visit.askForMail(EMAIL, { tenant, browser: held });

      return await visit.enterCode(mail.code, { tenant, browser: held });
    },
  ],
  [
    "the link",
    async (tenant: string, held: Browser) => {
      const mail = await visit.askForMail(EMAIL, { tenant, browser: held });

      return await visit.pressLink(mail, { tenant, browser: held });
    },
  ],
] as const;

describe.each(ways)(
  "a separate login for each donor account, opened with %s (AL-2671)",
  (_way, signIn) => {
    it("gives one mailbox a login of its own at each organization, by an address that is not the mailbox", async () => {
      await signIn(TENANT_A, browser);
      const there: Browser = new Map();
      await signIn(TENANT_B, there);

      expect(isSignedIn(browser)).toBe(true);
      expect(isSignedIn(there)).toBe(true);
      expect(
        visit.world.donorLogins.map(({ tenant, mailbox }) => [tenant, mailbox]),
      ).toEqual([
        [TENANT_A, EMAIL],
        [TENANT_B, EMAIL],
      ]);

      for (const { address, user } of visit.world.donorLogins) {
        expect(address).toMatch(GENERATED);
        expect(user).toBeTypeOf("string");
      }

      expect(
        new Set(visit.world.donorLogins.map(({ user }) => user)).size,
      ).toBe(2);
      expect([...new Set(visit.world.generatedFor)]).toEqual(
        visit.world.donorLogins.map(({ address }) => address),
      );
      expect(visit.world.logins.has(EMAIL)).toBe(false);
    });

    it("opens the same login the next time", async () => {
      await signIn(TENANT_A, browser);
      await signIn(TENANT_A, new Map());
      expect(visit.world.donorLogins).toHaveLength(1);
      expect(visit.world.logins.size).toBe(1);
    });

    it("keeps serving the organization of a shared login, and makes a separate one beside it elsewhere", async () => {
      const shared = visit.world.addLogin(EMAIL);
      visit.world.members.add(`${TENANT_A}|${EMAIL}`);
      await signIn(TENANT_A, browser);
      expect(visit.world.donorLogins).toEqual([]);
      expect(visit.world.rows.at(-1)?.user).toBe(shared.id);

      await signIn(TENANT_B, new Map());
      expect(visit.world.donorLogins).toEqual([
        expect.objectContaining({ tenant: TENANT_B, mailbox: EMAIL }),
      ]);
      expect(visit.world.rows.at(-1)?.user).not.toBe(shared.id);
    });

    it("asks the provider for nothing where the organization can open no login", async () => {
      visit.world.closed.add(TENANT_A);
      const answered = globalThis.fetch;
      let reservations = 0;

      const counting: typeof fetch = async (input, init) => {
        if (new Request(input, init).url.endsWith("/rpc/reserve_donor_login")) {
          reservations += 1;
        }

        return await answered(input, init);
      };

      vi.stubGlobal("fetch", counting);
      const answer = await signIn(TENANT_A, browser);
      expect(answer.status).toBe(503);
      expect(visit.world.row().status).toBe("issued");
      expect(isSignedIn(browser)).toBe(false);
      expect(visit.world.generatedFor).toEqual([]);
      expect(reservations).toBe(1);
    });

    it.each(["/rest/v1/rpc/reserve_donor_login", "/admin/generate_link"])(
      "tries a second time when one answer is lost (%s)",
      async (path) => {
        const answered = globalThis.fetch;
        let lost = 0;

        const losing: typeof fetch = async (input, init) => {
          if (lost === 0 && new Request(input, init).url.endsWith(path)) {
            lost += 1;

            return Response.json({ message: "down" }, { status: 503 });
          }

          return await answered(input, init);
        };

        vi.stubGlobal("fetch", losing);
        await signIn(TENANT_A, browser);
        expect(lost).toBe(1);
        expect(isSignedIn(browser)).toBe(true);
        expect(visit.world.donorLogins).toHaveLength(1);
      },
    );

    it.each([
      ["never", 0, true, 2],
      ["once", 1, true, 3],
      ["twice", 2, false, 2],
    ] as const)(
      "reads the reservation again and tries once more when the provider refuses its address (refused %s)",
      async (_times, refusals, opened, asked) => {
        const answered = globalThis.fetch;
        const paths: string[] = [];

        const refusing: typeof fetch = async (input, init) => {
          const path = new URL(new Request(input, init).url).pathname;

          if (/\/(?:reserve_donor_login|generate_link)$/.test(path)) {
            paths.push(path.split("/").at(-1) ?? "");
          }

          const made = paths.filter((name) => name === "generate_link").length;

          return path.endsWith("/generate_link") && made <= refusals
            ? Response.json({ error_code: "email_exists" }, { status: 422 })
            : await answered(input, init);
        };

        vi.stubGlobal("fetch", refusing);
        const answer = await signIn(TENANT_A, browser);
        expect(answer.status === 503).toBe(!opened);
        expect(paths).toEqual(
          Array.from({ length: asked }, () => [
            "reserve_donor_login",
            "generate_link",
          ]).flat(),
        );
        expect(isSignedIn(browser)).toBe(opened);
        expect(visit.world.donorLogins).toHaveLength(1);
      },
    );

    it("answers once with a new try when the zone goes between the reservation and the login", async () => {
      const answered = globalThis.fetch;
      let refused = 0;

      const refusing: typeof fetch = async (input, init) => {
        if (new Request(input, init).url.endsWith("/admin/generate_link")) {
          refused += 1;
          visit.world.closed.add(TENANT_A);

          return Response.json(
            { message: "Database error saving new user" },
            { status: 500 },
          );
        }

        return await answered(input, init);
      };

      vi.stubGlobal("fetch", refusing);
      const answer = await signIn(TENANT_A, browser);
      expect(answer.status).toBe(503);
      expect(refused).toBe(1);
      expect(visit.world.row().status).toBe("issued");
      expect(isSignedIn(browser)).toBe(false);
      expect(visit.world.logins.size).toBe(0);
    });

    it("keeps the mail usable when the login could not be reserved", async () => {
      visit.world.down.add("reserve_donor_login");
      const answer = await signIn(TENANT_A, browser);
      expect(answer.status).toBe(503);
      expect(visit.world.row().status).toBe("issued");
      expect(visit.world.generatedFor).toEqual([]);
    });
  },
);

describe("the password of a separate donor login (AL-2671)", () => {
  it("opens only its own organization's account", async () => {
    visit.world.addDonorLogin(TENANT_A, EMAIL);
    visit.world.addDonorLogin(TENANT_B, EMAIL, { password: "another phrase" });
    visit.world.members.add(`${TENANT_A}|${EMAIL}`);
    visit.world.members.add(`${TENANT_B}|${EMAIL}`);

    const here = await visit.enterPassword(EMAIL, PASSWORD, { browser });
    expect(here.status).toBe(200);

    const there: Browser = new Map();

    const refused = await visit.enterPassword(EMAIL, PASSWORD, {
      tenant: TENANT_B,
      browser: there,
    });

    expect(refused.status).toBe(401);
    expect(isSignedIn(there)).toBe(false);

    const own = await visit.enterPassword(EMAIL, "another phrase", {
      tenant: TENANT_B,
      browser: there,
    });

    expect(own.status).toBe(200);
    expect(isSignedIn(there)).toBe(true);
  });

  it("asks the provider the same way for a mailbox without an account there", async () => {
    visit.world.addDonorLogin(TENANT_A, EMAIL);
    visit.world.members.add(`${TENANT_A}|${EMAIL}`);
    const wrong = await visit.enterPassword(EMAIL, "a wrong one");
    const known = visit.world.calls.splice(0);

    const nobody = await visit.enterPassword("nobody@example.test", PASSWORD);
    assert.include(known, TOKEN);
    expect(visit.world.calls).toEqual(known);
    expect(nobody.status).toBe(wrong.status);
    await expect(nobody.json()).resolves.toEqual(await wrong.json());
  });

  it("ends the session of a login whose membership ended meanwhile, and refuses", async () => {
    visit.world.addDonorLogin(TENANT_A, EMAIL);
    const answer = await visit.enterPassword(EMAIL, PASSWORD, { browser });
    expect(answer.status).toBe(401);
    expect(browser.size).toBe(0);
    await visit.settle();
    expect(visit.world.ended).toEqual([EMAIL]);
  });

  it("asks nobody when the login's address cannot be read", async () => {
    visit.world.addDonorLogin(TENANT_A, EMAIL);
    visit.world.members.add(`${TENANT_A}|${EMAIL}`);
    visit.world.down.add("login_address_at");
    const answer = await visit.enterPassword(EMAIL, PASSWORD, { browser });
    expect(answer.status).toBe(503);
    expect(visit.world.calls).not.toContain(TOKEN);
  });
});
