import { z } from "zod";

import type { JsonBodyObject, JsonBodyValue } from "../../../lib/value-guards";

export type PayloadDocument = JsonBodyObject & { id: string };

export const payloadFieldValueSchema: z.ZodType<JsonBodyValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.undefined(),
    z.date().transform((value) => value.toISOString()),
    z.array(payloadFieldValueSchema),
    z.record(z.string(), payloadFieldValueSchema),
  ]),
);

export const payloadDocumentSchema: z.ZodType<PayloadDocument> = z
  .object({
    id: z.union([z.string(), z.number()]).transform(String),
  })
  .catchall(payloadFieldValueSchema);
