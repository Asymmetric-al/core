import { z } from "zod";
import {
  openWithVerifier,
  CORE_LINK_GENERATION,
} from "../../../../packages/api/src/auth/link-seal";
import type { Database } from "@asym/database/types";
import type { WorkersRpcClient } from "../../../../packages/api/src/admin/workers/contract";
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { proveOnlyProviderSession } from "../shared/provider-session";
import { BLANK_ALIASES, REAL_ALIAS, codePoints } from "./blank-aliases";
import {
  downSql,
  migration,
  fixtureSetting,
  readResponseRows,
  readResponse,
  readResponseText,
} from "./harness";
import {
  absent,
  anon,
  as,
  cleanupWorkerRecordStack,
  database,
  freshLogin,
  id,
  NOT_PERMITTED,
  captureAuthMail,
  selectedCaller,
  provisionWorkerRecordStack,
  REFUSAL_TEXT,
  required,
  rpc,
  service,
  TA,
  TB,
  token,
  url,
  user,
} from "./worker-record.postgrest-fixture";
import {
  readWorkerRows,
  rpcClient,
} from "../../../../packages/api/src/admin/workers/contract";
import { GET as getDonations } from "../../../../packages/api/src/donations";
import { GET as getDonorPortal } from "../../../../packages/api/src/donor-portal";
import * as partners from "../../../../packages/api/src/missionary-portal/donors";
import { GET as getComments } from "../../../../packages/api/src/posts/comments";

import { GET as getFeed } from "../../../../packages/api/src/posts/index";
import { postAuthorName } from "../../../../packages/database/hooks/donor-feed-posts";

import type { Person } from "./worker-record.postgrest-fixture";
import type pg from "pg";
import {
  readBoolean,
  readColumn,
  readInteger,
  readRowId,
  readRows,
  readText,
  readRequiredRow,
} from "../../../fixtures/pg-results";

vi.hoisted(() => {
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.WP5_IDENTITY_IT_URL ?? "http://127.0.0.1:1",
  );
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    process.env.WP5_IDENTITY_IT_ANON_KEY ?? "no-key",
  );
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.WP5_IDENTITY_IT_SERVICE_KEY ?? "no-key",
  );
  vi.stubEnv(
    "SUPABASE_SECRET_KEY",
    process.env.WP5_IDENTITY_IT_SERVICE_KEY ?? "no-key",
  );
});

const mailed: {
  email: string;
  invitation: { selector: string; verifier: string };
}[] = [];

let mailbox: Awaited<ReturnType<typeof captureAuthMail>>;

