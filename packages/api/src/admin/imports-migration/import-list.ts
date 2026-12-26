import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { createDataToolsAccess } from "./data-tools-access";
import type { ImportCaller, ImportCommandPorts } from "./import-commands";
import { LISTED_KINDS } from "./import-list-answer";
import type { ListAnswer, ListWanted } from "./import-list-answer";
import {
  LIST_WORDS,
  LISTED_KIND_WORDS,
  momentIn,
  OTHER_OUTCOME_WORDS,
  OUTCOME_WORDS,
  statusLabel,
} from "./import-list-words";
import { createImportQueries } from "./import-queries";
import { answered } from "./import-records";
import { STATUS_WORDS } from "./import-words";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

const count = z.int().nonnegative();
const kind = z.enum(LISTED_KINDS);

const listedSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  time_zone: z.string(),
  any: z.boolean(),
  total: count,
  page: z.int().positive(),
  kinds: z.array(kind),
  statuses: z.array(z.string()),
  people: z.array(z.object({ id: z.guid(), name: z.string().nullable() })),
  imports: z.array(
    z.object({
      id: z.guid(),
      kind,
      name: z.string(),
      status: z.string(),
      started_by_name: z.string().nullable(),
      created_at: z.string(),
      row_count: count.nullable(),
      outcomes: z.record(z.string(), count).nullable(),
      reversal_deadline: z.string().nullable(),
    }),
  ),
});

type Listed = z.output<typeof listedSchema>;

const rowOf = (
  row: Listed["imports"][number],
  timeZone: string,
): ListAnswer["imports"][number] => ({
  id: row.id,
  name: row.name,
  kind: { code: row.kind, label: LISTED_KIND_WORDS[row.kind] },
  status: { code: row.status, label: statusLabel(row.status) },
  startedBy: row.started_by_name ?? LIST_WORDS.noStarterName,
  when: momentIn(row.created_at, timeZone),
  rows: row.row_count,
  outcomes: [
    ...OUTCOME_WORDS.flatMap(([code, label]) => {
      const counted = row.outcomes?.[code];

      return counted === undefined ? [] : [{ code, label, count: counted }];
    }),
    ...OTHER_OUTCOME_WORDS.flatMap(([code, label]) => {
      const counted = row.outcomes?.[code] ?? 0;

      return counted === 0 ? [] : [{ code, label, count: counted }];
    }),
  ],
  reversalDeadline:
    row.reversal_deadline === null
      ? null
      : momentIn(row.reversal_deadline, timeZone),
});

const filtersOf = (
  { kinds, statuses, people }: Listed,
  wanted: ListWanted,
): ListAnswer["filters"] => ({
  kinds: LISTED_KINDS.filter(
    (each) => kinds.includes(each) || each === wanted.kind,
  ).map((value) => ({ value, label: LISTED_KIND_WORDS[value] })),
  statuses: Object.entries(STATUS_WORDS)
    .filter(([code]) => statuses.includes(code) || code === wanted.status)
    .map(([value, label]) => ({ value, label })),
  people: people.map(({ id, name }) => ({
    value: id,
    label: name ?? LIST_WORDS.noStarterName,
  })),
});

export function createImportsList(ports: ImportCommandPorts = {}) {
  const { decide } = createDataToolsAccess(ports.access);
  const queries = createImportQueries(ports);

  return {
    async read(
      caller: ImportCaller,
      wanted: ListWanted,
    ): Promise<ListAnswer | Refused> {
      const { subject, client } = caller;
      const decision = await decide(subject, { key: "imports.view" });

      if (!decision.allowed) {
        return refuse(
          decision.reason === "not_held"
            ? "access_refused"
            : "temporarily_unavailable",
        );
      }

      const [listed, offered] = await Promise.all([
        client.rpc(
          "read_data_imports",
          rpcArgs("read_data_imports", {
            p_tenant_id: subject.tenantId,
            p_needs_attention: wanted.attention !== null,
            p_kind: wanted.kind,
            p_status: wanted.status,
            p_started_by: wanted.person,
            p_from: wanted.from,
            p_to: wanted.to,
            p_page: wanted.page,
            p_page_size: wanted.size,
          }),
        ),
        queries.offeredKinds(caller),
      ]);

      const found = answered(listedSchema, listed);

      if (found.outcome === "refused") {
        return found;
      }

      if (found.tenant_id !== subject.tenantId) {
        return refuse("unexpected_failure");
      }

      if ("outcome" in offered) {
        return offered;
      }

      return {
        any: found.any,
        total: found.total,
        page: found.page,
        pageSize: wanted.size,
        imports: found.imports.map((row) => rowOf(row, found.time_zone)),
        filters: filtersOf(found, wanted),
        offered: offered.map((each) => ({ ...each })),
      };
    },
  };
}
