import type { Client } from "pg";
import { expect } from "vitest";

import type { FileRow } from "@asym/database/types";
import type { SendEmailOptions } from "@asym/email";

import { runMoneySchedule } from "../../../../packages/api/src/donate/money-schedule";
import type { MoneyScheduleRpc } from "../../../../packages/api/src/donate/money-schedule";
import { buildMailDependencies } from "../../../../packages/api/src/email/gateway-core";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import type { Stage } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  asCaller,
  existingDonor,
  outcomeOf,
  replica,
  uniqueEmail,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { accepted, SENDER } from "../issue-2681/wp8b-3-p3-harness";
import { importOffice } from "./import-office";
import { readPrinted, receiptWorker } from "./receipt-worker";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";

const OLD_SYSTEM = "old_system";
const GIFTS_IN_A_PART = 5;

interface Work {
  side: Side;
  staff: Staff;
  size: number;
}

function mailWorker(
  { ours, neighbour }: SampleOrganization,
  { client }: ReturnType<typeof receiptWorker>,
) {
  const senders = new Map([
    [ours.tenant, { ...SENDER, fromName: "Harbor Light Missions" }],
    [
      neighbour.tenant,
      {
        ...SENDER,
        apiKey: "fixture-lakeside",
        fromEmail: "lakeside@example.test",
        fromName: "Lakeside Relief",
      },
    ],
  ]);

  const sent: {
    key: string;
    mail: SendEmailOptions;
    messageId: string | undefined;
  }[] = [];

  const deps = {
    ...buildMailDependencies(
      client,
      async (tenant) => await Promise.resolve(senders.get(tenant) ?? null),
    ),
    sendEmail: async (key: string, mail: SendEmailOptions) => {
      const reply = accepted();
      sent.push({ key, mail, messageId: reply.messageId });

      return await Promise.resolve(reply);
    },
  };

  async function work() {
    const before = sent.length;
    const result = await runMailPart({ supabaseAdmin: client, deps });
    expect(result.error).toBeUndefined();

    return { result, calls: sent.slice(before) };
  }

  return { work, sent, senders };
}

