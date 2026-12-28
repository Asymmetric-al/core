"use client";

import { registerUnsavedWork } from "@asym/database/unsaved-work";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
} from "@asym/ui/components/shadcn/sheet";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useEffect, useState } from "react";
import type { ComponentProps, ComponentType } from "react";

import { UnsavedNote } from "@/features/mission-control/unsaved-note";

import type { DetailDrawer } from "./detail-drawer";

type DrawerProps = ComponentProps<typeof DetailDrawer>;

interface TypedNote {
  donorId: string;
  body: string;
}

function PendingRecord({
  name,
  body,
  onChange,
  onClose,
}: {
  name: string;
  body: string;
  onChange: (body: string) => void;
  onClose: () => void;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 250);

    return () => window.clearTimeout(timer);
  }, []);

  return visible ? (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <SheetContent className="w-full sm:max-w-2xl">
        <div className="flex flex-col gap-4 p-6">
          <SheetTitle>{name}</SheetTitle>
          <SheetDescription>
            Loading record… You can start a note now.
          </SheetDescription>
          <Textarea
            aria-label="Add a note"
            placeholder="Log a note, call, or meeting…"
            value={body}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </div>
      </SheetContent>
    </Sheet>
  ) : null;
}

export function RecordDrawerHost({
  Drawer,
  record,
  pending,
  refusedDonorId,
  ...drawer
}: Omit<DrawerProps, "contact" | "initialNote" | "onNoteChange"> & {
  Drawer: ComponentType<DrawerProps>;
  record: DrawerProps["contact"] | null;
  refusedDonorId: string | null;
  pending?: { donorId: string; name: string };
}) {
  const [typed, setTyped] = useState<TypedNote | null>(null);
  const [kept, setKept] = useState<TypedNote | null>(null);

  const activeId = record?.id ?? pending?.donorId;

  if (typed && typed.donorId !== activeId) {
    setTyped(null);

    if (typed.donorId === refusedDonorId && typed.body.trim()) {
      setKept(typed);
    }
  } else if (kept && kept.donorId === activeId) {
    setTyped(kept);
    setKept(null);
  }

  const hasTypedNote = Boolean(typed?.body.trim());

  useEffect(
    () => (hasTypedNote ? registerUnsavedWork(() => true) : undefined),
    [hasTypedNote],
  );

  const noteChanged = (donorId: string, body: string) => {
    setTyped((note) =>
      body || note?.donorId === donorId ? { donorId, body } : note,
    );
    setKept((note) => (note?.donorId === donorId ? null : note));
  };

  return (
    <>
      {pending && !record ? (
        <PendingRecord
          key={pending.donorId}
          name={pending.name}
          onClose={drawer.onClose}
          body={typed?.body ?? ""}
          onChange={(body) => noteChanged(pending.donorId, body)}
        />
      ) : null}
      {record ? (
        <Drawer
          {...drawer}
          key={record.id}
          contact={record}
          initialNote={typed?.body ?? ""}
          onNoteChange={(body) => noteChanged(record.id, body)}
        />
      ) : null}
      {kept ? (
        <div className="mb-4">
          <UnsavedNote
            text={kept.body}
            reason="You can’t open this record now, so your note wasn’t saved."
            onDismiss={() => setKept(null)}
          />
        </div>
      ) : null}
    </>
  );
}
