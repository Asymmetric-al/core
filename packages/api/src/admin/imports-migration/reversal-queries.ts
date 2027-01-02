import { createHash } from "node:crypto";

import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReversal } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import type { AccessSubject } from "./data-tools-access";
import { refusedBy } from "./import-commands";
import type { ImportCommandPorts, ReviewCaller } from "./import-commands";
import { LIVE_IMPORT_OWNERS } from "./import-owners";
import type { RecordSight } from "./import-owners";
import { OUTCOMES } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import { LIVE_PEOPLE_CORRECTION } from "./people-reversal";
import { readSights } from "./record-sight";
import type {
  ReversalAnswer,
  ReversalItem,
  SecondLabel,
} from "./reversal-answers";
import type { ReversalCommandPorts } from "./reversal-commands";
import { LIVE_FAMILY_ROUTES, REVERSAL_REASONS } from "./reversal-families";
import type { FamilyRoutes } from "./reversal-families";
import { RECORD_FAMILIES, REVERSAL_BUCKETS } from "./reversal-groups";
import { readOwnerSights } from "./reversal-links";
import type { OwnedItem, OwnerSight } from "./reversal-links";
import { createReversalRecords } from "./reversal-records";
import type { ItemsWanted, StoredItem } from "./reversal-records";
import {
  ALIAS_DONE,
  ASK_TO_RESUME,
  standingOfItem,
} from "./reversal-run-words";
import type { ItemStanding } from "./reversal-run-words";
import {
  MADE_BY_PEOPLE_IMPORTS,
  nextPress,
  secondLabelOf,
  standingOf,
  summaryOf,
  wasSwitchedOff,
} from "./reversal-summary";
import {
  ALIAS_WORDS,
  familyWords,
  ownerLinkWords,
  TARGET_WORDS,
} from "./reversal-words";
import { ROWS_AT_ONCE } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { checkImportReversal, staffSwitchReader } from "./switch-state";

const ITEMS_ON_A_PAGE = 50;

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
  { isDone, shown }: ItemStanding,
  sights: readonly RecordSight[],
  labels: ReadonlyMap<string, string>,
  wanted: ItemsWanted,
): ReversalItem | undefined {
  const { target, field_key: field } = item;
  const [first] = sights;

  if (first?.sight === "alias" && sights.length === 1 && !isFiltered(wanted)) {
    return {
      ...shown,
      record: first.alias,
      change: shown.group,
      ...(isDone ? ALIAS_DONE : ALIAS_WORDS[shown.bucket]),
      link: null,
      tryAgain: false,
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
    ...shown,
    record: first.label,
    change: labels.get(field ?? "") ?? TARGET_WORDS[target],
    link: null,
    tryAgain: false,
  };
}

function ownedItem(
  { bucket, family }: StoredItem,
  { shown }: ItemStanding,
  sight: OwnerSight,
): ReversalItem | undefined {
  if (
    sight.sight === "hidden" ||
    (sight.sight === "unknown" && bucket !== "owner")
  ) {
    return undefined;
  }

  return {
    ...shown,
    record: null,
    change: familyWords(family),
    link:
      sight.sight === "seen"
        ? { label: ownerLinkWords(family), path: sight.path }
        : null,
    tryAgain: sight.sight === "unknown",
  };
}

const keptItem = (
  { family }: StoredItem,
  { shown }: ItemStanding,
): ReversalItem => ({
  ...shown,
  record: null,
  change: familyWords(family),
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

  const switchedOff = async ({
    subject,
    client,
  }: ReviewCaller): Promise<OutcomeCode | undefined> => {
    const isOn = await checkImportReversal(
      staffSwitchReader(client),
      subject.tenantId,
    );

    return isOn.on ? undefined : isOn.code;
  };

  const barrierTo = (
    { reverse }: Rights,
    off: OutcomeCode | undefined,
  ): string | undefined => {
    if (!reverse) {
      return ASK_TO_RESUME;
    }

    if (people === undefined) {
      return OUTCOMES.temporarily_unavailable.nextStep;
    }

    return off === undefined ? undefined : OUTCOMES[off].nextStep;
  };

  const showItems = async (
    { subject }: ReviewCaller,
    items: readonly StoredItem[],
    wanted: ItemsWanted,
    isConfirmed: boolean,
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
      const standing = standingOfItem(item, isConfirmed);

      if (isAboutPeople(item)) {
        return personItem(
          item,
          standing,
          recordsIn(item).map(
            (id): RecordSight => sights.get(id ?? "") ?? { sight: "hidden" },
          ),
          labels,
          wanted,
        );
      }

      const owned = ownedAs(item);

      if (owned !== undefined) {
        return ownedItem(item, standing, ownerSight(owned));
      }

      return pathOf(item) === "none" ? keptItem(item, standing) : undefined;
    });
  };

  return {
    isConnected: people !== undefined,

    async summary(
      caller: ReviewCaller,
      importId: string,
      { hidden }: { readonly hidden: boolean },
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

      const found = await recordsFor(caller).read([importId]);

      if (found.outcome === "refused") {
        return found;
      }

      const [opened] = found.imports;
      const [stored] = found.reversals;

      if (opened === undefined) {
        return refuse("unexpected_failure");
      }

      const now = access?.now() ?? new Date();

      const standing = standingOf(
        stored,
        opened.deadline !== null && new Date(opened.deadline) <= now,
      );

      const press = nextPress(standing, opened, stored, now);

      const isPossible =
        press !== undefined && rights.reverse && people !== undefined;

      const off =
        isPossible || wasSwitchedOff(standing)
          ? await switchedOff(caller)
          : undefined;

      const barrier = press === undefined ? undefined : barrierTo(rights, off);

      return {
        outcome: "found",
        shown: summaryOf({
          stored,
          opened,
          standing,
          viewer: { userId: caller.assignment.userId, hidden },
          isConnected: people !== undefined,
          mayFollow: rights.reverse || rights.prepare,
          mayStop: rights.reverse,
          press: barrier === undefined ? press : undefined,
          barrier,
          off,
          timeZone: found.time_zone,
          now,
          routes,
        }),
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

        const shown = await showItems(
          caller,
          page.items,
          wanted,
          page.confirmed,
        );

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

    async labels(
      caller: ReviewCaller,
      importIds: readonly string[],
    ): Promise<ReadonlyMap<string, SecondLabel>> {
      if (people === undefined || importIds.length === 0) {
        return new Map();
      }

      const found = await recordsFor(caller).read(importIds);

      return new Map(
        found.outcome === "refused"
          ? []
          : found.reversals.flatMap((stored) => {
              const label = secondLabelOf(standingOf(stored, false));

              return label === null ? [] : [[stored.import_id, label] as const];
            }),
      );
    },
  };
}
