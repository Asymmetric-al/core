"use client";

import { STAFF_DOCUMENT_TITLE_MAX } from "@asym/api/admin/staff-documents/contract";
import type { StaffDocument } from "@asym/api/admin/staff-documents/contract";
import { useMC } from "@asym/lib/mission-control/context";
import { formatFileSize } from "@asym/lib/image-utils";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import type { ComponentProps, ReactNode, SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../_lib/route-guards";
import {
  STAFF_DOCUMENTS_QUERY_KEY,
  STAFF_DOCUMENT_ACCEPT,
  StaffDocumentError,
  checkStaffDocument,
  createStaffDocumentAdder,
  loadStaffDocuments,
  removeStaffDocument,
  staffDocumentPath,
  staffDocumentProblem,
} from "./staff-documents-api";
import type { NewStaffDocument } from "./staff-documents-api";

const ADDED_ON = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

function useDocumentChange<T>(
  change: (input: T) => Promise<void>,
  success: string,
  onDone: () => void,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: change,
    onSuccess: () => {
      toast.success(success);
      onDone();
    },
    onSettled: () => {
      runDetached(
        queryClient.invalidateQueries({ queryKey: STAFF_DOCUMENTS_QUERY_KEY }),
      );
    },
  });
}

function Problem({ error }: { error: Error | null }) {
  const problem = staffDocumentProblem(error);

  return problem === null ? null : (
    <Alert variant="destructive" role="alert">
      <AlertDescription>{problem}</AlertDescription>
    </Alert>
  );
}

function WorkingButton({
  working,
  type,
  children,
  ...props
}: ComponentProps<typeof Button> & { working: boolean }) {
  return (
    <Button
      {...props}
      type={working ? "button" : type}
      disabled={working}
      focusableWhenDisabled
    >
      {working ? <Spinner aria-hidden="true" data-icon="inline-start" /> : null}
      {children}
    </Button>
  );
}

function WorkStatus({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="text-sm text-muted-foreground empty:hidden">
      {children}
    </p>
  );
}

function AddDocumentForm({
  error,
  working,
  onAdd,
  onProblem,
  onCancel,
}: {
  error: Error | null;
  working: boolean;
  onAdd: (document: NewStaffDocument) => void;
  onProblem: (problem: StaffDocumentError) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const field = error instanceof StaffDocumentError ? error.field : null;
  const problem = staffDocumentProblem(error);

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (working) {
      return;
    }

    try {
      onAdd(checkStaffDocument(file, title));
    } catch (error_) {
      if (!(error_ instanceof StaffDocumentError)) {
        throw error_;
      }

      onProblem(error_);
    }
  };

  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={handleSubmit}>
      <Field data-invalid={field === "file" || undefined}>
        <FieldLabel htmlFor={`${id}-file`}>File</FieldLabel>
        <Input
          id={`${id}-file`}
          type="file"
          accept={STAFF_DOCUMENT_ACCEPT}
          disabled={working}
          aria-invalid={field === "file" || undefined}
          aria-describedby={
            field === "file"
              ? `${id}-file-help ${id}-file-error`
              : `${id}-file-help`
          }
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <FieldDescription id={`${id}-file-help`}>
          PDF, JPEG or PNG, up to 15 MB.
        </FieldDescription>
        {field === "file" ? (
          <FieldError id={`${id}-file-error`}>{problem}</FieldError>
        ) : null}
      </Field>
      <Field data-invalid={field === "title" || undefined}>
        <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
        <Input
          id={`${id}-title`}
          value={title}
          autoComplete="off"
          maxLength={STAFF_DOCUMENT_TITLE_MAX}
          readOnly={working}
          aria-invalid={field === "title" || undefined}
          aria-describedby={field === "title" ? `${id}-title-error` : undefined}
          onChange={(event) => setTitle(event.target.value)}
        />
        {field === "title" ? (
          <FieldError id={`${id}-title-error`}>{problem}</FieldError>
        ) : null}
      </Field>
      {field === null ? <Problem error={error} /> : null}
      <WorkStatus>{working ? "Adding the document…" : null}</WorkStatus>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={working}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <WorkingButton type="submit" working={working}>
          Add document
        </WorkingButton>
      </DialogFooter>
    </form>
  );
}

