import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import { GET as followersGET } from "../../../../packages/api/src/follower-requests";
import { GET as metricsGET } from "../../../../packages/api/src/missionaries/metrics";
import {
  GET as homeGET,
  partnerGiftsGET,
  recurringSupportGET,
} from "../../../../packages/api/src/missionary-portal";
import { PUT_UPDATE_ACCESS } from "../../../../packages/api/src/missionary-portal/donor";
import { GET as partnersGET } from "../../../../packages/api/src/missionary-portal/donors";
import { readRowId } from "../../../fixtures/pg-results";
import {
  missionaryOverPg,
  postgrestOverPg,
} from "../issue-2671/postgrest-over-pg";
import type { postingKit } from "./donor-giving-posting-harness";
import { readText } from "./postgres-result";
import { asCaller, person, role } from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";

export type Worker = Omit<Staff, "user"> & {
  user: string;
  worker: string;
  side: Side;
};

export type Supporter = {
  id: string;
  email: string;
  last: string;
  phone: string;
  mobile: string;
  workPhone: string;
  street: string;
};

const homeSchema = z.object({
  portal: z.object({
    recentGifts: z.array(
      z.looseObject({ id: z.string(), donorId: z.string().nullable() }),
    ),
    donorRelationships: z.array(
      z.looseObject({ id: z.string(), displayName: z.string() }),
    ),
  }),
});

const partnerSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  is_anonymous: z.boolean(),
  has_active_pledge: z.boolean(),
  last_gift_date: z.string().nullable(),
  recurring_donations: z.array(z.unknown()),
  own_partner: z.boolean().optional(),
  can_edit: z.boolean().optional(),
  contact_wish: z.string().nullish(),
  updates_removed: z.boolean().nullish(),
});

const partnersSchema = z.object({
  donors: z.array(partnerSchema),
  hasMore: z.boolean(),
  nextOffset: z.number().nullable(),
  listMark: z.string().nullish(),
});

const pickerSchema = z.object({
  donors: z.array(z.looseObject({ id: z.string(), name: z.string() })),
});

const metricsSchema = z.object({
  donations: z.array(
    z.looseObject({
      id: z.string(),
      donor_id: z.string().nullable(),
      amount: z.number(),
    }),
  ),
});

const followersSchema = z.object({
  requests: z.array(
    z.looseObject({
      id: z.string(),
      donor_id: z.string().nullable(),
      name: z.string(),
      is_donor: z.boolean(),
    }),
  ),
});

const recurringSchema = z.object({
  support: z.array(z.looseObject({ donor_id: z.string().nullable() })),
});

