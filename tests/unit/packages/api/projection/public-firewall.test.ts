import { describe, expect, it } from "vitest";

import { policies } from "./fixtures";
import {
  WITHHELD_WORKER_FUND_NAME,
  assertNoRestrictedLegalNameLeak,
  toPublicFundProjection,
  toPublicProjection,
} from "../../../../../packages/api/src/projection/index";

const worker = {
  security_level: "standard",
  do_not_publish: false,
  public_alias: "Cedar",
  display_name: "Jane D.",
  legal_name: "Jane Doe",
  real_country: "Placeholder Country",
  precise_location: "Placeholder Place",
  real_photo_ref: "real-photo",
  legalName: "Jane Doe",
  realCountry: "Placeholder Country",
  preciseLocation: "Placeholder Place",
  realPhotoRef: "real-photo",
  party_restricted: { legal_name: "Jane Doe" },
  bio: "Serves children.",
  photo: "approved-photo",
  country: "Public Country",
  location: "Public City",
};

const PROTECTED = [
  "restricted",
  "high_risk",
  "unheard_of",
  "",
  null,
  undefined,
];

const SECRET =
  /Jane|Doe|Placeholder|real-photo|legal|precise|party_restricted/i;

describe("toPublicProjection", () => {
  it.each(["standard", "sensitive"])("publishes a %s worker", (level) => {
    expect(toPublicProjection({ ...worker, security_level: level })).toEqual({
      publishable: true,
      reachCeiling: "listed",
      name: "Cedar",
      bio: "Serves children.",
      photo: "approved-photo",
      country: "Public Country",
      location: "Public City",
    });
  });

  it.each(PROTECTED)("shows only the alias at level %j", (level) => {
    expect(toPublicProjection({ ...worker, security_level: level })).toEqual({
      publishable: true,
      reachCeiling: "link_only",
      name: "Cedar",
    });
  });

  it.each(["standard", "sensitive", ...PROTECTED])(
    "never carries a locked-room value at level %j",
    (level) => {
      const row = { ...worker, security_level: level };
      expect(JSON.stringify(toPublicProjection(row))).not.toMatch(SECRET);
    },
  );

  it.each([true, null, undefined])(
    "refuses every level when do_not_publish is %j",
    (flag) => {
      for (const level of ["standard", "sensitive", ...PROTECTED]) {
        expect(
          toPublicProjection({
            ...worker,
            security_level: level,
            do_not_publish: flag,
          }),
        ).toEqual({ publishable: false, reachCeiling: "not_public" });
      }
    },
  );

  it.each([
    null,
    "  ",
    "Jane Doe",
    " jane   DOE ",
    "Doe, Jane",
    "J\u00E1ne Do\u00E9",
    "Dr. Jane Doe",
    "JaneDoe",
  ])("refuses a protected worker whose alias is %j", (alias) => {
    expect(
      toPublicProjection({
        ...worker,
        security_level: "restricted",
        public_alias: alias,
      }),
    ).toEqual({ publishable: false, reachCeiling: "not_public" });
  });

  it("does not take a protected worker's name from display_name", () => {
    const { public_alias: _alias, ...row } = worker;

    expect(
      toPublicProjection({ ...row, security_level: "high_risk" }),
    ).toMatchObject({ publishable: false });
    expect(
      toPublicProjection({
        ...row,
        security_level: "high_risk",
        public_name: "Cedar",
      }),
    ).toMatchObject({ publishable: true, name: "Cedar" });
  });

  it.each(PROTECTED)(
    "drops the story at level %j, with or without a legal name to check",
    (level) => {
      const row = { ...worker, security_level: level };

      for (const legal_name of ["Jane Doe", null, undefined]) {
        for (const bio of ["Jane Doe serves.", "Serves children."]) {
          expect(
            toPublicProjection({ ...row, legal_name, bio }),
          ).not.toHaveProperty("bio");
        }
      }
    },
  );

  it.each([
    ["Jane Ann Doe", "Jane Doe"],
    ["Jane Ann Doe", "Doe Jane"],
    ["Jane Ann Doe", "JANEDOE"],
    ["Jane Ann Doe", "Team DoeAnnJane"],
    ["Jane Doe", "Jane\u200BDoe"],
    ["Jane Doe", "Do\u200Be\u200B\tMary Jane"],
    ["Jane\u200BDoe", "Jane Doe"],
    ["Jane Doe", "J\u00ADane D\u2060oe"],
    ["Jane Doe", "Jane\u0085Doe"],
    ["Sukarno", "Su\u200Bkarno"],
    ["Sukarno", "Sukarno family"],
    ["Sukarno", "\uFEFFSu\u200D\u200Ckar\u034Fno\u3164"],
    ["S\u00F8ren \u00D8rsted", "Soren Orsted"],
    ["\u0141ukasz Gro\u00DF", "Lukasz Gross"],
    ["\u00C6gir \u0152uvre", "Aegir Oeuvre"],
    ["\u0110or\u0111e Gu\u00F0mund", "Dorde Gudmund"],
    ["\u00DE\u00F3r Ek", "Thor Ek"],
    ["\u00DE\u00F3r Ek", "Tor Ek"],
  ])("refuses for legal name %j the alias %j", (legal_name, public_alias) => {
    expect(
      toPublicProjection({
        ...worker,
        security_level: "restricted",
        legal_name,
        public_alias,
      }),
    ).toEqual({ publishable: false, reachCeiling: "not_public" });
  });

  it.each(["Jane", "Doe family", "Cedar Ann", "Joanne"])(
    "accepts the alias %j, which the database also accepts",
    (public_alias) => {
      expect(
        toPublicProjection({
          ...worker,
          security_level: "restricted",
          legal_name: "Jane Ann Doe",
          public_alias,
        }),
      ).toMatchObject({ publishable: true, name: public_alias });
    },
  );

  it("refuses a worker with no name to show", () => {
    expect(
      toPublicProjection({ security_level: "standard", do_not_publish: false }),
    ).toMatchObject({ publishable: false });
  });
});

