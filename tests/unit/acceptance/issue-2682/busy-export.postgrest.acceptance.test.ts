import type { Client } from "pg";
import { describe, expect, it } from "vitest";

import { together } from "./at-the-same-time";
import type { Work } from "./at-the-same-time";
import {
  askBehind,
  busyExportWorld,
  fakeMail,
  localConnection,
  OLD_SYSTEM,
  oldGifts,
  WITHOUT_A_STACK,
} from "./busy-export-world";
import type { BusyExportWorld, Clerk } from "./busy-export-world";
import { GET as readImport } from "../../../../packages/api/src/admin/crm/imports";
import { GET as exportGiving } from "../../../../packages/api/src/admin/crm/reports/export";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import { askReport } from "../issue-2681/staff-report-rows";
import { readFile, withoutOldGifts } from "./exported-file";
import { importOffice } from "./import-office";
import { receiptWorker } from "./receipt-worker";

type Plant = (open: Client) => Promise<void>;

const nothing: Plant = () => Promise.resolve();

const lockEverybodysGifts: Plant = async (open) => {
  await open.query(`do $$ begin
    execute regexp_replace(
      pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure),
      '\nBEGIN\n',
      E'\nBEGIN\n  LOCK TABLE public.posted_gifts IN ACCESS EXCLUSIVE MODE;\n'
    );
  end $$`);
};

const OURS = ["Ben Giver 4000 1", "Ada Giver 3500 2", "Cleo Giver 750 1"];

const THEIRS = [
  "Grace Giver 2498500 1000",
  "Old Giver 100000 40",
  "Mae Giver 59400 6",
  "Ada Giver 12000 1",
  "Ben Giver 9000 1",
];

const THEIRS_WITHOUT_OLD_GIFTS = THEIRS.toSpliced(1, 1);

const NOTHING = { donors: 0, gifts: 0, receipts: 0, mail: 0 };

const NOT_OURS_TO_SEE = {
  underTheirName: "401 not_owned_or_inactive",
  inTheirOrganization: "401 tenant_mismatch",
  withTheirAssignment: "401 not_owned_or_inactive",
  byTheNameOfTheirGiver: [],
  records: NOTHING,
};

const EXPECTED = {
  besideTheNeighbour: {
    everyFileOfTheirClerk: [THEIRS_WITHOUT_OLD_GIFTS],
    everyFileOfTheirSecondClerk: [THEIRS_WITHOUT_OLD_GIFTS],
    ourExportEndedDuringTheir: ["export", "import", "mail"],
  },
  whileTheirWorkIsUnfinished: {
    theirWork: { state: "committed", added: 5, sent: 1, exported: true },
    first: "our file",
  },
  theNeighbour: {
    file: THEIRS,
    sent: 6,
    mailboxes: ["Mae Giver"],
    sentAgain: 0,
    records: { donors: 5, gifts: 1048, receipts: 6, mail: 6 },
  },
  weSeeOfTheNeighbour: {
    ...NOT_OURS_TO_SEE,
    theirImport: "403 Import request refused.",
  },
  theNeighbourSeesOfUs: NOT_OURS_TO_SEE,
  exportLog: {
    ours: { by: ["our clerk"], names: ["our givers"] },
    theirs: {
      by: ["their clerk", "their second clerk"],
      names: ["their givers"],
    },
  },
  everyFileOfOurs: [OURS],
};