function receiveInvitation(mail: { to: string; text: string }) {
  const href = /open this link: (\S+)/.exec(mail.text)?.[1];
  const target = new URL(z.string().parse(href));
  const selector = z.string().min(1).parse(target.pathname.split("/").at(-1));
  const sealed = z.string().parse(mailbox.credentials.get(selector));

  const payload = openWithVerifier(
    Buffer.from(sealed.slice(2), "hex"),
    target.hash.replace(/^#v1[.]/, ""),
    {
      tenantId: TA,
      nameGeneration: CORE_LINK_GENERATION,
      surface: "missionary",
      kind: "invitation",
      selector,
    },
  );

  if (!payload) {
    throw new Error("Invitation mail failed verification");
  }

  const invitation = z
    .object({
      selector: z.string(),
      verifier: z.string(),
      email: z.literal(mail.to),
    })
    .parse(JSON.parse(payload));

  mailed.push({ email: mail.to, invitation });
  mailbox.credentials.delete(selector);
}

function request(
  who: Person | null,
  method: string,
  path: string,
  body?: unknown,
  type = "application/json",
) {
  const headers = new Headers();

  if (who) {
    const caller = selectedCaller(who);
    headers.set("authorization", `Bearer ${fixtureSetting(token[who])}`);
    headers.set("x-asym-role-class", caller.role);
    headers.set("x-asym-tenant", caller.tenant);
    headers.set("x-asym-assignment", caller.assignment);
  }

  const init: Pick<RequestInit, "headers" | "method" | "body"> = {
    method,
    headers,
  };

  if (body !== undefined) {
    headers.set("content-type", type);
    const text = z.string().safeParse(body);
    init.body = text.success ? text.data : JSON.stringify(body);
  }

  return new NextRequest(`http://localhost${path}`, init);
}

const seen: unknown[] = [];

async function answer(response: Response, status: number) {
  const body = readResponse(await response.json());
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");

  return body;
}

const routes = {
  list: () => import("../../../../packages/api/src/admin/workers/read"),
  commands: () => import("../../../../packages/api/src/admin/workers/commands"),
};

const params = (assignmentId: string) => ({
  params: Promise.resolve({ assignmentId }),
});

function giftWorkerName(donations: unknown) {
  const gift = readResponseRows(donations ?? []).find((d) => d.id === id.gD);

  return gift === undefined
    ? undefined
    : readResponse(gift.missionary).worker_public_name;
}

async function directory(who: Person) {
  const { GET } = await routes.list();

  const body = await answer(
    await GET(request(who, "GET", "/api/admin/workers")),
    200,
  );

  seen.push(body);

  return Object.fromEntries(
    readResponseRows(body.workers).map((w) => [
      readResponseText(w, "assignmentId"),
      w,
    ]),
  );
}

async function count(who: Person) {
  const { GET_UNREVIEWED_COUNT } = await routes.list();

  const body = await answer(
    await GET_UNREVIEWED_COUNT(
      request(who, "GET", "/api/admin/workers/unreviewed-count"),
    ),
    200,
  );

  seen.push(body);

  return body.count;
}

async function record(who: Person | null, assignmentId: string) {
  const { GET_RECORD } = await routes.list();

  return await GET_RECORD(
    request(who, "GET", `/api/admin/workers/${assignmentId}`),
    params(assignmentId),
  );
}

const lowerToStandard = (party: string, from: string) =>
  rpc("lower_worker_protection", {
    p_party_id: party,
    p_expected_level: from,
    p_security_level: "standard",
    p_clear_do_not_publish: false,
    p_consented_on: "2026-12-30",
    p_consent_evidence: "Signed letter",
    p_reason: "Back home",
  });

type Command = "restrict" | "lift" | "confirm" | "reveal";

async function command(
  who: Person | null,
  name: Command,
  assignmentId: string,
  body: unknown,
  type?: string,
) {
  const handlers = await routes.commands();

  const handler = {
    restrict: handlers.POST_RESTRICT,
    lift: handlers.POST_LIFT,
    confirm: handlers.POST_CONFIRM,
    reveal: handlers.POST_REVEAL,
  }[name];

  return await handler(
    request(
      who,
      "POST",
      `/api/admin/workers/${assignmentId}/${name}`,
      body,
      type,
    ),
    params(assignmentId),
  );
}

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2678 WP5 part 2-r2b1: the worker's record through its routes with real tokens (T3) and a restriction at once on every surface (T4)",
  () => {
    let db: pg.Client;

    const parties = async () =>
      (
        await db.query<{
          id: string;
          security_level: string | null;
          security_level_source: string | null;
          public_alias: string | null;
          do_not_publish: boolean;
        }>(
          "select id, security_level, security_level_source, public_alias, do_not_publish from public.parties where tenant_id = any($1::uuid[]) order by id",
          [[TA, TB]],
        )
      ).rows;

    const reveals = async (party: string) =>
      (
        await db.query<{ details: unknown }>(
          "select details from public.audit_logs where action = 'worker_identity_revealed' and resource_id = $1",
          [party],
        )
      ).rows;

    beforeAll(async () => {
      db = await provisionWorkerRecordStack();
      mailbox = await captureAuthMail(
        fixtureSetting(url),
        fixtureSetting(service),
        {
          key: "re_worker_record",
          email: "accounts@worker-record.test",
          name: "Worker record",
        },
        receiveInvitation,
        TA,
      );
    }, 900_000);

    afterEach(() => {
      absent(seen);
      seen.length = 0;
      mailbox.verify();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await cleanupWorkerRecordStack();
    });

    it("T3 an administrator reads the directory and the count, confirms U (Q12: badge, filter and count clear together), restricts K with an alias, lifts K, and reveals K with exactly one audit row; a second confirm of U is 409 LEVEL_CHANGED", async () => {
      const who = as("A");
      const before = await directory(who);
      expect(Object.keys(before)).toEqual(
        expect.arrayContaining([id.wU, id.wK, id.wV, id.wR, id.wC]),
      );
      expect(Object.keys(before)).not.toContain(id.wZ);
      expect(before[id.wU]).toMatchObject({
        securityLevelSource: "unreviewed_default",
        hasLegalIdentity: false,
      });
      expect(before[id.wK]).toMatchObject({ hasLegalIdentity: true });
      await expect(count(who)).resolves.toBe(1);
      const k = await answer(await record(who, id.wK), 200);
      expect(k.worker).toMatchObject({
        assignmentId: id.wK,
        partyId: id.pK,
        displayName: "Worker Kestrel",
      });

      const confirmed = await answer(
        await command(who, "confirm", id.wU, {
          level: "standard",
          reason: "Reviewed with the field director",
        }),
        200,
      );

      expect(confirmed.worker).toMatchObject({
        securityLevel: "standard",
        securityLevelSource: "manual",
      });
      await expect(count(who)).resolves.toBe(0);
      expect((await directory(who))[id.wU]).toMatchObject({
        securityLevelSource: "manual",
      });
      await expect(
        answer(
          await command(who, "confirm", id.wU, {
            level: "standard",
            reason: "Again",
          }),
          409,
        ),
      ).resolves.toMatchObject({
        error: "This worker's level has changed. Reload to see it.",
        code: "LEVEL_CHANGED",
      });

      const restricted = await answer(
        await command(who, "restrict", id.wK, {
          level: "restricted",
          alias: "Heron",
          reason: "Field security",
        }),
        200,
      );

      expect(restricted.worker).toMatchObject({
        securityLevel: "restricted",
        publicAlias: "Heron",
      });

      const agreed = await lowerToStandard(id.pK, "restricted");
      expect(agreed.status, JSON.stringify(agreed.body)).toBe(200);
      const lifted = await answer(await record(who, id.wK), 200);

      expect(lifted.worker).toMatchObject({
        securityLevel: "standard",
        publicAlias: "Heron",
      });

      const keptAlias = await answer(
        await command(who, "restrict", id.wV, {
          doNotPublish: true,
          reason: "Hold publishing",
        }),
        200,
      );

      expect(keptAlias.worker).toMatchObject({
        publicAlias: "Birch",
        doNotPublish: true,
        securityLevel: "restricted",
      });

      await expect(reveals(id.pK)).resolves.toEqual([]);

      const revealed = await answer(
        await command(who, "reveal", id.wK, { reason: "Visa paperwork" }),
        200,
      );

      expect(revealed).toEqual({
        legalName: "Legal Kestrel",
        realCountry: "Country Kestrel",
        preciseLocation: "Place Kestrel",
      });
      const audit = await reveals(id.pK);
      expect(audit).toEqual([
        { details: { reason: "Visa paperwork", assignment_id: id.mA } },
      ]);
      seen.push(confirmed, restricted, lifted, keptAlias, k);
    });

    it("T3 plain staff read both pages with hasLegalIdentity null and are refused every command with 403 NOT_PERMITTED and the fixed text; nothing changes", async () => {
      const who = as("P");
      const rows = await directory(who);

      for (const row of Object.values(rows)) {
        expect(row.hasLegalIdentity).toBeNull();
      }

      const k = await answer(await record(who, id.wK), 200);
      expect(readResponse(k.worker).hasLegalIdentity).toBeNull();
      await expect(count(who)).resolves.toBeTypeOf("number");
      const state = await parties();
      const revealedBefore = (await reveals(id.pK)).length;

      for (const [name, body] of [
        ["restrict", { level: "high_risk", alias: "Owl", reason: "x" }],
        ["lift", { clearDoNotPublish: true, reason: "x" }],
        ["confirm", { level: "standard", reason: "x" }],
        ["reveal", { reason: "x" }],
      ] as const) {
        const refused = await answer(
          await command(who, name, id.wK, body),
          403,
        );

        expect(refused, name).toMatchObject({
          error: NOT_PERMITTED,
          code: "NOT_PERMITTED",
        });
        seen.push(refused);
      }

      await expect(parties()).resolves.toEqual(state);
      await expect(reveals(id.pK)).resolves.toHaveLength(revealedBefore);
      seen.push(rows, k);
    });

    it("T3 another organization's administrator gets 404 for the organization's worker, on the record and on a command, and changes nothing; a person with staff rows in both reads each organization's workers under its own selection only", async () => {
      const who = as("B");
      const state = await parties();
      expect(Object.keys(await directory(who))).toEqual([id.wZ]);

      for (const response of [
        await record(who, id.wK),
        await command(who, "restrict", id.wK, {
          level: "high_risk",
          alias: "Owl",
          reason: "x",
        }),
        await command(who, "reveal", id.wK, { reason: "x" }),
      ]) {
        await expect(answer(response, 404)).resolves.toMatchObject({
          error: "Worker not found.",
          code: "NOT_FOUND",
        });
      }

      await expect(parties()).resolves.toEqual(state);
      as("DSA");
      const inA = Object.keys(await directory("DS"));
      as("DSB");
      const inB = Object.keys(await directory("DS"));
      expect(inA).toEqual(expect.arrayContaining([id.wU, id.wK, id.wV]));
      expect(inA).not.toContain(id.wZ);
      expect(inB).toEqual([id.wZ]);
    });

    it("T3 every refusal the routes can reach answers its status, fixed text and code with no-store, withOperation's own 401 and 403 included", async () => {
      const requestId: unknown = expect.any(String);

      for (const response of [
        await record(null, id.wK),
        await command(null, "reveal", id.wK, { reason: "x" }),
      ]) {
        const refused = await answer(response, 401);
        expect(refused).toEqual({
          error: "Unauthorized",
          requestId,
        });
        seen.push(refused);
      }

      as("D");
      const staffOnly = await answer(await record("D", id.wK), 403);
      expect(staffOnly.error).toBe("Forbidden: requires a staff membership");
      expect(staffOnly.code).toBeUndefined();
      const who = as("A");

      const cases: [
        Command,
        string,
        unknown,
        number,
        keyof typeof REFUSAL_TEXT,
        string?,
      ][] = [
        ["reveal", "not-a-uuid", { reason: "x" }, 404, "NOT_FOUND"],
        ["reveal", randomUUID(), { reason: "x" }, 404, "NOT_FOUND"],
        ["reveal", id.wU, { reason: "x" }, 404, "NO_IDENTITY"],
        [
          "restrict",
          id.wK,
          { level: "high_risk", reason: "  " },
          400,
          "REASON_REQUIRED",
        ],
        [
          "restrict",
          id.wK,
          { level: "high_risk", reason: "\u200B\u2060" },
          400,
          "REASON_REQUIRED",
        ],
        ["restrict", id.wK, { reason: "x" }, 400, "NOTHING_TO_CHANGE"],
        [
          "lift",
          id.wK,
          { level: "high_risk", reason: "x" },
          409,
          "LEVEL_CHANGED",
        ],
        [
          "restrict",
          id.wV,
          { level: "sensitive", reason: "x" },
          409,
          "LEVEL_CHANGED",
        ],
        [
          "restrict",
          id.wU,
          { level: "restricted", reason: "x" },
          400,
          "ALIAS_REQUIRED",
        ],
        [
          "restrict",
          id.wK,
          { level: "restricted", alias: "legal kestrel", reason: "x" },
          400,
          "ALIAS_IS_LEGAL_NAME",
        ],
        [
          "restrict",
          id.wK,
          { level: "high_risk", alias: "Owl", reason: "x", tenantId: TB },
          400,
          "INVALID_INPUT",
        ],
        ["reveal", id.wK, "x", 415, "INVALID_INPUT", "text/plain"],
      ];

      const state = await parties();

      for (const [name, target, body, status, code, type] of cases) {
        const refused = await answer(
          await command(who, name, target, body, type),
          status,
        );

        expect(refused, `${name} ${code}`).toEqual({
          error: REFUSAL_TEXT[code],
          code,
          requestId,
        });
        seen.push(refused);
      }

      await expect(parties()).resolves.toEqual(state);
      await expect(reveals(id.pU)).resolves.toEqual([]);
    });

    it("T4 a restriction through the route holds at once on every surface r1, r2a and r2s cover: the donor portal, the feed, comments, GET /api/donations, a stored receipt rendered again, and the colleague's Partners; none shows the legal identity, the profile name or the Party name (AL-2680: the feed leaves the restricted worker's update out altogether and the comments route answers it as a missing post (round 3, R1), and its fix round T6 first shows both there; D-18, AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, so its myDonations read leaves the surfaces. AL-2671 gives a member comment text and display names without commenter login ids)", async () => {
      const forbidden = ["Profile Rowan", "Party Rowan", "Donor Rowan"];
      as("D");

      const feedBefore = readResponse(
        await (
          await getFeed(request("D", "GET", `/api/posts?id=${id.postR}`))
        ).json(),
      );

      expect(
        readResponseRows(feedBefore.posts ?? []).some((p) => p.id === id.postR),
        "the update is in the feed before the restriction",
      ).toBe(true);

      const before = await getComments(
        request("D", "GET", `/api/posts/${id.postR}/comments`),
        { params: Promise.resolve({ postId: id.postR }) },
      );

      expect(before.status).toBe(200);

      const commentsBefore = readResponse(await before.json());
      const priorComments = readResponseRows(commentsBefore.comments);

      expect(
        priorComments.map((c) => readResponseText(c, "content")).sort(),
        "both seeded comments are read before the restriction",
      ).toEqual(["r2b1 D", "r2b1 R"]);

      for (const comment of priorComments) {
        expect(comment).not.toHaveProperty("user_id");
        expect(readResponse(comment.user).id).toBeNull();
        expect(readResponse(comment.user).first_name).toMatch(/\S/);
      }

      absent(commentsBefore, [fixtureSetting(user.D), fixtureSetting(user.R)]);
      as("A");

      const restricted = await answer(
        await command("A", "restrict", id.wR, {
          level: "restricted",
          alias: "Wren",
          reason: "Field security",
        }),
        200,
      );

      expect(restricted.worker).toMatchObject({
        securityLevel: "restricted",
        publicAlias: "Wren",
      });

      as("D");

      const portal: unknown = await (
        await getDonorPortal(request("D", "GET", "/api/donor-portal"))
      ).json();

      expect(JSON.stringify(portal)).toContain("Wren");
      absent(portal, forbidden);

      const feed = await getFeed(
        request("D", "GET", `/api/posts?id=${id.postR}`),
      );

      const feedBody = readResponse(await feed.json());

      expect(feed.status, JSON.stringify(feedBody)).toBe(200);
      expect(
        readResponseRows(feedBody.posts ?? []).find((p) => p.id === id.postR),
      ).toBeUndefined();
      absent(feedBody, forbidden);

      const comments = await getComments(
        request("D", "GET", `/api/posts/${id.postR}/comments`),
        { params: Promise.resolve({ postId: id.postR }) },
      );

      const commentsBody: unknown = await comments.json();
      expect(comments.status, JSON.stringify(commentsBody)).toBe(404);
      expect(commentsBody).toEqual({ error: "Post not found" });
      absent(commentsBody, forbidden);

      const donations = await getDonations(
        request("D", "GET", "/api/donations"),
      );

      const donationsBody = readResponse(await donations.json());

      expect(donations.status, JSON.stringify(donationsBody)).toBe(200);
      expect(giftWorkerName(donationsBody.donations)).toBe("Wren");
      absent(donationsBody, forbidden);

      as("C");

      const partnersBody = readResponse(
        await (
          await partners.GET(request("C", "GET", "/api/missionary/donors"))
        ).json(),
      );

      expect(
        readResponseRows(partnersBody.donors ?? []).find((d) => d.id === id.dR),
      ).toMatchObject({ name: "Anonymous partner", is_anonymous: true });
      absent(partnersBody, forbidden);
    });

    it("T4b (review fix) an update whose alias is blank or invisible-only keeps the stored alias, so the public name stays the alias across that update, an audited reveal and a lift, and the profile name is never shown (AL-2680: while do-not-publish holds, the update leaves the feed)", async () => {
      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual', public_alias = 'Wren', do_not_publish = false where id = $1",
        [id.pR],
      );
      const forbidden = ["Profile Rowan", "Party Rowan", "Donor Rowan"];

      const publicName = async () => {
        as("D");

        const donations = readResponse(
          await (
            await getDonations(request("D", "GET", "/api/donations"))
          ).json(),
        );

        const feed = readResponse(
          await (
            await getFeed(request("D", "GET", `/api/posts?id=${id.postR}`))
          ).json(),
        );

        absent([donations, feed], forbidden);

        const post = readResponseRows(feed.posts ?? []).find(
          (p) => p.id === id.postR,
        );

        return [
          giftWorkerName(donations.donations),
          post &&
            postAuthorName({
              post_author_public_name:
                post.post_author_public_name === null
                  ? null
                  : readResponseText(post, "post_author_public_name"),
            }),
        ];
      };

      as("A");

      const agreed = await lowerToStandard(id.pR, "restricted");
      expect(agreed.status, JSON.stringify(agreed.body)).toBe(200);
      const lowered = await answer(await record("A", id.wR), 200);

      expect(lowered.worker).toMatchObject({
        securityLevel: "standard",
        publicAlias: "Wren",
      });
      await expect(publicName()).resolves.toEqual(["Wren", "Wren"]);

      as("A");

      const updated = await answer(
        await command("A", "restrict", id.wR, {
          doNotPublish: true,
          alias: "\u200B\u2060 \u00A0\uFEFF",
          reason: "Hold publishing",
        }),
        200,
      );

      expect(updated.worker).toMatchObject({
        securityLevel: "standard",
        publicAlias: "Wren",
        doNotPublish: true,
      });
      await expect(publicName()).resolves.toEqual(["Wren", undefined]);

      as("A");

      const disclosed = await answer(
        await command("A", "reveal", id.wR, { reason: "Visa paperwork" }),
        200,
      );

      expect(disclosed.legalName).toBe("Legal Rowan");
      const afterReveal = await answer(await record("A", id.wR), 200);
      expect(afterReveal.worker).toMatchObject({ publicAlias: "Wren" });

      const cleared = await answer(
        await command("A", "lift", id.wR, {
          clearDoNotPublish: true,
          reason: "Publishing allowed",
        }),
        200,
      );

      expect(cleared.worker).toMatchObject({
        publicAlias: "Wren",
        doNotPublish: false,
      });
      await expect(publicName()).resolves.toEqual(["Wren", "Wren"]);
      seen.push(lowered, updated, afterReveal, cleared);
    });

    const restrictRpc = (
      party: string,
      level: string | null,
      alias: string,
      doNotPublish: boolean | null,
      reason = "last round",
    ) =>
      rpc("restrict_worker_publication", {
        p_tenant_id: TA,
        p_party_id: party,
        p_security_level: level,
        p_public_alias: alias,
        p_do_not_publish: doNotPublish,
        p_reason: reason,
      });

    const clearDoNotPublishRpc = (party: string) =>
      rpc("lift_worker_restriction", {
        p_tenant_id: TA,
        p_party_id: party,
        p_security_level: null,
        p_clear_do_not_publish: true,
        p_reason: "reset",
      });

    async function whileWorker(party: string, body: () => Promise<void>) {
      const added = await db.query(
        "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1) returning id",
        [TA, party],
      );

      try {
        await body();
      } finally {
        await db.query("delete from public.missionaries where id = $1", [
          readColumn(added.rows[0], "id"),
        ]);
      }
    }

    const partyRow = async (party: string) =>
      readRows(
        (
          await db.query(
            "select security_level, public_alias, do_not_publish from public.parties where id = $1",
            [party],
          )
        ).rows,
      )[0];

    it("A1 (r2b1 last round) (a) an administrator calling restrict_worker_publication through PostgREST, with no route between, with a level and an alias the database reduces to nothing: the level rises and the stored alias stays", async () => {
      await whileWorker(id.pS, async () => {
        for (const alias of BLANK_ALIASES) {
          const label = codePoints(alias);
          const raised = await restrictRpc(id.pS, "sensitive", alias, null);
          expect(
            raised.status,
            `${label}: ${JSON.stringify(raised.body)}`,
          ).toBe(200);
          await expect(partyRow(id.pS), label).resolves.toEqual({
            security_level: "sensitive",
            public_alias: "Ash",
            do_not_publish: false,
          });
          const lowered = await lowerToStandard(id.pS, "sensitive");
          expect(lowered.status, JSON.stringify(lowered.body)).toBe(200);
        }
      });
    });

    it("A1 (b) through PostgREST with only such an alias: 400, 22023 Nothing to change, and the stored alias stays", async () => {
      for (const alias of BLANK_ALIASES) {
        const label = codePoints(alias);
        const nothing = await restrictRpc(id.pN, null, alias, null);
        expect(
          {
            status: nothing.status,
            code: nothing.body?.code,
            message: nothing.body?.message,
          },
          label,
        ).toEqual({ status: 400, code: "22023", message: "Nothing to change" });
        await expect(partyRow(id.pN), label).resolves.toEqual({
          security_level: "standard",
          public_alias: "Ash",
          do_not_publish: false,
        });
      }
    });

    it("A1 (c) through PostgREST with such an alias and do-not-publish: a restricted worker keeps its stored alias, no 23514", async () => {
      for (const alias of BLANK_ALIASES) {
        const label = codePoints(alias);
        const kept = await restrictRpc(id.pX, null, alias, true);
        expect(kept.status, `${label}: ${JSON.stringify(kept.body)}`).toBe(200);
        await expect(partyRow(id.pX), label).resolves.toEqual({
          security_level: "restricted",
          public_alias: "Elm",
          do_not_publish: true,
        });
        const cleared = await clearDoNotPublishRpc(id.pX);
        expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
      }
    });

    it("A1 (d) through PostgREST a real alias between invisible characters is stored normalized", async () => {
      const real = await restrictRpc(id.pY, null, REAL_ALIAS, null);
      expect(real.status, JSON.stringify(real.body)).toBe(200);
      await expect(partyRow(id.pY)).resolves.toEqual({
        security_level: "standard",
        public_alias: "Oak Two",
        do_not_publish: false,
      });
    });

    it("A1 (e) through PostgREST the audit row of each case (a) records no alias change", async () => {
      await whileWorker(id.pE, async () => {
        for (const alias of BLANK_ALIASES) {
          const raised = await restrictRpc(
            id.pE,
            "sensitive",
            alias,
            null,
            "audit (e)",
          );

          expect(raised.status, JSON.stringify(raised.body)).toBe(200);
          const lowered = await lowerToStandard(id.pE, "sensitive");
          expect(lowered.status, JSON.stringify(lowered.body)).toBe(200);
        }
      });

      expect(
        (
          await db.query(
            "select details->'alias_changed' as changed from public.audit_logs where resource_id = $1 and action = 'worker_publication_restricted' and details->>'reason' = 'audit (e)' order by created_at, id",
            [id.pE],
          )
        ).rows.map((r) => readBoolean(readColumn(r, "changed"))),
      ).toEqual(BLANK_ALIASES.map(() => false));
    });

    it("B1 (bot round): worker_records, as granted, accepts the directory's ordered and ranged pages through PostgREST; in pages of two it gives the organization's workers, each once, as one unpaged read does", async () => {
      const client = createClient<Database>(
        fixtureSetting(url),
        fixtureSetting(anon),
        {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            headers: {
              Authorization: `Bearer ${fixtureSetting(token.A)}`,
              "x-asym-tenant": TA,
              "x-asym-assignment": id.mA,
            },
          },
        },
      );

      const ranges: [number, number][] = [];
      const workers = rpcClient(client);

      const paged: WorkersRpcClient = {
        rpc: (fn, args) => {
          const query = client.rpc(fn, args);
          const range = query.range.bind(query);

          return Object.assign(query, {
            range: (from: number, to: number) => {
              ranges.push([from, to]);

              return range(from, to);
            },
          });
        },
      };

      const inPages = await readWorkerRows(paged, null, 2);
      const whole = await readWorkerRows(workers, null);

      if (!inPages.ok || !whole.ok) {
        throw new Error(JSON.stringify({ inPages, whole }));
      }

      const ids = inPages.rows.map((row) => row.assignment_id);
      expect(ranges[0]).toEqual([0, 1]);
      expect(ranges.length).toBeGreaterThanOrEqual(3);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(whole.rows.map((row) => row.assignment_id));
      expect([...ids].sort()).toEqual(
        [id.wU, id.wK, id.wV, id.wR, id.wC].sort(),
      );
    });

    it("W1 (fix round of 2869): through the routes with A's real token, the legal-entities read lists only A's entity, and Add worker naming B's entity is refused 404 LEGAL_ENTITY_NOT_FOUND with nothing written (red: no read)", async () => {
      const who = as("A");
      const { GET_LEGAL_ENTITIES } = await routes.list();
      const { POST_CREATE } = await routes.commands();

      const listed = await GET_LEGAL_ENTITIES(
        request(who, "GET", "/api/admin/workers/legal-entities"),
      );

      expect(listed.status).toBe(200);
      await expect(listed.json()).resolves.toEqual({
        legalEntities: [{ id: TA, name: "A" }],
      });

      const workers = async () =>
        (
          await db.query<{ workers: number; parties: number; audits: number }>(
            `select (select count(*) from public.missionaries where tenant_id = $1)::int as workers,
                    (select count(*) from public.parties where tenant_id = $1)::int as parties,
                    (select count(*) from public.audit_logs where tenant_id = $1)::int as audits`,
            [TA],
          )
        ).rows[0];

      const before = await workers();

      const refused = await POST_CREATE(
        request(who, "POST", "/api/admin/workers", {
          displayName: "Worker Plover",
          legalName: "Legal Placeholder",
          legalEntityId: TB,
          reason: "New field worker",
        }),
      );

      expect(refused.status).toBe(404);
      await expect(refused.json()).resolves.toMatchObject({
        error: "That legal entity is not this organization's.",
        code: "LEGAL_ENTITY_NOT_FOUND",
      });
      await expect(workers()).resolves.toEqual(before);
    });

    async function newWorker(name: string) {
      const party = readRowId(
        (
          await db.query(
            "insert into public.parties (tenant_id, display_name, security_level, security_level_source) values ($1, $2, 'standard', 'manual') returning id",
            [TA, name],
          )
        ).rows[0],
      );

      const worker = readRowId(
        (
          await db.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, null, $1) returning id",
            [TA, party],
          )
        ).rows[0],
      );

      return { party, worker };
    }

    async function invite(assignmentId: string, email: string) {
      const who = as("A");
      const { POST_INVITE } = await routes.commands();

      return await POST_INVITE(
        request(who, "POST", `/api/admin/workers/${assignmentId}/invite`, {
          email,
          reason: "Sign in to your record",
        }),
        params(assignmentId),
      );
    }

    async function invited(assignmentId: string, email: string) {
      const response = await invite(assignmentId, email);
      const body = readResponse(await response.json());
      expect(response.status, JSON.stringify(body)).toBe(201);
      expect(body.delivery, "the invitation is mailed").toBe("mailed");
      const sent = mailed.filter((one) => one.email === email);
      expect(sent, "one invitation mailed to the address").toHaveLength(1);
      const { selector, verifier } = readRequiredRow(sent[0]).invitation;

      return { body, link: { selector, verifier } };
    }

    async function accept(
      bearer: string,
      link: { selector: string; verifier: string },
      nameTenant: string = TA,
    ) {
      const { POST } =
        await import("../../../../packages/api/src/invitations/accept");

      return await POST(
        new NextRequest("http://localhost/api/invitations/accept", {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
            "x-asym-name-tenant": nameTenant,
          },
          body: JSON.stringify(link),
        }),
      );
    }

    async function ties(party: string, login: string) {
      const rows = async (text: string, values: unknown[]) =>
        readRows((await db.query(text, values)).rows);

      return {
        invitations: (
          await rows(
            "select status from public.membership_invitations where tenant_id = $1 and party_id = $2",
            [TA, party],
          )
        )
          .map((r) => readText(r.status))
          .sort(),
        worker: await rows(
          "select (select case when count(*) = 1 then (array_agg(al.user_id))[1] end from public.account_links al where al.tenant_id = m.tenant_id and al.party_id = m.party_id) as login from public.missionaries m where m.tenant_id = $1 and m.party_id = $2",
          [TA, party],
        ),
        links: await rows(
          "select user_id, linked_via from public.account_links where tenant_id = $1 and party_id = $2 order by user_id",
          [TA, party],
        ),
        memberships: (
          await rows(
            "select role::text from authz.memberships where tenant_id = $1 and user_id = $2 order by role",
            [TA, login],
          )
        ).map((r) => readText(r.role)),
      };
    }

    it("the invitation route sends the password challenge before issuing anything and accepts a fresh proof", async () => {
      const w = await newWorker("Proof fixture");
      const email = `invite-${randomUUID()}@example.test`;

      const issued = async () =>
        readInteger(
          readColumn(
            (
              await db.query(
                "select count(*)::int as n from public.membership_invitations where tenant_id=$1 and email=$2",
                [TA, email],
              )
            ).rows[0],
            "n",
          ),
        );

      await db.query(
        "delete from private.staff_session_proofs where tenant_id=$1 and session_id in (select id from auth.sessions where user_id=$2)",
        [TA, fixtureSetting(user.A)],
      );

      try {
        const refused = await invite(w.worker, email);
        expect(refused.status).toBe(403);
        expect
          .soft(readResponse(await refused.json()).code)
          .toBe("FRESH_PROOF_REQUIRED");
        expect.soft(refused.headers.get("x-asym-fresh-proof")).toBe("required");
        expect.soft(refused.headers.get("cache-control")).toContain("no-store");
        await expect(issued()).resolves.toBe(0);
      } finally {
        await proveOnlyProviderSession(db, fixtureSetting(user.A), TA);
      }

      expect((await invite(w.worker, email)).status).toBe(201);
      await expect(issued()).resolves.toBe(1);
    });

    it("W7 (fix round of 2869; AL-2671: the link is mailed in both modes, never answered): through the invite route with A's real token, a worker with no login is invited: 201 with the link mailed, no-store and no referrer, and one issued missionary invitation naming the worker's Party; R, who has a login, is refused 409 HAS_LOGIN and nothing is issued (guard: the route was proven against mocks only)", async () => {
      const w = await newWorker("Worker Ibis");
      const email = `r2b1-ibis-${randomUUID()}@example.test`;
      const response = await invite(w.worker, email);
      const body = readResponse(await response.json());
      expect(response.status, JSON.stringify(body)).toBe(201);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(body.invitation).toMatchObject({ email });
      expect(body.delivery).toBe("mailed");
      expect(body).not.toHaveProperty("invitePath");
      expect(mailed.filter((one) => one.email === email)).toHaveLength(1);
      expect(
        (
          await db.query(
            "select status, role::text, party_id from public.membership_invitations where tenant_id = $1 and email_normalized = $2",
            [TA, email],
          )
        ).rows,
      ).toEqual([{ status: "issued", role: "missionary", party_id: w.party }]);

      const issuedCount = async () =>
        readInteger(
          readColumn(
            (
              await db.query(
                "select count(*)::int n from public.membership_invitations where tenant_id = $1",
                [TA],
              )
            ).rows[0],
            "n",
          ),
        );

      const before = await issuedCount();

      const refused = await invite(
        id.wR,
        `r2b1-rowan-${randomUUID()}@example.test`,
      );

      expect(refused.status).toBe(409);
      await expect(refused.json()).resolves.toMatchObject({
        error: "This worker already has a login.",
        code: "HAS_LOGIN",
      });
      await expect(issuedCount()).resolves.toBe(before);
    });

    it("W7 (fix round of 2869): two people invited to one worker accept through POST /api/invitations/accept with their real tokens: the first becomes the worker's login; the second reads 409 WORKER_HAS_LOGIN (55006) with its sentence, and nothing is written for them: no membership, no link, the worker's login unchanged, their invitation still issued (guard: the route's mapping was proven against a mock only) (D-18, AL-2678 WP5-Expand: accepting writes the account link and no longer missionaries.profile_id, so the worker's login is read from its Party's sole account link)", async () => {
      const w = await newWorker("Worker Jacana");
      const first = await freshLogin("jacana-first");
      const second = await freshLogin("jacana-second");
      const one = await invited(w.worker, first.email);
      const two = await invited(w.worker, second.email);
      const accepted = await accept(first.bearer, one.link);
      const acceptedBody = readResponse(await accepted.json());
      expect(accepted.status, JSON.stringify(acceptedBody)).toBe(200);
      expect(acceptedBody).toMatchObject({
        user_id: first.userId,
        party_id: w.party,
        assignment_id: w.worker,
      });
      const before = await ties(w.party, second.userId);
      const refused = await accept(second.bearer, two.link);
      expect(refused.status).toBe(409);
      expect(refused.headers.get("cache-control")).toBe("no-store");
      await expect(refused.json()).resolves.toEqual({
        error:
          "This worker already has a login. Ask your organization for help.",
        code: "WORKER_HAS_LOGIN",
      });
      const after = await ties(w.party, second.userId);
      expect(after).toEqual(before);
      expect(after).toEqual({
        invitations: ["accepted", "issued"],
        worker: [{ login: first.userId }],
        links: [{ user_id: first.userId, linked_via: "invitation" }],
        memberships: [],
      });
    });

    it("AL-2671 N4 1b fix round R8: with the switch on, the accept route sends the verified name's organization through the data API; on another organization's name the command refuses the invitation (403 INVITATION_INVALID) and nothing is written, and on its own name it accepts (N4 2b: AL-2671: the invitation is mailed in both modes, and the test reads it from the mail)", async () => {
      const previous = process.env.CORE_SERVE_UNDER_PATHS;

      try {
        const w = await newWorker("Worker Limpkin");
        const person = await freshLogin("limpkin");
        const { link } = await invited(w.worker, person.email);
        process.env.CORE_SERVE_UNDER_PATHS = "1";
        const before = await ties(w.party, person.userId);
        const refused = await accept(person.bearer, link, TB);
        expect(refused.status).toBe(403);
        const refusedBody: unknown = await refused.json();
        expect(refusedBody).toEqual({
          error: "Invitation is invalid or no longer available",
          code: "INVITATION_INVALID",
        });
        await expect(ties(w.party, person.userId)).resolves.toEqual(before);
        expect(before).toMatchObject({ invitations: ["issued"], links: [] });
        const accepted = await accept(person.bearer, link, TA);
        const body: unknown = await accepted.json();
        expect(accepted.status, JSON.stringify(body)).toBe(200);
        expect(body).toMatchObject({
          user_id: person.userId,
          party_id: w.party,
        });
      } finally {
        if (previous === undefined) {
          delete process.env.CORE_SERVE_UNDER_PATHS;
        } else {
          process.env.CORE_SERVE_UNDER_PATHS = previous;
        }
      }
    });

    it("W7 (fix round of 2869): D, a donor of the organization on another Party, accepts an invitation to a worker through POST /api/invitations/accept with D's real token and reads 409 LOGIN_TIED_ELSEWHERE (21000) with its sentence; nothing is written: the worker keeps no login, no link, D keeps only the donor membership, the invitation is still issued (guard: the route's mapping was proven against a mock only) (D-18, AL-2678 WP5-Expand: the worker's login is read from its Party's sole account link, not missionaries.profile_id)", async () => {
      const w = await newWorker("Worker Kiskadee");
      const { link } = await invited(w.worker, `r2b1-d-${TA}@example.test`);
      const before = await ties(w.party, fixtureSetting(user.D));
      expect(before).toEqual({
        invitations: ["issued"],
        worker: [{ login: null }],
        links: [],
        memberships: ["donor"],
      });
      const refused = await accept(fixtureSetting(token.D), link);
      expect(refused.status).toBe(409);
      expect(refused.headers.get("cache-control")).toBe("no-store");
      await expect(refused.json()).resolves.toEqual({
        error:
          "This account already belongs to another person in this organization. Ask your organization for help.",
        code: "LOGIN_TIED_ELSEWHERE",
      });
      await expect(ties(w.party, fixtureSetting(user.D))).resolves.toEqual(
        before,
      );
    });

    it("W8 (fix round of 2869): on the local stack, connected as postgres with the hosted role's attributes (no superuser, BYPASSRLS), 090300's Down UPDATE, run as written, revokes an issued worker invitation although membership_invitations forces row security and its one policy is tenant_guard's; in a transaction rolled back", async () => {
      const w = await newWorker("Worker Limpkin");
      await invited(w.worker, `r2b1-limpkin-${randomUUID()}@example.test`);

      const statement = downSql(migration("_wp5_rest2b_worker_invitations"))
        .split("\n")
        .find((line) =>
          line.startsWith("UPDATE public.membership_invitations"),
        );

      expect(statement, "the Down's UPDATE").toBeDefined();

      const status = async () =>
        (
          await db.query(
            "select status from public.membership_invitations where tenant_id = $1 and party_id = $2",
            [TA, w.party],
          )
        ).rows.map((r) => readText(readColumn(r, "status")));

      await db.query("begin");

      try {
        expect(
          (
            await db.query(
              "select current_user::text who, r.rolsuper, r.rolbypassrls, c.relforcerowsecurity, (select array_agg(p.polroles::regrole[]::text) from pg_catalog.pg_policy p where p.polrelid = c.oid) policies from pg_catalog.pg_roles r, pg_catalog.pg_class c where r.rolname = current_user and c.oid = 'public.membership_invitations'::regclass",
            )
          ).rows[0],
        ).toEqual({
          who: "postgres",
          rolsuper: false,
          rolbypassrls: true,
          relforcerowsecurity: true,
          policies: ["{tenant_guard}"],
        });
        const changed = await db.query(readText(statement));
        expect(changed.rowCount).toBeGreaterThanOrEqual(1);
        await expect(status()).resolves.toEqual(["revoked"]);
      } finally {
        await db.query("rollback");
      }

      await expect(status()).resolves.toEqual(["issued"]);
    });
  },
);
