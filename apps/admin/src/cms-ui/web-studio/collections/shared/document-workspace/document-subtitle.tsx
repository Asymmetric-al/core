import { createContext, useContext } from "react";
import type { ReactNode } from "react";

export const DocumentKind = createContext<string | null>(null);

export const DocumentAddress = createContext<string | null | undefined>(
  undefined,
);

export const DocumentParentBlocker = createContext<string | null>(null);

/**
 * A note after the document type ("· /slug"). The dot travels with its note,
 * so a wrapped line never ends on a dot; on phones the note takes its own
 * line and drops the dot.
 */
function SubtitleNote({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className="flex min-w-0 basis-full items-center gap-2 sm:basis-auto">
      <span aria-hidden="true" className="hidden sm:inline">
        ·
      </span>
      <span className={className}>{children}</span>
    </span>
  );
}

/**
 * The line under a document's title: its type and the record it is for
 * ("Giving Page for Grace Okafor"), then its slug and a view-only note.
 */
export function NativeDocumentSubtitle({
  pageLocale,
  readOnly,
  reference,
  slug,
  titleSingular,
}: {
  pageLocale?: string | null;
  readOnly: boolean;
  /** The record the document is for ("for Grace Okafor"), if any. */
  reference: ReactNode;
  slug: string | null;
  titleSingular: string;
}) {
  const kind = useContext(DocumentKind);
  const fullAddress = useContext(DocumentAddress);

  let shownAddress: string | null = null;

  if (slug) {
    shownAddress = fullAddress === undefined ? slug : fullAddress;
  }

  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
      <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
        <span>{kind ?? titleSingular}</span>
        {reference}
      </span>
      {shownAddress ? (
        <SubtitleNote className="min-w-0 font-mono text-xs wrap-anywhere">
          {shownAddress}
        </SubtitleNote>
      ) : null}
      {pageLocale === "en" ? <SubtitleNote>English</SubtitleNote> : null}
      {readOnly ? (
        <SubtitleNote>You can view but not save changes.</SubtitleNote>
      ) : null}
    </p>
  );
}
