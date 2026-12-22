import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";
import {
  emptyRows,
  unknownJsonParameters,
  unmappedParameters,
  unusedEntries,
} from "./foreign-id-arguments";
import {
  executableBy,
  foreignCalls,
  onlyIn,
  openSweep,
  withCaller,
} from "./foreign-id-sweep";

import type { Organization } from "./foreign-id-organizations";
import type {
  Caller,
  CallerKind,
  Sweep,
  SweptRoutine,
} from "./foreign-id-sweep";

const PUBLIC_BY_DESIGN = new Map(
  Object.entries({
    "public.admit_public_request": {
      address: "p_host",
      reason: "Tells the public website whose site a web address is",
    },
    "public.admit_public_request_v2": {
      address: "p_host",
      reason: "Tells the public website whose site a web address is",
    },
    "public.check_website_hand_off": {
      address: "p_site_id",
      reason: "Confirms that a sign-in may return to a site's public address",
    },
    "public.list_public_organization_funds": {
      address: "p_host",
      reason: "Lists the funds an organization shows on its public website",
    },
    "public.read_public_release": {
      address: "p_host",
      reason: "Returns a page an organization published on its public website",
    },
    "public.resolve_verified_host": {
      address: "p_host",
      reason: "Tells every app whose organization a verified web address is",
    },
  }),
);

const claimAttempt = {
  tables: ["public.audit_logs"],
  reason:
    "Logs the caller's own claim attempt with the organization it names, which the caller has not joined yet",
};

const platformStop = {
  tables: ["public.eve_governance_state", "public.eve_launch_records"],
  reason:
    "A platform operator's emergency stop: it ends every active Eve launch on the platform",
};

const WRITES_BY_DESIGN = new Map(
  Object.entries({
    "public.engage_eve_emergency_off": platformStop,
    "public.redeem_account_claim": claimAttempt,
    "public.start_account_claim": claimAttempt,
    "tenant_guard.engage_eve_emergency_off": platformStop,
    "tenant_guard.redeem_account_claim": claimAttempt,
    "tenant_guard.start_account_claim": claimAttempt,
  }),
);

const REACHED_AT_LEAST: Record<CallerKind, number> = {
  staff: 245,
  operator: 34,
  donor: 36,
  missionary: 50,
  anon: 6,
};

const FUNCTIONS_REACHED_AT_LEAST = 315;

const FUNCTIONS_WRITTEN_THROUGH_AT_LEAST = 220;

const LONG = { timeout: 120_000 };

