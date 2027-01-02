import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import { createAuthRequests } from "../../auth/next-auth-request";
import {
  asServer,
  authServerDeletes,
  donor,
  donorLogin,
  donorLoginZone,
  login,
  member,
  session,
  setting,
  value,
} from "./identity-harness";
import { closureConnection } from "../../../../packages/api/src/identity/account-closure/connection";
import { createAccountClosure } from "../../../../packages/api/src/identity/account-closure/route";

import type { ClosureConnection } from "../../../../packages/api/src/identity/account-closure/connection";
import type { Side } from "../issue-2681/wp8a-rest1-harness";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "closure-service");
  vi.stubEnv("ACCOUNT_CLOSURE_ENABLED", "true");
});

const ORIGIN = "https://app.asymmetric.al";
const SETS = new Set(["claim_identity_obligations"]);

const args = z.record(
  z.string().regex(/^p_[a-z_]+$/),
  z.union([z.string(), z.number(), z.array(z.string()), z.null()]),
);

const rowsOf = z.array(z.object({ r: z.json() }));

const answerOf = z.object({
  ok: z.boolean(),
  status: z.string().optional(),
  code: z.string().optional(),
});

interface Body {
  code?: string;
  confirm?: boolean;
}

interface Person {
  id: string;
  session: string;
  membership: string | null;
  side: Side;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "the account closure routes against the real commands (AL-2683, ADR-0239)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const requests = createAuthRequests();
    const mail: { mailbox: string; text: string }[] = [];
    let authServerUp = true;

    async function command(name: string, body: string) {
      const given = Object.entries(args.parse(JSON.parse(body)));
      const list = given.map(([key], at) => `${key} => $${at + 1}`).join(", ");
      const call = `public.${name}(${list})`;

      const result = await asServer(
        db,
        SETS.has(name)
          ? `SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]') AS r FROM ${call} AS t`
          : `SELECT to_jsonb(${call}) AS r`,
        given.map(([, held]) => held),
      );

      if (!result.ok) {
        const { code, hint = null, message } = result;

        return Response.json(
          { code, hint, message, details: null },
          { status: 400 },
        );
      }

      return Response.json(rowsOf.parse(result.rows)[0]?.r);
    }

    async function transport(input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      const [, name] = /^\/rest\/v1\/rpc\/(\w+)$/.exec(pathname) ?? [];
      const [, user] = /^\/auth\/v1\/admin\/users\/(.+)$/.exec(pathname) ?? [];

      if (name) {
        return await command(name, await request.text());
      }

      if (user && request.method === "DELETE") {
        if (!authServerUp) {
          return Response.json({ message: "down" }, { status: 500 });
        }

        await authServerDeletes(db, user);

        return Response.json({});
      }

      throw new Error(`Unexpected request: ${pathname}`);
    }

    beforeAll(async () => await db.connect());

