import { createHash } from "node:crypto";

import { rpcArgs } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReversal } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import type { AccessSubject } from "./data-tools-access";
import { refusedBy } from "./import-commands";
import type { ImportCommandPorts, ReviewCaller } from "./import-commands";
import { LIVE_IMPORT_OWNERS } from "./import-owners";
import type { RecordSight } from "./import-owners";
import { answered } from "./import-records";
import { reversalMoment } from "./import-words";
import { LIVE_PEOPLE_CORRECTION } from "./people-reversal";
import { readSights } from "./record-sight";
import type { ReversalAnswer, ReversalItem } from "./reversal-answers";
import type { ReversalCommandPorts } from "./reversal-commands";
import {
  LIVE_FAMILY_ROUTES,
  reasonsIn,
  REVERSAL_REASONS,
} from "./reversal-families";
import { RECORD_FAMILIES, REVERSAL_BUCKETS } from "./reversal-groups";
import type { FamilyRoutes } from "./reversal-families";
import type { RecordFamily } from "./reversal-groups";
import { readOwnerSights } from "./reversal-links";
import type { OwnedItem, OwnerSight } from "./reversal-links";
import { createReversalRecords } from "./reversal-records";
import type {
  ItemsWanted,
  StoredItem,
  StoredReversal,
} from "./reversal-records";
import {
  ALIAS_WORDS,
  BUCKET_WORDS,
  canPrepareAgain,
  closedWords,
  CONFIRMED_ALREADY,
  familyWords,
  happensWords,
  ownerLinkWords,
  reasonWords,
  REVERSAL_WORDS,
  stepWords,
  TARGET_WORDS,
} from "./reversal-words";
import type { ClosedCode } from "./reversal-words";
import { ROWS_AT_ONCE } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { checkImportReversal, staffSwitchReader } from "./switch-state";

const ITEMS_ON_A_PAGE = 50;

const MADE_BY_PEOPLE_IMPORTS: ReadonlySet<RecordFamily> = new Set([
  "people",
  "protections",
]);

const STILL_WRITING: ReadonlySet<string> = new Set([
  "waiting_to_start",
  "importing",
  "stopping",
]);

const itemsRequest = z.strictObject({
  importId: z.guid(),
  reversalId: z.guid(),
  version: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  bucket: z.enum(REVERSAL_BUCKETS).nullable().default(null),
  family: z.enum(RECORD_FAMILIES).nullable().default(null),
  reason: z
    .enum([...REVERSAL_REASONS])
    .nullable()
    .default(null),
  after: z.string().nullable().default(null),
});

const importSchema = z.object({
  outcome: z.literal("found"),
  import: z.object({
    tenant_id: z.guid(),
    kind: z.string(),
    status: z.string(),
    revision: z.int().positive(),
    confirmed_at: z.string().nullable(),
  }),
  reversal_deadline: z.string().nullable(),
  time_zone: z.string(),
});

type OpenedImport = z.output<typeof importSchema>;

export interface ReversalQueryPorts extends ReversalCommandPorts {
  readonly owners?: ImportCommandPorts["owners"];
  readonly routes?: FamilyRoutes;
}

interface Rights {
  readonly outcome: "held";
  readonly reverse: boolean;
  readonly prepare: boolean;
  readonly view: boolean;
}

export interface ItemsPage {
  readonly outcome: "found";
  readonly items: readonly ReversalItem[];
  readonly next: string | null;
}

type Standing =
  | { readonly state: Exclude<ReversalAnswer["state"], "closed"> }
  | { readonly state: "closed"; readonly code: ClosedCode };

function standingOf(
  stored: StoredReversal | undefined,
  isWindowOver: boolean,
): Standing {
  if (stored === undefined) {
    return isWindowOver
      ? { state: "closed", code: "window_closed" }
      : { state: "none" };
  }

  switch (stored.state) {
    case "preparing":
    case "prepared":
    case "expired": {
      const code =
        stored.abandon_code ??
        stored.closed ??
        (stored.state === "expired" ? "expired" : null);

      if (code === null) {
        return {
          state: stored.state === "prepared" ? "prepared" : "preparing",
        };
      }

      return { state: "closed", code: isWindowOver ? "window_closed" : code };
    }

    case "running":
    case "stopping":
    case "stopped":
    case "failed":
    case "finished":
    case "finished_left": {
      return { state: "confirmed" };
    }

    default: {
      return stored.state satisfies never;
    }
  }
}

const labelOf = (state: Standing["state"]): string | null => {
  if (state === "prepared") {
    return REVERSAL_WORDS.prepared;
  }

  return state === "preparing" ? REVERSAL_WORDS.preparing : null;
};

