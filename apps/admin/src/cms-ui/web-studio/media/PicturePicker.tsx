"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { RelationshipInput, useFormFields } from "@payloadcms/ui";
import { useLayoutEffect, useRef, useState } from "react";

import { isString } from "../../../../lib/value-guards";
import { CollectionImage } from "../collections/shared/collection-image";
import { useOwnField } from "../collections/shared/document-workspace/held-document";
import { documentReferenceId } from "../collections/shared/document-workspace/use-document-release-head";
import { mediaAddress } from "./media-upload";
import { PicturePanel } from "./PicturePanel";
import type { RelationshipFieldClientProps, ValueWithRelation } from "payload";

const media = ["media"];

function selection(id: string | null): ValueWithRelation | null {
  return id ? { relationTo: "media", value: id } : null;
}

function focusPicker(element: HTMLDivElement | null) {
  element?.querySelector<HTMLInputElement>('[role="combobox"]')?.focus();
}

export function PicturePicker({
  field,
  path,
  readOnly,
}: RelationshipFieldClientProps) {
  const site = useFormFields(([state]) =>
    documentReferenceId.parse(state.site?.value),
  );

  const input = useOwnField<string | null>({ potentiallyStalePath: path });
  const current = documentReferenceId.parse(input.value);
  const picker = useRef<HTMLDivElement>(null);
  const [searchRevision, setSearchRevision] = useState(0);
  const announce = useStatusAnnouncer();

  const [pending, setPending] = useState<{
    site: string;
    id: string;
    label: string;
    current: string | null;
  } | null>(null);

  const disabled = readOnly || input.disabled || !site;

  const isClosed = disabled || input.isHeld;

  const candidate =
    !isClosed && pending?.site === site && pending.current === current
      ? pending
      : null;

  const id = candidate?.id ?? current;
  const thumbnail = id && mediaAddress(id, "w320");

  useLayoutEffect(() => {
    if (searchRevision > 0) {
      focusPicker(picker.current);
    }
  }, [searchRevision]);

  function change(value: ValueWithRelation | null) {
    const next = documentReferenceId.parse(value?.value);

    if (next && site && next !== current) {
      const label =
        value && "label" in value && isString(value.label)
          ? value.label.trim()
          : "";

      announce("");
      setPending({ site, id: next, label, current });

      if (current) {
        setSearchRevision((revision) => revision + 1);
      }
    } else {
      setPending(null);

      if (!next) {
        input.setValue(null);
      }
    }
  }

  function finish(message: string) {
    setPending(null);
    focusPicker(picker.current);
    announce(message);
  }

  return (
    <div ref={picker} className="grid min-w-0 gap-3">
      <RelationshipInput
        key={searchRevision}
        path={input.path}
        relationTo={media}
        hasMany={false}
        label={field.label}
        required={field.required}
        readOnly={isClosed}
        allowCreate={false}
        allowEdit={false}
        showError={input.showError}
        filterOptions={input.filterOptions}
        value={selection(current)}
        initialValue={selection(documentReferenceId.parse(input.initialValue))}
        onChange={change}
      />
      {input.showError && (
        <p role="alert" className="text-destructive">
          {input.errorMessage}
        </p>
      )}
      {!site && <p>Choose a website first.</p>}
      {candidate && (
        <div className="flex flex-wrap items-center gap-2">
          {thumbnail && <CollectionImage src={thumbnail} size={40} />}
          <p role="status" className="min-w-0 wrap-anywhere">
            {candidate.label && <strong>{candidate.label} · </strong>}
            Not on the page yet.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => finish("Choice cancelled.")}
          >
            Cancel choice
          </Button>
        </div>
      )}
      {id && site && !disabled && (
        <PicturePanel
          key={id}
          siteId={site}
          assetId={id}
          choose={
            candidate
              ? () => {
                  input.setValue(candidate.id);
                  finish("Picture added.");
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
