import { z } from "zod";

import { LEVEL_SOURCES, SECURITY_LEVELS } from "../workers/envelopes";
import { normalizesToNothing } from "../workers/safety-text";

export const COUNTRY_CODES: readonly string[] = [
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ",
  "BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ",
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ",
  "DE DJ DK DM DO DZ",
  "EC EE EG EH ER ES ET",
  "FI FJ FK FM FO FR",
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY",
  "HK HM HN HR HT HU",
  "ID IE IL IM IN IO IQ IR IS IT",
  "JE JM JO JP",
  "KE KG KH KI KM KN KP KR KW KY KZ",
  "LA LB LC LI LK LR LS LT LU LV LY",
  "MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ",
  "NA NC NE NF NG NI NL NO NP NR NU NZ",
  "OM",
  "PA PE PF PG PH PK PL PM PN PR PS PT PW PY",
  "QA",
  "RE RO RS RU RW",
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ",
  "TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ",
  "UA UG UM US UY UZ",
  "VA VC VE VG VI VN VU",
  "WF WS",
  "YE YT",
  "ZA ZM ZW",
].flatMap((codes) => codes.split(" "));

const ASSIGNED_CODES = new Set(COUNTRY_CODES);

export const isCountryCode = (code: string): boolean =>
  ASSIGNED_CODES.has(code);

export const EXPOSURE_NOTICE =
  "Forward exposure removed. Previously sent emails, issued receipts, and past exports are **not** retracted by this action.";

const TEXT_LIMIT = 1000;
const SOURCE_LIMIT = 200;
const COUNTRIES_LIMIT = 300;
const WORKER_TEXT_LIMIT = 200;

function writtenText(missing: string, limit = TEXT_LIMIT) {
  return z
    .string(missing)
    .refine((value) => !normalizesToNothing(value), missing)
    .refine(
      (value) => (value.match(/./gsu)?.length ?? 0) <= limit,
      `Use at most ${limit.toLocaleString("en-US")} characters.`,
    );
}

const moment = z.iso.datetime({ offset: true });
const level = z.enum(SECURITY_LEVELS, "Choose a level.");
const reason = writtenText("Give a reason.");
const requestId = z.guid("Send this again from the page.");
const expectedVersion = z.int().nonnegative();

const countryCode = z
  .string("Choose a country.")
  .refine(isCountryCode, "Choose a country.");

export const policyBodySchema = z.strictObject({
  requestId,
  expectedVersion,
  source: writtenText("Say where these levels come from.", SOURCE_LIMIT),
  reason,
  countries: z
    .array(z.strictObject({ countryCode, level: level.nullable() }))
    .min(1, "Choose a country.")
    .max(COUNTRIES_LIMIT)
    .refine(
      (rows) =>
        new Set(rows.map((row) => row.countryCode)).size === rows.length,
      "A country is in the list twice.",
    ),
});

export const adoptBodySchema = z.strictObject({
  requestId,
  expectedVersion,
  seedVersion: z.string().min(1).max(64),
  reason,
});

export const workerCountryBodySchema = z.strictObject({ countryCode, reason });

export const readCountryBodySchema = z.strictObject({ reason });

export const lowerBodySchema = z.strictObject({
  expectedLevel: level,
  level,
  clearDoNotPublish: z.boolean(),
  consentedOn: z.iso.date("Say when the worker agreed."),
  consentEvidence: writtenText("Say where the worker’s agreement is recorded."),
  reason,
});

export const keepBodySchema = z.strictObject({
  note: writtenText("Write why this level stays."),
});

export const createBodySchema = z.strictObject({
  displayName: writtenText("Enter a display name.", WORKER_TEXT_LIMIT),
  legalName: writtenText("Enter a legal name.", WORKER_TEXT_LIMIT),
  countryCode,
  realCountry: z.string().max(WORKER_TEXT_LIMIT).nullable(),
  preciseLocation: z.string().max(500).nullable(),
  level: level.nullable(),
  alias: z.string().max(WORKER_TEXT_LIMIT).nullable(),
  aliasIsPseudonym: z.boolean(),
  legalEntityId: z.guid().nullable(),
  reason,
});

const count = z.int().nonnegative();

export const adoptedAnswerSchema = z.strictObject({
  version: z.int().positive(),
  workers_raised: count,
  workers_held: count,
  reviews: count,
  replayed: z.boolean(),
});

export const countryRiskAnswerSchema = z.strictObject({
  version: count,
  countries: z.array(
    z.strictObject({
      country_code: z.string(),
      level,
      own_level: level.nullable(),
      adopted_level: level.nullable(),
      version: z.int().positive(),
      source_ref: z.string(),
      effective_at: moment,
    }),
  ),
  seeds: z.array(
    z.strictObject({
      seed_version: z.string(),
      source_ref: z.string(),
      effective_at: moment,
      countries: count,
    }),
  ),
  workers_without_country: count,
  workers_in_unlisted_countries: count,
  reviews: z.strictObject({
    count,
    open: z.array(
      z.strictObject({
        id: z.guid(),
        party_id: z.guid(),
        kind: z.enum([
          "country_lowered",
          "manual_below_country",
          "alias_required",
        ]),
        country_level: level,
        worker_level: level,
        do_not_publish: z.boolean(),
        opened_at: moment,
      }),
    ),
  }),
});

const protection = {
  party_id: z.guid(),
  security_level: level,
  security_level_source: z.enum(LEVEL_SOURCES),
};

export const workerCountrySetAnswerSchema = z.strictObject({
  ...protection,
  do_not_publish: z.boolean(),
  raised: z.boolean(),
  needs_alias: z.boolean(),
});

export const workerCountryAnswerSchema = z.strictObject({
  party_id: z.guid(),
  country_code: z.string(),
});

export const loweredAnswerSchema = z.strictObject({
  ...protection,
  tenant_id: z.guid(),
  do_not_publish: z.boolean(),
  consent_id: z.guid(),
});

export const createdAnswerSchema = z.strictObject({
  ...protection,
  tenant_id: z.guid(),
  assignment_id: z.guid(),
});

export const keptAnswerSchema = z.strictObject({ changed: z.boolean() });

export type CountryRisk = z.infer<typeof countryRiskAnswerSchema>;
