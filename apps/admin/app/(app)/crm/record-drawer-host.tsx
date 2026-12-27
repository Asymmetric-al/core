"use client";

import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { useEffect, useState } from "react";
import type { ComponentProps, ComponentType } from "react";

import { UnsavedNote } from "@/features/mission-control/unsaved-note";

import type { DetailDrawer } from "./detail-drawer";

type DrawerProps = ComponentProps<typeof DetailDrawer>;

interface TypedNote {
  donorId: string;
  body: string;
}

export function RecordDrawerHost({
  Drawer,
  record,
  refusedDonorId,
  ...drawer
}: Omit<DrawerProps, "contact" | "initialNote" | "onNoteChange"> & {
  Drawer: ComponentType<DrawerProps>;
  record: DrawerProps["contact"] | null;
  refusedDonorId: string | null;
}) {
  const [typed, setTyped] = useState<TypedNote | null>(null);
  const [kept, setKept] = useState<TypedNote | null>(null);

  if (typed && typed.donorId !== record?.id) {
    setTyped(null);

    if (typed.donorId === refusedDonorId && typed.body.trim()) {
      setKept(typed);
    }
  } else if (kept && kept.donorId === record?.id) {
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
