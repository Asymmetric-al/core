import { z } from "zod";
import {
  isJsonBodyRecord,
  isString,
} from "../../../apps/admin/lib/value-guards";
import { parseSearchParams } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/parseSearchParams.js";
import { groupedListQuery } from "../../../apps/admin/src/cms/web-studio-list-query";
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
    ).toEqual({ and: [title, slug, title] });
  });

  it("does the same inside a group, and for groups in capitals", () => {
    expect(
      separateFilterGroups({ or: [{ AND: [title], OR: [slug] }] }),
    ).toEqual({ and: [title, slug] });
  });
});

function matches(where: unknown, titleValue: string): boolean {
  if (!isJsonBodyRecord(where)) {
    return false;
  }

  return Object.entries(where).every(([key, value]) => {
    if (key === "and" && Array.isArray(value)) {
      return value.every((entry) => matches(entry, titleValue));
    }

    if (key === "or" && Array.isArray(value)) {
      return value.some((entry) => matches(entry, titleValue));
    }

    if (key !== "title" || !isJsonBodyRecord(value)) {
      return false;
    }

    return "equals" in value
      ? value.equals === titleValue
      : "like" in value &&
          isString(value.like) &&
          titleValue.includes(value.like);
  });
}

describe("saved list filters at Payload’s depth limit", () => {
  it("keeps the matching titles when the redirect collapses nested groups", () => {
    const query = groupedListQuery({
      "where[and][0][or][0][and][0][or][0][title][equals]": "News",
      "where[or][0][title][like]": "New",
      "where[or][1][or][0][title][equals]": "Older",
      "where[or][1][or][1][title][equals]": "Other",
    });

    const params = new URLSearchParams(query ?? "");

    const { where } = z
      .object({ where: z.unknown() })
      .parse(parseSearchParams(params));

    expect(
      ["News", "Newer", "Older", "Other"].filter((name) =>
        matches(where, name),
      ),
    ).toEqual(["News"]);
    expect(where).toEqual({
      and: [
        { title: { equals: "News" } },
        {
          or: [
            { title: { like: "New" } },
            { title: { equals: "Older" } },
            { title: { equals: "Other" } },
          ],
        },
      ],
    });
  });

  it("leaves the address alone when Payload reads 22 conditions as an object", () => {
    const params = Object.fromEntries(
      Array.from({ length: 22 }, (_, index) => [
        `where[or][0][and][${index}][title][like]`,
        "News",
      ]),
    );

    expect(groupedListQuery(params)).toBeNull();
    expect(
      groupedListQuery({ ...params, "where[slug][equals]": "today" }),
    ).toBeNull();
  });

  it("leaves an irreducible alternating filter at its original address", () => {
    const params = {
      "where[and][0][title][like]": "New",
      "where[or][0][and][0][or][0][and][0][title][equals]": "News",
      "where[or][0][and][0][or][0][and][1][title][like]": "ws",
      "where[or][0][and][0][or][1][title][equals]": "Old",
      "where[or][0][and][1][title][like]": "N",
      "where[or][1][title][equals]": "Other",
    };

    const { where } = z
      .object({ where: z.unknown() })
      .parse(parseSearchParams(new URLSearchParams(params)));

    expect(matches(where, "News")).toBe(true);
    expect(matches(where, "Newer")).toBe(false);
    expect(groupedListQuery(params)).toBeNull();
  });
});
