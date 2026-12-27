"use client";

import { SelectInput, useField } from "@payloadcms/ui";

import { isString } from "../../../../lib/value-guards";
import { useStudioSites } from "./studio-sites";

import type { RelationshipFieldClientProps } from "payload";

export function StudioSiteField({
  field,
  path: pathFromProps,
  readOnly,
}: Pick<RelationshipFieldClientProps, "field" | "path" | "readOnly">) {
  const { disabled, initialValue, path, setValue, showError, value } = useField<
    string | undefined
  >({ potentiallyStalePath: pathFromProps });

  const sites = useStudioSites();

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

  return (
    <SelectInput
      path={path}
      name={field.name}
      label={field.label}
      required={field.required}
      readOnly={readOnly || disabled || sites.isError}
      showError={showError}
      isClearable={false}
      options={options}
      value={options.some((option) => option.value === value) ? value : ""}
      description={
        sites.isError
          ? "Sites didn't load. Reload the page to try again."
          : undefined
      }
      onChange={(option) => {
        if (!Array.isArray(option) && isString(option?.value)) {
          setValue(option.value);
        }
      }}
    />
  );
}
