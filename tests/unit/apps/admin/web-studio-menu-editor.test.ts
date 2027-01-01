import { describe, expect, it, test } from "vitest";

import {
  pageWarning,
  sitePageChoices,
  changeDestination,
  createLink,
  editMenu,
  restoreRemoval,
  rowsFromFields,
  fieldsWithRows,
  applyPageTitle,
} from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";

import type { MenuRow } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";

const page = { id: "page", title: "Our story" };
const story = changeDestination(createLink("a"), { page });

const giving = changeDestination(createLink("b"), {
  sitePath: "/#support-our-ministry",
});

const about = {
  kind: "group",
  id: "c",
  label: "About us",
  links: [giving],
} as const;

const rows = [story, about];

describe("Editing menu links", () => {
  it("seeds an empty label at selection only, even if the saved label still matches the old title", () => {
    expect(story.label).toBe("Our story");
    const renamed = { ...page, title: "Where we started" };
    expect(changeDestination(story, { page: renamed })).toEqual(story);
    expect(applyPageTitle(story, renamed)).toEqual({
      ...story,
      label: renamed.title,
    });
    expect(
      changeDestination({ ...story, label: "History" }, { page: renamed })
        .label,
    ).toBe("History");
    expect(
      changeDestination(createLink("home"), { sitePath: "/" }),
    ).toMatchObject({ label: "Home", sitePath: "/", page: null });
  });

  it("drops every old destination and tab choice when switching", () => {
    const web = {
      ...story,
      page: null,
      href: "https://example.org",
      openInNewTab: true,
    };

    expect(changeDestination(web, { page })).toEqual(story);
    expect(changeDestination(story, { sitePath: "/privacy" })).toMatchObject({
      label: "Our story",
      page: null,
      sitePath: "/privacy",
    });
  });

  it("announces each new position and follows the same row between lists", () => {
    const down = editMenu(rows, "a", "down");
    expect(down.rows).toEqual([about, story]);
    expect(down.message).toBe("“Our story” is now at place 2 of 2.");
    const up = editMenu(down.rows, "a", "up");
    expect(up.rows).toEqual(rows);
    expect(up.message).toBe("“Our story” is now at place 1 of 2.");
    const inside = editMenu(rows, "a", { into: "c" });
    expect(inside.rows).toEqual([{ ...about, links: [giving, story] }]);
    expect(inside.message).toBe(
      "“Our story” is now in “About us”, place 2 of 2.",
    );
    const first = editMenu(inside.rows, "a", "up");
    expect(first.message).toBe(
      "“Our story” is now in “About us”, place 1 of 2.",
    );
    const outside = editMenu(first.rows, "a", "out");
    expect(outside.rows).toEqual([about, story]);
    expect(outside.message).toBe(
      "“Our story” is now at the top level, place 2 of 2.",
    );
  });

  it("restores just the removed group and keeps later edits to surviving links", () => {
    const kept = editMenu(rows, "c", "keep");
    expect(kept.rows).toEqual([story, giving]);
    const edited = { ...giving, label: "Donate" };
    const other = { ...story, label: "History" };
    expect(restoreRemoval([other, edited], kept.removed)).toEqual([
      other,
      { ...about, links: [edited] },
    ]);
    const removed = editMenu(rows, "c", "remove");
    expect(removed.rows).toEqual([story]);
    expect(restoreRemoval([other], removed.removed)).toEqual([other, about]);
    const child = editMenu(rows, "b", "remove");
    expect(restoreRemoval(child.rows, child.removed)).toEqual(rows);
  });

  it("won't resurrect a link twice or silently demote a new button on undo", () => {
    const kept = editMenu(rows, "c", "keep");
    expect(
      restoreRemoval([story, { ...giving, prominent: true }], kept.removed),
    ).toBeNull();
    expect(restoreRemoval(rows, kept.removed)).toBeNull();
  });

  it("hands the button to just one top level link", () => {
    const items = [{ ...story, prominent: true }, giving, about];
    expect(editMenu(items, "b", "button").rows).toEqual([
      story,
      { ...giving, prominent: true },
      about,
    ]);
  });

  it("keeps a late field refresh from recreating a removed group or link without its id", () => {
    const pending = fieldsWithRows({}, rows);
    const current = fieldsWithRows(pending, [giving]);

    const refreshed = {
      "items.0.links": { rows: [], value: 0 },
      "items.1.href": { value: null },
      "items.1.openInNewTab": { value: false },
      "items.1.page": { value: null },
      "items.1.prominent": { value: false },
      "items.1.sitePath": { value: null },
    };

    for (const [path, field] of Object.entries(refreshed)) {
      if (!pending[path]) {
        current[path] = field;
      }
    }

    expect(rowsFromFields(current)).toEqual([giving]);
    expect(pending).toMatchObject(refreshed);
  });

  it("round trips nested Payload rows without changing another field or leaving stale destinations", () => {
    const original = {
      label: { value: "Main" },
      items: { customComponents: { Field: "Menu builder" }, value: 0 },
      "items.3.page": { value: "other" },
    };

    const items: MenuRow[] = [story, about];
    const fields = fieldsWithRows(original, items);
    expect(fields.label).toEqual(original.label);
    expect(fields.items?.customComponents).toBe(
      original.items.customComponents,
    );
    expect(fields["items.3.page"]).toBeUndefined();
    expect(rowsFromFields(fields)).toEqual(items);
    expect(rowsFromFields(fieldsWithRows(fields, [giving]))).toEqual([giving]);
  });
});

test("opens the menu builder on the array while keeping navigation unversioned", async () => {
  const { Navigation } =
    await import("../../../../apps/admin/src/cms/collections/navigation");

  expect(Navigation.versions).toBe(false);

  const field = Navigation.fields.find(
    (item) => "name" in item && item.name === "items",
  );

  expect(field).toMatchObject({
    type: "array",
    admin: {
      components: {
        Field:
          "/src/cms-ui/web-studio/navigation/document/NavigationItemsField.tsx#NavigationItemsField",
      },
    },
  });
});

test("warns before publishing a draft, shared or hidden destination without implying a failed check was successful", () => {
  const ready = {
    status: "ready",
    states: {
      a: "editors_only",
      b: "older_version_shared_by_link",
      c: "public",
      d: "public",
      e: "withdrawn_automatically",
    },
    visibility: { c: "not_shown", d: "shown" },
  } as const;

  expect(pageWarning(ready, "a")).toContain("publish it with this menu");
  expect(pageWarning(ready, "b")).toContain("shared by link");
  expect(pageWarning(ready, "c")).toContain("won’t appear");
  expect(pageWarning(ready, "d")).toBeNull();
  expect(pageWarning(ready, "e")).toContain("isn’t live");
  expect(pageWarning(ready, "missing")).toContain("couldn’t check");
  expect(pageWarning({ ...ready, status: "unavailable" }, "d")).toContain(
    "couldn’t check",
  );
});

test("the page picker keeps current pages when a deleted draft has no document and excludes namesakes on another site", () => {
  const site = "dcfd7a1f-1249-4a24-989c-b36bff40b5c4";

  const current = {
    id: "ff1223a9-8618-4d6d-8f9b-8efb00187121",
    site,
    title: "Welcome",
    slug: "hello",
  };

  expect(
    sitePageChoices(site).parse({
      docs: [
        current,
        { ...current, id: null },
        { ...current, site: "f45bd588-d0ff-44ec-a817-6fbc63765cdf" },
      ],
      hasNextPage: true,
    }),
  ).toEqual({ docs: [current], hasNextPage: true });
});
