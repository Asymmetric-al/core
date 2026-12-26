import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { toJsonObject } from "@asym/database/types";
import type { FileRow, Status } from "@asym/database/types";

import type { ImportStore } from "../../../../packages/api/src/admin/crm/imports/contract";
import {
  humanImports,
  workerImports,
} from "../../../../packages/api/src/admin/crm/imports/rpc";
import { runImports } from "../../../../packages/api/src/admin/crm/imports/run";
import { changeImport } from "../../../../packages/api/src/admin/crm/imports/service";
import { asCaller, existingDonor } from "../issue-2681/wp8a-rest2a-harness";
import { receiptWorker } from "./receipt-worker";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";
import { asService, supabaseOver } from "./supabase-client";

const OLD_SYSTEM = "old_system";
const SHARED_MAILBOX = "gray.family@example.test";

const generalWork = (legal_entity_id: string): FileRow => ({
  kind: "fund",
  source: OLD_SYSTEM,
  external_id: "f-1",
  name: "General work",
  restriction_class: "unrestricted",
  legal_entity_id,
});

const ANA: FileRow = {
  kind: "donor",
  source: OLD_SYSTEM,
  external_id: "d-1",
  name: "Ana Reyes",
  email: "ana@example.test",
};

const RUTH_WITH_THE_SHARED_MAILBOX: FileRow = {
  kind: "donor",
  source: OLD_SYSTEM,
  external_id: "d-2",
  name: "Ruth Gray",
  email: SHARED_MAILBOX,
};

const gift = (
  external_id: string,
  donor_ref: string,
  amount: string,
): FileRow => ({
  kind: "gift",
  source: OLD_SYSTEM,
  external_id,
  donor_ref,
  gift_date: "2024-03-15",
  currency: "usd",
  amount,
  is_anonymous: false,
  lines: [{ kind: "fund", target_ref: "ext:f-1", amount }],
});

const ANAS_GIFTS = [
  gift("g-1", "ext:d-1", "2500"),
  gift("g-2", "ext:d-1", "4000"),
];

const COUNTED = `
  select (select count(*)::int from public.gift_receipt_facts where tenant_id = $1) as receipts,
         (select count(*)::int from public.gift_receipt_files where tenant_id = $1) as "receiptFiles",
         (select count(*)::int from private.receipt_reissues where tenant_id = $1) as "receiptsToSend",
         (select count(*)::int from public.email_send_logs where tenant_id = $1)
       + (select count(*)::int from public.notification_queue where tenant_id = $1)
       + (select count(*)::int from public.donation_saga_outbox where tenant_id = $1)
       + (select count(*)::int from public.contribution_notification_events where tenant_id = $1)
       + (select count(*)::int from public.communication_events where tenant_id = $1) as mail`;