type Counts = NonNullable<StoredReversal["counts"]>;

function countsOf(
  { total, empties, ...groups }: Counts,
  routes: FamilyRoutes,
): NonNullable<ReversalAnswer["counts"]> {
  return {
    total,
    empties,
    groups: REVERSAL_BUCKETS.map((bucket) => {
      const count = bucket === "now" ? groups.ready : groups[bucket];

      const placed = RECORD_FAMILIES.filter((family) =>
        routes.get(family)?.buckets.includes(bucket),
      );

      const made = placed.filter((family) =>
        MADE_BY_PEOPLE_IMPORTS.has(family),
      );

      const countIn = (family: RecordFamily) => {
        if (count === 0 || !made.includes(family)) {
          return 0;
        }

        return made.length === 1 ? count : null;
      };

      return {
        bucket,
        label: BUCKET_WORDS[bucket],
        count,
        families: placed.map((family) => ({
          family,
          label: familyWords(family),
          count: countIn(family),
          reasons: reasonsIn(family, bucket).map((reason) => ({
            reason,
            label: reasonWords(reason),
          })),
        })),
      };
    }),
  };
}

const keyOf = (
  { tenantId, personId }: AccessSubject,
  wanted: ItemsWanted,
  pageKey: string,
): string => {
  const { importId, reversalId, version, bucket, family, reason } = wanted;

  const bound = createHash("sha256")
    .update(
      JSON.stringify([
        tenantId,
        personId,
        importId,
        reversalId,
        version,
        bucket,
        family,
        reason,
        pageKey,
      ]),
    )
    .digest("base64url");

  return `${pageKey}.${bound}`;
};

function pageKeyIn(
  subject: AccessSubject,
  wanted: ItemsWanted,
  after: string,
): string | undefined {
  const [pageKey = ""] = after.split(".", 1);

  return z.guid().safeParse(pageKey).success &&
    keyOf(subject, wanted, pageKey) === after
    ? pageKey
    : undefined;
}

const recordsIn = ({
  target,
  record_id: record,
  item_id: item,
  parent_id: parent,
}: StoredItem): readonly (string | null)[] => {
  if (target === "link") {
    return [record, parent];
  }

  return target === "household" ? [record, item] : [record];
};

const isFiltered = ({ family, reason }: ItemsWanted) =>
  family !== null || reason !== null;

function personItem(
  item: StoredItem,
  sights: readonly RecordSight[],
  labels: ReadonlyMap<string, string>,
  wanted: ItemsWanted,
): ReversalItem | undefined {
  const { bucket, action, empties, reason, target, field_key: field } = item;
  const [first] = sights;
  const base = { bucket, link: null, tryAgain: false };

  if (first?.sight === "alias" && sights.length === 1 && !isFiltered(wanted)) {
    return {
      ...base,
      record: first.alias,
      change: BUCKET_WORDS[bucket],
      ...ALIAS_WORDS[bucket],
    };
  }

  if (
    first?.sight !== "seen" ||
    target === null ||
    !sights.every((each) => each.sight === "seen" && each.restricted !== true)
  ) {
    return undefined;
  }

  return {
    ...base,
    record: first.label,
    change: labels.get(field ?? "") ?? TARGET_WORDS[target],
    happens: happensWords(bucket, action, empties),
    reason: reasonWords(reason),
  };
}

function ownedItem(
  { bucket, family, action, empties, reason }: StoredItem,
  sight: OwnerSight,
): ReversalItem | undefined {
  if (
    sight.sight === "hidden" ||
    (sight.sight === "unknown" && bucket !== "owner")
  ) {
    return undefined;
  }

  return {
    bucket,
    record: null,
    change: familyWords(family),
    happens: happensWords(bucket, action, empties),
    reason: reasonWords(reason),
    link:
      sight.sight === "seen"
        ? { label: ownerLinkWords(family), path: sight.path }
        : null,
    tryAgain: sight.sight === "unknown",
  };
}

const keptItem = ({
  bucket,
  family,
  action,
  empties,
  reason,
}: StoredItem): ReversalItem => ({
  bucket,
  record: null,
  change: familyWords(family),
  happens: happensWords(bucket, action, empties),
  reason: reasonWords(reason),
  link: null,
  tryAgain: false,
});

