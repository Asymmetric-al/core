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

const STRIPPED =
  /[\u007F-\u0084\u0086-\u009F\u00AD\u061C\u070F\u115F\u1160\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF0-\uFFFB\u{13430}-\u{1343F}\u{13441}-\u{13442}\u{1BCA0}-\u{1BCA3}\u{1D159}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|[\u034F\u17B4\u17B5\u180B-\u180F\uFE00-\uFE0F]/gu;

const SPACES =
  /[\t\n\v\f\r\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu;

function stripAsciiControls(value: string) {
  let result = "";

  for (const char of value) {
    const code = char.codePointAt(0);

    if (
      code !== undefined &&
      ((code >= 0x01 && code <= 0x08) || (code >= 0x0e && code <= 0x1f))
    ) {
      continue;
    }

    result += char;
  }

  return result;
}

function sameText(value: string) {
  return stripAsciiControls(value)
    .replaceAll(STRIPPED, "")
    .normalize("NFC")
    .replaceAll(SPACES, " ")
    .trim();
}

export function partnerIntent(values: PartnerFormValues): string {
  return JSON.stringify([
    sameText(values.name),
    sameText(values.phone) || null,
    values.type,
    values.frequency,
    sameText(values.location),
  ]);
}
