import { describe, expect, it } from "vitest";

import { separateFilterGroups } from "../../../apps/admin/src/cms/tenancy/filter-groups";
import type { Where } from "../../../apps/admin/node_modules/payload/dist/index.js";

const title = { title: { equals: "a" } };
const slug = { slug: { equals: "b" } };

describe("a filter with several groups (AL-1346)", () => {
  it("keeps a filter with one group, or none, as it is", () => {
    const filters: Where[] = [
      {},
      title,
      { ...title, ...slug },
      { and: [title, slug] },
      { or: [title, slug] },
    ];

    for (const where of filters) {
      expect(separateFilterGroups(where)).toEqual(where);
    }
  });

  it("joins groups and conditions that stand side by side with and", () => {
    expect(
      separateFilterGroups({ and: [title], or: [slug], ...title }),
    ).toEqual({ and: [{ and: [title] }, { or: [slug] }, title] });
  });

  it("does the same inside a group, and for groups in capitals", () => {
    expect(
      separateFilterGroups({ or: [{ AND: [title], OR: [slug] }] }),
    ).toEqual({ or: [{ and: [{ AND: [title] }, { OR: [slug] }] }] });
  });
});
