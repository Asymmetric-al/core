import { describe, expect, it } from "vitest";

import {
  buildContributionDesignationSet,
  deriveFundType,
  summarizeContributionDesignationSet,
} from "../../../../../packages/api/src/admin/contribution-shared/designation-set";
import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
  orderContributionAdjustments,
} from "../../../../../packages/api/src/admin/contribution-shared/effective-values";
import { matchesSharedContributionFilter } from "../../../../../packages/api/src/admin/contribution-shared/filters";
import {
  loadStaffPostedContributionRows,
  parseStaffPostedContributionRows,
} from "../../../../../packages/api/src/admin/contribution-shared/posted-rows";
import {
  buildSharedContributionRowFields,
  canonicalizeSharedPaymentStatusInput,
  normalizeSharedPaymentStatus,
  normalizeSharedReceiptStatus,
} from "../../../../../packages/api/src/admin/contribution-shared/row-contract";
import {
  applyEffectiveContributionToDonation,
  assembleSharedContributionEffectiveState,
  collectSharedContributionLookupIds,
  toContributionCents,
} from "../../../../../packages/api/src/admin/contribution-shared/row-inputs";
import { buildContributionGridRow } from "../../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "./contribution-giver-fixture";
import {
  decodeContributionCursor,
  encodeContributionCursor,
} from "../../../../../packages/api/src/admin/contributions/query";
import { expandContributionStatusFilters } from "../../../../../packages/api/src/admin/contributions/service";
import { evaluateAutomationRule } from "../../../../../packages/api/src/admin/mission-control-automations/evaluator";
import {
  adjustmentsCorrectCurrency,
  effectiveGiftCurrency,
} from "../../../../../packages/api/src/shared/gift-currency";

import type {
  AutomationRecord,
  AutomationRule,
} from "../../../../../packages/api/src/admin/mission-control-automations/types";
import type { SharedContributionRowFields } from "../../../../../packages/database/types/contribution-shared";