async function run(db: Client, sample: SampleOrganization) {
  const { kit, ours, finance, neighbour, neighbourFinance } = sample;
  const receipts = receiptWorker(db, sample);
  const mailer = mailWorker(sample, receipts);
  const imports = importOffice(db);
  const small: Work = { side: ours, staff: finance, size: 2 };
  const large: Work = { side: neighbour, staff: neighbourFinance, size: 12 };

  const ourPlaces = (turns: unknown[]) =>
    turns
      .filter((tenant) => tenant === ours.tenant || tenant === neighbour.tenant)
      .flatMap((tenant, index) => (tenant === ours.tenant ? [index + 1] : []));

  const fileSeenBy = async (who: Staff, id = "") =>
    await imports
      .read(who, id)
      .then(({ state, actual }) => ({ state, added: actual?.created }))
      .catch(String);

  async function importing(work: Work[]) {
    const uploads: { id: string; staff: Staff; tenant: string }[] = [];

    for (const { side, staff, size } of work) {
      const donor = await existingDonor(db, side, {
        name: "Old Giver",
        email: uniqueEmail("old-giver"),
      });

      const rows = Array.from(
        { length: size * GIFTS_IN_A_PART },
        (_, index): FileRow => ({
          kind: "gift",
          source: OLD_SYSTEM,
          external_id: `${donor}-${index}`,
          donor_ref: `core:${donor}`,
          gift_date: "2024-03-15",
          currency: "usd",
          amount: "2500",
          is_anonymous: false,
          lines: [
            { kind: "fund", target_ref: `core:${side.fund}`, amount: "2500" },
          ],
        }),
      );

      const id = await imports.upload(staff, OLD_SYSTEM, rows);
      uploads.push({ id, staff, tenant: side.tenant });
    }

    await imports.work();

    for (const { id, staff } of uploads) {
      await imports.confirm(staff, await imports.read(staff, id));
    }

    const written = await imports.work();

    return {
      uploads,
      places: ourPlaces(
        written.map((batch) => uploads.find(({ id }) => id === batch)?.tenant),
      ),
    };
  }

  async function giving(work: Work[]) {
    const gifts: Stage[] = [];

    for (const { side, staff, size } of work) {
      for (let gift = 0; gift < size; gift += 1) {
        const staged = await kit.stage(side, staff);
        gifts.push(staged);
        await replica(
          db,
          "update public.staged_gifts set created_at = created_at - make_interval(hours => $2) where id = $1",
          [staged.stageId, size],
        );
      }
    }

    return gifts;
  }

  async function posting() {
    const turns: unknown[] = [];

    const rpc: MoneyScheduleRpc = async (fn, args) => {
      const answer = await receipts.client.rpc(fn, args);

      if (fn === "auto_post_staged_gift") {
        turns.push(...readRows([answer.data]).map((gift) => gift.tenant_id));
      }

      return answer;
    };

    const noProvider = () => {
      throw new Error("Posting asks no payment provider");
    };

    await runMoneySchedule({
      rpc,
      paymentAdapter: noProvider,
      accountReader: noProvider,
    });

    return ourPlaces(turns);
  }

  async function printing() {
    await replica(
      db,
      "update public.gift_receipt_files set created_at = created_at - interval '1 day' where tenant_id = $1",
      [neighbour.tenant],
    );
    const already = receipts.printed.length;
    await receipts.work();

    return ourPlaces(
      receipts.printed.slice(already).map(({ tenantId }) => tenantId),
    );
  }

  const recorded = () =>
    kit.rows(
      `select l.id, l.tenant_id, l.staged_gift_id, l.recipient_id, l.resend_message_id,
              l.status, l.metadata->>'receipt_file_id' as file_id, e.id as event_id, e.status as history
         from public.email_send_logs l
         left join public.donors d on (d.tenant_id, d.id) = (l.tenant_id, l.recipient_id)
         left join public.communication_events e
           on (e.tenant_id, e.email_send_log_id, e.recipient_party_id) = (l.tenant_id, l.id, d.party_id)
          and e.direction = 'outbound' and e.kind = 'receipt'
        where l.tenant_id in ($1, $2) order by l.id`,
      [ours.tenant, neighbour.tenant],
    );

  async function mailing(gifts: Stage[]) {
    const files = await kit.rows(
      `update private.receipt_reissues q
          set requested_at = timestamptz '2000-01-01 00:00Z' + o.n * interval '1 minute'
         from unnest($1::uuid[]) with ordinality o(id, n)
         join public.posted_gifts g on g.staged_gift_id = o.id
         join public.gift_receipt_facts r on (r.tenant_id, r.posted_gift_id) = (g.tenant_id, g.id)
         join public.gift_receipt_files f on (f.tenant_id, f.facts_id) = (r.tenant_id, r.id)
        where (q.tenant_id, q.successor_facts_id) = (r.tenant_id, r.id)
          and q.previous_facts_id is null and q.primary_delivery_id is null
          and q.mail_disposition is null and q.next_attempt_at is null
        returning g.staged_gift_id, f.id, f.storage_key`,
      [gifts.map(({ stageId }) => stageId)],
    );

    expect(files).toHaveLength(gifts.length);

    const { result, calls } = await mailer.work();
    const logs = await recorded();
    expect(result).toMatchObject({
      called: gifts.length,
      sent: gifts.length,
      failures: 0,
      deferred: 0,
    });
    expect(calls).toHaveLength(gifts.length);
    expect(logs).toHaveLength(mailer.sent.length);

    const waiting = new Map(gifts.map((gift) => [gift.giver.email, gift]));

    const turns = calls.map(({ key, mail, messageId }) => {
      const recipients = [mail.to].flat();
      const gift = waiting.get(recipients[0]?.email ?? "");

      if (!gift) {
        throw new Error("A receipt went to an unexpected or repeated mailbox");
      }

      const { stageId, giver, side, donation } = gift;
      waiting.delete(giver.email);

      const file = readRow(files.find((f) => f.staged_gift_id === stageId));
      expect(logs.find((log) => log.staged_gift_id === stageId)).toMatchObject({
        tenant_id: side.tenant,
        recipient_id: giver.id,
        resend_message_id: messageId,
        file_id: file.id,
        status: "sent",
        history: "sent",
      });

      const sender = mailer.senders.get(side.tenant);

      if (!sender) {
        throw new Error("The giver's organization needs a sender");
      }

      const name = `${giver.first ?? "Ada"} ${giver.last}`;
      expect(key).toBe(sender.apiKey);
      expect(mail.from).toEqual({
        email: sender.fromEmail,
        name: sender.fromName,
      });
      expect(recipients).toEqual([{ email: giver.email, name }]);

      for (const body of [mail.text, mail.html]) {
        expect(body).toContain(name);
        expect(
          gifts.flatMap((g) =>
            body?.includes(g.donation) ? [g.donation] : [],
          ),
        ).toEqual([donation]);
      }

      const stored = receipts.stored.get(readText(file.storage_key));
      expect(
        mail.attachments?.map(({ content }) => Buffer.from(content).toString()),
      ).toEqual([stored]);

      const printed = readPrinted(stored ?? "");
      expect(printed.Donor).toBe(name);
      expect(printed["Issued by"]).toContain(sender.fromName);

      return side.tenant;
    });

    const replay = await mailer.work();
    expect(replay.result).toMatchObject({ listed: 0, failures: 0, sent: 0 });
    await expect(recorded()).resolves.toEqual(logs);

    return {
      places: ourPlaces(turns),
      sent: calls.length,
      sentAgain: replay.calls.length,
    };
  }

  for (const { side, staff } of [small, large]) {
    outcomeOf(
      await asCaller(
        db,
        staff,
        "select public.set_auto_posting_enabled($1,true,'Clean online gifts post themselves') r",
        [side.tenant],
      ),
    );
  }

  const ourGifts = await giving([small]);
  const first = await importing([small]);

  const alone = {
    imports: first.places,
    file: await fileSeenBy(finance, first.uploads[0]?.id),
    posting: await posting(),
    receipts: await printing(),
    mail: await mailing(ourGifts),
  };

  const bothGifts = await giving([large, small]);
  const both = await importing([large, small]);
  const [theirFile, ourFile] = both.uploads;

  const besideTheNeighbour = {
    imports: both.places,
    file: await fileSeenBy(finance, ourFile?.id),
    posting: await posting(),
    receipts: await printing(),
    mail: await mailing(bothGifts),
  };

  async function seenOfTheNeighbour(who: Staff) {
    const facts = outcomeOf(
      await asCaller(
        db,
        who,
        `select jsonb_build_object(
           'donors', (select count(*) from public.donors where tenant_id = $1),
           'gifts', (select count(*) from public.posted_gifts where tenant_id = $1),
           'receipts', (select count(*) from public.gift_receipt_facts where tenant_id = $1),
           'mail', (select count(*) from public.email_send_logs where tenant_id = $1 and status = 'sent')
         ) r`,
        [neighbour.tenant],
      ),
    );

    return { ...facts, file: await fileSeenBy(who, theirFile?.id) };
  }

  return {
    alone,
    besideTheNeighbour,
    theNeighbourSeesOfItself: await seenOfTheNeighbour(neighbourFinance),
    weSeeOfTheNeighbour: await seenOfTheNeighbour(finance),
  };
}

