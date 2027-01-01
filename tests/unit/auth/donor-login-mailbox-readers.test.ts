import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { createSignInVisit } from "./sign-in-visit";
import type { Browser } from "./sign-in-visit";
import { PASSWORD, TENANT_A, VISITOR } from "./sign-in-world";
import { mailboxKey } from "../../../packages/api/src/auth/issuance-keys";
import { POST as savePassword } from "../../../packages/api/src/auth/password";
import { GET as readSession } from "../../../packages/api/src/auth/session";
import { signedInPerson } from "../../../packages/api/src/auth/signed-in-person";
import { sessionGiver } from "../../../packages/api/src/donate/guest/intake-route";
import { readPasswordRecovery } from "../../../packages/auth/auth-screen";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const MAILBOX = "donor@example.test";
const NEXT = "a fresh sign-in phrase";
const GENERATED = "@donor-login.invalid";
const text = z.string();

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;
const logged: unknown[] = [];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T12:00:00Z") });
  visit = createSignInVisit();
  visit.install();
  browser = new Map();
  logged.length = 0;
  vi.spyOn(console, "error").mockImplementation((...words) => {
    logged.push(...words);
  });
  visit.world.addDonorLogin(TENANT_A, MAILBOX);
  visit.world.members.add(`${TENANT_A}|${MAILBOX}`);
});

afterEach(async () => {
  await visit.settle();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function signIn(amr = "password") {
  visit.world.amr = amr;

  expect(
    (await visit.enterPassword(MAILBOX, PASSWORD, { browser })).status,
  ).toBe(200);
  visit.world.amr = "password";
  visit.world.calls.length = 0;
  visit.world.limitKeys.length = 0;
  visit.world.checkedFor.length = 0;
}

async function read(what: () => Promise<object | string | null>) {
  const answer = await visit.send(
    "/api/reader",
    {},
    async () => {
      try {
        return Response.json({ value: await what() });
      } catch {
        return Response.json({ value: "failed" });
      }
    },
    { browser },
  );

  return z.object({ value: z.unknown() }).parse(await answer.json()).value;
}

const session = () =>
  visit.send("/api/auth/session?profile=1", {}, readSession, { browser });

const person = () =>
  read(async () => {
    const found = await signedInPerson();

    return found === null || found === "unavailable"
      ? found
      : { id: found.id, email: found.email };
  });

const change = (body: { currentPassword?: string; newPassword: string }) =>
  visit.sendJson("/api/auth/password", body, savePassword, { browser });

describe("whose address a signed-in donor has (AL-2671)", () => {
  it("is the mailbox, wherever it is read", async () => {
    await signIn("recovery");
    const login = visit.world.loginAt(TENANT_A, MAILBOX);
    assert.isDefined(login);

    const answer = await session();
    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toMatchObject({
      user: { id: login.id, email: MAILBOX },
      profile: { user_id: login.id, email: MAILBOX },
    });
    await expect(person()).resolves.toEqual({ id: login.id, email: MAILBOX });
    await expect(read(sessionGiver)).resolves.toEqual({
      user_id: login.id,
      email: MAILBOX,
      email_confirmed: true,
    });
    await expect(read(() => readPasswordRecovery())).resolves.toMatchObject({
      email: MAILBOX,
    });
  });

  it("fails the request, and names no address, when the mailbox cannot be read", async () => {
    await signIn("recovery");
    visit.world.down.add("own_login_mailbox");

    const answer = await session();
    expect(answer.status).toBe(503);
    await expect(answer.json()).resolves.toEqual({ user: null, profile: null });
    await expect(person()).resolves.toBe("unavailable");
    await expect(read(sessionGiver)).resolves.toBe("failed");
    await expect(read(() => readPasswordRecovery())).resolves.toBe(
      "unavailable",
    );
    expect(JSON.stringify(logged)).not.toContain(GENERATED);
  });

  it("asks nothing more for a login that has the mailbox as its address", async () => {
    visit.world.addLogin("shared@example.test");
    visit.world.members.add(`${TENANT_A}|shared@example.test`);
    await visit.enterPassword("shared@example.test", PASSWORD, { browser });
    visit.world.calls.length = 0;
    await session();
    await person();
    await read(sessionGiver);
    expect(visit.world.calls).not.toContain("own_login_mailbox");
  });
});

describe("the password of a signed-in donor with a separate login (AL-2671)", () => {
  it("is checked at the login's address and counted by the mailbox", async () => {
    await signIn();
    const login = visit.world.loginAt(TENANT_A, MAILBOX);

    const answer = await change({
      currentPassword: PASSWORD,
      newPassword: NEXT,
    });

    expect(answer.status).toBe(200);
    expect(login?.password).toBe(NEXT);
    expect(visit.world.checkedFor).toEqual([login?.email]);
    expect(visit.world.limitKeys).toEqual([
      {
        account: mailboxKey(TENANT_A, MAILBOX),
        address: `${TENANT_A}|${VISITOR}`,
      },
    ]);
  });

  it("clears the mailbox's tries after a recovery and signs in again at the login's address", async () => {
    await signIn("recovery");
    const login = visit.world.loginAt(TENANT_A, MAILBOX);
    const answer = await change({ newPassword: NEXT });
    expect(answer.status).toBe(200);
    expect(visit.world.cleared).toEqual([mailboxKey(TENANT_A, MAILBOX)]);
    expect(visit.world.checkedFor).toEqual([login?.email]);
    expect(logged).toEqual([]);
  });

  it.each([undefined, PASSWORD])(
    "changes nothing when the mailbox cannot be read (current password %s)",
    async (currentPassword) => {
      await signIn("recovery");
      visit.world.down.add("own_login_mailbox");
      const answer = await change({ currentPassword, newPassword: NEXT });
      expect(answer.status).toBe(503);
      expect(z.object({ code: text }).parse(await answer.json()).code).toBe(
        "PASSWORD_UNAVAILABLE",
      );
      expect(visit.world.loginAt(TENANT_A, MAILBOX)?.password).toBe(PASSWORD);
      expect(visit.world.checkedFor).toEqual([]);
    },
  );
});
