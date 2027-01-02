import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import type { ReversalAnswer } from "@asym/api/admin/imports-migration/reversal-answers";
import {
  emptiesAgain,
  itemsIn,
  pageExpires,
  REVERSAL_WORDS,
} from "@asym/api/admin/imports-migration/reversal-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ReactNode } from "react";

import { useSight } from "./hidden-values";
import { refusalOf } from "./import-api";
import { Notice, Problem, TryAgain } from "./parts";
import { ReversalItems } from "./reversal-items";
import { canAskAgain, isSignedOut, isWithdrawn } from "./polling";
import { ReversalPress, useReversalPress } from "./reversal-press";
import {
  hasNothingToReverse,
  isAtWork,
  momentOf,
  preparationOf,
  ReversalDeadline,
  ReversalStanding,
  sayingOf,
} from "./reversal-standing";
import { PLAIN_TABLE } from "./row-values";
import { readReversalAgain, useFollowedReversal } from "./use-reversal";
import type { FollowedReversal } from "./use-reversal";

import { runDetached } from "@/lib/detached";

type Counted = NonNullable<ReversalAnswer["counts"]>;

type Group = Counted["groups"][number];

type Family = Group["families"][number];

const countOf = ({ count }: Family) =>
  count === null
    ? REVERSAL_WORDS.countedTogether
    : count.toLocaleString("en-US");

const COLUMNS: ColumnDef<Family>[] = [
  {
    id: "family",
    header: REVERSAL_WORDS.family,
    meta: { cellClassName: "whitespace-normal" },
    cell: ({ row: { original } }) => original.label,
  },
  {
    id: "count",
    header: REVERSAL_WORDS.count,
    meta: { cellClassName: "whitespace-normal tabular-nums" },
    cell: ({ row: { original } }) => countOf(original),
  },
];

const CARDS = {
  renderCard: ({ original }: { original: Family }) => (
    <div className="flex justify-between gap-4 text-sm">
      <span className="min-w-0 wrap-anywhere">{original.label}</span>
      <span className="text-right tabular-nums">{countOf(original)}</span>
    </div>
  ),
};

function CountedGroup({
  group: { bucket, label, count, families },
  empties,
}: {
  group: Group;
  empties: number;
}) {
  const made = families.filter((family) => family.count !== 0);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h4 className="font-medium">{label}</h4>
        <p className="text-sm tabular-nums">{itemsIn(count)}</p>
      </div>
      {made.length === 0 ? null : (
        <DataTableResponsive
          label={label}
          columns={COLUMNS}
          data={made}
          getRowId={({ family }) => family}
          config={PLAIN_TABLE}
          mobileCardConfig={CARDS}
        />
      )}
      {bucket === "now" && empties > 0 ? (
        <p className="text-sm font-medium">{emptiesAgain(empties)}</p>
      ) : null}
      {bucket === "stays" && made.some(({ family }) => family === "people") ? (
        <p className="text-sm text-muted-foreground">
          {REVERSAL_WORDS.correctPeople}
        </p>
      ) : null}
    </div>
  );
}

function Steps({ steps }: Pick<ReversalAnswer, "steps">) {
  const id = useId();

  return steps.length === 0 ? null : (
    <section aria-labelledby={id} className="flex flex-col gap-2 text-sm">
      <h4 id={id} className="font-medium">
        {REVERSAL_WORDS.history}
      </h4>
      <ol aria-labelledby={id} className="flex max-w-2xl flex-col gap-2">
        {steps.map(({ label, when, at, by }) => (
          <li
            key={`${label}/${at}`}
            className="flex flex-col gap-x-3 lg:flex-row lg:justify-between"
          >
            <span className="min-w-0 wrap-anywhere">
              {by === null ? null : <bdi>{by}</bdi>}
              {by === null ? label : `: ${label}`}
            </span>
            <time dateTime={at} className="text-muted-foreground">
              {when}
            </time>
          </li>
        ))}
      </ol>
    </section>
  );
}

interface SectionProps {
  readonly importId: string;
  readonly hidden: boolean;
  readonly shown: ReversalAnswer;
  readonly reread: () => Promise<object>;
  readonly refresh: () => Promise<void>;
  readonly pressing: ComponentProps<typeof ReversalPress>["pressing"];
}

const NOTHING = (
  <div className="max-w-2xl">
    <Notice
      title={REVERSAL_WORDS.nothing}
      nextStep={REVERSAL_WORDS.correctPeople}
    />
  </div>
);

function Counts({
  importId,
  hidden,
  shown,
  reread,
  refresh,
  counts,
}: SectionProps & { readonly counts: Counted }) {
  const { state, reversalId, version, stopVersion, offers, valuesHidden } =
    shown;

  const isPrepared = state === "prepared";
  const listed = stopVersion ?? version;

  return (
    <>
      {isPrepared && hasNothingToReverse(counts) ? NOTHING : null}
      <div className="grid gap-6 lg:grid-cols-3">
        {counts.groups.map((group) => (
          <CountedGroup
            key={group.bucket}
            group={group}
            empties={isPrepared ? counts.empties : 0}
          />
        ))}
      </div>
      {offers.items &&
      counts.total > 0 &&
      reversalId !== null &&
      listed !== null ? (
        <ReversalItems
          importId={importId}
          hidden={hidden}
          reread={reread}
          refresh={refresh}
          withheld={valuesHidden === true}
          groups={counts.groups}
          reversalId={reversalId}
          version={listed}
          stage={isAtWork(shown) ? "at_work" : state}
        />
      ) : null}
    </>
  );
}

