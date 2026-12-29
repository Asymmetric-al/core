import { randomUUID } from "node:crypto";

import type { SendEmailOptions } from "@asym/email";
import type { Client } from "pg";
import { expect } from "vitest";

import { routeInboundToSupportHub } from "../../../../packages/api/src/admin/support-hub/inbound-router";
import { buildMailDependencies } from "../../../../packages/api/src/email/gateway-core";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import {
  readCommand,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  existingDonor,
  requiredFixture,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { accepted, SENDER } from "../issue-2681/wp8b-3-p3-harness";
import { donorScreen } from "./donor-screen";
import { readPrinted, readPrintedLines, receiptWorker } from "./receipt-worker";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";

const HELP = "help@inbox.example.test";
const JOHN = "john@example.test";
const RUTH = "ruth@example.test";

const everyAddressIn = (mail: Omit<SendEmailOptions, "attachments">) =>
  [...new Set(JSON.stringify(mail).match(/[\w.+-]+@[\w.-]+/gu))].filter(
    (address) => address !== SENDER.fromEmail,
  );

async function run(db: Client, sample: SampleOrganization) {
  const { kit, ours, finance, secondFinance } = sample;
  const receipts = receiptWorker(db, sample);
  const sent: { mail: SendEmailOptions; messageId: string }[] = [];

  const deps = {
    ...buildMailDependencies(
      receipts.client,
      async (tenantId) =>
        await Promise.resolve(tenantId === ours.tenant ? SENDER : null),
    ),
    sendEmail: async (_key: string, mail: SendEmailOptions) => {
      const reply = accepted();
      sent.push({ mail, messageId: requiredFixture(reply.messageId) });

      return await Promise.resolve(reply);
    },
  };

  async function mailed() {
    const already = sent.length;
    await receipts.work();
    const result = await runMailPart({ supabaseAdmin: receipts.client, deps });
    const batch = sent.slice(already);
    expect(result.error).toBeUndefined();
    expect(result, "every accepted receipt settles in this run").toMatchObject({
      called: batch.length,
      sent: batch.length,
      failures: 0,
      deferred: 0,
    });

    return batch;
  }

  const purpose = async (name: string) =>
    readRowId(
      (
        await kit.rows(
          "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values ($1,$2,$3,'direct_link_only') returning id",
          [ours.tenant, ours.entity, name],
        )
      )[0],
    );

  const wells = await purpose("Wells");
  const school = await purpose("School");

  async function give(first: string, email: string) {
    const id = await existingDonor(db, ours, { name: `${first} Gray`, email });

    const given = await kit.stage(ours, finance, {
      giver: { id, email, first, last: "Gray" },
      lines: [{ amount: 12_000, fund: wells }],
    });

    const { posted_gift_id: gift } = await kit.approve(given);

    return { id, gift, stageId: given.stageId, donation: given.donation };
  }

  async function purposeOf({ donation }: { donation: string }) {
    await role(db, "service_role");

    const { rows } = await db.query(
      "select fund_name, amount::int from public.line_based_gift_lines($1,array[$2::uuid]) order by line_number",
      [ours.tenant, donation],
    );

    return readRows(rows).map((row) => [row.fund_name, row.amount]);
  }

  async function downloads(who: Staff, gift: string) {
    const answer = await asCaller(
      db,
      who,
      "select file_state, facts_id, facts_version, storage_key from public.donor_own_receipt_file_download($1)",
      [gift],
    );

    expect(answer.ok, answer.message).toBe(true);

    return answer.rows;
  }

  async function openReceipt(
    who: Staff,
    { id, gift, stageId }: Awaited<ReturnType<typeof give>>,
  ) {
    const rows = await downloads(who, gift);
    expect(rows).toHaveLength(1);
    const row = requiredFixture(rows[0]);
    expect(row.file_state).toBe("ready");
    const key = readText(row.storage_key);
    const file = requiredFixture(receipts.stored.get(key));

    const versions = await kit.rows(
      `select to_jsonb(f) as facts, to_jsonb(r) as file
         from public.gift_receipt_facts f
         left join public.gift_receipt_files r on (r.tenant_id, r.facts_id) = (f.tenant_id, f.id)
        where f.tenant_id = $1 and f.posted_gift_id = $2
        order by f.facts_version, r.template_version`,
      [ours.tenant, gift],
    );

    expect(versions.at(-1)).toMatchObject({
      facts: {
        id: row.facts_id,
        donor_id: id,
        facts_version: row.facts_version,
      },
      file: { status: "ready", storage_key: key },
    });

    return {
      donorId: id,
      gift,
      stageId,
      factsId: readText(row.facts_id),
      key,
      file,
      versions,
      printed: {
        donor: readPrinted(file).Donor,
        version: row.facts_version,
        lines: readPrintedLines(file),
      },
    };
  }

  const recorded = () =>
    kit.rows(
      `select l.id, l.staged_gift_id, l.recipient_id, l.resend_message_id, l.idempotency_key,
              l.status, l.retry_count, l.sent_at is not null as has_sent_at, e.id as event_id, e.status as history,
              q.id as target_id, q.posted_gift_id, q.successor_facts_id as facts_id,
              (l.metadata->>'receipt_facts_version')::int as facts_version,
              f.storage_key, q.mail_disposition, q.failure_count, q.next_attempt_at, q.active_dispatch_id,
              s.receipt_status, s.receipt_send_log_id
         from public.email_send_logs l
         full join private.receipt_reissues q on (q.tenant_id, q.primary_delivery_id) = (l.tenant_id, l.id)
          and q.successor_facts_id::text = l.metadata->>'receipt_target'
          and q.successor_facts_id::text = l.metadata->>'receipt_facts_id'
         left join public.staged_gifts s on (s.tenant_id, s.id) = (l.tenant_id, l.staged_gift_id)
         left join public.donors d on (d.tenant_id, d.id) = (l.tenant_id, l.recipient_id)
         left join public.communication_events e
           on (e.tenant_id, e.email_send_log_id, e.recipient_party_id) = (l.tenant_id, l.id, d.party_id)
          and e.direction = 'outbound' and e.channel = 'email' and e.kind = 'receipt'
         left join public.gift_receipt_files f on (f.tenant_id, f.facts_id) = (q.tenant_id, q.successor_facts_id)
          and f.id::text = l.metadata->>'receipt_file_id'
          and f.template_version::text = l.metadata->>'receipt_template_version'
          and f.sha256 = l.metadata->>'receipt_sha256'
        where coalesce(l.tenant_id, q.tenant_id) = $1 order by l.id`,
      [ours.tenant],
    );

  function deliveries(
    batch: typeof sent,
    ...issued: Awaited<ReturnType<typeof openReceipt>>[]
  ) {
    return batch
      .map(({ mail: { attachments = [], ...mail }, messageId }) => {
        const recipients = [mail.to].flat();
        expect(recipients).toHaveLength(1);
        const { email: to } = requiredFixture(recipients[0]);
        expect(everyAddressIn(mail)).toEqual([to]);
        expect(attachments).toHaveLength(1);
        const { content } = requiredFixture(attachments[0]);

        const receipt = requiredFixture(
          issued.find(({ file }) => Buffer.from(file).equals(content)),
        );

        expect(
          logs.find((log) => log.facts_id === receipt.factsId),
        ).toMatchObject({
          staged_gift_id: receipt.stageId,
          posted_gift_id: receipt.gift,
          recipient_id: receipt.donorId,
          resend_message_id: messageId,
          idempotency_key: mail.idempotencyKey,
          facts_version: receipt.printed.version,
          storage_key: receipt.key,
          status: "sent",
          has_sent_at: true,
          history: "sent",
          retry_count: 0,
          mail_disposition: "opened",
          failure_count: 0,
          next_attempt_at: null,
          active_dispatch_id: null,
        });

        return { to, receipt: receipt.printed };
      })
      .toSorted((a, b) => a.to.localeCompare(b.to));
  }

  async function writeAsJohn(subject: string, bodyText: string) {
    const [stored] = await kit.rows(
      `insert into public.email_inbound_messages
         (tenant_id, resend_email_id, event_type, from_email, subject, to_recipients, payload)
       values ($1, gen_random_uuid()::text, 'email.received', $2, $3, array[$4], '{}') returning id`,
      [ours.tenant, JOHN, subject, HELP],
    );

    return await routeInboundToSupportHub(
      {
        tenantId: ours.tenant,
        resendEmailId: randomUUID(),
        inboundEmailRowId: readRowId(stored),
        inboxId: null,
        fromAddress: JOHN,
        fromName: "John Gray",
        toAddresses: [HELP],
        ccAddresses: [],
        bccAddresses: [],
        subject,
        messageIdHeader: `<${randomUUID()}@example.test>`,
        inReplyToHeader: null,
        referencesHeaders: [],
        bodyText,
        bodyHtml: null,
        receivedAt: new Date().toISOString(),
      },
      receipts.client,
    );
  }

  const history = async () =>
    (
      await kit.rows(
        `select coalesce(p.display_name, 'the conversation') as who, e.direction, e.kind, count(*)::int as times
           from public.communication_events e
           left join public.parties p on p.id = e.recipient_party_id
          where e.tenant_id = $1 group by 1, 2, 3 order by 1, 2, 3`,
        [ours.tenant],
      )
    ).map((row) => [row.who, row.direction, row.kind, row.times]);

  await kit.rows(
    `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
     values ($1, gen_random_uuid(), 'Help', $2, 'help@example.test', 'Help')`,
    [ours.tenant, HELP],
  );

  const johns = await give("John", JOHN);
  const ruths = await give("Ruth", RUTH);
  const john = await kit.login(ours, johns.id);
  const ruth = await kit.login(ours, ruths.id);
  const firstMail = await mailed();
  const johnsOriginal = await openReceipt(john, johns);
  const ruthsOriginal = await openReceipt(ruth, ruths);
  expect(johnsOriginal.versions).toHaveLength(1);
  expect(ruthsOriginal.versions).toHaveLength(1);

  const messages = [
    await writeAsJohn("Ruth's gift", "Ruth's 120.00 was meant for the school."),
    await writeAsJohn("Wrong purpose", "Please move Ruth's 120.00 to School."),
  ];

  const messagesAlone = {
    ruths: await purposeOf(ruths),
    johns: await purposeOf(johns),
    mail: await mailed(),
  };

  const johnAfterMessages = await downloads(john, ruths.gift);

  const lineId = await kit.lineId(ruths.gift, 1);
  const revision = async () => await kit.revision(ours.tenant, ruths.gift);

  async function correct(who: Staff, key: string, seen: number) {
    const answer = await asCaller(
      db,
      who,
      "select public.correct_posted_gift($1,$2,$3,'fund_correction',$4,'The donor meant the school',true) r",
      [ruths.gift, seen, key, { lineId, fundId: school }],
    );

    if (!answer.ok) {
      return { said: answer.message };
    }

    const result = readCommand(answer.rows[0]);

    return { said: result.status, id: readRowId(result) };
  }

  const key = randomUUID();
  const seenByBoth = await revision();
  const forTheFirst = await correct(finance, key, seenByBoth);
  const replayed = await correct(finance, key, seenByBoth);
  const forTheSecond = await correct(secondFinance, randomUUID(), seenByBoth);

  const forTheSecondReloaded = await correct(
    secondFinance,
    randomUUID(),
    await revision(),
  );

  const correctedMail = await mailed();
  const logs = await recorded();
  const laterMail = await mailed();
  await expect(recorded()).resolves.toEqual(logs);
  expect(
    logs,
    "two originals and one correction, no unmatched mail or retries",
  ).toHaveLength(3);

  const johnsFile = await openReceipt(john, johns);
  const johnAfterCorrection = await downloads(john, ruths.gift);
  const ruthsFile = await openReceipt(ruth, ruths);
  expect(johnsFile.versions).toEqual(johnsOriginal.versions);
  expect(johnsFile.file).toBe(johnsOriginal.file);
  expect(ruthsFile.versions).toHaveLength(2);
  expect(ruthsFile.versions[0]).toEqual(ruthsOriginal.versions[0]);

  const correction = requiredFixture(
    logs.find((log) => log.facts_id === ruthsFile.factsId),
  );

  expect(correction).toMatchObject({
    receipt_status: "sent",
    receipt_send_log_id: correction.id,
  });

  const successors = await kit.rows(
    `select id, posted_gift_id, command_id, action from public.posted_gift_successors
      where tenant_id = $1`,
    [ours.tenant],
  );

  expect(successors).toEqual([
    {
      id: forTheFirst.id,
      posted_gift_id: ruths.gift,
      command_id: key,
      action: "fund_correction",
    },
  ]);

  return {
    firstMail: deliveries(firstMail, johnsOriginal, ruthsOriginal),
    messages: messages.map(({ status }) => status),
    conversations: new Set(messages.map((message) => message.conversationId))
      .size,
    messagesAlone,
    forTheFirst: forTheFirst.said,
    replayed: replayed.said,
    replayedTheSameOne: replayed.id === readRowId(successors[0]),
    forTheSecond: forTheSecond.said,
    forTheSecondReloaded: forTheSecondReloaded.said,
    correctedMail: deliveries(correctedMail, ruthsFile),
    laterMail,
    receiptAccess: {
      johnsOwn: johnsFile.printed,
      ruthsFilesVisibleToJohn: {
        afterMessages: johnAfterMessages.length,
        afterCorrection: johnAfterCorrection.length,
      },
      ruthsOriginal: ruthsOriginal.printed,
      originalKept:
        receipts.stored.get(ruthsOriginal.key) === ruthsOriginal.file,
      ruthsCurrent: ruthsFile.printed,
    },
    ruths: await purposeOf(ruths),
    johns: await purposeOf(johns),
    moved: (await kit.entries(ruths.gift)).map(({ cents }) => cents),
    ruthsPage: await donorScreen(db, ruth),
    history: await history(),
  };
}

const TO_WELLS = [["Wells", 12_000]];
const TO_SCHOOL = [["School", 12_000]];

const RECEIPT_ACCESS = {
  johnsOwn: { donor: "John Gray", version: 1, lines: ["Wells $120.00"] },
  ruthsFilesVisibleToJohn: { afterMessages: 0, afterCorrection: 0 },
  ruthsOriginal: { donor: "Ruth Gray", version: 1, lines: ["Wells $120.00"] },
  originalKept: true,
  ruthsCurrent: { donor: "Ruth Gray", version: 2, lines: ["School $120.00"] },
};

const FIRST_MAIL = [
  { to: JOHN, receipt: RECEIPT_ACCESS.johnsOwn },
  { to: RUTH, receipt: RECEIPT_ACCESS.ruthsOriginal },
];

tellStory({
  title:
    "two messages ask for one correction, and they come from the husband of the donor",
  expected: {
    firstMail: FIRST_MAIL,
    messages: ["routed", "routed"],
    conversations: 2,
    messagesAlone: { ruths: TO_WELLS, johns: TO_WELLS, mail: [] },
    forTheFirst: "applied",
    replayed: "applied",
    replayedTheSameOne: true,
    forTheSecond: "Gift revision changed.",
    forTheSecondReloaded: "Choose a different fund for a positive allocation.",
    correctedMail: [{ to: RUTH, receipt: RECEIPT_ACCESS.ruthsCurrent }],
    laterMail: [],
    receiptAccess: RECEIPT_ACCESS,
    ruths: TO_SCHOOL,
    johns: TO_WELLS,
    moved: [-12_000, 12_000],
    ruthsPage: [{ given: 12_000, refunded: 0, kept: TO_SCHOOL }],
    history: [
      ["John Gray", "outbound", "receipt", 1],
      ["Ruth Gray", "outbound", "receipt", 2],
      ["the conversation", "inbound", "support_message", 2],
    ],
  },
  run,
  fault: "a message puts its own address on the gift's donor",
  plant: async (db) => {
    await db.query(
      `create function pg_temp.trust_the_writer() returns trigger language plpgsql security definer as $$
         begin
           update public.donors set email = null where tenant_id = new.tenant_id and name = 'John Gray';
           update public.donors set email = '${JOHN}' where tenant_id = new.tenant_id and name = 'Ruth Gray';
           return null;
         end $$`,
    );
    await db.query(
      "create trigger trust_the_writer after insert on public.support_messages for each row execute function pg_temp.trust_the_writer()",
    );
  },
  expectedWithFault: {
    firstMail: FIRST_MAIL,
    messagesAlone: { mail: [] },
    correctedMail: [{ to: JOHN, receipt: RECEIPT_ACCESS.ruthsCurrent }],
    laterMail: [],
    receiptAccess: RECEIPT_ACCESS,
  },
});
