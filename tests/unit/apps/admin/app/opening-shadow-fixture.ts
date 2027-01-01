import type { OpeningShadowAnswer } from "@asym/api/field-accounts/opening-shadow/answer";

type Opening = NonNullable<OpeningShadowAnswer["opening"]>;

export type Shadow = NonNullable<OpeningShadowAnswer["shadow"]>;

export type ShadowResult = NonNullable<Shadow["result"]>;

export const ENTITY = "e1111111-1111-4111-8111-111111111111";

export const MANIFEST = "a1111111-1111-4111-8111-111111111111";

export const SHADOW = "c1111111-1111-4111-8111-111111111111";

export const ana = {
  id: "f1111111-1111-4111-8111-111111111111",
  name: "Ana and Bo, Tirana",
  openingMinor: "0",
  countedMinor: "1250050",
  givingMinor: "1250050",
  notPlacedMinor: "0",
};

export const water = {
  id: "f2222222-2222-4222-8222-222222222222",
  name: "Water project",
  openingMinor: "0",
  countedMinor: "400075",
  givingMinor: "400075",
  notPlacedMinor: "0",
};

export const opening: Opening = {
  manifestId: MANIFEST,
  version: 1,
  throughDate: "2026-03-01",
  timeZone: "America/Chicago",
  preparedAt: "2026-12-28T09:00:00Z",
};

export const matching: ShadowResult = {
  outcome: "matches",
  resultSha256: "a".repeat(64),
  comparedAt: "2026-12-29T14:05:00Z",
  causes: [],
  coverage: { linesBefore: 12, linesSince: 1302 },
  gifts: { compared: 1000, failed: 0, since: 0 },
  control: {
    giftsMinor: "1765260",
    countedMinor: "1650125",
    leftOutMinor: "115135",
    failedMinor: "0",
  },
  failed: [],
  accountCount: 2,
  accountsDiffering: 0,
  accounts: [ana, water],
  hasMoreAccounts: false,
  leftOut: [],
  late: { gifts: 0, amountMinor: "0" },
  pins: { links: 2, environment: "production", rulesSha256: "b".repeat(64) },
};

export const shadowOf = (changes: Partial<Shadow> = {}): Shadow => ({
  id: SHADOW,
  version: 1,
  startedAt: "2026-12-29T14:00:00Z",
  opening: {
    version: 1,
    throughDate: "2026-03-01",
    timeZone: "America/Chicago",
  },
  giftsExpected: 1000,
  giftsDone: 1000,
  changes: [],
  result: null,
  ...changes,
});

export const compared = (
  changes: Partial<ShadowResult> = {},
  shadow: Partial<Shadow> = {},
) => shadowOf({ result: { ...matching, ...changes }, ...shadow });
