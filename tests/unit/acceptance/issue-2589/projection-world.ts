import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import type { NextResponse } from "next/server";
import { z } from "zod";

import { createImportHandlers } from "../../../../packages/api/src/admin/imports-migration/import-handlers";
import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import {
  listAnswer,
  wantedIn,
} from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import type { PeopleCorrection } from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import {
  reversalAnswer,
  reversalItemsAnswer,
} from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import type {
  FamilyRoutes,
  ReversalReason,
} from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import type {
  RecordFamily,
  ReversalBucket,
} from "../../../../packages/api/src/admin/imports-migration/reversal-groups";
import type {
  ReversalAction,
  ReversalTarget,
} from "../../../../packages/api/src/admin/imports-migration/reversal-words";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReversal } from "../../../../packages/api/src/identity/tenant-guard";
import type { ReviewPerson } from "../../../../packages/api/src/identity/tenant-guard";
import { clientOf } from "../issue-2547/harness";
import { memoryWorld } from "../issue-2547/memory-world";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { ownerDoubles } from "../issue-2557/harness";
import { WORKING_OWNERS, WORKING_ROUTES } from "./owners";

export const NOW = new Date("2027-03-04T09:00:00.000Z");
export const DEADLINE = "2027-03-31T22:00:00.000000Z";
export const ZONE = "Asia/Bangkok";

const refusalSchema = z.object({
  safeOutcome: z.object({ code: z.string(), nextStep: z.string() }),
});

const people: PeopleCorrection = {
  ...WORKING_OWNERS.people,
  inspect: async () =>
    await Promise.reject(new Error("A read asked about the changes")),
};

export type ItemFilters = Readonly<Record<string, string>>;

export interface Stored {
  readonly bucket: ReversalBucket;
  readonly family: RecordFamily;
  readonly reason: ReversalReason;
  readonly action?: ReversalAction;
  readonly empties?: boolean;
  readonly target?: ReversalTarget;
  readonly record?: string;
  readonly field?: string;
  readonly item?: string;
  readonly parent?: string;
}

export const restored = (
  record: string,
  changes: Partial<Stored> = {},
): Stored => ({
  bucket: "now",
  family: "people",
  reason: "last_write",
  action: "restore",
  target: "field",
  field: "last_name",
  record,
  ...changes,
});

export const kept = (
  record: string,
  reason: ReversalReason,
  changes: Partial<Stored> = {},
): Stored => ({
  bucket: "stays",
  family: "people",
  reason,
  target: "field",
  field: "last_name",
  record,
  ...changes,
});

export const owned = (
  family: RecordFamily,
  reason: ReversalReason,
  item: string,
  bucket: ReversalBucket = "owner",
): Stored => ({ bucket, family, reason, item });

const lineOf = (
  {
    bucket,
    family,
    reason,
    action,
    empties = false,
    target,
    record,
    field,
    item,
    parent,
  }: Stored,
  key: string,
  index: number,
) => ({
  page_key: key,
  item_no: index + 1,
  bucket,
  family,
  reason,
  action: action ?? null,
  empties,
  covered: 1,
  target: target ?? null,
  kind: null,
  record_id: record ?? null,
  field_key: field ?? null,
  item_id: item ?? null,
  parent_id: parent ?? null,
  row_number: record === undefined ? null : index + 1,
  before_state: null,
});

const askedSchema = z.object({
  p_version: z.number(),
  p_bucket: z.string().nullable(),
  p_family: z.string().nullable(),
  p_reason: z.string().nullable(),
  p_after_page_key: z.string().nullable(),
  p_limit: z.number(),
});

