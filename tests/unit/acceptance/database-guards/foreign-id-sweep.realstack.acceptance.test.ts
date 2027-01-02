import { setTimeout as wait } from "node:timers/promises";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";
import { copyOfDatabase } from "../shared/database-copy";
import {
  GHOST_DIFF_ALLOWLIST,
  OPEN_DEFECT_WRITES,
  PUBLIC_BY_DESIGN,
  UNREACHED_OWN_CALLS,
  WRITES_BY_DESIGN,
} from "./foreign-id-allowed";
import {
  emptyRows,
  newRowParameters,
  tenantParameters,
  unknownJsonParameters,
  unmappedParameters,
  unusedEntries,
  waitForOneDay,
} from "./foreign-id-arguments";
import {
  executableCatalog,
  foreignCalls,
  ghostOf,
  openSweep,
  uniqueValuesOf,
  withCaller,
} from "./foreign-id-sweep";
import {
  WORKER_ANSWER_DIFF_ONLY_CEILING,
  WORKER_UNREACHED_OWN_CALLS,
  anchorOf,
  emptyWorkerRows,
  prepareWorkerRows,
  staleWorkerEntries,
  sweepServiceWorkers,
  sweptWorkerRoutines,
  unexpectedCrossOrganizationArguments,
  unknownWorkerJsonParameters,
  unmappedWorkerParameters,
  workerSetupGuidance,
} from "./foreign-id-workers";

import type { Parameter } from "./foreign-id-arguments";
import type { Organization } from "./foreign-id-organizations";
import type {
  CallerKind,
  ForeignCall,
  Outcome,
  Sweep,
  SweptRoutine,
} from "./foreign-id-sweep";
import type { WorkerRoutine } from "./foreign-id-workers";

const CALLERS = [
  "staff",
  "operator",
  "finance",
  "donor",
  "missionary",
  "anon",
] as const;

const DIRECTIONS = [
  ["north", "south"],
  ["south", "north"],
] as const;

const CLAIMED: ForeignCall = {
  label: "a request that claims the other organization",
  isForeign: () => true,
};

const SWEEP_TIMEOUT = 240_000;

const nameOf = ({ schema, name }: SweptRoutine) => `${schema}.${name}`;

const shortened = (text: string) =>
  text.length > 160 ? `${text.slice(0, 160)}…` : text;

const PARTS = ["before l", "l through r", "s onward"] as const;

function partOf(name: string) {
  if (name < "l") {
    return "before l";
  }

  return name < "s" ? "l through r" : "s onward";
}

