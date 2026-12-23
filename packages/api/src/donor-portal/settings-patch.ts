import { custodyImagePath } from "@asym/database/media-address";
import { z } from "zod";

const donorAvatarUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (value) =>
      Boolean(custodyImagePath(value) && !value.includes("?")) ||
      z.url().safeParse(value).success,
    "Invalid avatar URL",
  );

export const donorPortalPatchSchema = z
  .object({
    firstName: z.string().trim().max(120).optional(),
    lastName: z.string().trim().max(120).optional(),
    displayName: z.string().trim().max(240).optional(),
    phone: z.string().trim().max(80).nullable().optional(),
    avatarUrl: donorAvatarUrlSchema.nullable().optional(),
    preferredContact: z.string().trim().max(40).optional(),
    receiptEmailFrequency: z.string().trim().max(40).optional(),
    defaultUpdateFrequency: z.string().trim().max(40).nullable().optional(),
    preferredLanguage: z.string().trim().max(20).optional(),
    doNotContact: z.boolean().optional(),
    newsOptOut: z.boolean().optional(),
    givingPreferences: z
      .object({
        defaultAnonymousToRecipient: z.boolean().optional(),
        defaultAnonymousToPublic: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type DonorSettingsPatch = z.infer<typeof donorPortalPatchSchema>;

export type SplitDisplayName = {
  firstName: string;
  lastName: string;
};

/** Split a snapshot `displayName` into first/last for prefill (last = remainder). */
export function splitDisplayName(
  displayName: string | null | undefined,
): SplitDisplayName {
  const trimmed = (displayName ?? "").trim();

  if (!trimmed) {
    return { firstName: "", lastName: "" };
  }

  const [firstName = "", ...rest] = trimmed.split(/\s+/);

  return { firstName, lastName: rest.join(" ") };
}

function personalNameParts(input: {
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
}): SplitDisplayName {
  const partsMissing = !input.firstName?.trim() && !input.lastName?.trim();

  if (partsMissing && input.fullName?.trim()) {
    return splitDisplayName(input.fullName);
  }

  return {
    firstName: input.firstName ?? "",
    lastName: input.lastName ?? "",
  };
}

export interface DonorProfileFormState {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  avatarUrl: string;
}

export function buildProfileFormState(input: {
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  displayName?: string | null;
  email?: string | null;
  phone?: string | null;
  avatarUrl?: string | null;
}): DonorProfileFormState {
  const structured =
    input.firstName !== undefined || input.lastName !== undefined;

  const { firstName, lastName } = structured
    ? personalNameParts(input)
    : splitDisplayName(input.displayName);

  return {
    firstName,
    lastName,
    email: input.email ?? "",
    phone: input.phone ?? "",
    avatarUrl: input.avatarUrl ?? "",
  };
}

export function buildDonorSettingsPatch(
  input: DonorSettingsPatch,
): DonorSettingsPatch {
  const parsed = donorPortalPatchSchema.parse(input);
  const patch: DonorSettingsPatch = {};

  if (parsed.firstName !== undefined) {
    patch.firstName = parsed.firstName;
  }

  if (parsed.lastName !== undefined) {
    patch.lastName = parsed.lastName;
  }

  if (parsed.displayName !== undefined) {
    patch.displayName = parsed.displayName;
  }

  if (parsed.phone !== undefined) {
    patch.phone = parsed.phone;
  }

  if (parsed.avatarUrl !== undefined) {
    patch.avatarUrl = parsed.avatarUrl;
  }

  if (parsed.preferredContact !== undefined) {
    patch.preferredContact = parsed.preferredContact;
  }

  if (parsed.receiptEmailFrequency !== undefined) {
    patch.receiptEmailFrequency = parsed.receiptEmailFrequency;
  }

  if (parsed.defaultUpdateFrequency !== undefined) {
    patch.defaultUpdateFrequency = parsed.defaultUpdateFrequency;
  }

  if (parsed.preferredLanguage !== undefined) {
    patch.preferredLanguage = parsed.preferredLanguage;
  }

  if (parsed.doNotContact !== undefined) {
    patch.doNotContact = parsed.doNotContact;
  }

  if (parsed.newsOptOut !== undefined) {
    patch.newsOptOut = parsed.newsOptOut;
  }

  if (parsed.givingPreferences !== undefined) {
    patch.givingPreferences = parsed.givingPreferences;
  }

  return patch;
}

export type DonorProfileSettingsPatchResult =
  | { ok: true; patch: DonorSettingsPatch }
  | { ok: false; errorMessage: string };

export type DonorProfileFormValues = Omit<DonorProfileFormState, "email">;

function trimmedFormValues(values: DonorProfileFormValues) {
  return {
    firstName: values.firstName.trim(),
    lastName: values.lastName.trim(),
    phone: values.phone.trim(),
    avatarUrl: values.avatarUrl.trim(),
  };
}

export function buildDonorProfileSettingsPatch(
  values: DonorProfileFormValues,
  baseline: DonorProfileFormValues,
): DonorProfileSettingsPatchResult {
  const next = trimmedFormValues(values);
  const before = trimmedFormValues(baseline);
  const patch: DonorSettingsPatch = {};

  if (next.firstName !== before.firstName) {
    if (!next.firstName) {
      return { ok: false, errorMessage: "First name is required." };
    }

    patch.firstName = next.firstName;
  }

  if (next.lastName !== before.lastName) {
    patch.lastName = next.lastName;
  }

  if (next.phone !== before.phone) {
    patch.phone = next.phone || null;
  }

  if (next.avatarUrl !== before.avatarUrl) {
    patch.avatarUrl = next.avatarUrl || null;
  }

  const parsedPatch = donorPortalPatchSchema.safeParse(patch);

  if (!parsedPatch.success) {
    return { ok: false, errorMessage: "Please check your profile details." };
  }

  return {
    ok: true,
    patch: buildDonorSettingsPatch(parsedPatch.data),
  };
}