    beforeEach(() => {
      mail.length = 0;
      authServerUp = true;
      vi.stubGlobal("fetch", transport);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => await endClean(db));

    const deliver: ClosureConnection["mail"]["deliver"] = (
      { mailbox },
      { text },
    ) => {
      mail.push({ mailbox, text });

      return Promise.resolve({ status: "sent" });
    };

    function connected(): ClosureConnection | null {
      const live = closureConnection();

      return live && { ...live, mail: { deliver } };
    }

    const browser = (person: Person) => {
      let cookie = "";

      const routes = createAccountClosure({
        connect: connected,
        readOwner: () =>
          Promise.resolve({ userId: person.id, sessionId: person.session }),
        readContext: () =>
          Promise.resolve({
            assignment: person.membership
              ? {
                  userId: person.id,
                  assignmentId: person.membership,
                  tenantId: person.side.tenant,
                  membershipRole: "donor",
                }
              : null,
          }),
        readSender: () => Promise.resolve({ id: "sender" }),
      });

      return async (route: "sendCode" | "proveCode" | "close", body: Body) => {
        const response = await requests.inRequest(
          new Request(`${ORIGIN}/api/auth/account-closure`, {
            method: "POST",
            headers: {
              host: "app.asymmetric.al",
              origin: ORIGIN,
              "content-type": "application/json",
              "x-asym-role-class": "donor",
              cookie,
            },
            body: JSON.stringify(body),
          }),
          routes[route],
        );

        const kept = response.headers
          .getSetCookie()
          .find((line) => line.startsWith("__Host-account-closure="));

        cookie = kept?.split(";", 1)[0] ?? cookie;

        return {
          http: response.status,
          ...answerOf.parse(await response.json()),
        };
      };
    };

    const mailedCode = () =>
      /(\d{4}) (\d{4})/
        .exec(mail.at(-1)?.text ?? "")
        ?.slice(1)
        .join("") ?? "";

    async function proved(person: Person) {
      const ask = browser(person);
      await expect(ask("sendCode", {})).resolves.toMatchObject({ http: 200 });
      await expect(
        ask("proveCode", { code: mailedCode() }),
      ).resolves.toMatchObject({ http: 200 });

      return ask;
    }

    async function giver(side: Side, user: string): Promise<Person> {
      const { membership } = await donor(db, side, { user });

      return { id: user, session: await session(db, user), membership, side };
    }

    const closedAt = async (user: string) =>
      await value(db, "closed_at FROM public.profiles WHERE user_id = $1", [
        user,
      ]);

    const owed = async (user: string) =>
      await value(
        db,
        `count(*)::int FROM private.identity_obligations
          WHERE user_id = $1 AND kind = 'soft_delete_login' AND done_at IS NULL`,
        [user],
      );

    it("mails a donor login's real mailbox, closes the account once, and deletes the login straight away", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        await donorLoginZone(db);
        const mailbox = `closure-${randomUUID().slice(0, 8)}@example.test`;
        const held = await donorLogin(db, A, mailbox);
        const person = await giver(A, held.id);
        const ask = browser(person);

        await expect(ask("close", { confirm: true })).resolves.toMatchObject({
          code: "ACCOUNT_CLOSURE_PROOF_REQUIRED",
        });
        await expect(ask("sendCode", {})).resolves.toMatchObject({
          http: 200,
        });
        expect(held.email).not.toBe(mailbox);
        expect(mail.map((sent) => sent.mailbox)).toEqual([mailbox]);
        await expect(ask("sendCode", {})).resolves.toMatchObject({
          code: "ACCOUNT_CLOSURE_TOO_MANY",
        });

        const code = mailedCode();
        await expect(
          ask("proveCode", {
            code: code === "00000000" ? "11111111" : "00000000",
          }),
        ).resolves.toMatchObject({ http: 422 });
        await expect(ask("proveCode", { code })).resolves.toMatchObject({
          http: 200,
        });

        const proofTime = () =>
          value(
            db,
            "proved_at::text FROM private.closure_codes WHERE user_id = $1 AND ended_at IS NULL",
            [held.id],
          );

        const firstProof = await proofTime();

        expect(firstProof).not.toBeNull();
        await expect(ask("proveCode", { code })).resolves.toMatchObject({
          http: 200,
        });
        await expect(
          ask("proveCode", {
            code: code === "00000000" ? "11111111" : "00000000",
          }),
        ).resolves.toMatchObject({ http: 422 });
        await expect(proofTime()).resolves.toBe(firstProof);
        await expect(closedAt(held.id)).resolves.toBeNull();

        await expect(ask("close", { confirm: true })).resolves.toMatchObject({
          status: "closed",
        });
        await expect(closedAt(held.id)).resolves.not.toBeNull();
        await expect(owed(held.id)).resolves.toBe(1);
        await requests.settle();
        await expect(owed(held.id)).resolves.toBe(0);
        await expect(
          value(db, "deleted_at FROM auth.users WHERE id = $1", [held.id]),
        ).resolves.not.toBeNull();
      }));

    it("keeps the code to the session that asked for it", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await giver(A, (await login(db)).id);
        await proved(person);

        const elsewhere = browser({
          ...person,
          session: await session(db, person.id),
        });

        await expect(
          elsewhere("close", { confirm: true }),
        ).resolves.toMatchObject({ code: "ACCOUNT_CLOSURE_PROOF_REQUIRED" });
        await expect(closedAt(person.id)).resolves.toBeNull();
      }));

    it("keeps owing the login's deletion while the auth server is down, and can be repeated", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await giver(A, (await login(db)).id);
        const ask = await proved(person);
        authServerUp = false;

        await expect(ask("close", { confirm: true })).resolves.toMatchObject({
          status: "closed",
        });
        await requests.settle();
        await expect(owed(person.id)).resolves.toBe(1);

        await expect(ask("close", { confirm: true })).resolves.toMatchObject({
          status: "closed",
        });
        await requests.settle();
        await expect(owed(person.id)).resolves.toBe(1);
      }));

    it("refuses an organization's last administrator and changes nothing", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        const person = await giver(A, (await login(db)).id);
        await member(db, B, person.id, "admin");
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE tenant_id = $1 AND is_tenant_admin AND user_id <> $2",
          [B.tenant, person.id],
        );
        const ask = await proved(person);

        await expect(ask("close", { confirm: true })).resolves.toMatchObject({
          code: "ACCOUNT_CLOSURE_LAST_ADMINISTRATOR",
        });
        await expect(closedAt(person.id)).resolves.toBeNull();
        await expect(owed(person.id)).resolves.toBe(0);
      }));
  },
);
