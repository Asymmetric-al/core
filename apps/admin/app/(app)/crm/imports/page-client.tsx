"use client";

import { runDetached } from "../../_lib/route-guards";

import {
  TenantLink as Link,
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import { readKeptLoad } from "@asym/database/load-failure";
import {
  ImportRequestError,
  importApi,
  importBatchQueryKey,
  putImportFile,
  useImportBatch,
} from "@asym/database/hooks";
import { useMC } from "@asym/lib/mission-control/context";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { z } from "zod";

import { ActiveImportNotice, ImportBatchPanel } from "./import-batch-panel";
import {
  IMPORT_CAPABILITY,
  IMPORT_SOURCE_PATTERN,
  importNotFound,
  pendingImportStart,
  startImportCheck,
} from "./import-model";
import type { PendingImportStart } from "./import-model";

const TITLE = "Import";

const DESCRIPTION =
  "Bring donors, workers, funds and past gifts from your previous system. Nothing is written until you confirm the checked file.";

const batchIdSchema = z.uuid().toLowerCase();

function ImportsNoAccess() {
  return (
    <Alert role="note">
      <AlertTitle>No access to imports</AlertTitle>
      <AlertDescription>
        <p>
          Your active assignment can&apos;t import records. Ask an administrator
          of this organization.
        </p>
        <div className="pt-2">
          <ButtonLink variant="outline" render={<Link href="/crm" />}>
            Go to CRM
          </ButtonLink>
        </div>
      </AlertDescription>
    </Alert>
  );
}

export function StartImport({
  onStarted,
}: {
  onStarted: (batchId: string) => void;
}) {
  const sourceId = useId();
  const fileId = useId();
  const fileHelpId = useId();
  const queryClient = useQueryClient();
  const pending = useRef<PendingImportStart | null>(null);
  const [source, setSource] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    const slug = source.trim();

    let badSource: string | null = null;

    if (slug === "") {
      badSource = "Enter the source system.";
    } else if (!IMPORT_SOURCE_PATTERN.test(slug)) {
      badSource = "Use letters, numbers, dashes or underscores, up to 100.";
    }

    const badFile = file && file.size > 0 ? null : "Choose the file to import.";

    setSourceError(badSource);
    setFileError(badFile);
    setFailure(null);

    if (badSource || badFile || !file) {
      return;
    }

    setBusy(true);

    try {
      pending.current = pendingImportStart(pending.current, slug, file, () =>
        crypto.randomUUID(),
      );

      const started = await startImportCheck(
        importApi,
        putImportFile,
        pending.current,
      );

      queryClient.setQueryData(importBatchQueryKey(started.batch_id), started);
      pending.current = null;
      onStarted(started.batch_id);
    } catch (error) {
      setFailure(
        error instanceof ImportRequestError
          ? error.message
          : "The import could not start. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Start an import</CardTitle>
        <CardDescription>
          The file is checked first. You see its counts, totals and any rejected
          rows before anything is written.
        </CardDescription>
        <CardDescription>
          Use demo data only. An uploaded file and its checked rows can be
          deleted from 24 hours after the last upload attempt if the file is
          never checked, from 14 days after the check last changed if it is
          never fully imported, or from 30 days after it is imported. Deletion
          may come later, and never happens while an import is on hold or paused
          partway through importing or reversing.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            runDetached(submit(event));
          }}
        >
          <Field data-invalid={sourceError ? true : undefined}>
            <FieldLabel htmlFor={sourceId}>Source system</FieldLabel>
            <Input
              id={sourceId}
              disabled={busy}
              value={source}
              autoComplete="off"
              maxLength={100}
              aria-invalid={sourceError ? true : undefined}
              onChange={(event) => setSource(event.target.value)}
            />
            <FieldDescription>
              A short, stable name for the system the file comes from, such as
              old-crm. Use the same name for every file from it.
            </FieldDescription>
            {sourceError ? <FieldError>{sourceError}</FieldError> : null}
          </Field>
          <Field data-invalid={fileError ? true : undefined}>
            <FieldLabel htmlFor={fileId}>Import file</FieldLabel>
            <Input
              id={fileId}
              disabled={busy}
              type="file"
              accept=".ndjson,.jsonl,application/x-ndjson"
              aria-describedby={fileHelpId}
              aria-invalid={fileError ? true : undefined}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
            <FieldDescription id={fileHelpId}>
              Choose a UTF-8 file (.ndjson or .jsonl) with one JSON record per
              line. Each record can be up to 16,384 bytes, excluding the line
              break. The last record must also end with a line break.
            </FieldDescription>
            {fileError ? <FieldError>{fileError}</FieldError> : null}
          </Field>
          {failure ? <FieldError>{failure}</FieldError> : null}
          <Button type="submit" className="self-start" disabled={busy}>
            Upload and check
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function BatchView({
  batchId,
  onReset,
}: {
  batchId: string;
  onReset: () => void;
}) {
  const validBatchId = batchIdSchema.safeParse(batchId).data ?? null;
  const batch = useImportBatch(validBatchId);
  const { data, loadError, refreshError } = readKeptLoad(batch);
  let body;

  if (validBatchId === null || importNotFound(batch.error?.status)) {
    body = (
      <Alert role="note">
        <AlertTitle>This import was not found</AlertTitle>
        <AlertDescription>
          It may belong to another organization, or the address is wrong.
        </AlertDescription>
      </Alert>
    );
  } else if (loadError) {
    body = (
      <Alert variant="destructive">
        <AlertTitle>The import could not be read</AlertTitle>
        <AlertDescription>
          <p>{loadError.message}</p>
          <div className="pt-2">
            <Button
              variant="outline"
              onClick={() => {
                runDetached(batch.refetch());
              }}
            >
              Try again
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  } else if (data) {
    body = (
      <>
        {refreshError ? (
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh this import",
              message: "This is the last loaded import. It may be out of date.",
              onRetry: () => {
                runDetached(batch.refetch());
              },
            }}
          />
        ) : null}
        <ImportBatchPanel status={data} />
      </>
    );
  } else {
    body = <Skeleton className="h-64 w-full" />;
  }

  return (
    <div className="flex flex-col gap-4">
      {body}
      <Button variant="outline" className="self-start" onClick={onReset}>
        Start another import
      </Button>
    </div>
  );
}

function ImportsScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const batchId = searchParams.get("batch");

  function showBatch(next: string | null) {
    const params = new URLSearchParams(searchParams.toString());

    if (next) {
      params.set("batch", next);
    } else {
      params.delete("batch");
    }

    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }

  return batchId === null ? (
    <div className="flex flex-col gap-4">
      <ActiveImportNotice />
      <StartImport onStarted={showBatch} />
    </div>
  ) : (
    <BatchView
      key={batchId}
      batchId={batchId}
      onReset={() => showBatch(null)}
    />
  );
}

export default function ImportsPage() {
  const { capabilities } = useMC();

  return (
    <PageShell title={TITLE} description={DESCRIPTION} density="compact">
      {capabilities.includes(IMPORT_CAPABILITY) ? (
        <ImportsScreen />
      ) : (
        <ImportsNoAccess />
      )}
    </PageShell>
  );
}
