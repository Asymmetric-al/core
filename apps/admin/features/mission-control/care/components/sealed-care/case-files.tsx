"use client";

import { FILES_CLOSED } from "@asym/api/files/uploads-closed";
import type { SealedCareFile } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { formatFileSize } from "@asym/lib/image-utils";
import { Button } from "@asym/ui/components/shadcn/button";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useState } from "react";

import {
  sealedCareFileAddress,
  useAddSealedCareFile,
  useSealedCareCaseFiles,
} from "../../hooks/use-care";
import { AddCaseFileDialog } from "./add-case-file";
import { CaseCard } from "./case-card";
import { LoadMore } from "./load-more";

const TYPE_NAMES: Record<SealedCareFile["content_type"], string> = {
  "application/pdf": "PDF",
  "image/jpeg": "JPEG image",
  "image/png": "PNG image",
};

const NOT_AVAILABLE = "You can’t open this file now. Reload the page.";

const DOWNLOAD_FAILURES = { 403: NOT_AVAILABLE, 404: NOT_AVAILABLE };

type CaseFileList = ReturnType<typeof useSealedCareCaseFiles>;

function CaseFile({
  file,
  downloadOptions,
}: {
  file: SealedCareFile;
  downloadOptions: CaseFileList["downloadOptions"];
}) {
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
            ...downloadOptions,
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

function FileList({ query, downloadOptions }: CaseFileList) {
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
            <CaseFile
              key={file.id}
              file={file}
              downloadOptions={downloadOptions}
            />
          ))}
        </ul>
      )}
      <LoadMore
        query={query}
        failure="Couldn’t load the files."
        more="Load more files"
      />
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
  const files = useSealedCareCaseFiles(caseId);
  const { query } = files;
  const add = useAddSealedCareFile(caseId);
  const [adding, setAdding] = useState(false);
  const showChoice = canAdd && query.isSuccess;

  const uploadsOpen =
    showChoice && query.data.pages.every((page) => page.filesCanBeAdded);

  return (
    <CaseCard
      title="Files"
      description="Only the people on this case can open them, unless somebody uses emergency access. Each opening is on record in the log."
    >
      <div className="flex flex-col items-start gap-4">
        <p className="text-sm text-muted-foreground">
          Files are type checked, not scanned for viruses.
        </p>
        <FileList {...files} />
        {uploadsOpen ? (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            Add a file
          </Button>
        ) : null}
        {showChoice && !uploadsOpen ? (
          <p className="text-sm text-muted-foreground">{FILES_CLOSED}</p>
        ) : null}
      </div>
      {adding ? (
        <AddCaseFileDialog add={add} onClose={() => setAdding(false)} />
      ) : null}
    </CaseCard>
  );
}
