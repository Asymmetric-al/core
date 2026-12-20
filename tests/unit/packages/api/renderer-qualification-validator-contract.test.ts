import { describe, expect, it } from "vitest";

import {
  buildFixtureContestInput,
  syntheticDigest,
} from "./renderer-qualification-test-fixture";
import {
  RendererCharterValidationError,
  freezeRendererQualificationCharter,
  validateRendererQualificationCharterInput,
} from "../../../../packages/api/src/generated-documents/renderer-qualification";
import type { RendererQualificationCharterInput } from "../../../../packages/api/src/generated-documents/renderer-qualification";

type ValidatorTool = RendererQualificationCharterInput["validators"][number];

function issueCodes(input: RendererQualificationCharterInput): string[] {
  return validateRendererQualificationCharterInput(input).map(
    (item) => item.code,
  );
}

function assistiveTechnologyTool(
  input: RendererQualificationCharterInput,
): ValidatorTool {
  const tool = input.validators.find(
    (candidate) => candidate.category === "assistive_technology",
  );

  if (!tool) {
    throw new Error("Fixture is missing the assistive-technology tool");
  }

  return tool;
}

describe("renderer qualification validator evidence contract", () => {
  it("freezes content-addressed validators and two exact assistive-technology stacks", () => {
    const input = buildFixtureContestInput();
    const charter = freezeRendererQualificationCharter(input);

    for (const tool of charter.validators) {
      expect(tool.executable_digest).toMatch(/^[0-9a-f]{64}$/);
      expect(tool.configuration_digest).toMatch(/^[0-9a-f]{64}$/);
    }

    const stacks = assistiveTechnologyTool(charter).assistive_technology_stacks;
    expect(stacks?.map((stack) => stack.stack_id)).toEqual([
      "primary",
      "secondary",
    ]);

    for (const stack of stacks ?? []) {
      for (const component of [
        stack.viewer,
        stack.assistive_technology,
        stack.task_protocol,
      ]) {
        expect(component.name.trim()).not.toBe("");
        expect(component.version).not.toMatch(
          /latest|current|stable|next|\bx\b/i,
        );
        expect(component.digest).toMatch(/^[0-9a-f]{64}$/);
      }
    }

    const warningPolicy = charter.evidence_rules.validator_warning_policy;

    expect(warningPolicy).toEqual({
      retain_all_warnings: true,
      adjudicate_warnings_individually: true,
      rule_override_requires_charter_reset_and_rerun: true,
      profile_declaration_is_not_a_pass: true,
    });
  });

  it.each(["executable_digest", "configuration_digest"] as const)(
    "rejects a missing or malformed validator %s",
    (field) => {
      for (const invalidValue of [undefined, "not-a-sha256"] as const) {
        const input = structuredClone(buildFixtureContestInput());
        const tool: Partial<ValidatorTool> | undefined = input.validators[0];

        if (!tool) {
          throw new Error("Fixture is missing validators");
        }

        if (invalidValue === undefined) {
          if (field === "configuration_digest") {
            delete tool.configuration_digest;
          } else {
            delete tool.executable_digest;
          }
        } else {
          tool[field] = invalidValue;
        }

        expect(issueCodes(input)).toContain("validator_provenance_invalid");
        expect(() => freezeRendererQualificationCharter(input)).toThrow(
          RendererCharterValidationError,
        );
      }
    },
  );

  it("rejects missing, floating, or non-independent assistive-technology stacks", () => {
    const missing = structuredClone(buildFixtureContestInput());
    delete assistiveTechnologyTool(missing).assistive_technology_stacks;
    expect(issueCodes(missing)).toContain("assistive_technology_stack_invalid");
    expect(() => freezeRendererQualificationCharter(missing)).toThrow(
      RendererCharterValidationError,
    );

    const floating = structuredClone(buildFixtureContestInput());

    const floatingStacks =
      assistiveTechnologyTool(floating).assistive_technology_stacks;

    if (!floatingStacks) {
      throw new Error("Fixture is missing AT stacks");
    }

    floatingStacks[1].viewer.version = "TBD-2026";
    expect(issueCodes(floating)).toContain(
      "assistive_technology_stack_invalid",
    );
    expect(() => freezeRendererQualificationCharter(floating)).toThrow(
      RendererCharterValidationError,
    );

    const duplicated = structuredClone(buildFixtureContestInput());

    const duplicatedStacks =
      assistiveTechnologyTool(duplicated).assistive_technology_stacks;

    if (!duplicatedStacks) {
      throw new Error("Fixture is missing AT stacks");
    }

    assistiveTechnologyTool(duplicated).assistive_technology_stacks = [
      duplicatedStacks[0],
      {
        ...structuredClone(duplicatedStacks[0]),
        stack_id: "secondary",
        viewer: {
          ...structuredClone(duplicatedStacks[0].viewer),
          name: duplicatedStacks[0].viewer.name.toLowerCase(),
          digest: syntheticDigest("duplicate-viewer-rebuild"),
        },
        assistive_technology: {
          ...structuredClone(duplicatedStacks[0].assistive_technology),
          name: duplicatedStacks[0].assistive_technology.name.toLowerCase(),
          digest: syntheticDigest("duplicate-at-rebuild"),
        },
      },
    ];
    expect(issueCodes(duplicated)).toContain(
      "assistive_technology_stack_invalid",
    );
    expect(() => freezeRendererQualificationCharter(duplicated)).toThrow(
      RendererCharterValidationError,
    );

    const deferredName = structuredClone(buildFixtureContestInput());

    const deferredStacks =
      assistiveTechnologyTool(deferredName).assistive_technology_stacks;

    if (!deferredStacks) {
      throw new Error("Fixture is missing AT stacks");
    }

    deferredStacks[1].viewer.name = "independently chosen viewer";
    expect(issueCodes(deferredName)).toContain(
      "assistive_technology_stack_invalid",
    );

    const source = structuredClone(buildFixtureContestInput());
    const tool = assistiveTechnologyTool(source);
    const missingStacks = [undefined, undefined] as const;

    const malformedTool: ValidatorTool = {
      ...tool,
      // @ts-expect-error AL-2728 checks that two undefined entries are rejected where both stack locks are required.
      assistive_technology_stacks: missingStacks,
    };

    const malformedTuple = {
      ...source,
      validators: source.validators.map((candidate) =>
        candidate === tool ? malformedTool : candidate,
      ),
    };

    expect(() => issueCodes(malformedTuple)).not.toThrow();
    expect(issueCodes(malformedTuple)).toContain(
      "assistive_technology_stack_invalid",
    );
    expect(() => freezeRendererQualificationCharter(malformedTuple)).toThrow(
      RendererCharterValidationError,
    );

    const divergentTasks = structuredClone(buildFixtureContestInput());

    const divergentStacks =
      assistiveTechnologyTool(divergentTasks).assistive_technology_stacks;

    if (!divergentStacks) {
      throw new Error("Fixture is missing AT stacks");
    }

    divergentStacks[1].task_protocol.digest = syntheticDigest(
      "different-secondary-task-protocol",
    );
    expect(issueCodes(divergentTasks)).toContain(
      "assistive_technology_stack_invalid",
    );
    expect(() => freezeRendererQualificationCharter(divergentTasks)).toThrow(
      RendererCharterValidationError,
    );
  });

  it("accepts a key-order-equivalent shared assistive task protocol", () => {
    const baseline = freezeRendererQualificationCharter(
      buildFixtureContestInput(),
    );

    const reordered = structuredClone(buildFixtureContestInput());

    const stacks =
      assistiveTechnologyTool(reordered).assistive_technology_stacks;

    if (!stacks) {
      throw new Error("Fixture is missing AT stacks");
    }

    const taskProtocol = stacks[0].task_protocol;
    stacks[1].task_protocol = {
      digest: taskProtocol.digest,
      name: taskProtocol.name,
      version: taskProtocol.version,
    };

    expect(freezeRendererQualificationCharter(reordered).manifest_digest).toBe(
      baseline.manifest_digest,
    );
  });

  it("binds validator bytes, configuration, and the secondary stack into the manifest digest", () => {
    const baseline = freezeRendererQualificationCharter(
      buildFixtureContestInput(),
    );

    const changedExecutable = structuredClone(buildFixtureContestInput());
    const firstTool = changedExecutable.validators[0];

    if (!firstTool) {
      throw new Error("Fixture is missing validators");
    }

    firstTool.executable_digest = syntheticDigest("different-validator-binary");
    expect(
      freezeRendererQualificationCharter(changedExecutable).manifest_digest,
    ).not.toBe(baseline.manifest_digest);

    const changedConfiguration = structuredClone(buildFixtureContestInput());
    const configuredTool = changedConfiguration.validators[0];

    if (!configuredTool) {
      throw new Error("Fixture is missing validators");
    }

    configuredTool.configuration_digest = syntheticDigest(
      "different-validator-configuration",
    );
    expect(
      freezeRendererQualificationCharter(changedConfiguration).manifest_digest,
    ).not.toBe(baseline.manifest_digest);

    const changedSecondaryStack = structuredClone(buildFixtureContestInput());

    const stacks = assistiveTechnologyTool(
      changedSecondaryStack,
    ).assistive_technology_stacks;

    if (!stacks) {
      throw new Error("Fixture is missing AT stacks");
    }

    stacks[1].viewer.version = "140.0.1";
    expect(
      freezeRendererQualificationCharter(changedSecondaryStack).manifest_digest,
    ).not.toBe(baseline.manifest_digest);
  });

  it("rejects a missing or permissive validator-warning policy", () => {
    const complete = structuredClone(buildFixtureContestInput());

    const { validator_warning_policy: omitted, ...withoutPolicy } =
      complete.evidence_rules;

    const missing: RendererQualificationCharterInput = {
      ...complete,
      // @ts-expect-error AL-2728 tests rejection when the required warning policy is absent.
      evidence_rules: withoutPolicy,
    };

    expect(issueCodes(missing)).toContain("charter_incomplete");
    expect(() => freezeRendererQualificationCharter(missing)).toThrow(
      RendererCharterValidationError,
    );

    const overrides = [
      { retain_all_warnings: false },
      { adjudicate_warnings_individually: false },
      { rule_override_requires_charter_reset_and_rerun: false },
      { profile_declaration_is_not_a_pass: false },
    ] as const;

    for (const override of overrides) {
      const source = structuredClone(buildFixtureContestInput());
      const policy = source.evidence_rules.validator_warning_policy;

      if (policy === undefined || policy === null) {
        throw new Error("Fixture is missing the warning policy");
      }

      const input: RendererQualificationCharterInput = {
        ...source,
        evidence_rules: {
          ...source.evidence_rules,
          // @ts-expect-error AL-2728 tests each forbidden false flag in a policy whose four flags must be true.
          validator_warning_policy: { ...policy, ...override },
        },
      };

      expect(issueCodes(input)).toContain("protocol_fixed_field_changed");
      expect(() => freezeRendererQualificationCharter(input)).toThrow(
        RendererCharterValidationError,
      );
    }

    const original = structuredClone(buildFixtureContestInput());
    const policy = original.evidence_rules.validator_warning_policy;

    if (policy === undefined || policy === null) {
      throw new Error("Fixture is missing the warning policy");
    }

    const policyException = {
      ...original,
      evidence_rules: {
        ...original.evidence_rules,
        validator_warning_policy: {
          ...policy,
          suppression_allowed_for: ["PAC", "veraPDF"],
        },
      },
    };

    expect(issueCodes(policyException)).toContain(
      "protocol_fixed_field_changed",
    );
    expect(() => freezeRendererQualificationCharter(policyException)).toThrow(
      RendererCharterValidationError,
    );

    const evidenceException = {
      ...original,
      evidence_rules: {
        ...original.evidence_rules,
        validator_warning_exceptions: ["comparison_control"],
      },
    };

    expect(issueCodes(evidenceException)).toContain(
      "protocol_fixed_field_changed",
    );
    expect(() => freezeRendererQualificationCharter(evidenceException)).toThrow(
      RendererCharterValidationError,
    );
  });

  it.each([
    { kind: "a list", policy: [] },
    { kind: "text", policy: "retain every warning" },
    { kind: "a flag", policy: true },
  ])(
    "reports a validator-warning policy that is $kind as an incomplete charter",
    ({ policy }) => {
      const source = structuredClone(buildFixtureContestInput());

      const input: RendererQualificationCharterInput = {
        ...source,
        evidence_rules: {
          ...source.evidence_rules,
          // @ts-expect-error AL-2728 exercises rejection of a list, text or flag where the charter requires a warning policy object.
          validator_warning_policy: policy,
        },
      };

      expect(issueCodes(input)).toEqual(["charter_incomplete"]);
      expect(() => freezeRendererQualificationCharter(input)).toThrow(
        RendererCharterValidationError,
      );
    },
  );
});