export function projectionWorld({
  hasPeople = true,
  routes = WORKING_ROUTES,
  importId = randomUUID(),
  tenantId: givenTenant,
  deadline = DEADLINE,
}: {
  hasPeople?: boolean;
  routes?: FamilyRoutes;
  importId?: string;
  tenantId?: string;
  deadline?: string;
} = {}) {
  const work = memoryWorld();
  const tenantId = givenTenant ?? work.A;
  const personId = identifier(randomUUID());
  const reversalId = randomUUID();
  const assignment = { assignmentId: randomUUID(), userId: randomUUID() };
  const permissions = dataToolsModule({ ownerGroups: {}, now: NOW });
  const doubles = ownerDoubles();
  const calls: { readonly name: string; readonly args: JsonObject }[] = [];

  let lines: readonly ReturnType<typeof lineOf>[] = [];
  let current = 1;

  const state = {
    hidden: false,
    isOn: true,
    list: [] as readonly string[],
    attempt: undefined as JsonObject | undefined,
    imported: {} as JsonObject,
    record: {} as JsonObject,
    failing: undefined as string | undefined,
    answers: new Map<string, Json>(),
  };

  const itemsAsked = (args: JsonObject): Json => {
    const asked = askedSchema.parse(args);

    if (asked.p_version !== state.attempt?.version) {
      return { outcome: "changed_elsewhere", tenant_id: tenantId };
    }

    const start =
      lines.findIndex(({ page_key: key }) => key === asked.p_after_page_key) +
      1;

    const found = lines
      .slice(start)
      .filter(
        ({ bucket, family, reason }) =>
          (asked.p_bucket ?? bucket) === bucket &&
          (asked.p_family ?? family) === family &&
          (asked.p_reason ?? reason) === reason,
      );

    const page = found.slice(0, asked.p_limit);

    return {
      outcome: "found",
      tenant_id: tenantId,
      version: asked.p_version,
      next: found.length > page.length ? (page.at(-1)?.page_key ?? null) : null,
      items: page,
    };
  };

  const answerTo = (name: string, args: JsonObject): Json => {
    const scripted = state.answers.get(name);

    if (scripted !== undefined) {
      return scripted;
    }

    switch (name) {
      case "read_import_reversals": {
        return {
          outcome: "found",
          tenant_id: tenantId,
          reversals: state.attempt === undefined ? [] : [state.attempt],
        };
      }

      case "read_reversal_items": {
        return itemsAsked(args);
      }

      case "prepare_import_reversal": {
        state.attempt = {
          import_id: importId,
          reversal_id: reversalId,
          state: "preparing",
          version: 1,
          deadline,
          expires_at: null,
          abandon_code: null,
          closed: null,
          counts: null,
          steps: [],
        };

        return {
          outcome: "preparing",
          tenant_id: tenantId,
          reversal_id: reversalId,
          version: 1,
          request_id: randomUUID(),
        };
      }

      case "read_data_import": {
        return {
          outcome: "found",
          import: {
            tenant_id: tenantId,
            kind: "people_import",
            status: "done",
            revision: 7,
            confirmed_at: "2027-03-01T22:00:00.000000Z",
            file_name: "secret-donors.csv",
            ...state.record,
          },
          reversal_deadline: DEADLINE,
          time_zone: ZONE,
          ...state.imported,
        };
      }

      case "read_data_imports": {
        return {
          outcome: "found",
          tenant_id: tenantId,
          time_zone: ZONE,
          any: true,
          total: state.list.length,
          page: 1,
          kinds: ["people_import"],
          statuses: ["done"],
          people: [],
          imports: state.list.map((id) => ({
            id,
            kind: "people_import",
            name: "People import",
            status: "done",
            started_by_name: null,
            created_at: "2027-03-01T22:00:00Z",
            row_count: 2,
            outcomes: null,
            reversal_deadline: DEADLINE,
          })),
        };
      }

      default: {
        return {
          tenant_id: tenantId,
          switches: [],
          reversal_everywhere: { is_on: state.isOn, revision: 1 },
        };
      }
    }
  };

  const client = clientOf({
    ...work,
    rpc: async (name, args) => {
      calls.push({ name, args });

      return await Promise.resolve(
        state.failing === name
          ? { code: "XX000", message: "The database failed." }
          : { data: answerTo(name, args) },
      );
    },
  });

  const ports = {
    people: hasPeople ? people : undefined,
    owners: doubles.owners,
    routes,
    access: permissions.ports,
    openReversal: (person: ReviewPerson) => openImportReversal(person, client),
  };

  const handlers = createImportHandlers({
    ...ports,
    hidesValues: async () => await Promise.resolve(state.hidden),
    later: () => {
      throw new Error("A read started a job");
    },
  });

  const subject = { tenantId: identifier(tenantId), personId };
  const said: string[] = [];

  const asked = (address: string) => ({
    subject,
    assignment,
    client,
    request: new NextRequest(
      `http://localhost/api/admin/data-tools/imports/${address}`,
    ),
  });

  const read = async <Schema extends z.ZodType>(
    schema: Schema,
    answer: Promise<NextResponse>,
  ): Promise<z.output<Schema>> => {
    const response = await answer;

    if (response.headers.get("cache-control") !== "no-store") {
      throw new Error("This answer may be cached");
    }

    const text = await response.text();
    said.push(text);

    return schema.parse(JSON.parse(text));
  };

  return {
    ...doubles,
    ports,
    tenantId,
    personId,
    importId,
    reversalId,
    assignment,
    permissions,
    calls,
    said,
    state,
    grant: (...keys: Parameters<typeof permissions.grant>[1][]) => {
      for (const key of keys) {
        permissions.grant(personId, key, { tenantId });
      }
    },
    prepared: (
      items: readonly Stored[] = [],
      changes: JsonObject = {},
      version = 2,
    ) => {
      current = version;
      lines = items.map((item, index) => lineOf(item, randomUUID(), index));

      const among = (bucket: ReversalBucket) =>
        items.filter((item) => item.bucket === bucket).length;

      state.attempt = {
        import_id: importId,
        reversal_id: reversalId,
        state: "prepared",
        version,
        deadline,
        expires_at: "2027-03-05T09:00:00.000000Z",
        abandon_code: null,
        closed: null,
        counts: {
          total: items.length,
          ready: among("now"),
          owner: among("owner"),
          stays: among("stays"),
          empties: items.filter(({ empties }) => empties).length,
        },
        steps: [
          {
            seq: 1,
            step: "prepare",
            at: "2027-03-04T08:00:00.000000Z",
            actor_id: assignment.userId,
            cause: null,
          },
        ],
        ...changes,
      };
    },
    summary: async (id: string = importId) =>
      await read(reversalAnswer, handlers.reversal(asked(`${id}/reversal`))),
    items: async (query: ItemFilters = {}, id: string = importId) =>
      await read(
        reversalItemsAnswer,
        handlers.reversalItems(
          asked(
            `${id}/reversal/items?${new URLSearchParams({
              reversalId,
              version: `${current}`,
              ...query,
            })}`,
          ),
        ),
      ),
    list: async () =>
      listAnswer.parse(
        await createImportsList(ports).read(
          { subject, client, assignment },
          wantedIn(new URLSearchParams()),
        ),
      ).imports,
  };
}

export type ProjectionWorld = ReturnType<typeof projectionWorld>;

export const refusedAs = async <Answer>(
  answer: Promise<Answer>,
): Promise<string | undefined> => {
  const [settled] = await Promise.allSettled([answer]);

  return settled.status === "rejected"
    ? refusalSchema.parse(settled.reason).safeOutcome.code
    : undefined;
};
