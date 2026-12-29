"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useAllFormFields, useDocumentInfo, useForm } from "@payloadcms/ui";
import { useEffect, useId, useRef, useState } from "react";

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

  return { rowIndex, blockType: row.blockType, subFieldState };
}

export function UndoSectionRemoval() {
  const [fields] = useAllFormFields();
  const { id } = useDocumentInfo();
  const { addFieldRow, disabled } = useForm();
  const button = useRef<HTMLButtonElement>(null);
  const statusId = useId();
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
        setRemoved(removedSection(previous.fields, fields));
      }
    } else {
      setRemoved(null);
    }
  }

  useEffect(() => {
    if (removed) {
      button.current?.focus();
    }
  }, [removed]);

  const offered = removed && !disabled;

  function restore() {
    if (!removed) {
      return;
    }

    addFieldRow({ ...removed, path: "layout", schemaPath: "pages.layout" });
    setRemoved(null);

    requestAnimationFrame(() => {
      document
        .querySelector(`#layout-row-${removed.rowIndex}`)
        ?.querySelector<HTMLElement>("button, input, textarea")
        ?.focus();
    });
  }

  return (
    <div className={offered ? "flex items-center gap-2 py-2" : undefined}>
      <span
        id={statusId}
        role="status"
        aria-label="Section changes"
        className="text-sm"
      >
        {offered ? "Section removed." : ""}
      </span>
      {offered && (
        <Button
          ref={button}
          aria-describedby={statusId}
          type="button"
          variant="outline"
          size="sm"
          onClick={restore}
        >
          Undo removal
        </Button>
      )}
    </div>
  );
}