export function createReversalQueries({
  people = LIVE_PEOPLE_CORRECTION,
  owners = LIVE_IMPORT_OWNERS,
  access,
  openReversal = openImportReversal,
  routes = LIVE_FAMILY_ROUTES,
}: ReversalQueryPorts = {}) {
  const { decide } = createDataToolsAccess(access);

  const recordsFor = ({ subject, assignment }: ReviewCaller) =>
    createReversalRecords(openReversal(assignment), subject.tenantId);

  const rightsOf = async (
    subject: AccessSubject,
  ): Promise<Rights | Refused> => {
    const denied = await Promise.all(
      (["imports.reverse", "imports.prepare", "imports.view"] as const).map(
        async (key) => refusedBy(await decide(subject, { key })),
      ),
    );

    const unread = denied.find(
      (each) => each !== undefined && each.code !== "access_refused",
    );

    if (unread !== undefined) {
      return unread;
    }

    const [reverse, prepare, view] = denied.map((each) => each === undefined);

    return {
      outcome: "held",
      reverse: reverse === true,
      prepare: prepare === true,
      view: view === true,
    };
  };

  const readImport = async (
    { subject, client }: ReviewCaller,
    importId: string,
  ): Promise<OpenedImport | Refused> => {
    const found = answered(
      importSchema,
      await client.rpc(
        "read_data_import",
        rpcArgs("read_data_import", {
          p_tenant_id: subject.tenantId,
          p_import_id: importId,
        }),
      ),
    );

    return found.outcome === "found" &&
      found.import.tenant_id !== subject.tenantId
      ? refuse("unexpected_failure")
      : found;
  };

  const offersPrepare = async (
    { subject, client }: ReviewCaller,
    { reverse }: Rights,
    opened: OpenedImport | undefined,
    standing: Standing,
    now: Date,
  ): Promise<boolean> => {
    if (people === undefined || !reverse || opened === undefined) {
      return false;
    }

    const { reversal_deadline: deadline, import: record } = opened;

    const canStart =
      standing.state === "none" ||
      (standing.state === "closed" && canPrepareAgain(standing.code));

    return (
      canStart &&
      record.kind === "people_import" &&
      record.confirmed_at !== null &&
      !STILL_WRITING.has(record.status) &&
      deadline !== null &&
      new Date(deadline) > now &&
      (await checkImportReversal(staffSwitchReader(client), subject.tenantId))
        .on
    );
  };

  const problemOf = (
    standing: Standing,
    mayPrepare: boolean,
    deadline: string | null,
  ): ReversalAnswer["problem"] => {
    if (standing.state === "confirmed") {
      return { ...CONFIRMED_ALREADY };
    }

    return standing.state === "closed"
      ? closedWords(standing.code, { mayPrepare, deadline })
      : null;
  };

  const showItems = async (
    { subject }: ReviewCaller,
    items: readonly StoredItem[],
    wanted: ItemsWanted,
  ): Promise<readonly (ReversalItem | undefined)[]> => {
    const pathOf = ({ family }: StoredItem) => routes.get(family)?.path;

    const isAboutPeople = ({ family }: StoredItem) =>
      MADE_BY_PEOPLE_IMPORTS.has(family);

    const ownedAs = (item: StoredItem): OwnedItem | undefined =>
      item.item_id !== null &&
      (pathOf(item) === "plan" || pathOf(item) === "link")
        ? { family: item.family, reference: item.item_id }
        : undefined;

    const [sights, ownerSight, labels] = await Promise.all([
      readSights(
        owners,
        subject,
        items
          .filter(isAboutPeople)
          .flatMap(recordsIn)
          .map((id) => ({ record_id: id })),
      ),
      readOwnerSights(
        routes,
        subject,
        items.flatMap((item) => ownedAs(item) ?? []),
      ),
      owners === undefined || !items.some(({ field_key: field }) => field)
        ? new Map<string, string>()
        : owners
            .peopleFields(subject)
            .then(
              ({ fields }) =>
                new Map(fields.map(({ key, label }) => [key, label])),
            ),
    ]);

    return items.map((item) => {
      if (isAboutPeople(item)) {
        return personItem(
          item,
          recordsIn(item).map(
            (id): RecordSight => sights.get(id ?? "") ?? { sight: "hidden" },
          ),
          labels,
          wanted,
        );
      }

      const owned = ownedAs(item);

      if (owned !== undefined) {
        return ownedItem(item, ownerSight(owned));
      }

      return pathOf(item) === "none" ? keptItem(item) : undefined;
    });
  };

  return {
    isConnected: people !== undefined,

    async summary(
      caller: ReviewCaller,
      importId: string,
    ): Promise<
      { readonly outcome: "found"; readonly shown: ReversalAnswer } | Refused
    > {
      const rights = await rightsOf(caller.subject);

      if (rights.outcome === "refused") {
        return rights;
      }

      if (!rights.reverse && !rights.prepare && !rights.view) {
        return refuse("access_refused");
      }

      const [found, opened] = await Promise.all([
        recordsFor(caller).read([importId]),
        rights.prepare || rights.view
          ? readImport(caller, importId)
          : undefined,
      ]);

      if (found.outcome === "refused") {
        return found;
      }

      if (opened?.outcome === "refused") {
        return opened;
      }

      const [stored] = found.reversals;
      const now = access?.now() ?? new Date();
      const zone = opened?.time_zone ?? "UTC";

      const deadline = stored?.deadline ?? opened?.reversal_deadline ?? null;

      const standing = standingOf(
        stored,
        deadline !== null && new Date(deadline) <= now,
      );

      const mayPrepare = await offersPrepare(
        caller,
        rights,
        opened,
        standing,
        now,
      );

      const { state } = standing;
      const until = deadline === null ? null : reversalMoment(deadline, zone);
      const isPrepared = state === "prepared";

      return {
        outcome: "found",
        shown: {
          state,
          label: labelOf(state),
          problem: problemOf(standing, mayPrepare, until),
          reversalId: stored?.reversal_id ?? null,
          version: stored?.version ?? null,
          revision: opened?.import.revision ?? null,
          expires:
            isPrepared && stored?.expires_at
              ? reversalMoment(stored.expires_at, zone)
              : null,
          deadline: until,
          counts:
            isPrepared && stored?.counts
              ? countsOf(stored.counts, routes)
              : null,
          steps: (stored?.steps ?? []).flatMap(
            ({ step, at, actor_id: actor }) => {
              const label = stepWords(step);

              if (label === undefined) {
                return [];
              }

              const by =
                actor === caller.assignment.userId
                  ? REVERSAL_WORDS.byYou
                  : REVERSAL_WORDS.byColleague;

              return [
                {
                  label,
                  when: reversalMoment(at, zone),
                  by: step === "prepare" ? by : null,
                },
              ];
            },
          ),
          offers: {
            prepare: mayPrepare,
            items: isPrepared && (rights.reverse || rights.prepare),
          },
        },
      };
    },

    async items(
      caller: ReviewCaller,
      given: Json,
      { hidden }: { readonly hidden: boolean },
    ): Promise<ItemsPage | Refused> {
      const { subject } = caller;
      const rights = await rightsOf(subject);

      if (rights.outcome === "refused") {
        return rights;
      }

      if (!rights.reverse && !rights.prepare) {
        return refuse("access_refused");
      }

      const request = itemsRequest.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      const { after, ...wanted } = request.data;
      const records = recordsFor(caller);

      if (hidden) {
        const found = await records.read([wanted.importId]);

        return found.outcome === "refused"
          ? found
          : { outcome: "found", items: [], next: null };
      }

      let place = after === null ? null : pageKeyIn(subject, wanted, after);

      if (place === undefined) {
        return refuse("changed_elsewhere");
      }

      const visible: { readonly key: string; readonly item: ReversalItem }[] =
        [];

      let asked = ITEMS_ON_A_PAGE + 1;

      for (;;) {
        const page = await records.readItems(wanted, place, asked);

        if (page.outcome === "refused") {
          return page;
        }

        const shown = await showItems(caller, page.items, wanted);

        visible.push(
          ...page.items.flatMap(({ page_key: key }, index) => {
            const item = shown[index];

            return item === undefined ? [] : [{ key, item }];
          }),
        );

        if (visible.length > ITEMS_ON_A_PAGE || page.next === null) {
          break;
        }

        place = page.next;
        asked = ROWS_AT_ONCE;
      }

      const listed = visible.slice(0, ITEMS_ON_A_PAGE);
      const last = listed.at(-1);

      return {
        outcome: "found",
        items: listed.map(({ item }) => item),
        next:
          visible.length > ITEMS_ON_A_PAGE && last !== undefined
            ? keyOf(subject, wanted, last.key)
            : null,
      };
    },

    async prepared(
      caller: ReviewCaller,
      importIds: readonly string[],
    ): Promise<ReadonlySet<string>> {
      if (people === undefined || importIds.length === 0) {
        return new Set();
      }

      const found = await recordsFor(caller).read(importIds);

      return new Set(
        found.outcome === "refused"
          ? []
          : found.reversals.flatMap((stored) =>
              standingOf(stored, false).state === "prepared"
                ? [stored.import_id]
                : [],
            ),
      );
    },
  };
}
