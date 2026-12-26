import { randomUUID } from "node:crypto";

import type { SendEmailOptions } from "@asym/email";
import type { Client } from "pg";

import { routeInboundToSupportHub } from "../../../../packages/api/src/admin/support-hub/inbound-router";
import { buildMailDependencies } from "../../../../packages/api/src/email/gateway-core";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import {
  readCommand,
  readRowId,
  readRows,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  existingDonor,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { accepted, SENDER } from "../issue-2681/wp8b-3-p3-harness";
import { donorScreen } from "./donor-screen";
import { readPrintedLines, receiptWorker } from "./receipt-worker";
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
  const sent: SendEmailOptions[] = [];

  const deps = {
    ...buildMailDependencies(
      receipts.client,
      async (tenantId) =>
        await Promise.resolve(tenantId === ours.tenant ? SENDER : null),
    ),
    sendEmail: async (_key: string, mail: SendEmailOptions) => {
      sent.push(mail);

      return await Promise.resolve(accepted());
    },
  };

  async function mailed() {
    const already = sent.length;
    await receipts.work();
    await runMailPart({ supabaseAdmin: receipts.client, deps });

    return sent
      .slice(already)
      .map(({ attachments = [], ...mail }) => [
        everyAddressIn(mail),
        attachments.map(({ content }) =>
          readPrintedLines(Buffer.from(content).toString()),
        ),
      ])
      .toSorted((a, b) => String(a).localeCompare(String(b)));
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

    return { id, gift, donation: given.donation };
  }

  async function purposeOf({ donation }: { donation: string }) {
    await role(db, "service_role");

    const { rows } = await db.query(
      "select fund_name, amount::int from public.line_based_gift_lines($1,array[$2::uuid]) order by line_number",
      [ours.tenant, donation],
    );

    return readRows(rows).map((row) => [row.fund_name, row.amount]);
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
  const firstMail = await mailed();

  const messages = [
    await writeAsJohn("Ruth's gift", "Ruth's 120.00 was meant for the school."),
    await writeAsJohn("Wrong purpose", "Please move Ruth's 120.00 to School."),
  ];

  const messagesAlone = {
    ruths: await purposeOf(ruths),
    johns: await purposeOf(johns),
    mail: await mailed(),
  };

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

    const { status, id } = readCommand(answer.rows[0]);

    return { said: status, id };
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

  return {
    firstMail,
    messages: messages.map(({ status }) => status),
    conversations: new Set(messages.map((message) => message.conversationId))
      .size,
    messagesAlone,
    forTheFirst: forTheFirst.said,
    replayed: replayed.said,
    replayedTheSameOne: replayed.id === forTheFirst.id,
    forTheSecond: forTheSecond.said,
    forTheSecondReloaded: forTheSecondReloaded.said,
    correctedMail: await mailed(),
    laterMail: await mailed(),
    ruths: await purposeOf(ruths),
    johns: await purposeOf(johns),
    moved: (await kit.entries(ruths.gift)).map(({ cents }) => cents),
    ruthsPage: await donorScreen(db, await kit.login(ours, ruths.id)),
    history: await history(),
  };
}

const TO_WELLS = [["Wells", 12_000]];
const TO_SCHOOL = [["School", 12_000]];

tellStory({
  title:
    "two messages ask for one correction, and they come from the husband of the donor",
  expected: {
    firstMail: [
      [[JOHN], [["Wells $120.00"]]],
      [[RUTH], [["Wells $120.00"]]],
    ],
    messages: ["routed", "routed"],
    conversations: 2,
    messagesAlone: { ruths: TO_WELLS, johns: TO_WELLS, mail: [] },
    forTheFirst: "applied",
    replayed: "applied",
    replayedTheSameOne: true,
    forTheSecond: "Gift revision changed.",
    forTheSecondReloaded: "Choose a different fund for a positive allocation.",
    correctedMail: [[[RUTH], [["School $120.00"]]]],
    laterMail: [],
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
    correctedMail: [[[JOHN], [["School $120.00"]]]],
  },
});
