import { assert, describe, expect, it } from "vitest";

import {
  buildNativeDocumentStateItems,
  documentHeading,
  glanceNativeDocumentStateItems,
  resolveNativeDocumentPrimaryState,
} from "../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/editor-state";

const baseInput = {
  backgroundProcessing: false,
  documentId: "42",
  hasDrafts: true,
  isHeld: false,
  isTrashed: false,
  isValid: true,
  modified: false,
  mostRecentVersionIsAutosaved: false,
  processing: false,
  status: "draft",
  submitted: false,
  uploadStatus: "idle" as const,
};

describe("Web Studio editor state adapter", () => {
  it("prioritizes invalid saves and upload errors over saved state", () => {
    expect(
      resolveNativeDocumentPrimaryState({
        ...baseInput,
        status: "published",
        submitted: true,
        isValid: false,
      }),
    ).toEqual({
      description: "Some fields need fixing before this can save.",
      label: "Needs fixes",
      tone: "danger",
    });

    expect(
      resolveNativeDocumentPrimaryState({
        ...baseInput,
        uploadStatus: "failed",
      }).label,
    ).toBe("Upload failed");
  });

  it("distinguishes dirty, autosaving, autosaved, and published states", () => {
    expect(
      resolveNativeDocumentPrimaryState({
        ...baseInput,
        modified: true,
      }).label,
    ).toBe("Unsaved changes");

    expect(
      resolveNativeDocumentPrimaryState({
        ...baseInput,
        backgroundProcessing: true,
      }).label,
    ).toBe("Autosaving");

    expect(
      resolveNativeDocumentPrimaryState({
        ...baseInput,
        mostRecentVersionIsAutosaved: true,
      }).label,
    ).toBe("Autosaved draft");

    expect(
      resolveNativeDocumentPrimaryState({
        ...baseInput,
        status: "published",
      }).label,
    ).toBe("Draft saved");

    expect(
      resolveNativeDocumentPrimaryState({
        ...baseInput,
        status: "draft",
        coreHead: { status: "live", reach: "listed", sourceVersionId: "v1" },
      }).label,
    ).toBe("Published");
  });

  it("marks previews as authenticated and publish state as private until Core head is live", () => {
    const items = buildNativeDocumentStateItems({
      ...baseInput,
      status: "published",
      hasPublishedDoc: true,
      coreHead: null,
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 1,
    });

    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "publication",
          label: "Editors only",
        }),
        expect.objectContaining({
          id: "preview",
          label: "Private preview",
        }),
      ]),
    );
  });

  it("says who can see the document from Core head instead of Payload status", () => {
    const state = (
      input: Partial<typeof baseInput> & {
        hasPublishedDoc: boolean;
        unpublishedVersionCount: number;
        coreHead?: {
          status: "live" | "withdrawn";
          reach?: "listed" | "link_only" | null;
          sourceVersionId?: string | null;
        } | null;
        currentVersionId?: string | null;
      },
    ) => {
      const items = buildNativeDocumentStateItems({
        ...baseInput,
        previewSupported: true,
        previewURL: "/web-studio/preview/pages/42",
        ...input,
      });

      const editing = items.find((item) => item.id === "editing");
      assert.isDefined(editing);
      const publication = items.find((item) => item.id === "publication");
      assert.isDefined(publication);
      expect(publication.label).not.toBe(editing.label);
      expect(publication.description).not.toMatch(/depends on/);

      return publication;
    };

    expect(
      state({
        status: "draft",
        hasPublishedDoc: false,
        unpublishedVersionCount: 0,
        coreHead: { status: "live", reach: "listed", sourceVersionId: "v1" },
        currentVersionId: "v1",
      }),
    ).toMatchObject({
      label: "Public",
      description:
        "The organization's website can show this version. Only editors see drafts.",
    });
    expect(
      state({
        status: "draft",
        hasPublishedDoc: false,
        unpublishedVersionCount: 0,
        coreHead: { status: "live", reach: "link_only", sourceVersionId: "v1" },
        currentVersionId: "v1",
      }),
    ).toMatchObject({
      label: "Shared by link",
      tone: "success",
    });
    expect(
      state({
        status: "draft",
        hasPublishedDoc: false,
        unpublishedVersionCount: 2,
        coreHead: { status: "live", reach: "listed", sourceVersionId: "v1" },
        currentVersionId: "v2",
      }),
    ).toMatchObject({
      label: "Older version public",
      tone: "warning",
      description:
        "The website can show the last published version. Publish to share these changes.",
    });
    expect(
      state({
        status: "published",
        hasPublishedDoc: true,
        unpublishedVersionCount: 0,
        coreHead: { status: "withdrawn", reach: null, sourceVersionId: null },
      }),
    ).toMatchObject({
      label: "Withdrawn",
    });
    expect(
      state({
        status: "published",
        hasPublishedDoc: true,
        unpublishedVersionCount: 1,
        coreHead: null,
      }),
    ).toMatchObject({
      label: "Editors only",
      description: "The website can't show this until it is published.",
    });
  });

  it("keeps the phone glance line to visibility and states that need attention", () => {
    const published = buildNativeDocumentStateItems({
      ...baseInput,
      status: "draft",
      hasPublishedDoc: false,
      coreHead: { status: "live", reach: "listed", sourceVersionId: "v1" },
      currentVersionId: "v1",
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    expect(
      glanceNativeDocumentStateItems(published).map((item) => item.label),
    ).toEqual(["Public"]);

    const unsaved = buildNativeDocumentStateItems({
      ...baseInput,
      documentId: null,
      hasPublishedDoc: false,
      coreHead: null,
      previewSupported: true,
      previewURL: null,
      unpublishedVersionCount: 0,
    });

    expect(
      glanceNativeDocumentStateItems(unsaved).map((item) => item.label),
    ).toEqual(["Editors only", "Save first"]);

    const direct = buildNativeDocumentStateItems({
      ...baseInput,
      hasDrafts: false,
      status: undefined,
      hasPublishedDoc: false,
      previewSupported: false,
      previewURL: null,
      unpublishedVersionCount: 0,
    });

    expect(glanceNativeDocumentStateItems(direct)).toEqual([]);
  });

  describe("AL-2671: which version is public", () => {
    const LOADED = "2026-12-01T08:00:00.000Z";
    const LATER = "2026-12-01T08:05:00.000Z";

    const publicationOf = (
      input: Partial<Parameters<typeof buildNativeDocumentStateItems>[0]>,
    ) =>
      buildNativeDocumentStateItems({
        ...baseInput,
        currentUpdatedAt: LOADED,
        currentVersionId: "v1",
        hasPublishedDoc: false,
        previewSupported: true,
        previewURL: "/web-studio/preview/pages/42",
        unpublishedVersionCount: 0,
        ...input,
      }).find((item) => item.id === "publication")?.label;

    const live = (
      sourceVersionId: string | null,
      sourceUpdatedAt: string | null,
    ) => ({
      status: "live" as const,
      reach: "listed" as const,
      sourceVersionId,
      sourceUpdatedAt,
    });

    it.each([
      ["the open save", "v1", live("v1", LOADED), "Public"],
      [
        "the open save, written as Postgres writes it",
        "v1",
        live("v1", "2026-12-01T08:00:00+00:00"),
        "Public",
      ],
      [
        "an earlier save of the same version row",
        "v1",
        live("v1", "2026-12-01T07:59:59.999Z"),
        "Older version public",
      ],
      [
        "another version saved at the same time",
        "v2",
        live("v1", LOADED),
        "Older version public",
      ],
      [
        "a later save of the same version row",
        "v1",
        live("v1", LATER),
        "Newer version public",
      ],
      [
        "a later save whose version is not known here",
        null,
        live("v2", LATER),
        "Newer version public",
      ],
      [
        "the open version, from a release that recorded no save",
        "v1",
        live("v1", null),
        "Public",
      ],
      [
        "another version, from a release that recorded no save",
        "v2",
        live("v1", null),
        "Older version public",
      ],
      [
        "a version not known here, from a release that recorded no save",
        null,
        live("v1", null),
        "Older version public",
      ],
      [
        "the open save, whose version is not known here",
        null,
        live("v1", LOADED),
        "Public",
      ],
    ])(
      "compares both the version and its save: %s",
      (_name, currentVersionId, coreHead, label) => {
        expect(publicationOf({ coreHead, currentVersionId })).toBe(label);
      },
    );

    it("tells a menu editor when a later save of the menu is public", () => {
      expect(
        publicationOf({
          coreHead: live(null, LATER),
          currentVersionId: null,
          hasDrafts: false,
        }),
      ).toBe("Newer version public");
    });
  });

  it("AL-2671: never says saved after a save was refused, whatever else is true", () => {
    for (const other of [
      { mostRecentVersionIsAutosaved: true },
      { backgroundProcessing: true },
      { processing: true },
      { modified: true },
      { isHeld: true, modified: true },
      { hasDrafts: false },
    ]) {
      const items = buildNativeDocumentStateItems({
        ...baseInput,
        ...other,
        hasPublishedDoc: false,
        previewSupported: true,
        previewURL: "/web-studio/preview/pages/42",
        saveRefused: true,
        unpublishedVersionCount: 0,
      });

      expect(items.find((item) => item.id === "editing")).toMatchObject({
        label: "Not saved",
        tone: "danger",
      });
      expect(items.find((item) => item.id === "autosave")?.label).not.toMatch(
        /^sav/i,
      );
    }
  });

  describe("FR-88: a save that failed", () => {
    const labels = (
      input: Partial<Parameters<typeof buildNativeDocumentStateItems>[0]>,
    ) => {
      const items = buildNativeDocumentStateItems({
        ...baseInput,
        hasPublishedDoc: false,
        modified: true,
        previewSupported: true,
        previewURL: "/web-studio/preview/pages/42",
        unpublishedVersionCount: 0,
        ...input,
      });

      return ["editing", "autosave"].map(
        (id) => items.find((item) => item.id === id)?.label,
      );
    };

    const failing = {
      saveOutcome: { cause: "server", kind: "retrying" },
    } as const;

    const stopped = {
      saveOutcome: { kind: "stopped", noticed: false, reason: "access" },
    } as const;

    it.each([
      ["another save runs in the background", { backgroundProcessing: true }],
      ["the version before it was autosaved", { modified: false }],
      ["Payload counts the form as submitted", { submitted: true }],
    ])("says Not saved although %s", (_name, other) => {
      expect(
        labels({ mostRecentVersionIsAutosaved: true, ...failing, ...other }),
      ).toEqual(["Not saved", "Not saved"]);
    });

    it("points at the fields when one is invalid, because no retry is sent then", () => {
      expect(labels({ ...failing, isValid: false, submitted: true })).toEqual([
        "Needs fixes",
        "Paused",
      ]);
    });

    it.each([
      ["connection", true],
      ["server", true],
      ["server", false],
    ] as const)(
      "keeps the paused badge and explanation in agreement (%s, unconfirmed %s)",
      (cause, saveOutcomeUnknown) => {
        const paused = {
          modified: true,
          saveOutcome: { cause, kind: "paused" },
          saveOutcomeUnknown,
        } as const;

        const label = saveOutcomeUnknown ? "Save unconfirmed" : "Not saved";

        expect(labels(paused)).toEqual([label, label]);
        expect(
          resolveNativeDocumentPrimaryState({ ...baseInput, ...paused })
            .description,
        ).toBe(
          saveOutcomeUnknown
            ? "We couldn’t confirm your save. Autosave is paused. Keep this page open."
            : "Your latest changes are not saved. Autosave is paused. Keep this page open.",
        );
      },
    );

    it("names the trash and a running save first, and a stopped save before them", () => {
      const others = [{ isTrashed: true }, { processing: true }];

      expect(
        others.map((other) => labels({ ...failing, ...other })[0]),
      ).toEqual(["In trash", "Saving"]);
      expect(
        others.map((other) => labels({ ...stopped, ...other })[0]),
      ).toEqual(["Not saved", "Not saved"]);
    });

    it.each([
      ["nothing failed", {}],
      ["a save failed", failing],
      ["a save was refused", stopped],
    ])(
      "says Read only to a reader and Not saved to an editor with own words when %s",
      (_name, other) => {
        expect(labels({ ...other, isHeld: true, modified: false })).toEqual([
          "Read only",
          "Stopped",
        ]);
        expect(labels({ ...other, isHeld: true })).toEqual([
          "Not saved",
          "Stopped",
        ]);
      },
    );

    it.each(["connection", "server"] as const)(
      "does not promise to keep trying where nothing autosaves (%s)",
      (cause) => {
        const { description, label } = resolveNativeDocumentPrimaryState({
          ...baseInput,
          hasDrafts: false,
          modified: true,
          saveOutcome: { cause, kind: "retrying" },
        });

        expect(label).toBe("Not saved");
        expect(description).toContain("ave again");
        expect(description).not.toContain("keep trying");
      },
    );
  });

  describe("AL-2671: what visitors get from a live page", () => {
    const describePage = (
      visibility: "shown" | "giving_off" | "not_shown" | "unchecked",
      currentVersionId = "v1",
    ) => {
      const input = {
        ...baseInput,
        coreHead: {
          status: "live" as const,
          reach: "listed" as const,
          sourceVersionId: "v1",
          visibility,
        },
        currentVersionId,
        hasPublishedDoc: false,
        previewSupported: true,
        previewURL: "/web-studio/preview/pages/42",
        unpublishedVersionCount: 0,
      };

      const publication = buildNativeDocumentStateItems(input).find(
        (item) => item.id === "publication",
      );

      assert.isDefined(publication);

      return {
        primary: resolveNativeDocumentPrimaryState(input).label,
        publication: publication.label,
        tone: publication.tone,
      };
    };

    it("says what visitors get in both places", () => {
      expect(describePage("shown")).toEqual({
        primary: "Published",
        publication: "Public",
        tone: "success",
      });
      expect(describePage("giving_off")).toEqual({
        primary: "Public · Giving is off",
        publication: "Public · Giving is off",
        tone: "warning",
      });
      expect(describePage("giving_off", "v2").publication).toBe(
        "Older version public · Giving is off",
      );
      expect(describePage("not_shown")).toEqual({
        primary: "Not showing to visitors",
        publication: "Not showing to visitors",
        tone: "warning",
      });
      expect(describePage("unchecked")).toEqual({
        primary: "Couldn’t check if visitors see it",
        publication: "Couldn’t check if visitors see it",
        tone: "warning",
      });
    });
  });

  it("R5a: marks a live navigation as changed when updatedAt moves past the live release sourceUpdatedAt", () => {
    const editedNav = buildNativeDocumentStateItems({
      ...baseInput,
      hasDrafts: false,
      status: undefined,
      hasPublishedDoc: false,
      coreHead: {
        status: "live",
        reach: "listed",
        sourceVersionId: null,
        sourceUpdatedAt: "2026-12-01T08:00:00.000Z",
      },
      currentUpdatedAt: "2026-12-01T08:05:00.000Z",
      previewSupported: false,
      previewURL: null,
      unpublishedVersionCount: 0,
    });

    expect(editedNav.find((item) => item.id === "publication")).toMatchObject({
      label: "Older version public",
      tone: "warning",
    });

    const currentNav = buildNativeDocumentStateItems({
      ...baseInput,
      hasDrafts: false,
      status: undefined,
      hasPublishedDoc: false,
      coreHead: {
        status: "live",
        reach: "listed",
        sourceVersionId: null,
        sourceUpdatedAt: "2026-12-01T08:00:00+00:00",
      },
      currentUpdatedAt: "2026-12-01T08:00:00.000Z",
      previewSupported: false,
      previewURL: null,
      unpublishedVersionCount: 0,
    });

    expect(currentNav.find((item) => item.id === "publication")).toMatchObject({
      label: "Public",
      tone: "success",
    });
  });

  it("R5b: tells staff when a release was withdrawn automatically because a named person may no longer be published, without naming that person", () => {
    const autoWithdrawn = buildNativeDocumentStateItems({
      ...baseInput,
      status: "draft",
      hasPublishedDoc: false,
      coreHead: {
        status: "withdrawn",
        withdrawalCause: "worker_restriction",
      },
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    const pub = autoWithdrawn.find((item) => item.id === "publication");
    expect(pub).toMatchObject({
      label: "Withdrawn automatically",
      tone: "warning",
    });
    expect(pub?.description).toMatch(
      /person it names may no longer be published/i,
    );
    expect(pub?.description).toContain(
      "If that has changed, publish it again. If not, remove or update that reference first.",
    );

    const manualWithdrawn = buildNativeDocumentStateItems({
      ...baseInput,
      status: "draft",
      hasPublishedDoc: false,
      coreHead: {
        status: "withdrawn",
        withdrawalCause: "manual",
      },
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    expect(
      manualWithdrawn.find((item) => item.id === "publication"),
    ).toMatchObject({
      label: "Withdrawn",
      tone: "info",
    });
  });

  it("item 19: a cached live head with unavailable status never reports Published in the header and matches the publication row", () => {
    const primary = resolveNativeDocumentPrimaryState({
      ...baseInput,
      coreHead: { status: "live", reach: "listed", sourceVersionId: "v1" },
      coreHeadStatus: "unavailable",
    });

    expect(primary.label).not.toBe("Published");
    expect(primary.label).toBe("Publication state unconfirmed");
    expect(primary.tone).toBe("warning");

    const items = buildNativeDocumentStateItems({
      ...baseInput,
      hasPublishedDoc: false,
      coreHead: { status: "live", reach: "listed", sourceVersionId: "v1" },
      coreHeadStatus: "unavailable",
      currentVersionId: "v2",
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 1,
    });

    const editing = items.find((item) => item.id === "editing");
    assert.isDefined(editing);
    const publication = items.find((item) => item.id === "publication");
    assert.isDefined(publication);
    expect(editing.label).not.toBe("Published");
    expect(editing).toMatchObject({
      label: publication.label,
      tone: publication.tone,
      description: publication.description,
    });
    expect(editing.label).toBe("Publication state unconfirmed");
    expect(editing.description).toMatch(/Last confirmed: Older version public/);

    const withdrawnItems = buildNativeDocumentStateItems({
      ...baseInput,
      hasPublishedDoc: false,
      coreHead: { status: "withdrawn", withdrawalCause: "manual" },
      coreHeadStatus: "unavailable",
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    const withdrawnEditing = withdrawnItems.find(
      (item) => item.id === "editing",
    );

    assert.isDefined(withdrawnEditing);

    const withdrawnPublication = withdrawnItems.find(
      (item) => item.id === "publication",
    );

    assert.isDefined(withdrawnPublication);

    expect(withdrawnEditing).toMatchObject({
      label: withdrawnPublication.label,
      tone: withdrawnPublication.tone,
      description: withdrawnPublication.description,
    });
    expect(withdrawnEditing.label).toBe("Publication state unconfirmed");

    const noHeadPageItems = buildNativeDocumentStateItems({
      ...baseInput,
      hasPublishedDoc: false,
      coreHead: null,
      coreHeadStatus: "unavailable",
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    const noHeadPageEditing = noHeadPageItems.find(
      (item) => item.id === "editing",
    );

    assert.isDefined(noHeadPageEditing);

    const noHeadPagePublication = noHeadPageItems.find(
      (item) => item.id === "publication",
    );

    assert.isDefined(noHeadPagePublication);

    expect(noHeadPageEditing).toMatchObject({
      label: noHeadPagePublication.label,
      tone: noHeadPagePublication.tone,
      description: noHeadPagePublication.description,
    });
    expect(noHeadPageEditing.label).toBe("Publication state unavailable");
    expect(noHeadPageEditing.tone).toBe("warning");

    const noHeadNavItems = buildNativeDocumentStateItems({
      ...baseInput,
      hasDrafts: false,
      status: undefined,
      hasPublishedDoc: false,
      coreHead: null,
      coreHeadStatus: "unavailable",
      previewSupported: false,
      previewURL: null,
      unpublishedVersionCount: 0,
    });

    const noHeadNavEditing = noHeadNavItems.find(
      (item) => item.id === "editing",
    );

    assert.isDefined(noHeadNavEditing);

    const noHeadNavPublication = noHeadNavItems.find(
      (item) => item.id === "publication",
    );

    assert.isDefined(noHeadNavPublication);

    expect(noHeadNavEditing).toMatchObject({
      label: noHeadNavPublication.label,
      tone: noHeadNavPublication.tone,
      description: noHeadNavPublication.description,
    });
    expect(noHeadNavEditing.label).toBe("Publication state unavailable");

    const directItems = buildNativeDocumentStateItems({
      ...baseInput,
      hasDrafts: false,
      status: undefined,
      hasPublishedDoc: false,
      coreHead: undefined,
      coreHeadStatus: "unavailable",
      previewSupported: false,
      previewURL: null,
      unpublishedVersionCount: 0,
    });

    expect(directItems.find((item) => item.id === "editing")?.label).toBe(
      "Saved",
    );
    expect(directItems.find((item) => item.id === "publication")?.label).toBe(
      "Direct save",
    );

    const loadingItems = buildNativeDocumentStateItems({
      ...baseInput,
      hasPublishedDoc: false,
      coreHead: null,
      coreHeadStatus: "loading",
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    expect(loadingItems.find((item) => item.id === "editing")?.label).toBe(
      "Draft saved",
    );
    expect(loadingItems.find((item) => item.id === "publication")?.label).toBe(
      "Checking publication state",
    );
  });
});

describe("an unread publication state", () => {
  it("B6: failed or loading publication read claims neither live nor unpublished while preserving autosave editing state", () => {
    const unavailable = buildNativeDocumentStateItems({
      ...baseInput,
      mostRecentVersionIsAutosaved: true,
      hasPublishedDoc: false,
      coreHead: null,
      coreHeadStatus: "unavailable",
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    expect(unavailable.find((item) => item.id === "editing")?.label).toBe(
      "Autosaved draft",
    );

    const unavailablePub = unavailable.find(
      (item) => item.id === "publication",
    );

    assert.isDefined(unavailablePub);

    expect(unavailablePub.label).toBe("Publication state unavailable");
    expect(unavailablePub.tone).toBe("warning");
    expect(unavailablePub.label).not.toBe("Editors only");
    expect(unavailablePub.label).not.toBe("Public");

    const loading = buildNativeDocumentStateItems({
      ...baseInput,
      hasPublishedDoc: false,
      coreHead: null,
      coreHeadStatus: "loading",
      previewSupported: true,
      previewURL: "/web-studio/preview/pages/42",
      unpublishedVersionCount: 0,
    });

    const loadingPub = loading.find((item) => item.id === "publication");
    assert.isDefined(loadingPub);
    expect(loadingPub.label).toBe("Checking publication state");
    expect(loadingPub.label).not.toBe("Editors only");
    expect(loadingPub.label).not.toBe("Public");
  });
});

describe("documentHeading", () => {
  it("names an untitled saved document as the lists do, by its ID", () => {
    // Payload falls back to the ID when the title field is empty.
    expect(
      documentHeading({ title: "46", documentId: "46", singular: "Page" }),
    ).toBe("Untitled (46)");
    expect(
      documentHeading({ title: undefined, documentId: "46", singular: "Page" }),
    ).toBe("Untitled (46)");
  });

  it("calls a document with no ID yet an untitled page, and keeps real titles", () => {
    expect(
      documentHeading({ title: "", documentId: null, singular: "Page" }),
    ).toBe("Untitled page");
    expect(
      documentHeading({
        title: "Year-End Giving",
        documentId: "46",
        singular: "Page",
      }),
    ).toBe("Year-End Giving");
  });
});