export function namedGiversKit(db: Client, kit: ReturnType<typeof postingKit>) {
  async function membership(user: string, side: Side) {
    return readRowId(
      (
        await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
           VALUES ($1, $2, 'missionary', true) RETURNING id`,
          [user, side.tenant],
        )
      ).rows[0],
    );
  }

  async function missionaryIn(side: Side): Promise<Worker> {
    const someone = await person(db, side, { link: true, worker: true });
    await role(db, null);
    const user = readText(someone.user);
    await db.query(
      `INSERT INTO public.profiles (id, user_id, tenant_id, email, first_name, last_name)
       VALUES ($1, $1, $2, $3, 'Field', 'Worker') ON CONFLICT DO NOTHING`,
      [user, side.tenant, someone.email],
    );

    return {
      user,
      tenant: side.tenant,
      assignment: await membership(user, side),
      worker: readText(someone.worker),
      side,
    };
  }

  async function alsoIn(login: Worker, side: Side): Promise<Worker> {
    await role(db, null);
    const party = randomUUID();
    await db.query(
      "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Second record')",
      [party, side.tenant],
    );
    await db.query(
      `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
       VALUES ($1, $2, $3, 'invitation')`,
      [side.tenant, login.user, party],
    );

    const worker = readRowId(
      (
        await db.query(
          `INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id)
           VALUES ($1, $2, $3) RETURNING id`,
          [side.tenant, party, side.entity],
        )
      ).rows[0],
    );

    return {
      user: login.user,
      tenant: side.tenant,
      assignment: await membership(login.user, side),
      worker,
      side,
    };
  }

  async function supporter(
    side: Side,
    options: {
      partnerOf?: Worker;
      preferences?: unknown;
      wish?: "email" | "contact";
    } = {},
  ): Promise<Supporter> {
    const giver = await kit.giver(side);
    const mark = randomUUID().slice(0, 8);

    const details = {
      phone: `+1 555 01 ${mark}`,
      mobile: `+1 555 02 ${mark}`,
      workPhone: `+1 555 03 ${mark}`,
      street: `${mark} Harbour Row`,
    };

    await role(db, null);
    await db.query(
      `UPDATE public.donors
          SET phone = $2, mobile = $3, work_phone = $4,
              address = pg_catalog.jsonb_build_object('street', $5::text),
              ministry_assignment_id = $6,
              giving_preferences = $7::jsonb,
              do_not_email = $8, do_not_contact = $9,
              gift_count = 77
        WHERE id = $1`,
      [
        giver.id,
        details.phone,
        details.mobile,
        details.workPhone,
        details.street,
        options.partnerOf?.worker ?? null,
        JSON.stringify(options.preferences ?? {}),
        options.wish === "email",
        options.wish === "contact",
      ],
    );

    return { ...giver, ...details };
  }

  async function give(
    who: Staff,
    side: Side,
    giver: Supporter,
    lines: Line[],
    anonymous = false,
  ) {
    const stage = await kit.stage(side, who, { giver, lines, anonymous });

    return { stage, id: (await kit.approve(stage)).posted_gift_id };
  }

  async function restrict(giver: Supporter, level = "restricted") {
    await role(db, null);
    await db.query(
      `UPDATE public.parties
          SET security_level = $2, security_level_source = 'manual',
              public_alias = 'A partner in the field'
        WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
      [giver.id, level],
    );
  }

  async function follow(giver: Supporter, worker: Worker) {
    await role(db, null);

    return readRowId(
      (
        await db.query(
          `INSERT INTO public.follower_requests
             (tenant_id, donor_id, ministry_assignment_id, status, access_level)
           VALUES ($1, $2, $3, 'pending', 'view') RETURNING id`,
          [worker.tenant, giver.id, worker.worker],
        )
      ).rows[0],
    );
  }

  function request(who: Worker, path: string, init: RequestInit = {}) {
    const bearer = `named-givers-${randomUUID()}`;
    missionaryOverPg(
      who,
      postgrestOverPg({ db, caller: who, maxRows: 1000 }),
      bearer,
    );
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${bearer}`);
    headers.set("x-asym-role-class", "missionary");
    headers.set("x-asym-tenant", who.tenant);
    headers.set("x-asym-assignment", who.assignment);

    return new NextRequest(`http://missionary.test${path}`, {
      method: init.method ?? "GET",
      body: init.body,
      headers,
    });
  }

  async function bodyOf(response: Response) {
    const text = await response.text();
    expect(response.status, text).toBe(200);

    return text;
  }

  const ask = {
    home: async (who: Worker) =>
      await bodyOf(await homeGET(request(who, "/api/missionary/portal"))),
    partners: async (who: Worker, query = "limit=100") =>
      await bodyOf(
        await partnersGET(request(who, `/api/missionary/donors?${query}`)),
      ),
    metrics: async (who: Worker, query = "") =>
      await bodyOf(
        await metricsGET(
          request(who, `/api/missionaries/${who.worker}/metrics${query}`),
          { params: Promise.resolve({ id: who.worker }) },
        ),
      ),
    followers: async (who: Worker) =>
      await bodyOf(await followersGET(request(who, "/api/follower-requests"))),
    gifts: async (who: Worker, donorId: string) =>
      await bodyOf(
        await partnerGiftsGET(
          request(who, `/api/missionary/donors/${donorId}/gifts`),
          { params: Promise.resolve({ donorId }) },
        ),
      ),
    recurring: async (who: Worker, donorId?: string) =>
      await bodyOf(
        await recurringSupportGET(
          request(
            who,
            `/api/missionary/recurring${donorId ? `?donorId=${donorId}` : ""}`,
          ),
        ),
      ),
  };

  const read = {
    home: async (who: Worker) =>
      homeSchema.parse(JSON.parse(await ask.home(who))).portal,
    partners: async (who: Worker, query?: string) =>
      partnersSchema.parse(JSON.parse(await ask.partners(who, query))),
    picker: async (who: Worker) =>
      pickerSchema.parse(
        JSON.parse(await ask.partners(who, "view=task-picker&limit=100")),
      ).donors,
    metrics: async (who: Worker) =>
      metricsSchema.parse(JSON.parse(await ask.metrics(who))).donations,
    followers: async (who: Worker) =>
      followersSchema.parse(JSON.parse(await ask.followers(who))).requests,
    recurring: async (who: Worker, donorId?: string) =>
      recurringSchema.parse(JSON.parse(await ask.recurring(who, donorId)))
        .support,
  };

  async function setUpdateAccess(
    who: Worker,
    donorId: string,
    removed: boolean,
  ) {
    const response = await PUT_UPDATE_ACCESS(
      request(who, `/api/missionary/donors/${donorId}/update-access`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ removed }),
      }),
      { params: Promise.resolve({ donorId }) },
    );

    const body = z.record(z.string(), z.unknown()).parse(await response.json());

    delete body.requestId;

    return { status: response.status, body };
  }

  async function direct(
    who: Worker,
    asked: readonly Supporter[],
    readers: readonly string[],
  ) {
    const answers: string[] = [];

    for (const reader of readers) {
      const answer = await asCaller(
        db,
        who,
        `SELECT to_jsonb(r) AS body FROM public.${reader} AS r`,
        reader.includes("$1") ? [asked.map((giver) => giver.id)] : [],
      );

      expect(answer.ok, `${reader}: ${answer.message}`).toBe(true);
      answers.push(JSON.stringify(answer.rows));
    }

    return answers;
  }

  async function shown(who: Worker, asked: readonly Supporter[] = []) {
    const answers = [
      await ask.home(who),
      await ask.partners(who),
      await ask.partners(who, "view=task-picker&limit=100"),
      await ask.metrics(who),
      await ask.metrics(who, "?month=2026-12"),
      await ask.followers(who),
      await ask.recurring(who),
    ];

    answers.push(
      ...(await direct(who, asked, [
        "missionary_supporters()",
        "missionary_supporter_recent_gifts()",
        "missionary_supporter_monthly()",
        "missionary_supporter_requests()",
        "missionary_supporter_names($1)",
        "missionary_removed_update_readers($1)",
        "missionary_own_legacy_gifts()",
        "missionary_own_tasks()",
        "missionary_task_page('all')",
      ])),
    );

    for (const giver of asked) {
      answers.push(
        await ask.gifts(who, giver.id),
        await ask.recurring(who, giver.id),
      );
    }

    return answers.join("\n");
  }

  async function everything(who: Worker, asked: readonly Supporter[] = []) {
    const older = await direct(who, asked, [
      "missionary_partners_with_gifts($1)",
      "missionary_posted_gift_history()",
    ]);

    return [await shown(who, asked), ...older].join("\n");
  }

  return {
    missionaryIn,
    alsoIn,
    supporter,
    give,
    restrict,
    follow,
    request,
    setUpdateAccess,
    ask,
    read,
    shown,
    everything,
  };
}

export function expectNoTrace(text: string, givers: readonly Supporter[]) {
  for (const giver of givers) {
    for (const mark of [
      giver.id,
      giver.last,
      giver.email,
      giver.phone,
      giver.mobile,
      giver.workPhone,
      giver.street,
    ]) {
      expect(text, `the answers hold ${mark}`).not.toContain(mark);
    }
  }
}