describe("contributions lint repair preservation contracts", () => {
  describe("effective-values", () => {
    it("preserves raw extra keys such as currency, zero/negative amounts, and fail-closed status in mapContributionAdjustmentRow", () => {
      const mappedWithCurrency = mapContributionAdjustmentRow({
        id: "adj-raw-1",
        adjustment_type: "currency_correction",
        status: "applied",
        effective_values: {
          amountCents: 0,
          currency: "eur",
          legacyTag: "raw-preserved",
        },
        reason: "Currency override",
        actor_profile_id: "actor-1",
        source_surface: "admin",
        created_at: "2026-06-01T10:00:00.000Z",
      });

      expect(mappedWithCurrency.status).toBe("applied");
      expect(mappedWithCurrency.effectiveValues.amountCents).toBe(0);
      expect("currency" in mappedWithCurrency.effectiveValues).toBe(true);
      expect(
        "legacyTag" in mappedWithCurrency.effectiveValues
          ? mappedWithCurrency.effectiveValues.legacyTag
          : undefined,
      ).toBe("raw-preserved");
      expect(adjustmentsCorrectCurrency([mappedWithCurrency])).toBe(true);
      expect(effectiveGiftCurrency("usd", [mappedWithCurrency])).toBe("eur");

      const mappedNegative = mapContributionAdjustmentRow({
        id: "adj-neg-1",
        adjustment_type: "amount_correction",
        status: "applied",
        effective_values: {
          amountCents: -500,
          currency: null,
        },
        created_at: "2026-06-01T11:00:00.000Z",
      });

      expect(mappedNegative.effectiveValues.amountCents).toBe(-500);
      expect(adjustmentsCorrectCurrency([mappedNegative])).toBe(true);
      expect(effectiveGiftCurrency("usd", [mappedNegative])).toBeNull();

      const mappedMalformed = mapContributionAdjustmentRow({
        id: 123,
        adjustment_type: null,
        status: "pending",
        effective_values: "not-an-object",
        reason: 42,
        actor_profile_id: 99,
        source_surface: false,
        created_at: null,
      });

      expect(mappedMalformed).toEqual({
        id: "",
        adjustmentType: "unknown",
        status: "reversed",
        effectiveValues: {},
        reason: "",
        actorProfileId: null,
        sourceSurface: "api",
        createdAt: "1970-01-01T00:00:00.000Z",
      });
    });

    it("rejects a malformed allocation instead of discarding an applied amount", () => {
      expect(() =>
        mapContributionAdjustmentRow({
          id: "a-bad-line",
          adjustment_type: "allocation_correction",
          status: "applied",
          effective_values: {
            amountCents: -500,
            designationLines: [{ id: "line", amountCents: "unreadable" }],
          },
        }),
      ).toThrow("Invalid contribution adjustment");
    });

    it("keeps the projected allocation when its staff-only memo is omitted", () => {
      const adjustment = mapContributionAdjustmentRow({
        status: "applied",
        effective_values: {
          amountCents: 0,
          designationLines: [
            {
              id: "line-own",
              amountCents: 6000,
              fundId: null,
              missionaryId: "worker",
            },
          ],
        },
      });

      expect(adjustment.effectiveValues.amountCents).toBe(0);
      expect(adjustment.effectiveValues.designationLines).toEqual([
        {
          id: "line-own",
          amountCents: 6000,
          fundId: null,
          missionaryId: "worker",
          memo: null,
        },
      ]);
    });

    it("distinguishes invalid applied values from absent or reversed ones", () => {
      expect(() =>
        mapContributionAdjustmentRow({
          status: "applied",
          effective_values: { amountCents: false, fundId: "fund" },
        }),
      ).toThrow(expect.objectContaining({ name: "ApiHttpError", status: 500 }));
      expect(
        mapContributionAdjustmentRow({
          status: "applied",
          effective_values: null,
        }).effectiveValues,
      ).toEqual({});
      expect(
        mapContributionAdjustmentRow({
          status: "reversed",
          effective_values: { amountCents: false },
        }).status,
      ).toBe("reversed");
    });

    it("breaks identical timestamp ties by UTF-16 code unit order rather than locale order", () => {
      const lower = mapContributionAdjustmentRow({
        id: "a-lower",
        status: "applied",
        effective_values: { amountCents: 100 },
        created_at: "2026-06-01T12:00:00.000Z",
      });

      const upper = mapContributionAdjustmentRow({
        id: "B-upper",
        status: "applied",
        effective_values: { amountCents: 200 },
        created_at: "2026-06-01T12:00:00.000Z",
      });

      const ordered = orderContributionAdjustments([lower, upper]);

      expect(ordered.map((item) => item.id)).toEqual(["B-upper", "a-lower"]);
      expect(orderContributionAdjustments([upper, lower])).toEqual([
        upper,
        lower,
      ]);
    });

    it("keeps the incoming order when both the timestamp and the id are equal", () => {
      const first = mapContributionAdjustmentRow({
        id: "same",
        created_at: "2026-06-01T12:00:00.000Z",
        reason: "first",
      });

      const second = { ...first, reason: "second" };

      expect(orderContributionAdjustments([first, second])).toEqual([
        first,
        second,
      ]);
      expect(orderContributionAdjustments([second, first])).toEqual([
        second,
        first,
      ]);
    });

    it("detects changedFields for zero and negative effective amounts", () => {
      const zeroResult = deriveEffectiveContribution({
        original: {
          amountCents: 1050,
          fundId: "fund-1",
          missionaryId: null,
          paymentStatus: "completed",
        },
        adjustments: [
          mapContributionAdjustmentRow({
            id: "adj-zero",
            status: "applied",
            effective_values: { amountCents: 0, fundId: null },
            created_at: "2026-06-01T12:00:00.000Z",
          }),
        ],
      });

      expect(zeroResult.effective.amountCents).toBe(0);
      expect(zeroResult.effective.fundId).toBeNull();
      expect(zeroResult.changedFields).toEqual(["amountCents", "fundId"]);
      expect(zeroResult.materiallyDiffers).toBe(true);

      const negativeResult = deriveEffectiveContribution({
        original: {
          amountCents: 1050,
          fundId: "fund-1",
          missionaryId: null,
          paymentStatus: "completed",
        },
        adjustments: [
          mapContributionAdjustmentRow({
            id: "adj-neg",
            status: "applied",
            effective_values: { amountCents: -250 },
            created_at: "2026-06-01T12:00:00.000Z",
          }),
        ],
      });

      expect(negativeResult.effective.amountCents).toBe(-250);
      expect(negativeResult.changedFields).toEqual(["amountCents"]);
    });
  });

  describe("designation-set and filters", () => {
    it("falls through to legacy fund heuristics when fund_kind is null or undefined", () => {
      expect(
        deriveFundType({
          id: "f-m",
          name: "Worker",
          missionary_id: "m-1",
          goal_amount: null,
          start_date: null,
          end_date: null,
          fund_kind: null,
        }),
      ).toBe("missionary");

      expect(
        deriveFundType({
          id: "f-c",
          name: "Fall Campaign",
          missionary_id: null,
          goal_amount: 5000,
          start_date: "2026-09-01",
          end_date: null,
          fund_kind: undefined,
        }),
      ).toBe("campaign");

      expect(
        deriveFundType({
          id: "f-p",
          name: "Roof Project",
          missionary_id: null,
          goal_amount: 1050,
          start_date: null,
          end_date: null,
          fund_kind: null,
        }),
      ).toBe("project");

      expect(
        deriveFundType({
          id: "f-g",
          name: "General",
          missionary_id: null,
          goal_amount: 0,
          start_date: null,
          end_date: null,
          fund_kind: null,
        }),
      ).toBe("general");
    });

    it("summarizes empty, single-line, and split designation sets consistently", () => {
      expect(
        summarizeContributionDesignationSet({
          lines: [],
          totalAmountCents: 0,
          reconcilesToGiftAmount: true,
          issues: [],
        }),
      ).toEqual({
        fundId: null,
        fundName: "0 designations",
        missionaryId: null,
        missionaryName: null,
        lineCount: 0,
      });

      const singleSet = buildContributionDesignationSet({
        donation: {
          id: "don-1",
          amount: 1050,
          currency: "usd",
          fund_id: "fund-1",
          missionary_id: null,
        },
        effectiveAmountCents: 1050,
        allocations: [],
        funds: new Map([
          [
            "fund-1",
            {
              id: "fund-1",
              name: "Water",
              missionary_id: null,
              goal_amount: null,
              start_date: null,
              end_date: null,
              fund_kind: "project",
            },
          ],
        ]),
        missionaries: new Map(),
      });

      expect(summarizeContributionDesignationSet(singleSet)).toEqual({
        fundId: "fund-1",
        fundName: "Water",
        missionaryId: null,
        missionaryName: null,
        lineCount: 1,
      });
    });

    it("evaluates every SharedContributionFilter branch cleanly", () => {
      const shared: SharedContributionRowFields = {
        donationId: "don-1",
        amountCents: 1050,
        currencyCode: "USD",
        giftDate: "2026-05-01",
        donorId: "donor-1",
        donorName: "Ada",
        designationSummary: {
          fundId: "fund-1",
          fundName: "Water",
          missionaryId: null,
          missionaryName: null,
          lineCount: 1,
        },
        paymentStatus: "completed",
        receiptStatus: "sent",
        crmPostStatus: null,
        refundState: "none",
        refundedAmountCents: 0,
        correctionState: "pending",
        recurringLinkState: "provider_only",
      };

      expect(
        matchesSharedContributionFilter(
          { shared, designationIssues: ["mismatch"] },
          { id: "receipt_affected" },
        ),
      ).toBe(true);
      expect(
        matchesSharedContributionFilter(
          { shared },
          { id: "pending_correction" },
        ),
      ).toBe(true);
      expect(
        matchesSharedContributionFilter(
          { shared },
          { id: "approval_state", value: "pending" },
        ),
      ).toBe(true);
      expect(
        matchesSharedContributionFilter(
          { shared },
          { id: "refund_state", value: "none" },
        ),
      ).toBe(true);
      expect(
        matchesSharedContributionFilter(
          { shared },
          { id: "crm_post_state", value: "not_required" },
        ),
      ).toBe(true);
      expect(
        matchesSharedContributionFilter(
          { shared, designationIssues: ["mismatch"] },
          { id: "designation_issue" },
        ),
      ).toBe(true);
      expect(
        matchesSharedContributionFilter(
          { shared },
          { id: "recurring_link", value: "provider_only" },
        ),
      ).toBe(true);
      expect(
        matchesSharedContributionFilter(
          { shared },
          { id: "payment_status", value: "completed" },
        ),
      ).toBe(true);
    });
  });

  describe("posted-rows", () => {
    it("parses zero and string cents, sorts lines by line_number, and preserves exact error messages on malformed payloads", () => {
      const parsed = parseStaffPostedContributionRows(
        ["don-1"],
        [
          {
            donation_id: "don-1",
            correction_state: "none",
            line_count: 2,
            lines: [
              {
                line_number: 2,
                fund_id: null,
                fund_name: null,
                missionary_id: null,
                worker_public_name: null,
                is_fee_cover: true,
                amount: "0",
              },
              {
                line_number: 1,
                fund_id: "fund-1",
                fund_name: "Clean Water",
                missionary_id: "m-1",
                worker_public_name: "Worker One",
                is_fee_cover: false,
                amount: 1050,
              },
            ],
          },
        ],
      );

      const row = parsed.get("don-1");
      expect(row?.lines.map((line) => line.line_number)).toEqual([1, 2]);
      expect(row?.lines.map((line) => line.amount)).toEqual([1050, 0]);

      expect(() => parseStaffPostedContributionRows(["don-1"], "bad")).toThrow(
        "Invalid posted contribution rows payload.",
      );
      expect(() => parseStaffPostedContributionRows(["don-1"], [null])).toThrow(
        "Malformed posted contribution row.",
      );
      expect(() =>
        parseStaffPostedContributionRows(
          ["don-1"],
          [
            {
              donation_id: "don-1",
              correction_state: "none",
              line_count: 1,
              lines: [
                {
                  line_number: 1,
                  fund_id: null,
                  fund_name: null,
                  missionary_id: null,
                  worker_public_name: null,
                  is_fee_cover: "yes",
                  amount: 100,
                },
              ],
            },
          ],
        ),
      ).toThrow("Invalid fee cover flag in posted contribution rows.");
      expect(() =>
        parseStaffPostedContributionRows(
          ["don-1"],
          [
            {
              donation_id: "don-1",
              correction_state: "none",
              line_count: 1,
              lines: [
                {
                  line_number: 1,
                  fund_id: null,
                  fund_name: null,
                  missionary_id: null,
                  worker_public_name: null,
                  is_fee_cover: false,
                  amount: -1,
                },
              ],
            },
          ],
        ),
      ).toThrow("Invalid posted contribution line amount.");
      expect(() =>
        parseStaffPostedContributionRows(
          ["don-1"],
          [
            {
              donation_id: "don-1",
              correction_state: "none",
              line_count: 1,
              lines: [
                {
                  line_number: 1,
                  fund_id: 123,
                  fund_name: null,
                  missionary_id: null,
                  worker_public_name: null,
                  is_fee_cover: false,
                  amount: 100,
                },
              ],
            },
          ],
        ),
      ).toThrow("Invalid posted contribution line field: fund_id.");
    });

    it("dispatches function readers and object rpc readers and rejects missing readers", async () => {
      const payload = [
        {
          donation_id: "don-1",
          correction_state: "applied",
          line_count: 1,
          lines: [
            {
              line_number: 1,
              fund_id: "fund-1",
              fund_name: "General",
              missionary_id: null,
              worker_public_name: null,
              is_fee_cover: false,
              amount: 2500,
            },
          ],
        },
      ];

      const viaFunction = await loadStaffPostedContributionRows(
        async () => ({ data: payload, error: null }),
        "tenant-1",
        ["don-1", "don-1", ""],
      );

      expect(viaFunction.get("don-1")?.correctionState).toBe("applied");

      const viaObjectRpc = await loadStaffPostedContributionRows(
        {
          rpc: async () => ({ data: payload, error: null }),
        },
        "tenant-1",
        ["don-1"],
      );

      expect(viaObjectRpc.get("don-1")?.lines[0]?.amount).toBe(2500);

      await expect(
        loadStaffPostedContributionRows(null, "tenant-1", ["don-1"]),
      ).rejects.toThrow("Posted contribution row reader unavailable.");
      await expect(
        loadStaffPostedContributionRows({}, "tenant-1", ["don-1"]),
      ).rejects.toThrow("Posted contribution row reader unavailable.");
    });
  });

  describe("row-contract and contributions model", () => {
    it("preserves null and undefined status canonicalization and optional key absence/order", () => {
      expect(canonicalizeSharedPaymentStatusInput(null)).toBeNull();
      expect(canonicalizeSharedPaymentStatusInput(undefined)).toBeUndefined();
      expect(canonicalizeSharedPaymentStatusInput(" Succeeded ")).toBe(
        "succeeded",
      );
      expect(normalizeSharedPaymentStatus(null)).toBe("pending");
      expect(normalizeSharedPaymentStatus(undefined)).toBe("pending");
      expect(normalizeSharedPaymentStatus(" Succeeded ")).toBe("completed");
      expect(normalizeSharedReceiptStatus(null)).toBe("pending");
      expect(normalizeSharedReceiptStatus(undefined)).toBe("pending");
      expect(normalizeSharedReceiptStatus("suppressed")).toBe("not_sent");

      const baseInput = {
        donation: {
          id: "don-1",
          donor_id: "donor-1",
          missionary_id: null,
          fund_id: "fund-1",
          amount: 0,
          currency: "usd",
          status: "completed",
          gift_date: "2026-05-01",
          refund_amount: 0,
          refunded_at: null,
          created_at: "2026-05-01T00:00:00Z",
          updated_at: "2026-05-01T00:00:00Z",
        },
        donor: { id: "donor-1", name: "Ada", email: "ada@example.test" },
        profile: null,
        fund: { id: "fund-1", name: "Water" },
        missionary: null,
        stagedGift: {
          id: "sg-1",
          status: "posted",
          receipt_status: "sent",
          crm_post_status: "posted",
        },
      };

      const plainRow = buildSharedContributionRowFields(baseInput);
      expect("receiptSuppressed" in plainRow).toBe(false);
      expect("amountNetOfRefunds" in plainRow).toBe(false);
      expect(plainRow.amountCents).toBe(0);

      const flaggedRow = buildSharedContributionRowFields({
        ...baseInput,
        stagedGift: {
          ...baseInput.stagedGift,
          receipt_status: "suppressed",
        },
        amountNetOfRefunds: true,
      });

      expect(flaggedRow.receiptSuppressed).toBe(true);
      expect(flaggedRow.amountNetOfRefunds).toBe(true);
      expect(Object.keys(flaggedRow).slice(-2)).toEqual([
        "receiptSuppressed",
        "amountNetOfRefunds",
      ]);

      const gridBase = {
        giver: shownGiver(),
        donation: {
          ...baseInput.donation,
          donation_type: "one_time",
          payment_method: null,
          is_recurring: false,
          recurring_interval: null,
          notes: null,
          stripe_payment_intent_id: null,
          campaign_id: null,
          pledge_id: null,
          processed_at: null,
          completed_at: null,
          failed_at: null,
          error_code: null,
          error_message: null,
          stripe_charge_id: null,
          source: null,
          intake_format: "legacy_header",
        },
        donor: {
          id: "donor-1",
          name: "Ada",
          email: "ada@example.test",
          phone: null,
          type: null,
          location: null,
          organization: null,
          notes: null,
        },
        profile: null,
        fund: { id: "fund-1", name: "Water" },
        missionary: null,
      };

      const legacyGridRow = buildContributionGridRow(gridBase);
      expect(legacyGridRow.paymentMethod).toBe("Other");
      expect(legacyGridRow.source).toBe("Online");
      expect("isLineBasedGift" in legacyGridRow).toBe(false);

      const lineBasedGridRow = buildContributionGridRow({
        ...gridBase,
        donation: { ...gridBase.donation, intake_format: "line_based" },
      });

      const lineBasedKeys = Object.keys(lineBasedGridRow);
      const reviewIdx = lineBasedKeys.indexOf("stagedGiftReviewReason");
      const lineBasedIdx = lineBasedKeys.indexOf("isLineBasedGift");
      const crmPostIdx = lineBasedKeys.indexOf("crmPostStatus");

      expect(lineBasedGridRow.isLineBasedGift).toBe(true);
      expect(lineBasedIdx).toBe(reviewIdx + 1);
      expect(crmPostIdx).toBe(lineBasedIdx + 1);
    });
  });

  describe("row-inputs", () => {
    it("normalizes zero, negative, positive, fractional, string, and missing amounts in toContributionCents", () => {
      expect(toContributionCents(0)).toBe(0);
      expect(toContributionCents("0")).toBe(0);
      expect(toContributionCents(-500)).toBe(-500);
      expect(toContributionCents("-500")).toBe(-500);
      expect(toContributionCents(1050)).toBe(1050);
      expect(toContributionCents("1050")).toBe(1050);
      expect(toContributionCents(10.6)).toBe(11);
      expect(toContributionCents(null)).toBe(0);
      expect(toContributionCents(undefined)).toBe(0);
      expect(toContributionCents(Number.NaN)).toBe(0);
      expect(toContributionCents(Number.POSITIVE_INFINITY)).toBe(0);
      expect(toContributionCents("invalid")).toBe(0);
    });

    it("assembles adjustments with raw keys, collects unique lookup ids, and applies effective zero/negative values", () => {
      const state = assembleSharedContributionEffectiveState({
        donations: [
          {
            id: "don-1",
            amount: "1050",
            currency: "usd",
            fund_id: "fund-1",
            missionary_id: null,
            status: "completed",
          },
        ],
        corrections: [],
        correctionRequests: [],
        adjustments: [
          {
            id: "adj-1",
            donation_id: "don-1",
            status: "applied",
            effective_values: { amountCents: -100, fundId: "fund-2" },
            created_at: "2026-06-01T10:00:00Z",
          },
          {
            id: "adj-orphan",
            donation_id: 999,
            status: "applied",
            effective_values: { amountCents: 9999 },
            created_at: "2026-06-01T11:00:00Z",
          },
        ],
      });

      expect(
        state.effectiveByDonationId.get("don-1")?.effective.amountCents,
      ).toBe(-100);

      const lookupIds = collectSharedContributionLookupIds({
        donations: [
          {
            id: "don-1",
            amount: 1050,
            currency: "usd",
            fund_id: "fund-1",
            missionary_id: "m-1",
            status: "completed",
          },
        ],
        stagedGifts: [],
        allocations: [],
        effectiveByDonationId: state.effectiveByDonationId,
        extraFundIds: ["fund-1", null, undefined, ""],
        extraMissionaryIds: ["m-2", "m-1"],
      });

      expect(lookupIds).toEqual({
        fundIds: ["fund-1", "fund-2"],
        missionaryIds: ["m-1", "m-2"],
      });

      const applied = applyEffectiveContributionToDonation(
        {
          id: "don-1",
          amount: 1050,
          currency: "usd",
          fund_id: "fund-1",
          missionary_id: null,
          status: "completed",
          customTag: "keep-me",
        },
        state.effectiveByDonationId,
      );

      expect(applied).toEqual({
        id: "don-1",
        amount: -100,
        currency: "usd",
        fund_id: "fund-2",
        missionary_id: null,
        status: "completed",
        customTag: "keep-me",
      });
    });
  });

  describe("contributions query and status filter expansion", () => {
    it("encodes without trailing padding and decodes valid cursors while rejecting invalid shapes", () => {
      const uuid = "11111111-1111-4111-8111-111111111111";

      const encoded = encodeContributionCursor({
        id: uuid,
        field: "amount",
        direction: "desc",
        value: 0,
      });

      expect(encoded.endsWith("=")).toBe(false);
      expect(
        decodeContributionCursor(encoded, {
          field: "amount",
          direction: "desc",
        }),
      ).toEqual({
        id: uuid,
        field: "amount",
        direction: "desc",
        value: 0,
      });

      const withExtraKey = Buffer.from(
        JSON.stringify({
          id: uuid,
          field: "giftDate",
          direction: "asc",
          value: "2026-05-01",
          extra: "strip-me",
        }),
      ).toString("base64url");

      expect(
        decodeContributionCursor(withExtraKey, {
          field: "giftDate",
          direction: "asc",
        }),
      ).toEqual({
        id: uuid,
        field: "giftDate",
        direction: "asc",
        value: "2026-05-01",
      });

      const negZero = Buffer.from(
        `{"id":"${uuid}","field":"amount","direction":"desc","value":-0}`,
      ).toString("base64url");

      const nullJson = Buffer.from("null").toString("base64url");
      const arrayJson = Buffer.from("[]").toString("base64url");

      const badDate = Buffer.from(
        JSON.stringify({
          id: uuid,
          field: "giftDate",
          direction: "desc",
          value: "2026-02-30",
        }),
      ).toString("base64url");

      expect(
        decodeContributionCursor(negZero, {
          field: "amount",
          direction: "desc",
        }),
      ).toBeNull();
      expect(
        decodeContributionCursor(nullJson, {
          field: "amount",
          direction: "desc",
        }),
      ).toBeNull();
      expect(
        decodeContributionCursor(arrayJson, {
          field: "amount",
          direction: "desc",
        }),
      ).toBeNull();
      expect(
        decodeContributionCursor(badDate, {
          field: "giftDate",
          direction: "desc",
        }),
      ).toBeNull();
    });

    it("expands pending and completed status filters and deduplicates", () => {
      expect(
        expandContributionStatusFilters(["pending", "processing"]),
      ).toEqual(["pending", "processing"]);
      expect(
        expandContributionStatusFilters(["completed", "failed"]),
      ).toContain("succeeded");
      expect(
        expandContributionStatusFilters(["completed", "failed"]),
      ).toContain("failed");
    });
  });

  describe("mission-control-automations evaluator", () => {
    it("matches when enabled is true and refuses to match when enabled is false", () => {
      const record: AutomationRecord = {
        id: "contrib-1",
        eventKind: "contribution_issue_created",
        issueType: "receipt_failed",
      };

      const baseRule: Omit<AutomationRule, "enabled"> = {
        name: "Receipt failure task",
        mode: "simple",
        trigger: { kind: "contribution_issue_created" },
        conditions: [
          {
            kind: "issue_type_is",
            issueType: "receipt_failed",
          },
        ],
        actions: [
          {
            kind: "create_task",
            issueType: "receipt_failed",
          },
        ],
        runMode: "automatic",
      };

      const disabled = evaluateAutomationRule({
        rule: { ...baseRule, enabled: false },
        record,
      });

      expect(disabled).toEqual({ matches: false, plannedActions: [] });

      const enabled = evaluateAutomationRule({
        rule: { ...baseRule, enabled: true },
        record,
      });

      expect(enabled.matches).toBe(true);
      expect(enabled.plannedActions).toHaveLength(1);
    });
  });
});
