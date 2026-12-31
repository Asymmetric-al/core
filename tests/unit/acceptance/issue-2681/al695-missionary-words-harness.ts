import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import { fundTermsOf } from "../../../../packages/api/src/donate/guest/fund-terms";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import { termsContact } from "./page-sends";
import type { Shown } from "./page-sends";
import { readCommand, readRow, readRowId, readText } from "./postgres-result";
import {
  admitHosts,
  asCaller,
  attempt,
  begin,
  guestContact,
  outcomeOf,
  requiredFixture,
  role,
  signedInStep,
  verifiedActor,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

export const MIGRATION = "20270357366771_al695_missionary_words.sql";

export const STATEMENT =
  "Your gift supports the ministry of the missionary you chose.\nOur organization is responsible for how all gifts are used.";

export const NEW_STATEMENT = "We send every gift to the field each month.";

export const PERSON = "Taylor Example";

export const NAMING_STATEMENT =
  "Taylor Example and all our missionaries thank you for your gift.";

export const NAMED = /taylor|example/iu;

export const REASON = "The board agreed on these words";

export const SAVE_SQL =
  "select public.set_missionary_gift_statement($1,$2,$3,$4,$5) as r";

export type Target = { fund?: string; missionary?: string };

export type GiftRequest = {
  lines: (Target & { cents: number })[];
  shown?: readonly Shown[];
  key?: string;
};

const savedSnapshot = z.looseObject({
  donor_terms: z.looseObject({ state: z.string() }),
});

const listedEntity = z.looseObject({
  id: z.string(),
  missionary_statement: z.string().nullable(),
  missionary_statement_version: z.number(),
  missionary_statement_withheld: z.boolean().optional(),
});

export const donorTermsOf = (snapshot: unknown) =>
  savedSnapshot.parse(snapshot).donor_terms;

export const statementTerms = (
  entity: string,
  digest: string,
  { text = STATEMENT, version = 1 } = {},
) => ({
  state: "captured",
  text,
  digest,
  reference: {
    kind: "checkout_missionary_terms",
    version: 1,
    legal_entity_id: entity,
    statement_version: version,
  },
});

export function missionaryWordsKit(db: Client) {
  const kit = monthlyKit(db);

  async function world() {
    const seeded = await kit.world();
    const actor = verifiedActor();
    await kit.rows(
      "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
      [actor.user_id, actor.email],
    );

    return {
      ...seeded,
      hosts: await admitHosts(db, seeded.A),
      hostsB: await admitHosts(db, seeded.B),
      actor,
      contact: guestContact(),
      giver: await kit.newGiver(seeded.A),
    };
  }

  type World = Awaited<ReturnType<typeof world>>;

  type GuestWorld = Pick<World, "A" | "hosts" | "contact" | "giver">;

  async function listedStatement(who: Staff, entity: string) {
    const answer = await asCaller(
      db,
      who,
      "select public.list_payment_legal_entities($1) as r",
      [who.tenant],
    );

    expect(answer.ok, answer.message).toBe(true);

    const listed = z
      .object({ r: z.array(listedEntity) })
      .parse(answer.rows[0])
      .r.find(({ id }) => id === entity);

    return requiredFixture(listed);
  }

  async function savedStatement(who: Staff, entity: string) {
    const listed = await listedStatement(who, entity);

    return {
      text: listed.missionary_statement,
      version: listed.missionary_statement_version,
    };
  }

  const withheldFromDonors = async (who: Staff, entity: string) =>
    (await listedStatement(who, entity)).missionary_statement_withheld;

  const setLevel = (missionary: string, level: "standard" | "restricted") =>
    kit.inReplica(
      `update public.parties set security_level=$2
        where id=(select party_id from public.missionaries where id=$1)`,
      [missionary, level],
    );

  async function saveStatement(who: Staff, entity: string, text: string) {
    const { version } = await savedStatement(who, entity);

    return outcomeOf(
      await asCaller(db, who, SAVE_SQL, [
        who.tenant,
        entity,
        text,
        version,
        REASON,
      ]),
    );
  }

  async function fundOf(
    side: Side,
    values: { name?: string; note?: string | null; missionary?: string } = {},
  ) {
    const [row] = await kit.rows(
      `insert into public.funds
         (tenant_id,legal_entity_id,name,fund_kind,restriction_class,public_visibility,public_note,missionary_id)
       values ($1,$2,$3,$4,'unrestricted','direct_link_only',$5,$6) returning id`,
      [
        side.tenant,
        side.entity,
        values.name ?? "Clean water",
        values.missionary ? "missionary" : "organization",
        values.note === undefined ? "Wells in the north" : values.note,
        values.missionary ?? null,
      ],
    );

    return readRowId(row);
  }

  async function savedOn(host: string, targets: Target[]) {
    await role(db, "service_role");

    const answer = await attempt(
      db,
      "select public.checkout_shown_terms($1,$2::jsonb,null) as fund_terms",
      [
        host,
        JSON.stringify(
          targets.map(({ fund, missionary }) =>
            fund ? { fund_id: fund } : { missionary_id: missionary },
          ),
        ),
      ],
    );

    await role(db, null);
    expect(answer.ok, answer.message).toBe(true);

    return z.object({ fund_terms: z.json() }).parse(answer.rows[0]).fund_terms;
  }

  const shownOn = async (host: string, targets: Target[]) =>
    fundTermsOf(await savedOn(host, targets));

  const oneTime = (w: Pick<World, "contact">, request: GiftRequest) => ({
    key: request.key,
    lines: request.lines.map(({ cents, ...target }) => ({
      ...target,
      amount: cents,
    })),
    contact: { ...w.contact, ...termsContact(request.shown) },
  });

  const monthly = async (
    w: Pick<World, "A" | "giver">,
    { lines, shown, key }: GiftRequest,
    guestHost?: string,
  ) =>
    (
      await kit.enter(w.A, lines, {
        giver: w.giver,
        fundTerms: shown,
        key,
        guestHost,
      })
    ).result;

  const donationTerms = async (id: string) =>
    await kit.saved(
      "select purpose_snapshot as v from public.donation_intake_lines where donation_id=$1 order by line_number",
      id,
    );

  const ways = [
    {
      way: "a guest's one-time gift",
      give: async (w: GuestWorld, request: GiftRequest) =>
        await begin(db, { host: w.hosts.site, ...oneTime(w, request) }),
      id: "donation_id",
      terms: donationTerms,
    },
    {
      way: "a signed-in one-time gift",
      give: async (w: World, request: GiftRequest) =>
        await signedInStep(
          db,
          { host: w.hosts.home, actor: w.actor, ...oneTime(w, request) },
          "checked_begin",
          { repeat_check: "clear" },
        ),
      id: "donation_id",
      terms: donationTerms,
    },
    {
      way: "a guest's monthly gift",
      give: async (w: GuestWorld, request: GiftRequest) =>
        await monthly(w, request, w.hosts.site),
      id: "group_id",
      terms: kit.terms,
    },
    {
      way: "a signed-in monthly gift",
      give: async (w: World, request: GiftRequest) => await monthly(w, request),
      id: "group_id",
      terms: kit.terms,
    },
  ] as const;

  type Way = (typeof ways)[number];

  async function given(way: Way, w: World, request: GiftRequest) {
    const answer = await way.give(w, request);
    expect(answer.ok, answer.message).toBe(true);
    const command = readCommand(answer.rows[0]);
    const id = readText(command[way.id]);

    return {
      id,
      outcome: command.outcome,
      terms: (await way.terms(id)).map(donorTermsOf),
    };
  }

  const everythingSaved = async (tenant: string) =>
    readRow(
      (
        await kit.rows(
          `select (select count(*)::int from public.donations where tenant_id=$1) as donations,
                  (select count(*)::int from public.donation_intake_lines where tenant_id=$1) as lines,
                  (select count(*)::int from public.donation_intake_contacts where tenant_id=$1) as contacts,
                  (select count(*)::int from public.donation_intake_requests where tenant_id=$1) as keys,
                  (select count(*)::int from public.donation_saga_outbox where tenant_id=$1) as operations,
                  (select count(*)::int from public.recurring_groups where tenant_id=$1) as monthly,
                  (select count(*)::int from public.recurring_lines where tenant_id=$1) as monthly_lines,
                  (select count(*)::int from public.recurring_line_terms where tenant_id=$1) as monthly_terms,
                  (select count(*)::int from public.recurring_provider_ops where tenant_id=$1) as monthly_operations`,
          [tenant],
        )
      )[0],
    );

  async function refusedAsChanged(way: Way, w: World, request: GiftRequest) {
    const before = await everythingSaved(w.A.tenant);
    await expect(way.give(w, request)).resolves.toMatchObject({
      ok: false,
      code: "22023",
      message: "terms_changed",
    });
    await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
  }

  return {
    ...kit,
    world,
    savedStatement,
    withheldFromDonors,
    saveStatement,
    setLevel,
    fundOf,
    savedOn,
    shownOn,
    donationTerms,
    ways,
    given,
    everythingSaved,
    refusedAsChanged,
  };
}

export type MissionaryWordsWorld = Awaited<
  ReturnType<ReturnType<typeof missionaryWordsKit>["world"]>
>;
