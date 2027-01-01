import { describe, expect, it } from "vitest";

import {
  chooseStudioWebsite,
  readStudioWebsites,
} from "../../../apps/admin/src/cms/studio-websites";

const first = { id: "site-a", label: "Site 1" };
const second = { id: "site-b", label: "give.example.org" };

describe("which website staff can open", () => {
  it("keeps only active websites with a presentation and labels them by age", async () => {
    const result = await readStudioWebsites({
      active: async () => [
        { id: "site-b", host: "give.example.org" },
        { id: "site-a", host: null },
        { id: "site-without-presentation", host: "elsewhere.example.org" },
      ],
      presentations: async () => [
        { id: "site-b", createdAt: "2026-12-03T00:00:00Z" },
        { id: "inactive", createdAt: "2026-12-01T00:00:00Z" },
        { id: "site-a", createdAt: "2026-12-02T00:00:00Z" },
      ],
    });

    expect(result).toEqual([{ ...first, label: "Site 2" }, second]);
  });

  it("distinguishes a failed read from a successful empty list", async () => {
    const failed = () => Promise.reject(new Error("offline"));
    const empty = async () => [];

    for (const reads of [
      { active: failed, presentations: empty },
      { active: empty, presentations: failed },
      { active: async () => null, presentations: empty },
    ]) {
      const list = await readStudioWebsites(reads);
      expect(chooseStudioWebsite(list)).toEqual({ kind: "unavailable" });
    }

    const none = await readStudioWebsites({
      active: empty,
      presentations: empty,
    });

    expect(chooseStudioWebsite(none)).toEqual({ kind: "empty" });
  });

  it("opens a sole website automatically and asks when there is more than one", () => {
    expect(chooseStudioWebsite([first])).toEqual({
      kind: "selected",
      website: first,
      canSwitch: false,
    });

    expect(chooseStudioWebsite([first, second])).toEqual({ kind: "choose" });

    expect(chooseStudioWebsite([first, second], second.id)).toEqual({
      kind: "selected",
      website: second,
      canSwitch: true,
    });
  });

  it("never substitutes a different website when a choice has disappeared", () => {
    expect(chooseStudioWebsite([], "no-longer-active")).toEqual({
      kind: "empty",
    });

    for (const list of [[first], [second, first]]) {
      expect(chooseStudioWebsite(list, "no-longer-active")).toEqual({
        kind: "choose",
        refused: true,
      });
    }
  });
});