const OUR_FILE = { state: "committed", added: 10 };

const ALONE = {
  imports: [1, 2],
  file: OUR_FILE,
  posting: [1, 2],
  receipts: [1, 2],
  mail: { places: [1, 2], sent: 2, sentAgain: 0 },
};

const EVERY_OTHER_TURN = {
  imports: [2, 4],
  file: OUR_FILE,
  posting: [2, 4],
  receipts: [2, 4],
  mail: { places: [2, 4], sent: 14, sentAgain: 0 },
};

const EXPECTED = {
  alone: ALONE,
  besideTheNeighbour: EVERY_OTHER_TURN,
  theNeighbourSeesOfItself: {
    donors: 13,
    gifts: 72,
    receipts: 12,
    mail: 12,
    file: { state: "committed", added: 60 },
  },
  weSeeOfTheNeighbour: {
    donors: 0,
    gifts: 0,
    receipts: 0,
    mail: 0,
    file: "ImportRpcError: Import batch not found",
  },
};

tellStory({
  title:
    "a busy neighbour imports and posts gifts, prints and mails receipts, and we still get every other turn",
  expected: EXPECTED,
  run,
  fault: "the posting queue forgets whose gift is whose",
  plant: async (db) => {
    await db.query(`do $$ begin
      execute replace(
        pg_get_functiondef('public.auto_post_due_work(integer,uuid[])'::regprocedure),
        'PARTITION BY g.tenant_id, seen.tried',
        'PARTITION BY seen.tried'
      );
    end $$`);
  },
  expectedWithFault: {
    ...EXPECTED,
    besideTheNeighbour: { ...EVERY_OTHER_TURN, posting: [13, 14] },
  },
});
