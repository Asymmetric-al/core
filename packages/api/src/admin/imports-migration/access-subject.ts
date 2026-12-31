import { z } from "zod";

export const identifierSchema = z.guid().brand<"ImportsIdentifier">();

export type Identifier = z.output<typeof identifierSchema>;

export function identifier(value: string): Identifier {
  const parsed = identifierSchema.safeParse(value);

  if (!parsed.success) {
    throw new TypeError("An identifier-only field needs an identifier.");
  }

  return parsed.data;
}

export interface AccessSubject {
  readonly tenantId: Identifier;
  readonly personId: Identifier;
}
