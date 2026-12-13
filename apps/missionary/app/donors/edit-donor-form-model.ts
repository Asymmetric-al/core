import { z } from "zod";

const PREFERRED_CONTACT_VALUES = ["email", "phone", "text"] as const;

export const editDonorSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  phone: z.string(),
  mobile: z.string(),
  work_phone: z.string(),
  preferred_contact: z.enum(PREFERRED_CONTACT_VALUES).nullable(),
  location: z.string(),
  website: z.string(),
  organization: z.string(),
  spouse: z.string(),
  birthday: z.string(),
  anniversary: z.string(),
});

export type EditDonorFormValues = z.infer<typeof editDonorSchema>;

export type EditDonorFormSource = {
  name?: string | null;
  phone?: string | null;
  mobile?: string | null;
  work_phone?: string | null;
  preferred_contact?: "email" | "phone" | "text" | null;
  location?: string | null;
  website?: string | null;
  organization?: string | null;
  spouse?: string | null;
  birthday?: string | null;
  anniversary?: string | null;
};

export function createInitialEditDonorFormValues(
  donor?: EditDonorFormSource | null,
): EditDonorFormValues {
  return {
    name: donor?.name || "",
    phone: donor?.phone || "",
    mobile: donor?.mobile || "",
    work_phone: donor?.work_phone || "",
    preferred_contact: donor?.preferred_contact || null,
    location: donor?.location || "",
    website: donor?.website || "",
    organization: donor?.organization || "",
    spouse: donor?.spouse || "",
    birthday: donor?.birthday || "",
    anniversary: donor?.anniversary || "",
  };
}

export type EditDonorPatch = Partial<EditDonorFormValues>;

export function buildEditDonorPatch(
  initial: EditDonorFormValues,
  values: EditDonorFormValues,
): EditDonorPatch {
  const patch: Record<string, unknown> = {};

  for (const key of Object.keys(values) as Array<keyof EditDonorFormValues>) {
    if (values[key] !== initial[key]) {
      patch[key] = values[key];
    }
  }

  return patch as EditDonorPatch;
}
