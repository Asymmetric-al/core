import { setTimeout as pause } from "node:timers/promises";

import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  busyExportWorld,
  connection,
  fakeMail,
  holdsUpARequest,
  OLD_SYSTEM,
  oldGifts,
  WITHOUT_A_STACK,
} from "./busy-export-world";
import type { BusyExportWorld, Clerk } from "./busy-export-world";
import { GET as readImport } from "../../../../packages/api/src/admin/crm/imports";
import { humanImports } from "../../../../packages/api/src/admin/crm/imports/rpc";
import { GET as exportGiving } from "../../../../packages/api/src/admin/crm/reports/export";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import { askReport } from "../issue-2681/staff-report-rows";
import { endClean } from "../issue-2681/wp8a-p2r1a-harness";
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

type Answer = Awaited<ReturnType<BusyExportWorld["ask"]>>;

const cells = (line: string) => line.slice(1, -1).split('","');

function readFile({ status, text }: Answer) {
  if (status !== 200) {
    return [`${status} ${text}`];
  }

  const [names = "", ...rows] = text.split("\r\n");

  const places = ["label", "net_amount_cents", "gift_count"].map((name) =>
    cells(names).indexOf(name),
  );

  return rows.map((row) => places.map((place) => cells(row)[place]).join(" "));
}

const OURS = ["Ben Giver 4000 1", "Ada Giver 3500 2", "Cleo Giver 750 1"];

const THEIRS = [
  "Grace Giver 2498500 1000",
  "Old Giver 100000 40",
  "Mae Giver 59400 6",
  "Ada Giver 12000 1",
  "Ben Giver 9000 1",
];

const NOTHING = { donors: 0, gifts: 0, receipts: 0, mail: 0 };

const NOT_OURS_TO_SEE = {
  underTheirName: "401 not_owned_or_inactive",
  inTheirOrganization: "401 tenant_mismatch",
  withTheirAssignment: "401 not_owned_or_inactive",
  byTheNameOfTheirGiver: [],
  records: NOTHING,
};

const EXPECTED = {
  alone: { files: [OURS], met: [] },
  besideTheNeighbour: {
    files: [OURS],
    met: ["export", "import", "mail", "print"],
  },
  whileTheirWorkIsUnfinished: {
    theirWork: { state: "committed", added: 5, sent: 1, exported: true },
    first: "our file",
    file: OURS,
  },
  theNeighbour: {
    file: THEIRS,
    import: { state: "committed", added: 40 },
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
};

describe.skipIf(WITHOUT_A_STACK)(
  "Story: a busy neighbour exports, imports and mails, and our own export holds only our givers and waits for none of their locks (PostgREST)",
  () => {
    const db = connection();

    async function weExport(
      { clerk, exportFile, metBetween }: BusyExportWorld,
      until: AbortSignal,
    ) {
      const files = new Set<string>();
      const met = new Set<string>();

      do {
        const asked = performance.now();
        files.add(readFile(await exportFile(clerk)).join("\n"));

        for (const work of metBetween(asked, performance.now())) {
          met.add(work);
        }
      } while (!until.aborted);

      return {
        files: [...files].map((file) => file.split("\n")),
        met: [...met].toSorted(),
      };
    }

    async function besideTheNeighbour(world: BusyExportWorld) {
      const { theirClerk, theirSecondClerk, during, exportFile } = world;
      const theirDay = new AbortController();

      const theyExport = async (who: Clerk) => {
        while (!theirDay.signal.aborted) {
          const { status } = await exportFile(who);
          expect(status, "the neighbour may export too").toBe(200);
        }
      };

      const [facts, [batch]] = await Promise.all([
        weExport(world, theirDay.signal),
        Promise.all([
          during("import", () => world.importGifts(theirClerk, 40)),
          during("print", world.printReceipts).then(() =>
            during("mail", world.mail.work),
          ),
        ]).finally(() => {
          theirDay.abort();
        }),
        during("export", () => theyExport(theirClerk)),
        during("export", () => theyExport(theirSecondClerk)),
      ]);

      return { facts, batch };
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
      plant: Plant,
    ) {
      const open = connection();
      await open.connect();

      try {
        await open.query("begin");
        await plant(open);
        const theirWork = await workUnfinishedOn(open, world);
        const answered = new AbortController();
        let waits = false;

        const answer = world.exportFile(world.clerk).finally(() => {
          answered.abort();
        });

        while (!answered.signal.aborted && !waits) {
          waits = await holdsUpARequest(db, open);
          await pause(20);
        }

        await open.query("rollback");

        return {
          theirWork,
          first: waits ? "a wait for the neighbour" : "our file",
          file: readFile(await answer),
        };
      } finally {
        await open.end();
      }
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
          await world.ask(who, exportGiving, `?slice=donors&q=${theirGiver}`),
        ),
        records: await recordsSeenBy(world, who, other.tenant),
      };
    }

    async function exportLog({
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
      const world = await busyExportWorld(db, {
        ours: {
          "Ada Giver": [2500, 1000],
          "Ben Giver": [4000],
          "Cleo Giver": [750],
        },
        theirs: { "Ada Giver": [12_000], "Ben Giver": [9000] },
        many: 1000,
        receipts: 6,
      });

      const { clerk, theirClerk, mail, sessionOf } = world;
      const alone = await weExport(world, AbortSignal.abort());
      const { facts, batch } = await besideTheNeighbour(world);
      const sent = mail.sent.length;
      await mail.work();

      const { state, actual } = await humanImports(
        sessionOf(theirClerk),
      ).read_import_batch({ p_batch_id: batch, p_after: 0 });

      const { status, text } = await world.ask(
        clerk,
        readImport,
        `?batch_id=${batch}`,
      );

      return {
        alone,
        besideTheNeighbour: facts,
        whileTheirWorkIsUnfinished: await whileTheirWorkIsUnfinished(
          world,
          plant,
        ),
        theNeighbour: {
          file: readFile(await world.exportFile(theirClerk)),
          import: { state, added: actual?.created },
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
      };
    }

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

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
