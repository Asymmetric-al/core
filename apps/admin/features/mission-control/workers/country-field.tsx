"use client";

import { isCountryCode } from "@asym/api/admin/worker-country-risk/contract";
import {
  Field,
  FieldDescription,
  FieldError,
} from "@asym/ui/components/shadcn/field";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import type { SearchableSelectOption } from "@asym/ui/components/shadcn/searchable-select";

const LETTERS = "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z".split(
  " ",
);

const regions = new Intl.DisplayNames("en", { type: "region" });

export const countryName = (code: string) => regions.of(code) ?? code;

const COUNTRY_ITEMS = LETTERS.flatMap((first) =>
  LETTERS.flatMap((second) => {
    const code = `${first}${second}`;

    return isCountryCode(code)
      ? [{ value: code, label: countryName(code) }]
      : [];
  }),
).sort((left, right) => left.label.localeCompare(right.label, "en"));

export function ChoiceField({
  id,
  label,
  items,
  value,
  onChange,
  disabled,
  placeholder,
  description,
  error,
}: {
  id: string;
  label: string;
  items: readonly SearchableSelectOption[];
  value: string | null;
  onChange: (value: string | null) => void;
  disabled: boolean;
  placeholder: string;
  description?: string;
  error?: string;
}) {
  const describedBy = [
    description ? `${id}-help` : null,
    error ? `${id}-error` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Field data-invalid={error ? true : undefined}>
      <SearchableSelect
        id={id}
        label={label}
        labelClassName="text-sm font-medium"
        items={items}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
      />
      {description ? (
        <FieldDescription id={`${id}-help`}>{description}</FieldDescription>
      ) : null}
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}

export function CountryField(
  props: Omit<Parameters<typeof ChoiceField>[0], "items" | "placeholder">,
) {
  return (
    <ChoiceField
      {...props}
      items={COUNTRY_ITEMS}
      placeholder="Choose a country"
    />
  );
}

export function ExposureNotice({ text }: { text: string }) {
  return (
    <p>
      {text
        .split("**")
        .map((part, index) =>
          index % 2 === 1 ? <strong key={part}>{part}</strong> : part,
        )}
    </p>
  );
}
