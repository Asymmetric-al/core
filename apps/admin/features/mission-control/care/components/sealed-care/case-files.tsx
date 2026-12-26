"use client";

import type { SealedCareFile } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { formatFileSize } from "@asym/lib/image-utils";
import { Button } from "@asym/ui/components/shadcn/button";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useState } from "react";

import {
  sealedCareFileAddress,
  useSealedCareCaseFiles,
} from "../../hooks/use-care";
import { AddCaseFileDialog } from "./add-case-file";
import { CaseCard } from "./case-card";

const TYPE_NAMES: Record<SealedCareFile["content_type"], string> = {
  "application/pdf": "PDF",
  "image/jpeg": "JPEG image",
  "image/png": "PNG image",
};

const NOT_AVAILABLE = "You can’t open this file now. Reload the page.";

const DOWNLOAD_FAILURES = { 403: NOT_AVAILABLE, 404: NOT_AVAILABLE };

function CaseFile({ file }: { file: SealedCareFile }) {
  const { formatDateTime } = useLocaleFormat();
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm first:border-t-0 first:pt-0">
      <div className="min-w-0">
        <p className="wrap-anywhere">{file.file_name}</p>
        <p className="text-muted-foreground wrap-anywhere">
          {TYPE_NAMES[file.content_type]} · {formatFileSize(file.byte_size)} ·
          Added by {file.added_by_name} on{" "}
          {formatDateTime(file.added_at, { dateStyle: "medium" })}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Download ${file.file_name}`}
        onClick={() => {
          download(sealedCareFileAddress(file.id), {
            fileName: file.file_name,
            failures: DOWNLOAD_FAILURES,
          }).catch(globalThis.reportError);
        }}
        {...buttonProps}
      >
        Download
      </Button>
    </li>
  );
}

function FileList({
  query,
}: {
  query: ReturnType<typeof useSealedCareCaseFiles>;
}) {
  const files = query.data?.pages.flatMap((page) => page.items) ?? [];

  if (query.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading the files…
      </p>
    );
  }

  return (
    <>
      {query.isSuccess && files.length === 0 ? (
        <p className="text-sm text-muted-foreground">No files yet.</p>
      ) : null}
      {files.length === 0 ? null : (
        <ul className="flex w-full flex-col gap-3">
          {files.map((file) => (
            <CaseFile key={file.id} file={file} />
          ))}
        </ul>
      )}
      {query.isError ? (
        <p role="alert" className="text-sm">
          Couldn’t load the files. Try again.
        </p>
      ) : null}
      {query.isError || query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={() => {
            (query.data ? query.fetchNextPage() : query.refetch()).catch(
              globalThis.reportError,
            );
          }}
        >
          {query.isFetching ? "Loading…" : "Load more files"}
        </Button>
      ) : null}
    </>
  );
}

export function CaseFiles({
  caseId,
  canAdd,
}: {
  caseId: string;
  canAdd: boolean;
}) {
  const query = useSealedCareCaseFiles(caseId);
  const [adding, setAdding] = useState(false);

  return (
    <CaseCard
      title="Files"
      description="Only the people on this case can open them. Each opening is on record in the log."
    >
      <div className="flex flex-col items-start gap-4">
        <FileList query={query} />
        {canAdd ? (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            Add a file
          </Button>
        ) : null}
      </div>
      {adding && canAdd ? (
        <AddCaseFileDialog caseId={caseId} onClose={() => setAdding(false)} />
      ) : null}
    </CaseCard>
  );
}
