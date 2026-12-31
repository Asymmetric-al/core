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
  attempt,
  begin,
  guestContact,
  role,
  signedInStep,
  verifiedActor,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

export const MIGRATION = "20270356810000_al695_checkout_terms.sql";

export const LATER_MIGRATIONS = [
  "20270357366784_al695_missionary_words.sql",
  "20270357360300_al694_new_gift_targets.sql",
];

export const NOTE = "Wells in the north";

export const WORDS = "Clean water\nWells in the north";

export const CLASS_WORDS = /restrict|general work|this purpose/i;

export const uuidText = z.templateLiteral([
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
]);

export const savedSnapshot = z.looseObject({
  donor_terms: z.looseObject({ state: z.string() }),
});

export type Target = { fund?: string; missionary?: string };

export type Request = {
  lines: (Target & { cents: number })[];
  shown?: readonly Shown[];
  key?: string;
};

export const digestsOf = (terms: readonly Shown[]) =>
  terms.map((item): Shown =>
    "missionary" in item
      ? { missionary: true, digest: item.digest, lines: item.lines }
      : { fundId: item.fundId, digest: item.digest },
  );

export function checkoutTermsKit(db: Client) {
  const kit = monthlyKit(db);

  const world = async () => {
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
  };

  type World = Awaited<ReturnType<typeof world>>;

  const fundOf = async (
    side: Side,
    values: {
      name?: string;
      note?: string | null;
      kind?: string;
      restriction?: string;
      missionary?: string;
    } = {},
  ) => {
    const [row] = await kit.rows(
      `insert into public.funds
         (tenant_id,legal_entity_id,name,fund_kind,restriction_class,public_visibility,public_note,missionary_id)
       values ($1,$2,$3,$4,$5,'direct_link_only',$6,$7) returning id`,
      [
        side.tenant,
        side.entity,
        values.name ?? "Clean water",
        values.kind ?? "organization",
        values.restriction ?? "purpose_restricted",
        values.note === undefined ? NOTE : values.note,
        values.missionary ?? null,
      ],
    );

    return readRowId(row);
  };

  const rename = (fund: string) =>
    kit.rows(
      "update public.funds set name='Clean water and schools', public_note='Schools in the south' where id=$1",
      [fund],
    );

  const savedOn = async (host: string, targets: Target[]) => {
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
  };

  const shownOn = async (host: string, targets: Target[]) =>
    fundTermsOf(await savedOn(host, targets));

  const oneTime = (w: World, request: Request) => ({
    key: request.key,
    lines: request.lines.map(({ cents, ...target }) => ({
      ...target,
      amount: cents,
    })),
    contact: { ...w.contact, ...termsContact(request.shown) },
  });

  const monthly = async (
    w: World,
    { lines, shown, key }: Request,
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

  const donationTerms = (id: string) =>
    kit.saved(
      "select purpose_snapshot as v from public.donation_intake_lines where donation_id=$1 order by line_number",
      id,
    );

  const WAYS = [
    {
      way: "a guest's one-time gift",
      give: (w: World, request: Request) =>
        begin(db, { host: w.hosts.site, ...oneTime(w, request) }),
      id: "donation_id",
      terms: donationTerms,
    },
    {
      way: "a signed-in one-time gift",
      give: (w: World, request: Request) =>
        signedInStep(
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
      give: (w: World, request: Request) => monthly(w, request, w.hosts.site),
      id: "group_id",
      terms: kit.terms,
    },
    {
      way: "a signed-in monthly gift",
      give: (w: World, request: Request) => monthly(w, request),
      id: "group_id",
      terms: kit.terms,
    },
  ] as const;

  type Way = (typeof WAYS)[number];

  const given = async (way: Way, w: World, request: Request) => {
    const answer = await way.give(w, request);
    expect(answer.ok, answer.message).toBe(true);
    const command = readCommand(answer.rows[0]);
    const id = readText(command[way.id]);

    return {
      id,
      outcome: command.outcome,
      terms: (await way.terms(id)).map(
        (value) => savedSnapshot.parse(value).donor_terms,
      ),
    };
  };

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

  const captured = (fund: string, text: string, digest: string) => ({
    state: "captured",
    text,
    digest,
    reference: { kind: "checkout_fund_terms", version: 1, fund_id: fund },
    evidence: { kind: "designation" },
  });

  const notCaptured = { state: "not_captured" };

  return {
    kit,
    world,
    fundOf,
    rename,
    savedOn,
    shownOn,
    oneTime,
    monthly,
    donationTerms,
    WAYS,
    given,
    everythingSaved,
    captured,
    notCaptured,
  };
}

export type CheckoutTermsWorld = Awaited<
  ReturnType<ReturnType<typeof checkoutTermsKit>["world"]>
>;
