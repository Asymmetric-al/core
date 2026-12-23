import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { giftRow, setupPostingSuite } from "../issue-2686/wp13-3-harness";
import { readRow, readRowId, readRows, readText } from "./postgres-result";
import { ledgerKit } from "./void-order-line-names-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  admitHosts,
  asCaller,
  attempt,
  begin,
  begun,
  feeFund,
  inTx,
  outcomeOf,
  role,
  signedInStep,
  staff,
  verifiedActor,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";

const MIGRATION = "20270313060000_al695_gift_line_purpose.sql";

const LATER_ROLLBACKS = [
  "rollback_20270350080000_al695_checkout_terms.sql",
  "rollback_20270350040000_al695_monthly_signup_purpose.sql",
];

const transactionBody = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest("hex");

const defaultCode = (id: string) => `fund-${id.replaceAll("-", "")}`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("what each gift line was for (AL-695)", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = ledgerKit(db);

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const orgFund = async (
    side: Side,
    values: { name: string; note?: string; code?: string; ref?: string },
  ) => {
    const [row] = await kit.rows(
      `insert into public.funds
         (tenant_id,legal_entity_id,name,fund_kind,restriction_class,public_visibility,public_note,fund_code)
       values ($1,$2,$3,'organization','purpose_restricted','listed',$4,$5) returning id`,
      [
        side.tenant,
        side.entity,
        values.name,
        values.note ?? null,
        values.code ?? null,
      ],
    );

    const id = readRowId(row);

    if (values.ref) {
      await externalId(side, "fund", id, values.ref);
    }

    return id;
  };

  const externalId = (
    side: Side,
    type: "fund" | "missionary",
    id: string,
    ref: string,
  ) =>
    kit.rows(
      `insert into public.external_identifiers (tenant_id,source,external_id,target_type,target_id,${type}_id)
       values ($1,'oldcrm',$2,$3,$4,$4)`,
      [side.tenant, ref, type, id],
    );

  const wells = (side: Side) =>
    orgFund(side, {
      name: "Clean water",
      note: "Wells in the north",
      code: "wells",
      ref: "W-1",
    });

  const workerFund = async (side: Side, missionary: string) => {
    const [row] = await kit.rows(
      `insert into public.funds (tenant_id,legal_entity_id,name,missionary_id,public_visibility,public_note)
       values ($1,$2,'Rest1 worker family fund',$3,'direct_link_only','Support Rest1 worker') returning id`,
      [side.tenant, side.entity, missionary],
    );

    const id = readRowId(row);
    await externalId(side, "fund", id, "Rest1-worker");

    return id;
  };

  const world = async () => {
    const seeded = await kit.world();

    return { ...seeded, hosts: await admitHosts(db, seeded.A) };
  };

  const intakePurposes = async (donation: string) =>
    (
      await kit.rows(
        "select purpose_snapshot as v from public.donation_intake_lines where donation_id=$1 order by line_number",
        [donation],
      )
    ).map((row) => row.v);

  const purposes = async (gift: string) =>
    (
      await kit.rows(
        "select purpose_snapshot as v from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [gift],
      )
    ).map((row) => row.v);

  const party = (missionary: string, change: string) =>
    kit.rows(
      `update public.parties set ${change} where id=(select party_id from public.missionaries where id=$1)`,
      [missionary],
    );

  const olderPartyWithoutAlias = async (missionary: string, level: string) => {
    await kit.rows("set local session_replication_role=replica");
    await party(
      missionary,
      `public_alias=null, security_level='${level}', security_level_source='manual'`,
    );
    await kit.rows("set local session_replication_role=origin");
  };

  const review = async (
    stage: Awaited<ReturnType<typeof kit.stage>>,
    allocations: {
      fund_id?: string;
      missionary_id?: string;
      amount: number;
      line_number?: number;
    }[],
  ) =>
    outcomeOf(
      await asCaller(
        db,
        stage.who,
        "select public.review_staged_gift_allocations($1,$2,$3::jsonb,$4::timestamptz,$5) as r",
        [
          stage.side.tenant,
          stage.stageId,
          JSON.stringify(allocations),
          await kit.revisionOfStage(stage),
          "The donor's letter names another fund",
        ],
      ),
    );

  const staged = (side: Side, who: Staff, lines: Line[]) =>
    kit.stage(side, who, { lines });

  const postStage = async (stage: Awaited<ReturnType<typeof kit.stage>>) => {
    await kit.clearHolds(stage.who, stage.stageId);

    return (await kit.approve(stage)).posted_gift_id;
  };

  const postedGift = async (
    side: Side,
    values: {
      kind: "manual" | "import";
      batch?: string;
      key?: string;
      donation?: string;
    },
    line: { fund?: string; missionary?: string; amount: number; sent?: string },
  ) => {
    const [donor] = await kit.rows(
      `with p as (insert into public.parties (tenant_id,display_name) values ($1,'Ada Giver') returning id)
       insert into public.donors (tenant_id,party_id,name) select $1,id,'Ada Giver' from p returning id`,
      [side.tenant],
    );

    const [gift] = await kit.rows(
      `insert into public.posted_gifts
         (tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,
          import_batch_id,donation_id,receipt_eligibility,posted_by_mode)
       values ($1,$2,$3,$4,$5,$6,'usd','2026-03-04',$7,$8,'eligible','human') returning id`,
      [
        side.tenant,
        values.key ?? randomUUID(),
        values.kind,
        readRowId(donor),
        side.entity,
        line.amount,
        values.batch ?? null,
        values.donation ?? null,
      ],
    );

    const id = readRowId(gift);

    const written = await attempt(
      db,
      `insert into public.posted_gift_lines
         (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,missionary_id,amount,is_fee_cover,purpose_snapshot)
       values ($1,$2,$3,'usd',1,$4,$5,$6,false,$7::jsonb)`,
      [
        side.tenant,
        id,
        side.entity,
        line.fund ?? null,
        line.missionary ?? null,
        line.amount,
        line.sent ?? null,
      ],
    );

    expect(written.ok, written.message).toBe(true);

    return id;
  };

  const wellsIdentity = (fund: string) => ({
    kind: "fund",
    fund_id: fund,
    missionary_id: null,
    fund_kind: "organization",
    fund_code: "wells",
    fund_name: "Clean water",
    missionary_display_name: null,
    public_note: "Wells in the north",
    external_ref: [{ source: "oldcrm", external_id: "W-1" }],
  });

  const wellsDigest = (fund: string) =>
    sha256(
      `{"kind": "fund", "fund_id": "${fund}", "fund_code": "wells", "fund_kind": "organization", "fund_name": "Clean water", "public_note": "Wells in the north", "external_ref": [{"source": "oldcrm", "external_id": "W-1"}], "missionary_id": null}`,
    );

  const workerIdentity = (missionary: string, name: string | null) => ({
    kind: "ministry_assignment",
    fund_id: null,
    missionary_id: missionary,
    fund_kind: null,
    fund_code: null,
    fund_name: null,
    missionary_display_name: name,
    public_note: null,
    external_ref: null,
  });

  const wellsLine = (fund: string, donation: string, amount: number) => ({
    version: 1,
    identity: wellsIdentity(fund),
    identity_as_of: "giving",
    organization_fund_class: "purpose_restricted",
    policy_version: { state: "not_recorded", digest: wellsDigest(fund) },
    coverage: { amount, currency: "usd" },
    donor_terms: {
      state: "not_captured",
      evidence: {
        kind: "designation",
        reference: { donation_id: donation, line_number: 1 },
        digest: wellsDigest(fund),
      },
    },
    monthly_signup_terms: "not_applicable",
  });

  it("saves the fund's identity, class, amount and evidence on a guest gift, and marks the fee line apart", () =>
    inTx(db, async () => {
      const { A, hosts } = await world();
      const fund = await wells(A);
      const fee = await feeFund(db, A);

      const { donation_id: donation } = begun(
        await begin(db, {
          host: hosts.site,
          lines: [{ fund, amount: 5000 }],
          fee: 200,
        }),
      );

      const [line, feeLine] = await intakePurposes(donation);
      expect(line).toEqual(wellsLine(fund, donation, 5000));
      expect(feeLine).toMatchObject({
        version: 1,
        identity: {
          kind: "fund",
          fund_id: fee,
          fund_kind: "system",
          fund_code: defaultCode(fee),
          fund_name: "Fee cover",
        },
        organization_fund_class: "not_recorded",
        coverage: { amount: 200, currency: "usd" },
        donor_terms: {
          state: "not_applicable",
          evidence: {
            kind: "designation",
            reference: { donation_id: donation, line_number: 2 },
          },
        },
      });
    }));

  it("saves the same on a signed-in gift, and no name on a gift to a worker", () =>
    inTx(db, async () => {
      const { A, hosts } = await world();
      const fund = await wells(A);
      const missionary = await worker(db, A, "restricted");
      await externalId(A, "missionary", missionary, "Rest1-worker");
      const actor = verifiedActor();
      await kit.rows(
        "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
        [actor.user_id, actor.email],
      );

      const signedIn = async (line: { fund?: string; missionary?: string }) => {
        const answer = begun(
          await signedInStep(
            db,
            {
              host: hosts.home,
              surface: "donor_account",
              lines: [{ ...line, amount: 5000 }],
              actor,
            },
            "begin",
          ),
        );

        return {
          donation: answer.donation_id,
          values: await intakePurposes(answer.donation_id),
        };
      };

      const toFund = await signedIn({ fund });
      expect(toFund.values).toEqual([wellsLine(fund, toFund.donation, 5000)]);

      const toWorker = await signedIn({ missionary });
      expect(toWorker.values).toMatchObject([
        {
          identity: workerIdentity(missionary, null),
          organization_fund_class: "not_recorded",
          donor_terms: { state: "not_captured" },
        },
      ]);
      expect(JSON.stringify(toWorker.values)).not.toMatch(/rest1.worker/i);
    }));

  it.each(["approve", "auto"] as const)(
    "keeps the donor's version of the fund when it is renamed before posting (%s)",
    (lane) =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await wells(A);
        const fee = await feeFund(db, A);

        const stage = await staged(A, admin, [
          { amount: 5000, fund },
          { amount: 100, fund: fee, fee: true },
        ]);

        const given = await intakePurposes(stage.donation);
        await kit.rows(
          "update public.funds set name='Wells', public_note='Now in the south' where id=$1",
          [fund],
        );
        await externalId(A, "fund", fund, "W-2");

        const gift =
          lane === "approve"
            ? await postStage(stage)
            : await kit.autoPost(stage);

        await expect(kit.names(gift)).resolves.toEqual(["Wells", "Fee cover"]);
        await expect(purposes(gift)).resolves.toEqual(
          given.map((value) => ({
            ...readRow(value),
            allocation: { state: "as_intake" },
          })),
        );
        await expect(intakePurposes(stage.donation)).resolves.toEqual(given);
      }),
  );

  it("says on the posted line that a monthly payment without an invoice has no known sign-up terms", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const fund = await wells(A);
      const stage = await staged(A, admin, [{ amount: 5000, fund }]);
      await kit.rows("set local session_replication_role=replica");
      await kit.rows(
        "update public.donations set is_recurring=true where id=$1",
        [stage.donation],
      );
      await kit.rows("set local session_replication_role=origin");

      await expect(purposes(await postStage(stage))).resolves.toMatchObject([
        {
          identity: { fund_id: fund },
          monthly_signup_terms: { state: "terms_version_not_found" },
          allocation: { state: "as_intake" },
        },
      ]);
    }));

  it("says that review changed the gift, and lists the donor's own lines, after a move, a split and a merge", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const fund = await wells(A);
      const other = await orgFund(A, { name: "Schools", code: "schools" });

      for (const { given, chosen } of [
        {
          given: [{ fund, amount: 5000 }],
          chosen: [{ fund_id: other, amount: 5000, line_number: 1 }],
        },
        {
          given: [{ fund, amount: 5000 }],
          chosen: [
            { fund_id: fund, amount: 3000 },
            { fund_id: other, amount: 2000 },
          ],
        },
        {
          given: [{ fund, amount: 5000 }],
          chosen: [
            { fund_id: fund, amount: 3000 },
            { fund_id: fund, amount: 2000 },
          ],
        },
        {
          given: [
            { fund, amount: 3000 },
            { fund: other, amount: 2000 },
          ],
          chosen: [{ fund_id: other, amount: 5000 }],
        },
        {
          given: [
            { fund, amount: 3000 },
            { fund, amount: 2000 },
          ],
          chosen: [{ fund_id: fund, amount: 5000 }],
        },
      ]) {
        await kit.rows(
          "update public.funds set name='Clean water' where id=$1",
          [fund],
        );
        const stage = await staged(A, admin, given);
        await review(stage, chosen);
        await kit.rows("update public.funds set name='Wells' where id=$1", [
          fund,
        ]);
        const lines = await purposes(await postStage(stage));

        expect(lines).toHaveLength(chosen.length);

        for (const [index, line] of lines.entries()) {
          expect(line).toMatchObject({
            identity: { fund_id: chosen[index]?.fund_id },
            identity_as_of: "posting",
            coverage: { amount: chosen[index]?.amount, currency: "usd" },
            allocation: {
              state: "changed_in_review",
              donor_lines: given.map((donor, position) => ({
                line_number: position + 1,
                is_fee_cover: false,
                amount: donor.amount,
                fund_id: donor.fund,
                fund_code: donor.fund === fund ? "wells" : "schools",
                fund_name: donor.fund === fund ? "Clean water" : "Schools",
                missionary_id: null,
                missionary_display_name: null,
              })),
            },
            donor_terms: {
              state: "not_captured",
              evidence: {
                kind: "designation",
                reference: { donation_id: stage.donation, line_number: null },
              },
            },
          });
        }
      }
    }));

  it.each<[string, number[], [number, number][]]>([
    [
      "between them",
      [3000, 2000, 2000],
      [
        [2000, 2],
        [3000, 1],
        [2000, 3],
      ],
    ],
    [
      "after them",
      [3000, 2000, 2000],
      [
        [2000, 3],
        [2000, 2],
        [3000, 1],
      ],
    ],
    [
      "before them",
      [2000, 2000, 3000],
      [
        [3000, 3],
        [2000, 2],
        [2000, 1],
      ],
    ],
  ])(
    "names the donor line that the receipt uses for each unchanged line when staff move the other line %s",
    (_where, given, saved) =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await wells(A);

        const stage = await staged(
          A,
          admin,
          given.map((amount) => ({ fund, amount })),
        );

        const donorLines = await kit.rows(
          "select id from public.donation_intake_lines where donation_id=$1 order by line_number",
          [stage.donation],
        );

        for (const [index, line] of donorLines.entries()) {
          outcomeOf(
            await asCaller(
              db,
              admin,
              "select public.set_gift_line_deductibility($1,$2,$3::jsonb,'Reviewed') r",
              [
                A.tenant,
                readRowId(line),
                JSON.stringify({
                  deductibility_policy: "in_kind",
                  in_kind_description: `Donor line ${index + 1}`,
                }),
              ],
            ),
          );
        }

        await review(
          stage,
          saved.map(([amount], index) => ({
            fund_id: fund,
            amount,
            line_number: index + 1,
          })),
        );

        const lines = await purposes(await postStage(stage));
        expect(lines).toMatchObject(
          saved.map(([amount, line]) => ({
            coverage: { amount },
            allocation: { state: "as_intake" },
            donor_terms: { evidence: { reference: { line_number: line } } },
          })),
        );
        await expect(
          kit.rows(
            `select answer->>'in_kind_description' as line, is_confirmed
               from private.gift_line_answers($1,$2,$3) order by line_number`,
            [A.tenant, stage.stageId, stage.donation],
          ),
        ).resolves.toEqual(
          saved.map(([, line]) => ({
            line: `Donor line ${line}`,
            is_confirmed: true,
          })),
        );
      }),
  );

  it.each(["approve", "auto"] as const)(
    "posts a gift to 99 workers that review changed within the time a request has (%s)",
    (lane) =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const missionaries: string[] = [];

        while (missionaries.length < 99) {
          missionaries.push(await worker(db, A, "standard"));
        }

        const stage = await staged(
          A,
          admin,
          missionaries.map((missionary) => ({ missionary, amount: 100 })),
        );

        await review(
          stage,
          missionaries.map((missionary_id, index) => ({
            missionary_id,
            amount: [150, 50][index] ?? 100,
            line_number: index + 1,
          })),
        );
        await kit.clearHolds(admin, stage.stageId);
        await kit.rows("set local statement_timeout='8s'");

        const gift =
          lane === "approve"
            ? (await kit.approve(stage)).posted_gift_id
            : await kit.autoPost(stage);

        await kit.rows("set local statement_timeout=0");
        const lines = (await purposes(gift)).map((value) => readRow(value));
        const allocation = readRow(lines[0]?.allocation);

        expect(lines).toHaveLength(99);
        expect(allocation).toMatchObject({
          state: "changed_in_review",
          donor_lines: missionaries.map((missionary, index) => ({
            missionary_id: missionary,
            missionary_display_name: "Field partner",
            amount: 100,
            line_number: index + 1,
          })),
        });

        for (const [index, line] of lines.entries()) {
          expect(line.allocation).toEqual(allocation);
          expect(line.policy_version).toEqual(lines[0]?.policy_version);
          expect(line).toMatchObject({
            identity: { missionary_id: missionaries[index] },
            coverage: { amount: [150, 50][index] ?? 100 },
          });
        }
      }),
    120_000,
  );

  it.each([
    [
      "restricted, with an alias",
      "public_alias='Second alias', security_level='restricted', security_level_source='manual'",
      "Second alias",
    ],
    ["high-risk, without an alias", "high_risk", null],
    ["do-not-publish, without an alias", "do_not_publish=true", null],
  ] as const)(
    "asks a worker's name again at posting: %s",
    (_label, change, name) =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const missionary = await worker(db, A, "standard");
        await party(missionary, "public_alias=null");
        const own = await workerFund(A, missionary);
        const other = await wells(A);

        const lines = [
          { missionary, amount: 3000 },
          { fund: own, amount: 2000 },
        ];

        const kept = await staged(A, admin, lines);
        const moved = await staged(A, admin, lines);

        await expect(intakePurposes(kept.donation)).resolves.toMatchObject([
          { identity: workerIdentity(missionary, null) },
          {
            identity: {
              fund_id: own,
              fund_kind: "missionary",
              fund_code: defaultCode(own),
              fund_name: null,
              missionary_display_name: null,
              public_note: null,
              external_ref: null,
            },
          },
        ]);

        await review(moved, [{ fund_id: other, amount: 5000 }]);

        await (change === "high_risk"
          ? olderPartyWithoutAlias(missionary, change)
          : party(missionary, change));

        const same = await postStage(kept);
        const values = await purposes(same);
        expect(values).toMatchObject([
          {
            identity: workerIdentity(missionary, name),
            allocation: { state: "as_intake" },
          },
          {
            identity: {
              fund_id: own,
              fund_name: null,
              missionary_display_name: name,
            },
          },
        ]);
        await expect(kit.names(same)).resolves.toEqual([name, name]);

        const changed = await purposes(await postStage(moved));
        expect(changed).toMatchObject([
          {
            identity: wellsIdentity(other),
            allocation: {
              state: "changed_in_review",
              donor_lines: [
                { missionary_id: missionary, missionary_display_name: name },
                {
                  fund_id: own,
                  fund_name: null,
                  missionary_display_name: name,
                },
              ],
            },
          },
        ]);
        expect(JSON.stringify([values, changed])).not.toMatch(/rest1.worker/i);
      }),
  );

  it("drops a fund's own texts when the fund became a restricted worker's between giving and posting", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const missionary = await worker(db, A, "restricted");

      const fund = await orgFund(A, {
        name: "Rest1 worker project",
        note: "For Rest1 worker",
        ref: "Rest1-worker",
      });

      const stage = await staged(A, admin, [{ fund, amount: 5000 }]);
      await kit.rows(
        "update public.funds set fund_kind='missionary', missionary_id=$2, restriction_class='unrestricted' where id=$1",
        [fund, missionary],
      );

      const values = await purposes(await postStage(stage));
      expect(values).toMatchObject([
        {
          identity: {
            fund_id: fund,
            fund_name: null,
            public_note: null,
            external_ref: null,
            missionary_display_name: "Field partner",
          },
          organization_fund_class: "purpose_restricted",
        },
      ]);
      expect(JSON.stringify(values)).not.toMatch(/rest1.worker/i);
    }));

  it("replaces whatever a caller sends, on both tables", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const fund = await wells(A);
      const stage = await staged(A, admin, [{ fund, amount: 5000 }]);
      const forged = '{"version":1,"donor_terms":{"state":"accepted"}}';
      await kit.rows("set constraints all deferred");
      await kit.rows(
        `insert into public.donation_intake_lines
           (tenant_id,donation_id,legal_entity_id,line_number,fund_id,is_fee_cover,amount,purpose_snapshot)
         values ($1,$2,$3,2,$4,false,1,$5::jsonb)`,
        [A.tenant, stage.donation, A.entity, fund, forged],
      );

      const gift = await postedGift(
        A,
        { kind: "manual" },
        { fund, amount: 100, sent: forged },
      );

      for (const value of [
        (await intakePurposes(stage.donation)).at(-1),
        (await purposes(gift))[0],
      ]) {
        expect(value).toMatchObject({
          identity: wellsIdentity(fund),
          donor_terms: { state: "not_captured" },
        });
      }
    }));

  it("never takes anything from another organization", () =>
    inTx(db, async () => {
      const { A, B, admin } = await world();
      const fund = await wells(A);

      const foreign = await orgFund(B, {
        name: "Foreign fund",
        note: "Foreign note",
        ref: "W-1",
      });

      const stage = await staged(A, admin, [{ fund, amount: 5000 }]);

      await expect(
        attempt(
          db,
          `insert into public.donation_intake_lines
             (tenant_id,donation_id,legal_entity_id,line_number,fund_id,is_fee_cover,amount)
           values ($1,$2,$3,2,$4,false,1)`,
          [A.tenant, stage.donation, A.entity, foreign],
        ),
      ).resolves.toMatchObject({ ok: false, code: "23503" });

      const [answer] = await kit.rows(
        "select private.line_purpose_target($1,$2,null) as v",
        [A.tenant, foreign],
      );

      expect(JSON.stringify(answer)).not.toMatch(/foreign|W-1/i);
      const values = await purposes(await postStage(stage));
      expect(JSON.stringify(values)).not.toMatch(/foreign/i);
      expect(JSON.stringify(values)).not.toContain(B.tenant);
    }));

  it("refuses to change or delete a saved value, and to show it to anyone but the owner", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const fund = await wells(A);
      const stage = await staged(A, admin, [{ fund, amount: 5000 }]);
      const gift = await postStage(stage);
      const finance = await staff(db, A, "finance");

      const tables = [
        ["donation_intake_lines", "donation_id", stage.donation],
        ["posted_gift_lines", "posted_gift_id", gift],
      ] as const;

      for (const [table, key, id] of tables) {
        const read = `select purpose_snapshot from public.${table} where ${key}=$1`;

        for (const [as, code] of [
          ["service_role", "42501"],
          [null, "23514"],
        ] as const) {
          for (const change of [
            `update public.${table} set purpose_snapshot='{"version":1}' where ${key}=$1`,
            `update public.${table} set purpose_snapshot=null where ${key}=$1`,
            `delete from public.${table} where ${key}=$1`,
          ]) {
            await role(db, as);
            await expect(
              attempt(db, change, [id]),
              change,
            ).resolves.toMatchObject({ ok: false, code });
          }
        }

        await expect(asCaller(db, finance, read, [id])).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        await role(db, null);
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A.tenant,
        ]);

        for (const server of ["service_role", "tenant_guard"]) {
          await role(db, server);
          await expect(attempt(db, read, [id])).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        await role(db, null);
      }

      await role(db, "tenant_guard");
      await expect(
        attempt(
          db,
          `select id,tenant_id,donation_id,legal_entity_id,line_number,fund_id,missionary_id,is_fee_cover,amount,created_at,
                  deductibility_policy,goods_services_fmv,quid_pro_quo,in_kind_description
             from public.donation_intake_lines where donation_id=$1`,
          [stage.donation],
        ),
      ).resolves.toMatchObject({ ok: true, rows: [{ fund_id: fund }] });
    }));

  it("posts a manual gift and an import it cannot trace, with an honest value", () =>
    inTx(db, async () => {
      const { A } = await world();
      const fund = await wells(A);
      const missionary = await worker(db, A, "restricted");
      await olderPartyWithoutAlias(missionary, "restricted");
      const batch = randomUUID();

      const manual = await postedGift(
        A,
        { kind: "manual" },
        { fund, amount: 100 },
      );

      await expect(purposes(manual)).resolves.toEqual([
        {
          ...wellsLine(fund, "", 100),
          identity_as_of: "posting",
          allocation: { state: "not_applicable" },
          donor_terms: {
            state: "not_captured",
            evidence: {
              kind: "designation",
              reference: { posted_gift_id: manual, line_number: 1 },
              digest: wellsDigest(fund),
            },
          },
        },
      ]);

      const imported = await postedGift(
        A,
        { kind: "import", batch, key: "no separator" },
        { missionary, amount: 100 },
      );

      await expect(purposes(imported)).resolves.toMatchObject([
        {
          identity: workerIdentity(missionary, null),
          policy_version: { state: "not_recorded", digest: null },
          allocation: { state: "not_applicable" },
          donor_terms: {
            state: "not_captured",
            evidence: {
              kind: "import_row",
              reference: {
                import_batch_id: batch,
                source_occurrence_key: "no separator",
              },
              digest: null,
            },
          },
        },
      ]);
    }));

  it("still posts when the donation, its review lines or its saved value cannot answer", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const fund = await wells(A);
      const other = await orgFund(A, { name: "Schools", code: "schools" });

      const unstaged = await staged(A, admin, [{ fund, amount: 100 }]);

      const direct = await postedGift(
        A,
        { kind: "manual", donation: unstaged.donation },
        { fund: other, amount: 100 },
      );

      await expect(purposes(direct)).resolves.toMatchObject([
        {
          identity: { fund_id: other, fund_name: "Schools" },
          identity_as_of: "posting",
          allocation: { state: "not_recorded" },
          donor_terms: {
            state: "not_captured",
            evidence: {
              reference: { donation_id: unstaged.donation, line_number: null },
            },
          },
        },
      ]);

      for (const odd of [
        null,
        '{"version":9}',
        '{"version":1,"identity":"text"}',
      ]) {
        const stage = await staged(A, admin, [{ fund, amount: 5000 }]);
        await kit.rows("set local session_replication_role=replica");
        await kit.rows(
          "update public.donation_intake_lines set purpose_snapshot=$2::jsonb where donation_id=$1",
          [stage.donation, odd],
        );
        await kit.rows("set local session_replication_role=origin");

        await expect(
          purposes(await postStage(stage)),
          odd ?? "null",
        ).resolves.toEqual([
          {
            ...wellsLine(fund, stage.donation, 5000),
            identity_as_of: "posting",
            allocation: { state: "as_intake" },
          },
        ]);
      }
    }));

  it("asks a new row only for an object with a version", () =>
    inTx(db, async () => {
      const { A } = await world();
      const fund = await wells(A);

      const gift = await postedGift(
        A,
        { kind: "manual" },
        { fund, amount: 100 },
      );

      await kit.rows("set constraints all deferred");
      await kit.rows("set local session_replication_role=replica");

      for (const [value, ok] of [
        [null, true],
        ['{"version":2}', true],
        ["{}", false],
        ['{"version":"1"}', false],
        ["[1]", false],
      ] as const) {
        await expect(
          attempt(
            db,
            `insert into public.posted_gift_lines
               (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover,purpose_snapshot)
             values ($1,$2,$3,'usd',(select max(line_number)+1 from public.posted_gift_lines where posted_gift_id=$2),$4,1,false,$5::jsonb)`,
            [A.tenant, gift, A.entity, fund, value],
          ),
          value ?? "null",
        ).resolves.toMatchObject(ok ? { ok } : { ok, code: "23514" });
      }
    }));

  const lineRows = (tenant: string) =>
    kit.rows(
      `select 'intake' as source, l.xmin::text as version, l.ctid::text as place, to_jsonb(l)-'purpose_snapshot' as row
         from public.donation_intake_lines l where l.tenant_id=$1
       union all
       select 'posted', l.xmin::text, l.ctid::text, to_jsonb(l)-'purpose_snapshot'
         from public.posted_gift_lines l where l.tenant_id=$1
       order by 1, 3`,
      [tenant],
    );

  it("leaves the rows from before the migration unwritten and empty, and still posts a gift given before it", () =>
    inTx(db, async () => {
      for (const later of LATER_ROLLBACKS) {
        await db.query(transactionBody(later));
      }

      await db.query(transactionBody(`rollback_${MIGRATION}`));
      await db.query(`
        alter table public.donation_intake_lines drop column purpose_snapshot;
        alter table public.posted_gift_lines drop column purpose_snapshot;
        delete from public.field_policies where record_type='posted_gift_lines' and field_key='purpose_snapshot';
      `);

      const { A, admin } = await world();
      const fund = await wells(A);

      const posted = await postStage(
        await staged(A, admin, [{ fund, amount: 5000 }]),
      );

      const waiting = await staged(A, admin, [{ fund, amount: 700 }]);
      const before = await lineRows(A.tenant);
      expect(before).toHaveLength(3);

      await db.query("set constraints all immediate");
      await db.query(transactionBody(MIGRATION));
      await db.query("set constraints all deferred");

      await expect(lineRows(A.tenant)).resolves.toEqual(before);
      await expect(purposes(posted)).resolves.toEqual([null]);
      await expect(intakePurposes(waiting.donation)).resolves.toEqual([null]);
      await expect(purposes(await postStage(waiting))).resolves.toMatchObject([
        { identity: { fund_id: fund }, identity_as_of: "posting" },
      ]);
    }));

  it("keeps the saved values closed, names new lines and still takes gifts after the rollback", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const fund = await wells(A);

      const gift = await postStage(
        await staged(A, admin, [{ fund, amount: 5000 }]),
      );

      const saved = await purposes(gift);
      await db.query("set constraints all immediate");

      for (const later of LATER_ROLLBACKS) {
        await db.query(transactionBody(later));
      }

      await db.query(transactionBody(`rollback_${MIGRATION}`));
      await db.query("set constraints all deferred");
      await expect(purposes(gift)).resolves.toEqual(saved);

      const next = await postStage(
        await staged(A, admin, [{ fund, amount: 5000 }]),
      );

      await expect(purposes(next)).resolves.toEqual([null]);
      await expect(kit.names(next)).resolves.toEqual(["Clean water"]);
      await role(db, "tenant_guard");
      await expect(
        attempt(
          db,
          "select purpose_snapshot from public.donation_intake_lines",
        ),
      ).resolves.toMatchObject({ ok: false, code: "42501" });
    }));
});

