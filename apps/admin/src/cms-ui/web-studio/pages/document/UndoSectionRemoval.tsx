"use client";

import { useIsHeld } from "../../collections/shared/document-workspace/held-document";
import { UndoRemoval } from "../../collections/shared/document-workspace/UndoRemoval";
import { useAllFormFields, useDocumentInfo, useForm } from "@payloadcms/ui";
import { useState } from "react";

import type { FormState } from "payload";

function removedSection(before: FormState, after: FormState) {
  const previous = before.layout?.rows ?? [];
  const current = after.layout?.rows ?? [];

  if (previous.length !== current.length + 1) {
    return null;
  }

  const ids = new Set(current.map((row) => row.id));
  const rowIndex = previous.findIndex((row) => !ids.has(row.id));
  const row = previous[rowIndex];

  if (
    !row?.blockType ||
    current.some(
      (next, index) =>
        previous[index < rowIndex ? index : index + 1]?.id !== next.id,
    )
  ) {
    return null;
  }

  const prefix = `layout.${rowIndex}.`;
  const subFieldState: FormState = {};

  for (const [key, field] of Object.entries(before)) {
    if (key.startsWith(prefix)) {
      subFieldState[key.slice(prefix.length)] = { ...field };
    }
  }

  return { rowId: row.id, rowIndex, blockType: row.blockType, subFieldState };
}

export function UndoSectionRemoval() {
  const [fields] = useAllFormFields();
  const { id } = useDocumentInfo();
  const { addFieldRow, disabled } = useForm();
  const isHeld = useIsHeld();
  const [previous, setPrevious] = useState({ fields, id });

  const [removed, setRemoved] =
    useState<ReturnType<typeof removedSection>>(null);

  if (fields !== previous.fields || id !== previous.id) {
    setPrevious({ fields, id });

    if (id === previous.id) {
      const before = previous.fields.layout?.rows ?? [];
      const after = fields.layout?.rows ?? [];

      if (
        before.length !== after.length ||
        before.some((row, index) => row.id !== after[index]?.id)
      ) {
        setRemoved(isHeld ? null : removedSection(previous.fields, fields));
      }
    } else {
      setRemoved(null);
    }
  }

  function restore() {
    if (!removed) {
      return;
    }

    const { rowIndex, blockType, subFieldState } = removed;
    addFieldRow({
      rowIndex,
      blockType,
      subFieldState,
      path: "layout",
      schemaPath: "pages.layout",
    });
    setRemoved(null);

    requestAnimationFrame(() => {
      document
        .querySelector(`#layout-row-${rowIndex}`)
        ?.querySelector<HTMLElement>("button, input, textarea")
        ?.focus();
    });
  }

  return (
    <UndoRemoval
      label="Section changes"
      message="Section removed."
      removalId={disabled ? undefined : removed?.rowId}
      onUndo={restore}
    />
  );
}