async function run(db: Client, sample: SampleOrganization) {
  const { kit, ours, finance, neighbour } = sample;
  const receipts = receiptWorker(db, sample);
  const files = new Map<string, Buffer>();

  const staff = humanImports(
    supabaseOver(
      async (sql, values) => await asCaller(db, finance, sql, values),
    ),
  );

  const worker = workerImports(
    supabaseOver(async (sql, values) => await asService(db, sql, values)),
  );

  const store: ImportStore = {
    sign: async ({ object_key: signedUrl }) =>
      await Promise.resolve({ signedUrl }),
    read: async ({ object_key: key, byte_offset: start }, maxBytes) => {
      const file = files.get(key ?? "");

      return await Promise.resolve(
        file
          ? {
              bytes: file.subarray(start, start + maxBytes),
              eof: start + maxBytes >= file.length,
            }
          : { problem: "upload_missing" },
      );
    },
    remove: async () =>
      await Promise.reject(new Error("An import removes no file")),
  };

  await existingDonor(db, ours, {
    name: "John Gray",
    email: SHARED_MAILBOX,
  });

  const ruth = await existingDonor(db, ours, { name: "Ruth Gray" });
  const email = "ada@example.test";
  const ada = await existingDonor(db, ours, { name: "Ada Moreno", email });

  await kit.approve(
    await kit.stage(ours, finance, {
      giver: { id: ada, email, last: "Moreno" },
      lines: [{ amount: 5000 }],
    }),
  );

  const printedBefore = await receipts.work();

  const read = async (id: string) =>
    await staff.read_import_batch({ p_batch_id: id, p_after: 0 });

  async function check(rows: readonly FileRow[]) {
    const upload = await changeImport(staff, store.sign, {
      method: "issue_import_upload",
      args: { p_request_id: randomUUID(), p_source: OLD_SYSTEM },
    });

    if (!("signedUrl" in upload)) {
      throw new Error("The import gives no place for its file");
    }

    files.set(
      upload.signedUrl,
      Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join("")),
    );
    await changeImport(staff, store.sign, {
      method: "start_import_dry_run",
      args: { p_batch_id: upload.batch_id },
    });
    await runImports(worker, store);

    return await read(upload.batch_id);
  }

  async function confirm({ batch_id: id, digest, expected }: Status) {
    await changeImport(staff, store.sign, {
      method: "commit_import",
      args: {
        p_batch_id: id,
        p_digest: digest,
        p_expected: expected && toJsonObject(expected),
        p_reason: "The gifts of the old system",
      },
    });
    await runImports(worker, store);

    const { state, actual } = await read(id);

    return { state, added: actual?.created, known: actual?.unchanged };
  }

  async function kept(tenant: string) {
    const people = await kit.rows(
      `select d.name, count(g.id)::int as gifts, coalesce(sum(g.amount), 0)::int as cents
           from public.donors d
           left join public.posted_gifts g on (g.tenant_id, g.donor_id) = (d.tenant_id, d.id)
          where d.tenant_id = $1 group by d.id, d.name order by d.name`,
      [tenant],
    );

    const [counted] = await kit.rows(COUNTED, [tenant]);

    return {
      people: people.map(({ name, gifts, cents }) => [name, gifts, cents]),
      ...counted,
    };
  }

  const known = [generalWork(ours.entity), ANA];
  const atFirst = await kept(ours.tenant);

  const unclear = await check([
    ...known,
    RUTH_WITH_THE_SHARED_MAILBOX,
    ...ANAS_GIFTS,
    gift("g-3", "ext:d-2", "1000"),
  ]);

  const refused = await confirm(unclear).catch(String);
  const afterUnclear = await kept(ours.tenant);

  const decided = [
    ...known,
    ...ANAS_GIFTS,
    gift("g-3", `core:${ruth}`, "1000"),
  ];

  const first = await confirm(await check(decided));
  const afterFirst = await kept(ours.tenant);
  const second = await confirm(await check(decided));

  return {
    printedBefore: printedBefore.length,
    atFirst,
    unclear: {
      state: unclear.state,
      rows: unclear.errors.map(({ row_no: row, code }) => [row, code]),
      confirmedAnyway: refused,
    },
    afterUnclear,
    first,
    afterFirst,
    second,
    afterSecond: await kept(ours.tenant),
    printedAfter: await receipts.work(),
    neighbour: await kept(neighbour.tenant),
  };
}

const BEFORE = {
  people: [
    ["Ada Moreno", 1, 5000],
    ["John Gray", 0, 0],
    ["Ruth Gray", 0, 0],
  ],
  receipts: 1,
  receiptFiles: 1,
  receiptsToSend: 1,
  mail: 0,
};

const IMPORTED = {
  ...BEFORE,
  people: [
    ["Ada Moreno", 1, 5000],
    ["Ana Reyes", 2, 6500],
    ["John Gray", 0, 0],
    ["Ruth Gray", 1, 1000],
  ],
};

tellStory({
  title:
    "an old export of donors and gifts is imported twice, and one of its rows could be either of two people",
  expected: {
    printedBefore: 1,
    atFirst: BEFORE,
    unclear: {
      state: "rejected",
      rows: [
        [3, "email_conflict"],
        [6, "target_unavailable"],
      ],
      confirmedAnyway: "ImportRpcError: Import batch is not ready to commit",
    },
    afterUnclear: BEFORE,
    first: { state: "committed", added: 5, known: 0 },
    afterFirst: IMPORTED,
    second: { state: "committed", added: 0, known: 5 },
    afterSecond: IMPORTED,
    printedAfter: [],
    neighbour: {
      people: [],
      receipts: 0,
      receiptFiles: 0,
      receiptsToSend: 0,
      mail: 0,
    },
  },
  run,
  fault: "an imported gift thanks its donor by email",
  plant: async (db) => {
    await db.query(
      `create function pg_temp.thank_the_donor() returns trigger language plpgsql as $$
         begin
           insert into public.email_send_logs (tenant_id, idempotency_key, correlation_id)
           values (new.tenant_id, new.id, new.id);
           return null;
         end $$`,
    );
    await db.query(
      `create trigger thank_the_donor after insert on public.posted_gifts
         for each row when (new.posting_kind = 'import') execute function pg_temp.thank_the_donor()`,
    );
  },
  expectedWithFault: {
    atFirst: BEFORE,
    afterFirst: { ...IMPORTED, mail: 3 },
    afterSecond: { ...IMPORTED, mail: 3 },
  },
});
