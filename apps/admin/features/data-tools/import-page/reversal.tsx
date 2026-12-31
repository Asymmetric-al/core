import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import type {
  PreparedReversalAnswer,
  ReversalAnswer,
} from "@asym/api/admin/imports-migration/reversal-answers";
import {
  emptiesAgain,
  itemsIn,
  pageExpires,
  REVERSAL_WORDS,
} from "@asym/api/admin/imports-migration/reversal-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef } from "react";
import type { ReactNode, Ref } from "react";

import { useSight } from "./hidden-values";
import { prepareReversal, refusalOf } from "./import-api";
import { Notice, Problem, TryAgain } from "./parts";
import { ReversalItems } from "./reversal-items";
import { PLAIN_TABLE } from "./row-values";
import { changeProblem, useImportChange } from "./use-import-change";
import { useReversal } from "./use-reversal";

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

const hasNothingToReverse = ({ groups }: Counted) =>
  groups.every(({ bucket, count }) => bucket === "stays" || count === 0);

function Steps({ steps }: Pick<ReversalAnswer, "steps">) {
  const id = useId();

  return steps.length === 0 ? null : (
    <section aria-labelledby={id} className="flex flex-col gap-2 text-sm">
      <h4 id={id} className="font-medium">
        {REVERSAL_WORDS.history}
      </h4>
      <ol aria-labelledby={id} className="flex max-w-2xl flex-col gap-2">
        {steps.map(({ label, when, by }) => (
          <li
            key={`${label}/${when}`}
            className="flex flex-col gap-x-3 lg:flex-row lg:justify-between"
          >
            <span>{by === null ? label : `${by}: ${label}`}</span>
            <span className="text-muted-foreground">{when}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function sayingOf({ state, problem, counts }: ReversalAnswer): string {
  if (problem !== null) {
    return `${problem.happened} ${problem.nextStep}`;
  }

  if (state === "preparing") {
    return `${REVERSAL_WORDS.preparing} ${REVERSAL_WORDS.canLeave}`;
  }

  if (counts === null) {
    return "";
  }

  return [
    `${REVERSAL_WORDS.prepared}.`,
    ...(hasNothingToReverse(counts) ? [REVERSAL_WORDS.nothing] : []),
    ...counts.groups.map(({ label, count }) => `${label}: ${itemsIn(count)}.`),
  ].join(" ");
}

interface ReversalProps {
  readonly importId: string;
  readonly hidden: boolean;
  readonly refresh: () => Promise<void>;
}

interface ShownProps extends ReversalProps {
  readonly shown: ReversalAnswer;
  readonly reread: () => Promise<object>;
}

function ReversalActions({
  importId,
  shown: { state, revision, reversalId, version, offers, problem },
  reread,
  refresh,
  message,
}: ShownProps & { message: Ref<HTMLDivElement> }) {
  const client = useQueryClient();

  const { mutate, isPending, error } = useImportChange<PreparedReversalAnswer>({
    importId,
    onSaved: async () => {
      await reread();
      await client.invalidateQueries({
        queryKey: ["data-tools", "imports-list"],
      });
    },
    onOutOfDate: refresh,
  });

  const canStart = state === "none" || state === "closed";
  const tells = canStart && (problem === null || offers.prepare);

  return (
    <>
      {tells ? (
        <div className="max-w-2xl empty:hidden">
          <Problem
            ref={message}
            error={error}
            otherwise={changeProblem(error)}
          />
        </div>
      ) : null}
      {offers.prepare && revision !== null ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">
            {REVERSAL_WORDS.about}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            focusableWhenDisabled
            onClick={() => {
              mutate({
                refreshOnRefusal: true,
                same: `reversal/${revision}/${reversalId}/${version}`,
                carryOut: async (operationId) =>
                  await prepareReversal({
                    importId,
                    operationId: operationId(0),
                    expectedRevision: revision,
                  }),
              });
            }}
          >
            {isPending ? REVERSAL_WORDS.preparing : REVERSAL_WORDS.prepare}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function Prepared({
  importId,
  hidden,
  shown,
  reread,
  refresh,
  counts,
}: ShownProps & { readonly counts: Counted }) {
  const { reversalId, version, expires, offers, valuesHidden } = shown;

  return (
    <>
      {expires === null ? null : (
        <p className="text-sm">{pageExpires(expires)}</p>
      )}
      {hasNothingToReverse(counts) ? (
        <div className="max-w-2xl">
          <Notice
            title={REVERSAL_WORDS.nothing}
            nextStep={REVERSAL_WORDS.correctPeople}
          />
        </div>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-3">
        {counts.groups.map((group) => (
          <CountedGroup
            key={group.bucket}
            group={group}
            empties={counts.empties}
          />
        ))}
      </div>
      {offers.items &&
      counts.total > 0 &&
      reversalId !== null &&
      version !== null ? (
        <ReversalItems
          key={reversalId}
          importId={importId}
          hidden={hidden}
          reread={reread}
          refresh={refresh}
          withheld={valuesHidden === true}
          groups={counts.groups}
          reversalId={reversalId}
          version={version}
        />
      ) : null}
    </>
  );
}

function ReversalSection(props: ShownProps) {
  const { importId, hidden, shown, refresh } = props;
  const { state, problem, counts, offers } = shown;
  const id = useId();
  const announce = useStatusAnnouncer();
  const title = useRef<HTMLHeadingElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const hasFocus = useRef(false);
  const saying = sayingOf(shown);
  const said = useRef(saying);

  useSight({
    importId,
    sight: shown.valuesHidden ? "hidden" : "open",
    hidden,
    refresh,
  });

  useEffect(() => {
    if (said.current !== saying) {
      said.current = saying;
      announce("");
      announce(saying);
    }
  }, [announce, saying]);

  useEffect(() => {
    if (hasFocus.current && document.activeElement === document.body) {
      (message.current ?? title.current)?.focus();
    }
  });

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
      {problem === null ? null : (
        <div className="max-w-2xl">
          <Notice title={problem.happened} nextStep={problem.nextStep} />
        </div>
      )}
      {state === "preparing" ? (
        <p className="text-sm">
          {REVERSAL_WORDS.preparing} {REVERSAL_WORDS.canLeave}
        </p>
      ) : null}
      {state === "none" && !offers.prepare ? (
        <p className="text-sm">{REVERSAL_WORDS.notPrepared}</p>
      ) : null}
      {counts === null ? null : <Prepared {...props} counts={counts} />}
      <ReversalActions {...props} message={message} />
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
}: Pick<ReturnType<typeof useReversal>, "found">) {
  return (
    <Problem error={error} otherwise={PAGE_WORDS.notRefreshed}>
      <TryAgain query={{ refetch }} />
    </Problem>
  );
}

export function ImportReversal({ importId, hidden, refresh }: ReversalProps) {
  const { found, shown } = useReversal(importId, hidden, true);

  if (found.isPending) {
    return <Loading />;
  }

  if (shown === undefined) {
    const neverShown =
      found.data === undefined &&
      refusalOf(found.error)?.code === "access_refused";

    return neverShown ? null : <NotRefreshed found={found} />;
  }

  if (shown.state === "none" && !shown.offers.prepare) {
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
  const { found, shown } = useReversal(importId, hidden, true);
  const { refetch } = found;

  const refresh = useCallback(async () => {
    onHidden?.();
    await refetch();
  }, [onHidden, refetch]);

  if (found.isPending) {
    return <Loading />;
  }

  return shown === undefined ? (
    children
  ) : (
    <ReversalSection
      importId={importId}
      hidden={hidden}
      shown={shown}
      reread={refetch}
      refresh={refresh}
    />
  );
}