const listedEntries = (includes: (name: string) => boolean) => [
  ...[...PUBLIC_BY_DESIGN.keys()].flatMap((name) =>
    includes(name) ? [`PUBLIC_BY_DESIGN ${name}`] : [],
  ),
  ...[...WRITES_BY_DESIGN]
    .filter(([name]) => includes(name))
    .flatMap(([name, { tables }]) =>
      tables.map((table) => `WRITES_BY_DESIGN ${name} ${table}`),
    ),
  ...[...OPEN_DEFECT_WRITES]
    .filter(([name]) => includes(name))
    .flatMap(([name, { tables }]) =>
      tables.map((table) => `OPEN_DEFECT_WRITES ${name} ${table}`),
    ),
  ...[...GHOST_DIFF_ALLOWLIST]
    .filter(([name]) => includes(name))
    .flatMap(([name, differences]) =>
      differences.map(
        ({ argument, answer }) =>
          `GHOST_DIFF_ALLOWLIST ${name} ${argument} ${String(answer)}`,
      ),
    ),
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL).each(PARTS)(
  "no function answers or acts on another organization's IDs (names %s)",
  (part) => {
    const inPart = ({ name }: SweptRoutine) => partOf(name) === part;

    const includes = (qualified: string) =>
      partOf(qualified.slice(qualified.indexOf(".") + 1)) === part;

    let copy: Awaited<ReturnType<typeof copyOfDatabase>> | undefined;
    let db: Client;
    let all: SweptRoutine[];
    const reached = new Set<string>();
    const exercised = new Set<string>();
    const problems = new Map<string, string[]>();
    let sweep: Sweep;
    let signedIn: SweptRoutine[];
    let anonymous: SweptRoutine[];

    const sweptBy = (kind: CallerKind) => {
      if (kind === "anon") {
        return anonymous;
      }

      if (kind === "finance") {
        return signedIn.filter(
          ({ capability, name }) =>
            sweep.financeOnly.has(capability) ||
            name === "import_accounting_journals",
        );
      }

      return kind === "operator"
        ? signedIn.filter(({ operatorCommand }) => operatorCommand)
        : signedIn;
    };

    async function callWithOwnRows(kind: CallerKind) {
      const { north } = sweep.organizations;
      const ghost = ghostOf(north);

      await withCaller(
        sweep,
        { kind, own: north, claimed: north },
        north,
        async (run) => {
          for (const routine of sweptBy(kind)) {
            if (reached.has(routine.signature)) {
              continue;
            }

            const kept = new Set(
              [...tenantParameters(routine), ...newRowParameters(routine)].map(
                ({ name }) => name,
              ),
            );

            const own = await run(routine, () => north);

            if (
              own.ok &&
              (own.wrote.length > 0 ||
                own.returned.length > 0 ||
                own.answer !==
                  (
                    await run(routine, ({ name }) =>
                      kept.has(name) ? north : ghost,
                    )
                  ).answer)
            ) {
              reached.add(routine.signature);
            }
          }
        },
      );
    }

    const unlisted = (name: string, tables: string[]) =>
      tables.filter(
        (table) =>
          !WRITES_BY_DESIGN.get(name)?.tables.includes(table) &&
          !OPEN_DEFECT_WRITES.get(name)?.tables.includes(table),
      );

    function judge(
      routine: SweptRoutine,
      { label, isForeign }: ForeignCall,
      foreign: Outcome,
      ghost: Outcome,
    ) {
      const name = nameOf(routine);
      const call = `${routine.signature} with ${label}`;
      const found: string[] = [];

      const sentForeign = (argument: string | undefined) =>
        routine.parameters.some(
          (parameter) => parameter.name === argument && isForeign(parameter),
        );

      for (const table of foreign.wrote) {
        exercised.add(`WRITES_BY_DESIGN ${name} ${table}`);
        exercised.add(`OPEN_DEFECT_WRITES ${name} ${table}`);
      }

      const wrote = unlisted(name, foreign.wrote);

      if (wrote.length > 0) {
        found.push(`${call} wrote another organization's ${wrote.join(", ")}`);
      }

      const differs =
        foreign.answer !== ghost.answer ||
        unlisted(name, foreign.touched).join(",") !==
          unlisted(name, ghost.touched).join(",");

      if (sentForeign(PUBLIC_BY_DESIGN.get(name)?.address)) {
        if (foreign.returned.length > 0 || differs) {
          exercised.add(`PUBLIC_BY_DESIGN ${name}`);
        }

        return found;
      }

      if (foreign.returned.length > 0) {
        found.push(
          `${call} returned another organization's ${foreign.returned.slice(0, 3).join(", ")}`,
        );
      }

      if (!differs) {
        return found;
      }

      const audited = (GHOST_DIFF_ALLOWLIST.get(name) ?? []).filter(
        ({ argument, answer }) =>
          sentForeign(argument) &&
          [answer].flat().some((text) => foreign.answer.startsWith(text)),
      );

      for (const { argument, answer } of audited) {
        exercised.add(
          `GHOST_DIFF_ALLOWLIST ${name} ${argument} ${String(answer)}`,
        );
      }

      if (audited.length === 0) {
        found.push(
          `${call} tells another organization's IDs from IDs that nothing has: "${shortened(foreign.answer)}" (changed ${foreign.touched.join(", ") || "nothing"}) instead of "${shortened(ghost.answer)}" (changed ${ghost.touched.join(", ") || "nothing"})`,
        );
      }

      return found;
    }

    async function callWithForeignRows(
      kind: CallerKind,
      own: Organization,
      foreign: Organization,
    ) {
      const ghost = ghostOf(foreign);
      const found: string[] = [];

      await withCaller(
        sweep,
        { kind, own, claimed: own },
        foreign,
        async (run) => {
          for (const routine of sweptBy(kind)) {
            for (const foreignCall of foreignCalls(routine)) {
              const sending = (other: Organization) => (parameter: Parameter) =>
                foreignCall.isForeign(parameter) ? other : own;

              found.push(
                ...judge(
                  routine,
                  foreignCall,
                  await run(routine, sending(foreign)),
                  await run(routine, sending(ghost)),
                ),
              );
            }
          }
        },
      );

      const claimed = new Map<SweptRoutine, Outcome>();

      await withCaller(
        sweep,
        { kind, own, claimed: foreign },
        foreign,
        async (run) => {
          for (const routine of sweptBy(kind)) {
            claimed.set(routine, await run(routine, () => foreign));
          }
        },
      );

      await withCaller(
        sweep,
        { kind, own, claimed: ghost },
        foreign,
        async (run) => {
          for (const [routine, outcome] of claimed) {
            found.push(
              ...judge(
                routine,
                CLAIMED,
                outcome,
                await run(routine, () => ghost),
              ),
            );
          }
        },
      );

      return found;
    }

    beforeAll(
      () => wait(waitForOneDay(Date.now(), SWEEP_TIMEOUT)),
      SWEEP_TIMEOUT + 10_000,
    );

    describe("on a fresh copy of the database", () => {
      beforeAll(async () => {
        copy = await copyOfDatabase();
        db = new Client({ connectionString: copy.url });
        await db.connect();
        await db.query("BEGIN");
        sweep = await openSweep(db);
        const catalog = await executableCatalog(db);
        all = [...catalog.signedIn, ...catalog.anonymous];
        signedIn = catalog.signedIn.filter(inPart);
        anonymous = catalog.anonymous.filter(inPart);

        for (const kind of CALLERS) {
          await callWithOwnRows(kind);

          for (const [own, foreign] of DIRECTIONS) {
            problems.set(
              `${kind} ${own} ${foreign}`,
              await callWithForeignRows(
                kind,
                sweep.organizations[own],
                sweep.organizations[foreign],
              ),
            );
          }
        }
      }, SWEEP_TIMEOUT);

      afterAll(async () => {
        try {
          await db?.end();
        } finally {
          await copy?.drop();
        }
      });

      it("includes every executable signature exactly once per role across the parts", () => {
        const signatures = (routines: SweptRoutine[]) =>
          routines.map(({ signature }) => signature).toSorted();

        const combined = PARTS.flatMap((range) =>
          all.filter(({ name }) => partOf(name) === range),
        );

        expect(signatures(combined)).toEqual(signatures(all));
      });

      it("seeds an open pair of distinct donors in each organization", () => {
        for (const { rows, side } of Object.values(sweep.organizations)) {
          const existing = rows.get("public.donors")?.id;
          const incoming = rows.get("duplicate partner donor")?.id;
          expect(existing).not.toEqual(incoming);
          expect(rows.get("public.donor_merge_candidates")).toMatchObject({
            tenant_id: side.tenant,
            existing_donor_id: existing,
            incoming_donor_id: incoming,
            status: "open",
            signals: ["people_search", "same_phone"],
          });
        }
      });

      it("knows what to send in every argument, and both organizations hold every row it sends", () => {
        const { north, south } = sweep.organizations;
        const routines = [...signedIn, ...anonymous];

        expect({
          "ID arguments with no table": routines.flatMap((routine) =>
            unmappedParameters(routine).map(
              ({ name }) => `${routine.signature} ${name}`,
            ),
          ),
          "JSON arguments with no foreign ID and no reason": routines.flatMap(
            (routine) =>
              unknownJsonParameters(routine).map(
                ({ name }) => `${routine.signature} ${name}`,
              ),
          ),
          "tables with no row to protect": [north, south].flatMap(
            ({ unfilled }) => unfilled,
          ),
          "values missing from a seeded row": [north, south].flatMap(
            (organization) => [
              ...new Set(
                routines.flatMap((routine) => emptyRows(routine, organization)),
              ),
            ],
          ),
          "entries for arguments no function has": unusedEntries(all),
          "made-up values that an organization really holds": [
            north,
            south,
          ].flatMap((organization) =>
            uniqueValuesOf(ghostOf(organization)).filter((value) =>
              sweep.seeded.has(value),
            ),
          ),
        }).toEqual({
          "ID arguments with no table": [],
          "JSON arguments with no foreign ID and no reason": [],
          "tables with no row to protect": [],
          "values missing from a seeded row": [],
          "entries for arguments no function has": [],
          "made-up values that an organization really holds": [],
        });
      });

      it("reaches the caller's own rows with every function that UNREACHED_OWN_CALLS does not list", () => {
        const swept = new Set(
          [...signedIn, ...anonymous].map(({ signature }) => signature),
        );

        const listed = [...UNREACHED_OWN_CALLS.keys()].filter(includes);

        expect({
          "reach nothing of the caller's own and are not listed": [
            ...swept,
          ].filter(
            (signature) =>
              !reached.has(signature) && !UNREACHED_OWN_CALLS.has(signature),
          ),
          "are listed and now reach the caller's own rows": listed.filter(
            (signature) => reached.has(signature),
          ),
          "are listed and no longer exist": listed.filter(
            (signature) => !swept.has(signature),
          ),
        }).toEqual({
          "reach nothing of the caller's own and are not listed": [],
          "are listed and now reach the caller's own rows": [],
          "are listed and no longer exist": [],
        });
      });

      it.each(CALLERS)(
        "gives %s nothing of another organization's, not even that a row exists",
        (kind) => {
          expect({
            "north against south": problems.get(`${kind} north south`),
            "south against north": problems.get(`${kind} south north`),
          }).toEqual({ "north against south": [], "south against north": [] });
        },
      );

      it("still sees every exception it allows, down to each table and answer", () => {
        expect(
          listedEntries(includes).filter((entry) => !exercised.has(entry)),
        ).toEqual([]);
      });
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "no service-role worker function answers or acts on another organization's IDs",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>> | undefined;
    let db: Client;
    let sweep: Sweep;
    let serviceOnly: WorkerRoutine[];
    let workers: Awaited<ReturnType<typeof sweepServiceWorkers>>;

    beforeAll(
      () => wait(waitForOneDay(Date.now(), SWEEP_TIMEOUT)),
      SWEEP_TIMEOUT + 10_000,
    );

    describe("on a fresh copy of the database", () => {
      beforeAll(async () => {
        copy = await copyOfDatabase();
        db = new Client({ connectionString: copy.url });
        await db.connect();
        await db.query("BEGIN");
        sweep = await openSweep(db);
        const catalog = await executableCatalog(db);
        serviceOnly = catalog.serviceOnly;
        await prepareWorkerRows(sweep);
        workers = await sweepServiceWorkers(sweep, serviceOnly);
      }, SWEEP_TIMEOUT);

      afterAll(async () => {
        try {
          await db?.end();
        } finally {
          await copy?.drop();
        }
      });

      it("knows every service-role worker argument, anchor, and cross-organization exception without stale entries", () => {
        const { north, south } = sweep.organizations;
        const swept = sweptWorkerRoutines(serviceOnly);
        const stale = staleWorkerEntries(serviceOnly);

        const unmappedIds = swept.flatMap((routine) =>
          unmappedWorkerParameters(routine).map(
            ({ name }) => `${routine.signature} ${name}`,
          ),
        );

        const unknownJson = swept.flatMap((routine) =>
          unknownWorkerJsonParameters(routine).map(
            ({ name }) => `${routine.signature} ${name}`,
          ),
        );

        const missingAnchors = swept
          .filter((routine) => anchorOf(routine) === null)
          .map(({ signature }) => signature);

        const missingValues = [north, south].flatMap((organization) => [
          ...new Set(
            swept.flatMap((routine) => emptyWorkerRows(routine, organization)),
          ),
        ]);

        const crossOrgArgumentViolations =
          unexpectedCrossOrganizationArguments(serviceOnly);

        const guidance = workerSetupGuidance({
          unmappedIds,
          unknownJson,
          missingAnchors,
          emptyRows: missingValues,
          crossOrgArgumentViolations,
          staleEntries: Object.values(stale).flat(),
          unexercisedWrites: workers.unexercisedWrites,
        });

        expect(
          {
            "worker ID arguments with no table": unmappedIds,
            "worker JSON arguments with no mapping": unknownJson,
            "worker functions with no anchor": missingAnchors,
            "worker values missing from a seeded row": missingValues,
            "CROSS_ORGANIZATION_BY_DESIGN entries taking unexpected ID or organization arguments":
              crossOrgArgumentViolations,
            ...stale,
            "WORKER_WRITES_BY_DESIGN entries no longer exercised":
              workers.unexercisedWrites,
          },
          guidance || undefined,
        ).toEqual({
          "worker ID arguments with no table": [],
          "worker JSON arguments with no mapping": [],
          "worker functions with no anchor": [],
          "worker values missing from a seeded row": [],
          "CROSS_ORGANIZATION_BY_DESIGN entries taking unexpected ID or organization arguments":
            [],
          "CROSS_ORGANIZATION_BY_DESIGN entries no longer present": [],
          "DOCUMENTED_PRE_ANCHOR_WORKERS entries no longer present": [],
          "TENANT_ANCHORED_WORKERS entries no longer swept": [],
          "swept workers anchored on an organization parameter without a TENANT_ANCHORED_WORKERS caller entry":
            [],
          "WORKER_ANCHOR_OVERRIDES entries no longer swept": [],
          "WORKER_NAMED_ROW entries no longer used": [],
          "WORKER_JSON_ANCHOR entries no longer used": [],
          "WORKER_JSON_ARGUMENTS entries no longer used": [],
          "WORKER_CALL_SETUP entries no longer swept": [],
          "WORKER_WRITES_BY_DESIGN entries no longer exercised": [],
        });
      });

      it("reaches the organization's own rows with every service-role worker that WORKER_UNREACHED_OWN_CALLS does not list", () => {
        const swept = new Set(
          sweptWorkerRoutines(serviceOnly).map(({ signature }) => signature),
        );

        const listed = [...WORKER_UNREACHED_OWN_CALLS.keys()];

        process.stdout.write(
          `worker sweep own reach: ${workers.ownReached.size}/${swept.size} reached (${workers.ownReachedByEffect.size} wrote or returned own rows, ${workers.ownReachedByAnswerDiff.size} answer-diff only, ceiling ${WORKER_ANSWER_DIFF_ONLY_CEILING}), ${listed.length} unreached\n`,
        );

        expect({
          "reach no own rows and are not listed": [...swept].filter(
            (signature) =>
              !workers.ownReached.has(signature) &&
              !WORKER_UNREACHED_OWN_CALLS.has(signature),
          ),
          "are listed and now reach own rows": listed.filter((signature) =>
            workers.ownReached.has(signature),
          ),
          "are listed and no longer swept": listed.filter(
            (signature) => !swept.has(signature),
          ),
        }).toEqual({
          "reach no own rows and are not listed": [],
          "are listed and now reach own rows": [],
          "are listed and no longer swept": [],
        });
        expect(
          workers.ownReachedByAnswerDiff.size,
          `answer-diff-only reached count (${workers.ownReachedByAnswerDiff.size}) exceeded ceiling (${WORKER_ANSWER_DIFF_ONLY_CEILING})`,
        ).toBeLessThanOrEqual(WORKER_ANSWER_DIFF_ONLY_CEILING);
      });

      it("gives a service-role worker nothing of another organization's, and changes nothing on a missing or unknown anchor", () => {
        expect(workers.findings).toEqual([]);
      });
    });
  },
);