const nameOf = ({ schema, name }: SweptRoutine) => `${schema}.${name}`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "no function answers or acts on another organization's IDs (real database, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let sweep: Sweep;
    let signedIn: SweptRoutine[];
    let anonymous: SweptRoutine[];
    let ids: Map<Organization, string[]>;

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      sweep = await openSweep(db);
      signedIn = await executableBy(db, "authenticated");
      anonymous = await executableBy(db, "anon");
      const { north, south } = sweep.organizations;
      ids = new Map([
        [north, await onlyIn(sweep, north, south)],
        [south, await onlyIn(sweep, south, north)],
      ]);
    }, LONG.timeout);

    afterAll(async () => {
      await db.query("ROLLBACK");
      await db.end();
    });

    const sweptBy = (kind: CallerKind) => {
      if (kind === "anon") {
        return anonymous;
      }

      return kind === "operator"
        ? signedIn.filter(({ operatorCommand }) => operatorCommand)
        : signedIn;
    };

    const watching = (organization: Organization) => ({
      organization,
      ids: ids.get(organization) ?? [],
    });

    async function ownRowsReached(kind: CallerKind) {
      const { north } = sweep.organizations;
      const reached = new Set<string>();
      const written = new Set<string>();

      await withCaller(
        sweep,
        { kind, own: north, claimed: north },
        watching(north),
        async (run) => {
          for (const routine of sweptBy(kind)) {
            const outcome = await run(routine, () => north);

            if (outcome.wrote.length > 0) {
              written.add(routine.signature);
            }

            if (
              outcome.wrote.length > 0 ||
              outcome.returned.length > 0 ||
              (outcome.ok && outcome.repeated)
            ) {
              reached.add(routine.signature);
            }
          }
        },
      );

      return { reached, written };
    }

    async function foreignRows(
      kind: CallerKind,
      own: Organization,
      foreign: Organization,
    ) {
      const problems: string[] = [];
      const excused = new Set<string>();

      const sweepAs = (
        caller: Caller,
        callsOf: (routine: SweptRoutine) => ReturnType<typeof foreignCalls>,
      ) =>
        withCaller(sweep, caller, watching(foreign), async (run) => {
          for (const routine of sweptBy(kind)) {
            for (const [label, organizationOf] of callsOf(routine)) {
              const outcome = await run(routine, organizationOf);
              const name = nameOf(routine);
              const listed = PUBLIC_BY_DESIGN.get(name);

              const isPublicAnswer = routine.parameters.some(
                (parameter) =>
                  parameter.name === listed?.address &&
                  organizationOf(parameter) === foreign,
              );

              const wrote = outcome.wrote.filter(
                (table) => !WRITES_BY_DESIGN.get(name)?.tables.includes(table),
              );

              if (outcome.returned.length > 0 && isPublicAnswer) {
                excused.add(name);
              }

              if (wrote.length < outcome.wrote.length) {
                excused.add(name);
              }

              if (outcome.returned.length > 0 && !isPublicAnswer) {
                problems.push(
                  `${routine.signature} with ${label} returned another organization's ${outcome.returned.slice(0, 3).join(", ")}`,
                );
              }

              if (wrote.length > 0) {
                problems.push(
                  `${routine.signature} with ${label} wrote another organization's ${wrote.join(", ")}`,
                );
              }
            }
          }
        });

      await sweepAs({ kind, own, claimed: own }, (routine) =>
        foreignCalls(routine, own, foreign),
      );
      await sweepAs({ kind, own, claimed: foreign }, () => [
        ["a request that claims the other organization", () => foreign],
      ]);

      return { problems, excused };
    }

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
        "entries for arguments no function has": unusedEntries(routines),
      }).toEqual({
        "ID arguments with no table": [],
        "JSON arguments with no foreign ID and no reason": [],
        "tables with no row to protect": [],
        "values missing from a seeded row": [],
        "entries for arguments no function has": [],
      });
    });

    it("lists only functions that still exist", () => {
      const existing = new Set([...signedIn, ...anonymous].map(nameOf));

      expect(
        [...PUBLIC_BY_DESIGN.keys(), ...WRITES_BY_DESIGN.keys()].filter(
          (name) => !existing.has(name),
        ),
      ).toEqual([]);
    });

    it(
      "reaches a caller's own rows, so a refusal of a foreign ID means something",
      LONG,
      async () => {
        const reached = new Set<string>();
        const written = new Set<string>();

        for (const kind of [
          "staff",
          "operator",
          "donor",
          "missionary",
          "anon",
        ] as const) {
          const own = await ownRowsReached(kind);
          expect(own.reached.size, kind).toBeGreaterThanOrEqual(
            REACHED_AT_LEAST[kind],
          );

          for (const name of own.reached) {
            reached.add(name);
          }

          for (const name of own.written) {
            written.add(name);
          }
        }

        expect(reached.size).toBeGreaterThanOrEqual(FUNCTIONS_REACHED_AT_LEAST);
        expect(written.size).toBeGreaterThanOrEqual(
          FUNCTIONS_WRITTEN_THROUGH_AT_LEAST,
        );
      },
    );

    it.each(["staff", "operator", "donor", "missionary"] as const)(
      "gives neither organization's %s anything of the other's",
      LONG,
      async (kind) => {
        const { north, south } = sweep.organizations;

        expect({
          "north against south": (await foreignRows(kind, north, south))
            .problems,
          "south against north": (await foreignRows(kind, south, north))
            .problems,
        }).toEqual({ "north against south": [], "south against north": [] });
      },
    );

    it(
      "gives a visitor who is not signed in only what the public list allows",
      LONG,
      async () => {
        const { north, south } = sweep.organizations;
        const first = await foreignRows("anon", north, south);
        const second = await foreignRows("anon", south, north);

        expect([...first.problems, ...second.problems]).toEqual([]);
        expect([...first.excused].sort()).toEqual(
          [...PUBLIC_BY_DESIGN.keys()].sort(),
        );
      },
    );
  },
);