describe("field policies compose with the level", () => {
  const all = ["public_name", "bio", "photo", "country", "location"].map(
    (fieldKey) => ({ fieldKey }),
  );

  const open = policies("public", "parties", all);

  it("withholds a public field on a restricted worker", () => {
    expect(
      toPublicProjection({ ...worker, security_level: "restricted" }, open),
    ).toEqual({
      publishable: true,
      reachCeiling: "link_only",
      name: "Cedar",
    });
    expect(
      toPublicProjection({ ...worker, do_not_publish: true }, open),
    ).toMatchObject({ publishable: false });
  });

  it("withholds what a policy hides, classifies higher or does not name", () => {
    const narrowed = policies("public", "parties", [
      { fieldKey: "public_name" },
      { fieldKey: "bio", visible: false },
      { fieldKey: "photo", sensitivityCategory: "contact" },
      { fieldKey: "country" },
    ]);

    expect(toPublicProjection(worker, narrowed)).toEqual({
      publishable: true,
      reachCeiling: "listed",
      name: "Cedar",
      country: "Public Country",
    });
  });

  it("refuses when the name is not public or the policy is for another surface", () => {
    expect(
      toPublicProjection(worker, policies("public", "parties", [])),
    ).toMatchObject({ publishable: false });
    expect(
      toPublicProjection(worker, policies("mission_control", "parties", all)),
    ).toMatchObject({ publishable: false });
  });
});

describe("secondary leaks", () => {
  const fund = {
    name: "Jane Doe Support",
    slug: "jane-doe-support",
    statement_descriptor: "JANEDOE",
  };

  it("leaves an organization fund and an open worker's fund alone", () => {
    expect(toPublicFundProjection(fund, "organization")).toEqual(fund);
    expect(toPublicFundProjection(fund, worker)).toEqual(fund);
    expect(
      toPublicFundProjection(fund, {
        security_level: "standard",
        do_not_publish: false,
      }),
    ).toEqual(fund);
  });

  it.each(PROTECTED)("shows the alias for a fund at level %j", (level) => {
    const shown = toPublicFundProjection(fund, {
      ...worker,
      security_level: level,
    });

    expect(shown).toEqual({
      name: "Cedar",
      slug: null,
      statement_descriptor: null,
    });
  });

  it("uses the fallback when the worker may not be named", () => {
    for (const owner of [
      { ...worker, do_not_publish: true },
      { ...worker, security_level: "restricted", public_alias: "Jane Doe" },
      {},
    ]) {
      expect(toPublicFundProjection(fund, owner)).toEqual({
        name: WITHHELD_WORKER_FUND_NAME,
        slug: null,
        statement_descriptor: null,
      });
    }
  });

  it("keeps a slug only when it is proven free of the legal name", () => {
    const owner = { ...worker, security_level: "restricted" };
    const safe = { name: "Cedar", slug: "cedar-fund" };
    expect(toPublicFundProjection(safe, owner).slug).toBe("cedar-fund");
    expect(
      toPublicFundProjection(safe, { ...owner, legal_name: null }).slug,
    ).toBeNull();
  });

  it.each([
    "Jane Doe Support",
    "jane-doe",
    "doe_jane",
    "JANEDOE",
    "DoeJane*gift",
    "Team Jane",
  ])(
    "rejects %j for a restricted worker without repeating the name",
    (text) => {
      const owner = { ...worker, security_level: "restricted" };

      let message = "";

      try {
        assertNoRestrictedLegalNameLeak(owner, [text]);
      } catch (error) {
        message = String(error);
      }

      expect(message).toContain("legal name");
      expect(message).not.toMatch(/Jane|Doe/i);
    },
  );

  it.each([
    ["Jane Ann Doe", "JANEDOE"],
    ["Jane Ann Doe", "give-doejane-2027"],
    ["Jane Ann Doe", "Doe Jane"],
    ["Jane Smith", "SMITHFUND"],
    ["Jane Smith", "teamsmith2027"],
    ["Jane Doe", "D\u200Boe family"],
    ["Jane Doe", "Doe\u200Bfamily"],
    ["Sukarno", "Su\u200Bkarno"],
    ["S\u00F8ren \u00D8rsted", "SORENORSTED"],
    ["\u0141ukasz Gro\u00DF", "gross-fund"],
  ])("finds %j inside %j", (legal_name, text) => {
    const owner = { ...worker, security_level: "restricted", legal_name };

    expect(() => assertNoRestrictedLegalNameLeak(owner, [text])).toThrow(
      "legal name",
    );
    expect(
      toPublicFundProjection(
        { name: text, slug: text, statement_descriptor: text },
        owner,
      ),
    ).toEqual({ name: "Cedar", slug: null, statement_descriptor: null });
  });

  it("accepts text without the name, words the alias shares and open workers", () => {
    const owner = { ...worker, security_level: "restricted" };

    expect(() => {
      assertNoRestrictedLegalNameLeak(owner, ["Cedar Fund", null, undefined]);
      assertNoRestrictedLegalNameLeak({ ...owner, public_alias: "Jane C" }, [
        "jane-c",
      ]);
      assertNoRestrictedLegalNameLeak(worker, ["Jane Doe"]);
    }).not.toThrow();
  });

  it("rejects when a restricted worker's legal name was not supplied", () => {
    expect(() =>
      assertNoRestrictedLegalNameLeak(
        { security_level: "restricted", do_not_publish: false },
        ["Cedar"],
      ),
    ).toThrow("legal name");
  });
});
