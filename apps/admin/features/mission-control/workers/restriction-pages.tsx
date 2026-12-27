"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useLocaleFormat } from "@asym/lib/hooks";
import { useMC } from "@asym/lib/mission-control/context";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";

import { useRestrictionPreview, useWithdrawnPages } from "./workers-api";
import type {
  RestrictionBasis,
  RestrictionChange,
  RestrictionPage,
} from "./workers-api";

const SHOWN = 5;
const ALIAS_SETTLES_MS = 400;
const WEB_STUDIO_CAPABILITY = "web_studio.edit";

const BASIS_TEXT: Record<RestrictionBasis, string> = {
  worker: "Is about this worker or links to them",
  name: "Uses a name this restriction withholds",
  unreadable: "Has a link Core can’t check",
};

const NUMBER = new Intl.NumberFormat("en-US");

function titleOf({ docKind, title }: RestrictionPage) {
  return (
    title ?? `${docKind === "page" ? "Page" : "Menu"} with a withheld title`
  );
}

function addressOf({ docKind, title, path }: RestrictionPage) {
  return path ?? (docKind === "navigation" && title !== null ? "Menu" : null);
}

function PageList<Page extends RestrictionPage>({
  count,
  pages,
  renderMore,
  ...labels
}: {
  count: number;
  pages: Page[];
  renderMore?: (page: Page) => ReactNode;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  const id = useId();
  const [all, setAll] = useState(false);
  const shown = all ? pages : pages.slice(0, SHOWN);
  const hidden = pages.length - SHOWN;
  const unlisted = count - pages.length;

  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      <ul
        {...labels}
        id={id}
        className="flex w-full flex-col divide-y rounded-md border"
      >
        {shown.map((page) => {
          const address = addressOf(page);

          return (
            <li
              key={`${page.docId}:${page.locale}`}
              className="flex flex-col gap-0.5 p-3 wrap-anywhere"
            >
              <span className="font-medium">{titleOf(page)}</span>
              {address ? (
                <span className="text-muted-foreground">{address}</span>
              ) : null}
              <span className="text-muted-foreground">
                {BASIS_TEXT[page.basis]}
              </span>
              {renderMore?.(page)}
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-controls={id}
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show ${NUMBER.format(hidden)} more`}
        </Button>
      ) : null}
      {unlisted > 0 && (all || hidden <= 0) ? (
        <p className="text-muted-foreground">
          {`And ${NUMBER.format(unlisted)} more.`}
        </p>
      ) : null}
    </div>
  );
}

function useSettled(value: string) {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ALIAS_SETTLES_MS);

    return () => clearTimeout(timer);
  }, [value]);

  return settled === value;
}

export function RestrictionPreview({
  assignmentId,
  change,
}: {
  assignmentId: string;
  change: RestrictionChange;
}) {
  const aliasSettled = useSettled(change.alias ?? "");
  const isChosen = Object.values(change).some((value) => value !== undefined);

  const preview = useRestrictionPreview(
    assignmentId,
    change,
    isChosen && aliasSettled,
  );

  if (!isChosen) {
    return null;
  }

  let heading = "Checking which live pages will be taken down…";

  if (preview.isError) {
    heading =
      "Couldn’t load the list of live pages this takes down. You can still restrict this worker.";
  } else if (preview.data?.count === 0) {
    heading = "No live pages will be taken down.";
  } else if (preview.data) {
    heading = `${NUMBER.format(preview.data.count)} live ${preview.data.count === 1 ? "page" : "pages"} will be taken down`;
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <p aria-live="polite" className="text-sm font-medium">
        {heading}
      </p>
      {preview.isError ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            preview.refetch().catch(globalThis.reportError);
          }}
        >
          Try again
        </Button>
      ) : null}
      {preview.data && preview.data.count > 0 ? (
        <div className="w-full">
          <PageList
            {...preview.data}
            aria-label="Live pages that will be taken down"
          />
        </div>
      ) : null}
    </div>
  );
}

export function WithdrawnPages({ assignmentId }: { assignmentId: string }) {
  const headingId = useId();
  const { formatDate } = useLocaleFormat();
  const canOpen = useMC().capabilities.includes(WEB_STUDIO_CAPABILITY);
  const withdrawn = useWithdrawnPages(assignmentId);

  return (
    <>
      {withdrawn.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Checking whether a restriction took any pages down…
        </p>
      ) : null}
      {withdrawn.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>The pages this restriction took down could not be loaded.</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              withdrawn.refetch().catch(globalThis.reportError);
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {withdrawn.data && withdrawn.data.count > 0 ? (
        <section aria-labelledby={headingId} className="flex flex-col gap-2">
          <h2 id={headingId} className="text-sm font-medium">
            Pages this restriction took down
          </h2>
          <p className="text-sm text-muted-foreground">
            They stay down, also after a lift, until someone publishes each one
            again in Web Studio.
          </p>
          <PageList
            {...withdrawn.data}
            aria-labelledby={headingId}
            renderMore={(page) => (
              <>
                <span className="text-muted-foreground">
                  {`Taken down ${formatDate(page.withdrawnAt, { dateStyle: "medium" })}`}
                </span>
                {canOpen ? (
                  <Link
                    href={`/web-studio/collections/${page.docKind === "page" ? "pages" : "navigation"}/${page.docId}`}
                    className="self-start rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    Open in Web Studio
                    <span className="sr-only">{` ${titleOf(page)}`}</span>
                  </Link>
                ) : null}
              </>
            )}
          />
        </section>
      ) : null}
    </>
  );
}
