import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

const entries = z.record(z.string(), z.json());

export const storedMetadata = entries.nullable();

export type CustomMetadata = z.infer<typeof storedMetadata>;

export const customMetadata = entries
  .nullish()
  .transform((found): CustomMetadata =>
    found && Object.keys(found).length > 0 ? found : null,
  );

export const sameMetadata = (a: CustomMetadata, b: CustomMetadata) =>
  isDeepStrictEqual(a, b);