describe.skipIf(!ADMIN_URL)(
  "what an imported gift line was for, by the real import (AL-695)",
  () => {
    const { db, fresh, importFile } = setupPostingSuite();

    it("names the batch, the outside ID and the digest of the import row", async () => {
      const { w, targets } = await fresh();

      const { batchId } = await importFile(w.A.admin, "al695p", [
        giftRow("al695p", "gift-1", targets, {
          lines: [
            { kind: "fund", amount: "2500" },
            { kind: "worker", amount: "1500" },
          ],
        }),
      ]);

      const rows = readRows(
        (
          await db.query(
            `select l.purpose_snapshot as v, r.row_hash
               from public.posted_gift_lines l
               join private.import_rows r on r.tenant_id=l.tenant_id and r.batch_id=$2
              where l.tenant_id=$1 order by l.line_number`,
            [w.A.tenant, batchId],
          )
        ).rows,
      );

      const digest = readText(readRow(rows[0]).row_hash);

      const evidence = {
        kind: "import_row",
        reference: {
          import_batch_id: batchId,
          source_occurrence_key: "al695p:gift-1",
        },
        digest,
      };

      const expected = {
        identity_as_of: "posting",
        organization_fund_class: "not_recorded",
        policy_version: { state: "not_recorded", digest },
        allocation: { state: "not_applicable" },
        donor_terms: { state: "not_captured", evidence },
      };

      expect(rows.map((row) => row.v)).toMatchObject([
        {
          ...expected,
          identity: { fund_id: targets.fund, fund_name: "WP13 general fund" },
          coverage: { amount: 2500, currency: "usd" },
        },
        {
          ...expected,
          identity: {
            missionary_id: targets.worker,
            missionary_display_name: "Field partner",
          },
          coverage: { amount: 1500, currency: "usd" },
        },
      ]);
    });
  },
);
