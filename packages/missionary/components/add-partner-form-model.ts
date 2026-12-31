import { normalizeSafetyText } from "@asym/lib/search-text";
import { z } from "zod";

const PARTNER_TYPE_VALUES = [
  "Person",
  "Church",
  "Organization",
  "Individual",
] as const;

const PARTNER_FREQUENCY_VALUES = [
  "Monthly",
  "One-Time",
  "Annually",
  "Irregular",
] as const;

export const PARTNER_FREQUENCY_OPTIONS = [
  { label: "Monthly", value: "Monthly" },
  { label: "One-Time", value: "One-Time" },
  { label: "Annually", value: "Annually" },
  { label: "Irregular or not known", value: "Irregular" },
] as const satisfies readonly {
  label: string;
  value: (typeof PARTNER_FREQUENCY_VALUES)[number];
}[];

export function expectedGivingLabel(frequency: string): string {
  return (
    PARTNER_FREQUENCY_OPTIONS.find((option) => option.value === frequency)
      ?.label ??
    (frequency.trim() || "Not known")
  );
}

export const partnerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  phone: z.string(),
  type: z.enum(PARTNER_TYPE_VALUES, "Choose who this partner is"),
  frequency: z.enum(
    PARTNER_FREQUENCY_VALUES,
    "Choose how often you expect this partner to give",
  ),
  location: z.string().trim().min(2, "Location is required"),
});

export type PartnerFormValues = z.infer<typeof partnerSchema>;

type PartnerFormDraft = Omit<PartnerFormValues, "frequency" | "type"> & {
  type: PartnerFormValues["type"] | null;
  frequency: PartnerFormValues["frequency"] | null;
};

export type PartnerCommandBody = {
  name: string;
  phone: string | null;
  type: PartnerFormValues["type"];
  frequency: PartnerFormValues["frequency"];
  location: string;
};

export function createInitialPartnerFormValues(): PartnerFormDraft {
  return {
    name: "",
    phone: "",
    type: null,
    frequency: null,
    location: "",
  };
}

export function toPartnerCommandBody(
  values: PartnerFormValues,
): PartnerCommandBody {
  return {
    name: values.name.trim(),
    phone: values.phone.trim() || null,
    type: values.type,
    frequency: values.frequency,
    location: values.location.trim(),
  };
}

export function partnerIntent(values: PartnerFormValues): string {
  return JSON.stringify([
    normalizeSafetyText(values.name),
    normalizeSafetyText(values.phone) || null,
    values.type,
    values.frequency,
    normalizeSafetyText(values.location),
  ]);
}