describe.skipIf(WITHOUT_A_STACK)(
  "Story: a busy neighbour exports, imports and mails, and our own export holds only our givers and waits for none of their locks (PostgREST)",
  () => {
    async function besideTheNeighbour(
      world: BusyExportWorld,
      weExport: () => Promise<void>,
    ) {
      const { theirClerk, theirSecondClerk, during, mail, metBetween } = world;
      const theirDay = new AbortController();
      const ended = new Set<Work>();

      const weKeepExporting = async () => {
        do {
          await weExport();
          const now = performance.now();

          for (const work of metBetween(now, now)) {
            ended.add(work);
          }
        } while (!theirDay.signal.aborted);
      };

      const theyKeepExporting = async (who: Clerk) => {
        const files = new Set<string>();

        do {
          const file = await during("export", () => world.exportFile(who));
          files.add(withoutOldGifts(file, 40));
        } while (!theirDay.signal.aborted);

        return [...files].map((file) => readFile(file));
      };

      const errands = together(theirDay, [
        during("import", () => world.importGifts(theirClerk, 40)),
        during("mail", async () => {
          await world.printReceipts();
          await mail.work();
        }),
      ]).finally(() => {
        theirDay.abort();
      });

      const [[batch], theirFiles, theirSecondFiles] = await together(theirDay, [
        errands,
        theyKeepExporting(theirClerk),
        theyKeepExporting(theirSecondClerk),
        weKeepExporting(),
      ]);

      return {
        batch,
        facts: {
          everyFileOfTheirClerk: theirFiles,
          everyFileOfTheirSecondClerk: theirSecondFiles,
          ourExportEndedDuringTheir: [...ended].toSorted(),
        },
      };
    }

    async function workUnfinishedOn(
      open: Client,
      { sample, oldGiver }: BusyExportWorld,
    ) {
      const { neighbour, neighbourFinance } = sample;
      const office = importOffice(open);
      const posting = postingKit(open);
      const receipts = receiptWorker(open, sample);
      const mail = fakeMail(receipts.client, neighbour.tenant);

      const batch = await office.upload(
        neighbourFinance,
        OLD_SYSTEM,
        oldGifts(neighbour, oldGiver, 5),
      );

      await office.work();
      const checked = await office.read(neighbourFinance, batch);
      await office.confirm(neighbourFinance, checked);
      await office.work();

      const gift = await posting.stage(neighbour, neighbourFinance);
      await posting.approve(gift);
      await receipts.work();
      await mail.work();

      const { state, actual } = await office.read(neighbourFinance, batch);

      const { ok } = await askReport(open, neighbourFinance, {
        slice: "donors",
        purpose: "export",
      });

      return {
        state,
        added: actual?.created,
        sent: mail.sent.length,
        exported: ok,
      };
    }

    async function whileTheirWorkIsUnfinished(
      world: BusyExportWorld,
      weExport: () => Promise<void>,
      plant: Plant,
    ) {
      const open = await localConnection();
      await open.query("begin");
      await plant(open);
      const theirWork = await workUnfinishedOn(open, world);
      const { waited } = await askBehind(world.db, open, weExport);

      return {
        theirWork,
        first: waited ? "a wait for the neighbour" : "our file",
      };
    }

    async function recordsSeenBy(
      world: BusyExportWorld,
      who: Clerk,
      tenant: string,
    ) {
      const session = world.sessionOf(who);

      const count = async (
        table:
          | "donors"
          | "posted_gifts"
          | "gift_receipt_facts"
          | "email_send_logs",
      ) => {
        const { count: seen, error } = await session
          .from(table)
          .select("id", { count: "exact", head: true })
          .eq("tenant_id", tenant);

        expect(error).toBeNull();

        return seen;
      };

      return {
        donors: await count("donors"),
        gifts: await count("posted_gifts"),
        receipts: await count("gift_receipt_facts"),
        mail: await count("email_send_logs"),
      };
    }

    async function seenAcross(
      world: BusyExportWorld,
      who: Clerk,
      other: Clerk,
      theirGiver: string,
    ) {
      const refusal = async (scope: Pick<Clerk, "tenant" | "assignment">) => {
        const { status, refused } = await world.ask(
          who,
          exportGiving,
          "?slice=donors",
          scope,
        );

        return `${status} ${refused}`;
      };

      return {
        underTheirName: await refusal(other),
        inTheirOrganization: await refusal({ ...who, tenant: other.tenant }),
        withTheirAssignment: await refusal({
          ...who,
          assignment: other.assignment,
        }),
        byTheNameOfTheirGiver: readFile(
          await world.exportFile(who, `&q=${theirGiver}`),
        ),
        records: await recordsSeenBy(world, who, other.tenant),
      };
    }

    async function exportLog({
      db,
      clerk,
      theirClerk,
      theirSecondClerk,
    }: BusyExportWorld) {
      const known = new Map([
        [clerk.user, "our clerk"],
        [theirClerk.user, "their clerk"],
        [theirSecondClerk.user, "their second clerk"],
        [clerk.tenant, "our givers"],
        [theirClerk.tenant, "their givers"],
      ]);

      const logOf = async (tenant: string) => {
        const { rows } = await db.query(
          `select l.user_id, d.tenant_id
             from public.audit_logs l
             cross join jsonb_array_elements_text(l.details->'groupIds') giver
             left join public.donors d on giver = 'donors:' || d.id
            where l.tenant_id = $1 and l.action = 'crm_export_created'
            group by 1, 2`,
          [tenant],
        );

        const column = (name: "user_id" | "tenant_id") =>
          [
            ...new Set(
              readRows(rows).map(
                (row) => known.get(String(row[name])) ?? "a stranger",
              ),
            ),
          ].toSorted();

        return { by: column("user_id"), names: column("tenant_id") };
      };

      return {
        ours: await logOf(clerk.tenant),
        theirs: await logOf(theirClerk.tenant),
      };
    }

    async function run(plant: Plant) {
      const world = await busyExportWorld({
        ours: {
          "Ada Giver": [2500, 1000],
          "Ben Giver": [4000],
          "Cleo Giver": [750],
        },
        theirs: { "Ada Giver": [12_000], "Ben Giver": [9000] },
        many: 1000,
        receipts: 6,
      });

      const { clerk, theirClerk, mail } = world;
      const files = new Set<string>();

      const weExport = async () => {
        files.add(await world.exportFile(clerk));
      };

      await weExport();
      const beside = await besideTheNeighbour(world, weExport);
      const sent = mail.sent.length;
      await mail.work();

      const { status, text } = await world.ask(
        clerk,
        readImport,
        `?batch_id=${beside.batch}`,
      );

      return {
        besideTheNeighbour: beside.facts,
        whileTheirWorkIsUnfinished: await whileTheirWorkIsUnfinished(
          world,
          weExport,
          plant,
        ),
        theNeighbour: {
          file: readFile(await world.exportFile(theirClerk)),
          sent,
          mailboxes: [
            ...new Set(mail.sent.flatMap(({ to }) => to).map((to) => to.name)),
          ],
          sentAgain: mail.sent.length - sent,
          records: await recordsSeenBy(world, theirClerk, theirClerk.tenant),
        },
        weSeeOfTheNeighbour: {
          ...(await seenAcross(world, clerk, theirClerk, "Grace")),
          theirImport: `${status} ${String(readRow(JSON.parse(text)).error)}`,
        },
        theNeighbourSeesOfUs: await seenAcross(
          world,
          theirClerk,
          clerk,
          "Cleo",
        ),
        exportLog: await exportLog(world),
        everyFileOfOurs: [...files].map((file) => readFile(file)),
      };
    }

    it("ends in the facts that were worked out by hand", async () => {
      await expect(run(nothing)).resolves.toEqual(EXPECTED);
    }, 120_000);

    it("ends in other facts when the neighbour's mail locks everybody's gifts", async () => {
      await expect(run(lockEverybodysGifts)).resolves.toEqual({
        ...EXPECTED,
        whileTheirWorkIsUnfinished: {
          ...EXPECTED.whileTheirWorkIsUnfinished,
          first: "a wait for the neighbour",
        },
      });
    }, 120_000);
  },
);
