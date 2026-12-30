import { describe, expect, it } from "vitest";

import {
  isValidPublicCacheTag,
  PUBLIC_CACHE_TAG_MAX_BYTES,
  publicSiteGenerationTag,
} from "../../src/cms/public/cache-tags";
import {
  buildCheckoutHandoff,
  CHECKOUT_HANDOFF_PARAM_NAMES,
  checkoutHandoffSearchParams,
  DEFAULT_CHECKOUT_PARTY_KIND,
  PUBLIC_CHECKOUT_ENTRY_METHOD,
} from "../../src/cms/public/checkout-handoff";
import type {
  CheckoutHandoffDraft,
  CheckoutHandoffTargetDraft,
} from "../../src/cms/public/checkout-handoff";

const context = { siteId: null };

describe("checkout handoff contract", () => {
  it("defaults party_kind to 'person' and entry_method to public_checkout", () => {
    const handoff = buildCheckoutHandoff(context, {
      target: { missionaryId: "mis_1" },
      suggestedAmount: "50",
    });

    expect(handoff.partyKind).toBe(DEFAULT_CHECKOUT_PARTY_KIND);
    expect(handoff.partyKind).toBe("person");
    expect(handoff.orgType).toBeNull();
    expect(handoff.attribution.entryMethod).toBe(PUBLIC_CHECKOUT_ENTRY_METHOD);
    expect(handoff.attribution.siteId).toBeNull();
    expect(handoff.attribution.sourceCode).toBeNull();
    expect(handoff.attribution.currency).toBeNull();
    expect(handoff.attribution.locale).toBeNull();
    expect(handoff.tribute).toEqual({
      tributeType: null,
      honoree: null,
      notifyPartyReference: null,
    });
    expect(handoff.intent).toEqual({
      dafIntent: null,
      matchingIntent: null,
      employerIntent: null,
    });
  });

  it("serializes populated reserved fields under their reserved wire names", () => {
    const siteContext = { ...context, siteId: "site_1" };

    const handoff = buildCheckoutHandoff(siteContext, {
      target: { fundId: "fund_1" },
      suggestedAmount: "100",
      suggestedFrequency: "monthly",
      attribution: {
        sourceCode: "spring-appeal",
        currency: "USD",
        locale: "en-US",
      },
      tribute: {
        tributeType: "memorial",
        honoree: "Jane",
        notifyPartyReference: "party_5",
      },
      intent: {
        dafIntent: "yes",
        matchingIntent: "employer",
        employerIntent: "acme",
      },
      partyKind: "organization",
      orgType: "church",
    });

    const params = checkoutHandoffSearchParams(siteContext, handoff);

    expect(params.get("fund_id")).toBe("fund_1");
    expect(params.get("amount")).toBe("100");
    expect(params.get("frequency")).toBe("monthly");
    expect(params.get("site_id")).toBe("site_1");
    expect(params.get("source_code")).toBe("spring-appeal");
    expect(params.get("currency")).toBe("USD");
    expect(params.get("locale")).toBe("en-US");
    expect(params.get("entry_method")).toBe("public_checkout");
    expect(params.get("tribute_type")).toBe("memorial");
    expect(params.get("honoree")).toBe("Jane");
    expect(params.get("notify_party_ref")).toBe("party_5");
    expect(params.get("daf_intent")).toBe("yes");
    expect(params.get("matching_intent")).toBe("employer");
    expect(params.get("employer_intent")).toBe("acme");
    expect(params.get("party_kind")).toBe("organization");
    expect(params.get("org_type")).toBe("church");
  });

  it("never emits a party_type parameter (Phase 9 C2 amendment)", () => {
    const handoff = buildCheckoutHandoff(context, { partyKind: "person" });
    const params = checkoutHandoffSearchParams(context, handoff);

    expect(params.has("party_type")).toBe(false);
    expect(Object.values(CHECKOUT_HANDOFF_PARAM_NAMES)).not.toContain(
      "party_type",
    );
    expect(Object.keys(CHECKOUT_HANDOFF_PARAM_NAMES)).not.toContain(
      "partyType",
    );
  });

  it("omits unpopulated reserved params so today's wire matches the shipped checkout contract", () => {
    const handoff = buildCheckoutHandoff(context, {
      target: { missionaryId: "mis_1" },
    });

    const params = checkoutHandoffSearchParams(context, handoff);

    expect([...params.keys()].sort()).toEqual(
      ["entry_method", "missionary_id", "party_kind"].sort(),
    );
  });

  it("rejects a draft containing both designation targets", () => {
    // @ts-expect-error A caller outside TypeScript can send both mutually exclusive targets.
    const target: CheckoutHandoffTargetDraft = {
      missionaryId: "mis_1",
      fundId: "fund_1",
    };

    expect(() => buildCheckoutHandoff(context, { target })).toThrow(
      "Checkout handoff must have at most one designation target",
    );
  });

  it("derives site attribution from the trusted request context", () => {
    const forgedAttribution = {
      siteId: "forged-site",
      sourceCode: "spring-appeal",
    };

    const callerControlledDraft: CheckoutHandoffDraft = {
      attribution: forgedAttribution,
    };

    const siteContext = { ...context, siteId: "trusted-site" };

    const handoff = buildCheckoutHandoff(siteContext, callerControlledDraft);

    expect(handoff.attribution.siteId).toBe("trusted-site");
    expect(handoff.attribution.sourceCode).toBe("spring-appeal");
  });
});

describe("release cache tags", () => {
  it("bounds the site segment and keeps the generation distinct even with delimiters in the input", () => {
    const tag = publicSiteGenerationTag("Site:Two,Three".repeat(50), 42);

    expect(tag).toMatch(/^public-cms:site:[a-z0-9_-]+:gen:42$/);
    expect(isValidPublicCacheTag(tag)).toBe(true);
    expect(new TextEncoder().encode(tag).length).toBeLessThanOrEqual(
      PUBLIC_CACHE_TAG_MAX_BYTES,
    );
    expect(publicSiteGenerationTag("a:gen:2", 3)).toBe(
      "public-cms:site:a-gen-2:gen:3",
    );
  });

  it.each([
    "public-cms:site::gen:1",
    "public-cms:site:UPPER:gen:1",
    "public-cms:site:a,b:gen:1",
    "other:site:a:gen:1",
    `public-cms:site:${"a".repeat(256)}:gen:1`,
  ])("rejects invalid cache tag %s", (tag) => {
    expect(isValidPublicCacheTag(tag)).toBe(false);
  });
});
