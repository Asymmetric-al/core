import { assert, describe, expect, it } from "vitest";

import { buildFixtureContestInput } from "./renderer-qualification-test-fixture";
import {
  QualificationHarnessError,
  RENDERER_QUALIFICATION_SERIALIZER_VERSION,
  buildRendererQualificationManifest,
  digestQualificationValue,
  freezeRendererQualificationCharter,
  loadCandidateWorkPacket,
  verifyRendererQualificationCharter,
} from "../../../../packages/api/src/generated-documents/renderer-qualification";
import type { FrozenRendererQualificationCharter } from "../../../../packages/api/src/generated-documents/renderer-qualification";

function charterDraft() {
  return structuredClone(
    freezeRendererQualificationCharter(buildFixtureContestInput()),
  );
}

describe("renderer qualification verification boundary", () => {
  it.each([
    [
      "a null candidate",
      (draft: FrozenRendererQualificationCharter) => ({
        ...draft,
        candidates: [null],
      }),
    ],
    [
      "an empty roles object",
      (draft: FrozenRendererQualificationCharter) => ({
        ...draft,
        roles: {},
      }),
    ],
    [
      "a candidate missing its finalizer",
      (draft: FrozenRendererQualificationCharter) => {
        const [first, ...rest] = draft.candidates;
        assert.isDefined(first);
        const { finalizer, ...withoutFinalizer } = first;
        assert.isDefined(finalizer);
        assert.notProperty(withoutFinalizer, "finalizer");

        return { ...draft, candidates: [withoutFinalizer, ...rest] };
      },
    ],
  ])("returns structure_invalid for %s", (_label, malformed) => {
    const charter = charterDraft();
    const invalid = malformed(charter);
    Object.assign(charter, invalid);

    expect(() => verifyRendererQualificationCharter(charter)).not.toThrow();

    const result = verifyRendererQualificationCharter(charter);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "structure_invalid",
    );

    const load = () =>
      // @ts-expect-error The packet loader requires complete candidates and roles.
      loadCandidateWorkPacket(invalid, "P18-R-P", "operator-prince");

    expect(load).toThrow(QualificationHarnessError);

    let caught: unknown;

    try {
      load();
      expect.unreachable("a malformed charter must fail closed");
    } catch (error) {
      caught = error;
    }

    assert.instanceOf(caught, QualificationHarnessError);
    expect(caught.code).toBe("charter_invalid");
  });

  it("binds serializer provenance into the frozen charter, digest, and manifest", () => {
    const charter = freezeRendererQualificationCharter(
      buildFixtureContestInput(),
    );

    const manifest = buildRendererQualificationManifest(charter);

    const {
      schema_version,
      serializer_version,
      manifest_digest,
      ...frozenFields
    } = charter;

    expect(serializer_version).toBe(RENDERER_QUALIFICATION_SERIALIZER_VERSION);
    expect(manifest.serializer_version).toBe(
      RENDERER_QUALIFICATION_SERIALIZER_VERSION,
    );
    expect(manifest_digest).toBe(
      digestQualificationValue({
        schema_version,
        serializer_version,
        charter: frozenFields,
      }),
    );
  });

  it("rejects an unsupported serializer version before verification", () => {
    const charter = charterDraft();
    charter.serializer_version = "999";

    const result = verifyRendererQualificationCharter(charter);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "serializer_version_unsupported",
    );
  });

  it("does not project a manifest from a charter that fails verification", () => {
    const charter = charterDraft();
    charter.charter_id = "tampered-charter-id";

    expect(verifyRendererQualificationCharter(charter).valid).toBe(false);
    expect(() => buildRendererQualificationManifest(charter)).toThrow(
      /cannot be built from an invalid charter/i,
    );
  });
});