function AddDocumentDialog() {
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<StaffDocumentError | null>(null);
  const [addDocument] = useState(createStaffDocumentAdder);

  const adding = useDocumentChange(addDocument, "The document was added.", () =>
    setOpen(false),
  );

  const changeOpen = (next: boolean) => {
    if (adding.isPending) {
      return;
    }

    setProblem(null);
    adding.reset();
    setOpen(next);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger render={<Button type="button" />}>
        Add document
      </DialogTrigger>
      <DialogContent showCloseButton={!adding.isPending}>
        <DialogHeader>
          <DialogTitle>Add a document</DialogTitle>
          <DialogDescription>
            Everyone on your organization&apos;s staff can download it.
          </DialogDescription>
        </DialogHeader>
        <AddDocumentForm
          error={problem ?? adding.error}
          working={adding.isPending}
          onProblem={setProblem}
          onAdd={(document) => {
            setProblem(null);
            adding.mutate(document);
          }}
          onCancel={() => changeOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function RemoveDocumentDialog({
  document,
  open,
  onClose,
  finalFocus,
}: {
  document: StaffDocument;
  open: boolean;
  onClose: (removed: boolean) => void;
  finalFocus: () => HTMLElement | true;
}) {
  const removing = useDocumentChange(
    removeStaffDocument,
    "The document was removed.",
    () => onClose(true),
  );

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !removing.isPending) {
          onClose(false);
        }
      }}
    >
      <AlertDialogContent finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Remove <span className="wrap-anywhere">{document.title}</span>?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Staff can no longer download it, and the file is deleted. This
            can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Problem error={removing.error} />
        <WorkStatus>
          {removing.isPending ? "Removing the document…" : null}
        </WorkStatus>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing.isPending}>
            Cancel
          </AlertDialogCancel>
          <WorkingButton
            type="button"
            variant="destructive"
            working={removing.isPending}
            onClick={() => removing.mutate(document.fileId)}
          >
            Remove document
          </WorkingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DocumentItem({
  document,
  onRemove,
}: {
  document: StaffDocument;
  onRemove: ((opener: HTMLElement) => void) | null;
}) {
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <Item variant="outline">
      <ItemContent>
        <ItemTitle>
          <span className="wrap-anywhere">{document.title}</span>
        </ItemTitle>
        <ItemDescription>
          {formatFileSize(document.byteSize)}, added{" "}
          {ADDED_ON.format(new Date(document.addedAt))}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          type="button"
          variant="outline"
          aria-label={`Download ${document.title}`}
          onClick={() =>
            runDetached(download(staffDocumentPath(document.fileId)))
          }
          {...buttonProps}
        >
          Download
        </Button>
        {onRemove ? (
          <Button
            type="button"
            variant="ghost"
            aria-label={`Remove ${document.title}`}
            onClick={(event) => onRemove(event.currentTarget)}
          >
            Remove
          </Button>
        ) : null}
      </ItemActions>
    </Item>
  );
}

function LoadProblem({
  error,
  outdated,
  working,
  onRetry,
}: {
  error: Error;
  outdated: boolean;
  working: boolean;
  onRetry: () => void;
}) {
  return (
    <Alert variant="destructive" role="alert">
      <AlertTitle>
        {outdated
          ? "This list may be out of date"
          : "The documents didn’t load"}
      </AlertTitle>
      <AlertDescription>
        <p>{staffDocumentProblem(error)}</p>
        <div className="pt-2">
          <WorkingButton
            type="button"
            variant="outline"
            working={working}
            onClick={onRetry}
          >
            Try again
          </WorkingButton>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function Documents({
  documents,
  canManage,
  headingFocus,
}: {
  documents: StaffDocument[];
  canManage: boolean;
  headingFocus: () => HTMLElement | true;
}) {
  const [removing, setRemoving] = useState<StaffDocument | null>(null);
  const [open, setOpen] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);

  const list =
    documents.length === 0 ? (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No documents yet</EmptyTitle>
          <EmptyDescription>
            Handbooks, policies and forms that an administrator adds appear
            here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : (
      <ItemGroup aria-label="Staff documents" className="gap-3">
        {documents.map((document) => (
          <DocumentItem
            key={document.fileId}
            document={document}
            onRemove={
              canManage
                ? (opener) => {
                    openerRef.current = opener;
                    setRemoving(document);
                    setOpen(true);
                  }
                : null
            }
          />
        ))}
      </ItemGroup>
    );

  return (
    <>
      {list}
      {removing ? (
        <RemoveDocumentDialog
          key={removing.fileId}
          document={removing}
          open={open}
          finalFocus={() =>
            openerRef.current?.isConnected ? openerRef.current : headingFocus()
          }
          onClose={(removed) => {
            if (removed) {
              openerRef.current = null;
            }

            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

function DocumentList({ canManage }: { canManage: boolean }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();

  const query = useQuery({
    queryKey: STAFF_DOCUMENTS_QUERY_KEY,
    queryFn: ({ signal }) => loadStaffDocuments(signal),
  });

  const retry = async () => {
    const { isSuccess } = await query.refetch();

    if (isSuccess) {
      headingRef.current?.focus();
    }
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 ref={headingRef} id={headingId} tabIndex={-1} className="sr-only">
        Documents
      </h2>
      {query.isError ? (
        <LoadProblem
          error={query.error}
          outdated={query.data !== undefined}
          working={query.isFetching}
          onRetry={() => runDetached(retry())}
        />
      ) : null}
      {query.data ? (
        <Documents
          documents={query.data}
          canManage={canManage}
          headingFocus={() => headingRef.current ?? true}
        />
      ) : null}
      {query.isPending ? (
        <div
          className="flex flex-col gap-3"
          role="status"
          aria-label="Loading documents"
        >
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : null}
    </section>
  );
}

export default function StaffDocumentsPage() {
  const { capabilities } = useMC();
  const canManage = capabilities.includes("people.manage_members");

  return (
    <PageShell
      title="Staff documents"
      description="Handbooks, policies and forms for your organization's staff."
      density="compact"
      actions={canManage ? <AddDocumentDialog /> : null}
    >
      <DocumentList canManage={canManage} />
    </PageShell>
  );
}
