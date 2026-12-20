import { describe, expect, it } from "vitest";

import { buildFixtureContestInput } from "./renderer-qualification-test-fixture";
import {
  PHASE_18_OPERATIONAL_SUITES,
  RendererCharterValidationError,
  freezeRendererQualificationCharter,
  validateRendererQualificationCharterInput,
  verifyRendererQualificationCharter,
} from "../../../../packages/api/src/generated-documents/renderer-qualification";
import type { RendererQualificationCharterInput } from "../../../../packages/api/src/generated-documents/renderer-qualification";

type BatchPolicies = Partial<
  Record<
    | "successful_item_policy"
    | "ambiguous_item_policy"
    | "retry_eligibility"
    | "retry_pin_policy",
    string
  >
>;

type FairnessCases = Partial<
  Record<"heavy_item_shape" | "light_item_shape", string>
>;

const V1_FAIRNESS = {
  heavy_tenant_items: 500,
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- The version 1 charter digest includes this exact heavy-item wire key (AL-2728).
  heavy_item_shape: "long_100_plus_pages",
  light_tenants: 19,
  light_items_each: 10,
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- The version 1 charter digest includes this exact light-item wire key (AL-2728).
  light_item_shape: "short_one_page",
  claim_bound_multiplier: 2,
  permitted_safety_throttle:
    "explicitly recorded provider/queue safety throttle; any claim-bound miss must cite it",
} as const;

function issueCodes(input: RendererQualificationCharterInput): string[] {
  return validateRendererQualificationCharterInput(input).map(
    (issue) => issue.code,
  );
}

