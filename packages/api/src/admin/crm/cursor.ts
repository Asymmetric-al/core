import { z } from "zod";
import { decodeBase64Url, encodeBase64Url } from "../shared/list-query";

export const crmCursorEnvelope = z.object({
  id: z.string().min(1),
  field: z.string(),
  direction: z.enum(["asc", "desc"]),
  value: z.union([z.string(), z.number(), z.null()]),
});

type CursorEnvelope = z.infer<typeof crmCursorEnvelope>;

export function encodeCursor(
  cursor: Omit<CursorEnvelope, "value"> & {
    value: CursorEnvelope["value"] | boolean;
  },
) {
  return encodeBase64Url(JSON.stringify(cursor));
}

export function decodeCursor<T>(
  value: string | null | undefined,
  schema: z.ZodType<T>,
): T | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = schema.safeParse(JSON.parse(decodeBase64Url(value)));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
