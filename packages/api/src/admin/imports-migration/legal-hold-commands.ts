import type { Json } from "@asym/database/types";
import { z } from "zod";

import { createDataToolsAccess, switchDecision } from "./data-tools-access";
import type {
  AccessDecision,
  AccessPorts,
  AccessSubject,
} from "./data-tools-access";
import { HOLD_REASONS, RELEASE_REASONS } from "./legal-hold-records";
import type {
  ChangedHold,
  FoundHolds,
  HoldAuthority,
  LegalHoldRecords,
} from "./legal-hold-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

export interface LegalHoldPorts {
  readonly access?: AccessPorts | undefined;
  readonly openRecords: (
    authority: HoldAuthority,
  ) => Promise<LegalHoldRecords | undefined>;
}

const placing = {
  operationId: z.guid(),
  reason: z.enum(HOLD_REASONS),
  reviewOn: z.iso.date(),
};

const placeSchema = z.discriminatedUnion("scope", [
  z.strictObject({ ...placing, scope: z.literal("ministry") }),
  z.strictObject({
    ...placing,
    scope: z.literal("import"),
    importId: z.guid(),
  }),
]);

const releaseSchema = z.strictObject({
  operationId: z.guid(),
  holdId: z.guid(),
  reason: z.enum(RELEASE_REASONS),
});

const anySchema = z.unknown();

export function createLegalHoldCommands({
  access,
  openRecords,
}: LegalHoldPorts) {
  const dataTools = createDataToolsAccess(access);

  const authorityOf = async (
    subject: AccessSubject,
  ): Promise<HoldAuthority | Extract<AccessDecision, { allowed: false }>> => {
    const member = await dataTools.use(subject, switchDecision("legal_hold"));

    if (member.allowed) {
      return "member";
    }

    if (member.reason !== "not_held") {
      return member;
    }

    const asym = await dataTools.decideAsymLegalHold(subject);

    return asym.allowed ? "asym_legal" : asym;
  };

  const run = async <Request, Answer>(
    subject: AccessSubject,
    schema: z.ZodType<Request>,
    given: Json,
    work: (
      records: LegalHoldRecords,
      request: Request,
    ) => Promise<Answer | Refused>,
  ): Promise<Answer | Refused> => {
    const authority = await authorityOf(subject);

    if (authority instanceof Object) {
      return refuse(
        authority.reason === "not_held"
          ? "access_refused"
          : "temporarily_unavailable",
      );
    }

    const request = schema.safeParse(given);

    if (!request.success) {
      return refuse("request_refused");
    }

    const records = await openRecords(authority);

    return records === undefined
      ? refuse("temporarily_unavailable")
      : await work(records, request.data);
  };

  return {
    place: async (
      subject: AccessSubject,
      given: Json,
    ): Promise<ChangedHold | Refused> =>
      await run(
        subject,
        placeSchema,
        given,
        async (records, hold) => await records.place(hold),
      ),

    release: async (
      subject: AccessSubject,
      given: Json,
    ): Promise<ChangedHold | Refused> =>
      await run(
        subject,
        releaseSchema,
        given,
        async (records, release) => await records.release(release),
      ),

    list: async (subject: AccessSubject): Promise<FoundHolds | Refused> =>
      await run(
        subject,
        anySchema,
        null,
        async (records) => await records.list(),
      ),
  };
}