describe("renderer qualification operational contract", () => {
  it("freezes the mixed-batch success and retry invariants", () => {
    const charter = freezeRendererQualificationCharter(
      buildFixtureContestInput(),
    );

    expect(charter.operational_suites.mixed_batch).toMatchObject({
      successful_item_policy: "remain_successful",
      ambiguous_item_policy: "do_not_rerun",
      retry_eligibility: "eligible_failures_only",
      retry_pin_policy: "reuse_exact_pins",
    });
  });

  it("freezes the heavy-long and interactive-short fairness shapes", () => {
    const charter = freezeRendererQualificationCharter(
      buildFixtureContestInput(),
    );

    const { fairness } = charter.operational_suites;
    expect(fairness.heavy_item_shape).toBe("long_100_plus_pages");
    expect(fairness.light_item_shape).toBe("short_one_page");
    expect(charter.operational_suites.fairness).toMatchObject(V1_FAIRNESS);
  });

  it("replays the version 1 fairness contract and its frozen manifest digest", () => {
    const input = buildFixtureContestInput();

    const manifestDigest =
      "19f8bf5e5d6976318108c2398ad388d6ff5c4e5257b89dd730d0a5093908d113";

    expect(
      verifyRendererQualificationCharter({
        ...input,
        schema_version: "1",
        serializer_version: "1",
        manifest_digest: manifestDigest,
        operational_suites: {
          ...input.operational_suites,
          fairness: V1_FAIRNESS,
        },
      }),
    ).toEqual({ valid: true, failures: [] });
    expect(freezeRendererQualificationCharter(input).manifest_digest).toBe(
      manifestDigest,
    );
  });

  it("rejects a fairness suite with an extra own data field", () => {
    const input = buildFixtureContestInput();

    const fairness = {
      ...input.operational_suites.fairness,
      ["__proto__"]: false,
    };

    input.operational_suites.fairness = fairness;

    expect(issueCodes(input)).toContain("suite_invalid");
  });

  it.each([
    [
      "missing operational-suite root",
      (input: RendererQualificationCharterInput) => {
        const root: Partial<RendererQualificationCharterInput> = input;
        delete root.operational_suites;
      },
    ],
    [
      "operational-suite root override",
      (input: RendererQualificationCharterInput) => {
        Object.assign(input.operational_suites, {
          execution_override: "implementation_defined",
        });
      },
    ],
    [
      "repeatability override",
      (input: RendererQualificationCharterInput) => {
        Object.assign(input.operational_suites.repeatability, {
          run_override: "implementation_defined",
        });
      },
    ],
    [
      "mixed-batch success override",
      (input: RendererQualificationCharterInput) => {
        const batch: BatchPolicies = input.operational_suites.mixed_batch;
        batch.successful_item_policy = "retry_successes";
      },
    ],
    [
      "mixed-batch ambiguous-item override",
      (input: RendererQualificationCharterInput) => {
        const batch: BatchPolicies = input.operational_suites.mixed_batch;
        batch.ambiguous_item_policy = "rerun";
      },
    ],
    [
      "mixed-batch retry override",
      (input: RendererQualificationCharterInput) => {
        const batch: BatchPolicies = input.operational_suites.mixed_batch;
        batch.retry_eligibility = "retry_everything";
      },
    ],
    [
      "missing mixed-batch retry policy",
      (input: RendererQualificationCharterInput) => {
        const batch: BatchPolicies = input.operational_suites.mixed_batch;
        delete batch.retry_eligibility;
      },
    ],
    [
      "mixed-batch retry-pin override",
      (input: RendererQualificationCharterInput) => {
        const batch: BatchPolicies = input.operational_suites.mixed_batch;
        batch.retry_pin_policy = "repin_on_retry";
      },
    ],
    [
      "missing mixed-batch retry-pin policy",
      (input: RendererQualificationCharterInput) => {
        const batch: BatchPolicies = input.operational_suites.mixed_batch;
        delete batch.retry_pin_policy;
      },
    ],
    [
      "mixed-batch undeclared override",
      (input: RendererQualificationCharterInput) => {
        Object.assign(input.operational_suites.mixed_batch, {
          poison_retry_override: "allowed",
        });
      },
    ],
    [
      "heavy fairness shape override",
      (input: RendererQualificationCharterInput) => {
        const fairness: FairnessCases = input.operational_suites.fairness;
        fairness.heavy_item_shape = "short_one_page";
      },
    ],
    [
      "light fairness shape override",
      (input: RendererQualificationCharterInput) => {
        const fairness: FairnessCases = input.operational_suites.fairness;
        fairness.light_item_shape = "long_100_plus_pages";
      },
    ],
    [
      "missing fairness shape",
      (input: RendererQualificationCharterInput) => {
        const fairness: FairnessCases = input.operational_suites.fairness;
        delete fairness.heavy_item_shape;
      },
    ],
    [
      "fairness undeclared override",
      (input: RendererQualificationCharterInput) => {
        Object.assign(input.operational_suites.fairness, {
          workload_override: "implementation_defined",
        });
      },
    ],
    [
      "concurrency-staircase override",
      (input: RendererQualificationCharterInput) => {
        Object.assign(input.operational_suites.concurrency_staircase, {
          stop_override: "implementation_defined",
        });
      },
    ],
    [
      "failure-matrix override",
      (input: RendererQualificationCharterInput) => {
        Object.assign(input.operational_suites.failure_matrix, {
          application_override: "one_boundary_each",
        });
      },
    ],
    [
      "outage-recovery override",
      (input: RendererQualificationCharterInput) => {
        Object.assign(input.operational_suites.outage_recovery, {
          pipeline_override: "cross_engine",
        });
      },
    ],
  ])("rejects %s", (_label, mutate) => {
    const input = structuredClone(buildFixtureContestInput());
    mutate(input);

    expect(issueCodes(input)).toContain("suite_invalid");
    expect(() => freezeRendererQualificationCharter(input)).toThrow(
      RendererCharterValidationError,
    );
  });

  it("already freezes the full failure-boundary cross-product contract", () => {
    const input = structuredClone(buildFixtureContestInput());
    expect(input.operational_suites.failure_matrix).toEqual(
      PHASE_18_OPERATIONAL_SUITES.failure_matrix,
    );
    expect(
      input.operational_suites.failure_matrix.durable_boundaries,
    ).toHaveLength(8);

    input.operational_suites.failure_matrix.durable_boundaries = [
      ...input.operational_suites.failure_matrix.durable_boundaries,
    ].reverse();
    expect(issueCodes(input)).toContain("suite_invalid");
  });

  it("already freezes the predeclared concurrency safety ceiling", () => {
    const input = structuredClone(buildFixtureContestInput());
    expect(
      input.operational_suites.concurrency_staircase
        .safety_ceiling_concurrent_attempts,
    ).toBe(50);

    input.operational_suites.concurrency_staircase.safety_ceiling_concurrent_attempts = 10;
    expect(issueCodes(input)).toContain("suite_invalid");
  });
});
