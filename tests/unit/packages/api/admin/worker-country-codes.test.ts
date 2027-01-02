import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COUNTRY_CODES,
  isCountryCode,
  workerCountryBodySchema,
} from "../../../../../packages/api/src/admin/worker-country-risk/contract";

describe("AL-2687: the countries a worker can be assessed by", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("are the 249 assigned ISO 3166-1 alpha-2 codes, once each and in order", () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRY_CODES).size).toBe(249);
    expect(COUNTRY_CODES).toEqual(COUNTRY_CODES.toSorted());
    expect(COUNTRY_CODES.every((code) => /^[A-Z]{2}$/u.test(code))).toBe(true);
  });

  it.each(["GB", "NO", "RS", "ME", "RU", "CW", "BQ", "SX", "SS", "TL", "AQ"])(
    "take %s",
    (countryCode) => {
      expect(isCountryCode(countryCode)).toBe(true);
      expect(
        workerCountryBodySchema.safeParse({ countryCode, reason: "Posting" })
          .success,
      ).toBe(true);
    },
  );

  it.each([
    "UK",
    "YU",
    "SU",
    "AN",
    "CS",
    "DD",
    "ZR",
    "BU",
    "TP",
    "FX",
    "EU",
    "XK",
    "ZZ",
    "gb",
    "GBR",
    " GB",
    "",
  ])("refuse %j", (countryCode) => {
    expect(isCountryCode(countryCode)).toBe(false);
    expect(
      workerCountryBodySchema.safeParse({ countryCode, reason: "Posting" })
        .success,
    ).toBe(false);
  });

  it("do not depend on what the engine knows about regions", () => {
    vi.spyOn(Intl, "getCanonicalLocales").mockImplementation((locale) =>
      [locale ?? []].flat(),
    );
    vi.spyOn(Intl.DisplayNames.prototype, "of").mockReturnValue("Somewhere");

    expect(
      ["UK", "YU", "SU", "AN"].filter((code) => isCountryCode(code)),
    ).toEqual([]);
    expect(isCountryCode("GB")).toBe(true);
  });
});
