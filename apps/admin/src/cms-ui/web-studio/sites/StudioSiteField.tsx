"use client";

import { SelectInput, useDocumentInfo } from "@payloadcms/ui";

import { isString } from "../../../../lib/value-guards";
import { useOwnField } from "../collections/shared/document-workspace/held-document";
import { useStudioSites } from "./studio-sites";

import type { RelationshipFieldClientProps } from "payload";

export function StudioSiteField({
  field,
  path: pathFromProps,
  readOnly,
}: Pick<RelationshipFieldClientProps, "field" | "path" | "readOnly">) {
  const { disabled, initialValue, isHeld, path, setValue, showError, value } =
    useOwnField<string | undefined>({ potentiallyStalePath: pathFromProps });

  const sites = useStudioSites();
  const { collectionSlug, id: documentId } = useDocumentInfo();
  const savedMenu = collectionSlug === "navigation" && isString(documentId);

  if (sites.isPending) {
    return null;
  }

  const options = (sites.data ?? []).map(({ id, label }) => ({
    label,
    value: id,
  }));

  if (options.length === 1 && options[0]?.value === initialValue) {
    return null;
  }

  let description: string | undefined;

  if (sites.isError) {
    description = "Websites didn't load. Reload the page to try again.";
  } else if (options.length === 0) {
    description =
      "This organization has no website in Web Studio yet, so this cannot be saved.";
  }

  return (
    <SelectInput
      path={path}
      name={field.name}
      label={field.label}
      required={field.required}
      readOnly={
        savedMenu || readOnly || disabled || isHeld || description !== undefined
      }
      showError={showError}
      isClearable={false}
      options={options}
      value={options.some((option) => option.value === value) ? value : ""}
      description={description}
      onChange={(option) => {
        if (!Array.isArray(option) && isString(option?.value)) {
          setValue(option.value);
        }
      }}
    />
  );
}
