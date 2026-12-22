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
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../_lib/route-guards";
import {
  STAFF_DOCUMENTS_QUERY_KEY,
  STAFF_DOCUMENT_ACCEPT,
  addStaffDocument,
  loadStaffDocuments,
  removeStaffDocument,
  staffDocumentPath,
  staffDocumentProblem,
} from "./staff-documents-api";

const ADDED_ON = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

function useDocumentChange<T>(
  change: (input: T) => Promise<void>,
  success: string,
  onDone: () => void,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: change,
    onSuccess: async () => {
      toast.success(success);
      onDone();
      await queryClient.invalidateQueries({
        queryKey: STAFF_DOCUMENTS_QUERY_KEY,
      });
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

function AddDocumentDialog({ onClose }: { onClose: () => void }) {
  const fileId = useId();
  const titleId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");

  const adding = useDocumentChange(
    addStaffDocument,
    "The document was added.",
    onClose,
  );

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    adding.mutate({ file, title });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !adding.isPending) {
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a document</DialogTitle>
          <DialogDescription>
            Everyone on your organization&apos;s staff can download it.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={handleSubmit}
        >
          <Field>
            <FieldLabel htmlFor={fileId}>File</FieldLabel>
            <Input
              id={fileId}
              type="file"
              accept={STAFF_DOCUMENT_ACCEPT}
              disabled={adding.isPending}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
            <FieldDescription>PDF, JPEG or PNG, up to 15 MB.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor={titleId}>Title</FieldLabel>
            <Input
              id={titleId}
              value={title}
              autoComplete="off"
              maxLength={STAFF_DOCUMENT_TITLE_MAX}
              disabled={adding.isPending}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <Problem error={adding.error} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={adding.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={adding.isPending}>
              Add document
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RemoveDocumentDialog({
  document,
  onClose,
}: {
  document: StaffDocument;
  onClose: () => void;
}) {
  const removing = useDocumentChange(
    removeStaffDocument,
    "The document was removed.",
    onClose,
  );

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !removing.isPending) {
          onClose();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {document.title}?</AlertDialogTitle>
          <AlertDialogDescription>
            Staff can no longer download it, and the file is deleted. This
            can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Problem error={removing.error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing.isPending}>
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={removing.isPending}
            onClick={() => removing.mutate(document.fileId)}
          >
            Remove document
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DocumentItem({
  document,
  canManage,
}: {
  document: StaffDocument;
  canManage: boolean;
}) {
  const { download, buttonProps } = useOwnApiDownload();
  const [removing, setRemoving] = useState(false);

  return (
    <li>
      <Item variant="outline">
        <ItemContent>
          <ItemTitle>{document.title}</ItemTitle>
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
          {canManage ? (
            <Button
              type="button"
              variant="ghost"
              aria-label={`Remove ${document.title}`}
              onClick={() => setRemoving(true)}
            >
              Remove
            </Button>
          ) : null}
        </ItemActions>
      </Item>
      {removing ? (
        <RemoveDocumentDialog
          document={document}
          onClose={() => setRemoving(false)}
        />
      ) : null}
    </li>
  );
}

function DocumentList({ canManage }: { canManage: boolean }) {
  const query = useQuery({
    queryKey: STAFF_DOCUMENTS_QUERY_KEY,
    queryFn: ({ signal }) => loadStaffDocuments(signal),
  });

  let body: ReactNode;

  if (query.data?.length === 0) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No documents yet</EmptyTitle>
          <EmptyDescription>
            Handbooks, policies and forms that an administrator adds appear
            here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (query.data) {
    body = (
      <ul aria-label="Staff documents" className="flex flex-col gap-3">
        {query.data.map((document) => (
          <DocumentItem
            key={document.fileId}
            document={document}
            canManage={canManage}
          />
        ))}
      </ul>
    );
  } else if (query.isError) {
    body = (
      <Alert variant="destructive" role="alert">
        <AlertTitle>The documents didn’t load</AlertTitle>
        <AlertDescription>
          <p>{staffDocumentProblem(query.error)}</p>
          <div className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => runDetached(query.refetch())}
            >
              Try again
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  } else {
    body = (
      <div
        className="flex flex-col gap-3"
        role="status"
        aria-label="Loading documents"
      >
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  return body;
}

export default function StaffDocumentsPage() {
  const { capabilities } = useMC();
  const [adding, setAdding] = useState(false);
  const canManage = capabilities.includes("people.manage_members");

  return (
    <PageShell
      title="Staff documents"
      description="Handbooks, policies and forms for your organization's staff."
      density="compact"
      actions={
        canManage ? (
          <Button type="button" onClick={() => setAdding(true)}>
            Add document
          </Button>
        ) : null
      }
    >
      <DocumentList canManage={canManage} />
      {adding ? <AddDocumentDialog onClose={() => setAdding(false)} /> : null}
    </PageShell>
  );
}