function useSayMoments(shown: ReversalAnswer) {
  const announce = useStatusAnnouncer();
  const moment = momentOf(shown);
  const said = useRef(moment);

  const say = useEffectEvent(() => {
    announce("");
    announce(sayingOf(shown));
  });

  useEffect(() => {
    if (said.current !== moment) {
      said.current = moment;
      say();
    }
  }, [moment]);
}

function useIsPreparedAgain(shown: ReversalAnswer): boolean {
  const preparation = preparationOf(shown);
  const [seen, setSeen] = useState({ preparation, isAgain: false });

  if (seen.preparation !== preparation) {
    setSeen({
      preparation,
      isAgain: seen.preparation !== null && preparation !== null,
    });
  }

  return seen.isAgain;
}

function ReversalSection(props: SectionProps) {
  const { importId, hidden, shown, refresh, pressing } = props;
  const { state, counts, expires, offers } = shown;
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const again = useRef<HTMLDivElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const hasFocus = useRef(false);
  const isPreparedAgain = useIsPreparedAgain(shown);

  useSayMoments(shown);

  useSight({
    importId,
    sight: shown.valuesHidden ? "hidden" : "open",
    hidden,
    refresh,
  });

  useEffect(() => {
    if (hasFocus.current && document.activeElement === document.body) {
      (message.current ?? again.current ?? title.current)?.focus();
    }
  });

  const press = (
    <ReversalPress shown={shown} pressing={pressing} message={message} />
  );

  const isPrepared = state === "prepared";

  return (
    <section
      aria-labelledby={id}
      onFocusCapture={() => {
        hasFocus.current = true;
      }}
      onBlurCapture={() => {
        hasFocus.current = false;
      }}
      className="flex max-w-6xl flex-col gap-6 border-t pt-6"
    >
      <h3
        ref={title}
        id={id}
        tabIndex={-1}
        className="w-fit rounded-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {REVERSAL_WORDS.title}
      </h3>
      {isPreparedAgain ? (
        <div className="max-w-2xl">
          <Notice
            ref={again}
            title={REVERSAL_WORDS.preparedAgain}
            nextStep={offers.confirm ? REVERSAL_WORDS.checkAgain : undefined}
          />
        </div>
      ) : null}
      <ReversalStanding shown={shown} />
      {isPrepared && expires !== null ? (
        <p className="text-sm">{pageExpires(expires)}</p>
      ) : null}
      {isPrepared ? null : press}
      {counts === null ? null : <Counts {...props} counts={counts} />}
      {isPrepared ? press : null}
      <Steps steps={shown.steps} />
    </section>
  );
}

function Loading() {
  return (
    <div role="status" aria-label={PAGE_WORDS.loading}>
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

function NotRefreshed({
  found: { error, refetch },
}: Pick<FollowedReversal, "found">) {
  return (
    <Problem error={error} otherwise={PAGE_WORDS.notRefreshed}>
      <TryAgain query={{ refetch }} />
    </Problem>
  );
}

export function ImportReversal({
  importId,
  hidden,
  isPromised,
  refresh,
}: Pick<SectionProps, "hidden" | "importId" | "refresh"> & {
  isPromised: boolean;
}) {
  const followed = useFollowedReversal(importId, hidden);
  const { found, shown } = followed;
  const pressing = useReversalPress(importId, followed, refresh);
  const state = shown?.state;
  const known = useRef(state);
  const isGone = isWithdrawn(found.error);

  const readImport = useEffectEvent(() => {
    runDetached(refresh());
  });

  const isFirstNews = useEffectEvent(() => isPromised && shown?.hint === null);

  useEffect(() => {
    if (state !== undefined && known.current !== state) {
      const isNews = known.current === undefined ? isFirstNews() : true;
      known.current = state;

      if (isNews) {
        readImport();
      }
    }
  }, [state]);

  useEffect(() => {
    if (isGone) {
      readImport();
    }
  }, [isGone]);

  if (found.isPending) {
    return <Loading />;
  }

  if (shown === undefined) {
    const neverShown =
      found.data === undefined &&
      refusalOf(found.error)?.code === "access_refused";

    return neverShown ? null : <NotRefreshed found={found} />;
  }

  if (
    shown.state === "none" &&
    !shown.offers.prepare &&
    shown.problem === null &&
    shown.waiting === null &&
    pressing.error === null &&
    !pressing.isBusy
  ) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      <NotRefreshed found={found} />
      <ReversalSection
        importId={importId}
        hidden={hidden}
        shown={shown}
        reread={found.refetch}
        refresh={refresh}
        pressing={pressing}
      />
    </div>
  );
}

export function ReversalAlone({
  importId,
  hidden,
  onHidden,
  children,
}: {
  importId: string;
  hidden: boolean;
  onHidden: (() => void) | undefined;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const followed = useFollowedReversal(importId, hidden);
  const { found, shown } = followed;
  const { refetch } = found;

  const readAgain = useCallback(async () => {
    await readReversalAgain(client, importId);
  }, [client, importId]);

  const pressing = useReversalPress(importId, followed, readAgain);

  const refresh = useCallback(async () => {
    onHidden?.();
    await refetch();
  }, [onHidden, refetch]);

  if (found.isPending) {
    return <Loading />;
  }

  if (
    shown === undefined &&
    !canAskAgain(found.error) &&
    !isSignedOut(found.error)
  ) {
    return children;
  }

  return (
    <div className="flex flex-col gap-6">
      <NotRefreshed found={found} />
      {shown === undefined ? null : (
        <>
          <ReversalDeadline deadline={shown.deadline} hint={shown.hint} />
          <ReversalSection
            importId={importId}
            hidden={hidden}
            shown={shown}
            reread={refetch}
            refresh={refresh}
            pressing={pressing}
          />
        </>
      )}
    </div>
  );
}
