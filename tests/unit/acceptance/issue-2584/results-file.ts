import type { ActiveAssignment } from "@asym/auth/principal";
import type { JsonObject } from "@asym/database/types";

import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { loadFieldPolicies } from "../../../../packages/api/src/field-policies/reader";
import type { RecordSight } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { RESULTS_RECORD } from "../../../../packages/api/src/admin/imports-migration/results-record";
import type { ImportsOperationContext } from "../../../../packages/api/src/admin/imports-migration/with-imports-operation";
import type { Stage, World } from "../issue-2557/harness";
import {
  auditOf,
  bytesOf,
  sheetIn,
} from "../issue-2567/after-confirm-scenarios";
import { idOf } from "../issue-2568/known-people";
import type { knownPeople } from "../issue-2568/known-people";
import { csvIn } from "./file-parts";
import type { PolicyRow } from "./file-parts";

export const policiesFrom = async (rows: readonly PolicyRow[]) =>
  await loadFieldPolicies({
    sessionClient: createFakeSupabaseClient(
      async () => await Promise.resolve(Response.json(rows)),
    ),
    ...RESULTS_RECORD,
  });

export const exporterOf = ({
  subject,
  assignment,
}: ReturnType<Stage["caller"]>): ActiveAssignment => ({
  ...assignment,
  tenantId: subject.tenantId,
  revision: "2026-11-01T00:00:00Z",
  membershipRole: "staff",
  staffRole: "finance",
  isTenantAdmin: false,
});

export interface AskedResults {
  readonly caller?: ReturnType<Stage["caller"]>;
  readonly changes?: JsonObject;
  readonly policies?: readonly PolicyRow[];
  readonly exporter?: Partial<ActiveAssignment>;
  readonly audit?: ImportsOperationContext["audit"];
  readonly signal?: AbortSignal;
}

export type ReadPolicies = () => Promise<readonly PolicyRow[]>;

export function resultsOf(world: World, readPolicies: ReadPolicies) {
  const ask = async (
    s: Stage,
    importId: string,
    {
      caller = s.caller(),
      changes = {},
      policies,
      exporter,
      audit,
      signal,
    }: AskedResults,
  ) =>
    await s.commands.downloadResults(
      caller,
      { importId, planRevision: 1, form: "csv", ...changes },
      {
        assignment: { ...exporterOf(caller), ...exporter },
        audit: audit ?? auditOf(world, caller.assignment),
        policies: async () =>
          await policiesFrom(policies ?? (await readPolicies())),
      },
      signal,
    );

  const opened = async (s: Stage, importId: string, how: AskedResults = {}) => {
    const answer = await ask(s, importId, how);

    if (answer.outcome === "refused") {
      throw new Error(answer.code);
    }

    return answer.stream;
  };

  const bytes = async (s: Stage, importId: string, how: AskedResults = {}) =>
    await bytesOf(await opened(s, importId, how));

  return {
    ask: async (s: Stage, importId: string, how: AskedResults = {}) =>
      await ask(s, importId, how),
    opened,
    bytes,
    csv: async (s: Stage, importId: string, how: AskedResults = {}) =>
      csvIn(await bytes(s, importId, how)),
    sheet: async (
      s: Stage,
      importId: string,
      { changes = {}, ...how }: AskedResults = {},
    ) =>
      sheetIn(
        await bytes(s, importId, {
          ...how,
          changes: { ...changes, form: "xlsx" },
        }),
      ),
  };
}

type Seen = Extract<RecordSight, { sight: "seen" }>;

export type SightChange = Partial<Seen> | "hidden";

export function sightsOf(s: Stage, people: ReturnType<typeof knownPeople>) {
  const changed = new Map<string, SightChange>();
  const { sight } = s.answers;

  const labelOf = (id: string) =>
    s.crm.personOf(id).fields.get("first_name")?.value;

  s.answers.sight = (id, viewer) => {
    const known = sight?.(id, viewer) ?? { sight: "hidden" };
    const change = changed.get(id);

    if (change === "hidden" || known.sight !== "seen") {
      return { sight: "hidden" };
    }

    return {
      ...known,
      label: labelOf(id) ?? known.label,
      restricted: false,
      ...change,
    };
  };

  return {
    know: (name: string, values: Readonly<Record<string, string>> = {}) => {
      people.know(name, values);
      s.crm.personOf(idOf(name)).fields.set("first_name", {
        value: name,
        changedIn: 1,
      });
    },
    set: (id: string, change: SightChange | undefined) => {
      if (change === undefined) {
        changed.delete(id);
      } else {
        changed.set(id, change);
      }
    },
  };
}
