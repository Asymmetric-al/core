import { beforeAll, describe, expect, it } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

import type { JsonBodyValue } from "../../../apps/admin/lib/value-guards";
import type { DocumentRule } from "../../../apps/admin/src/cms/tenancy/tenant-scoped";

let isSafeExternalHref: (href: string) => boolean;
let navigationItemsRule: DocumentRule;
let req: Awaited<ReturnType<typeof createPayloadRequest>>;

beforeAll(async () => {
  ({ isSafeExternalHref, navigationItemsRule } =
    await import("../../../apps/admin/src/cms/tenancy/navigation-rules"));
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  req = await createPayloadRequest({ payload });
});

function paths(items: JsonBodyValue[]) {
  const merged = { items };

  const refusals = navigationItemsRule({
    req,
    operation: "create",
    data: merged,
    merged,
    originalDoc: undefined,
    tenant: "00000000-0000-0000-0000-000000000001",
    asActor: false,
  });

  if (refusals instanceof Promise) {
    throw new TypeError("Expected synchronous navigation validation");
  }

  return refusals.map((item) => item.path);
}

describe("test 7: a navigation item is one page of its Site or one absolute http(s) address with a host", () => {
  it.each(["https://x.test/a", "http://x.test", "HTTPS://x.test/a?b=c#d"])(
    "keeps %s",
    (href) => {
      expect(isSafeExternalHref(href)).toBe(true);
    },
  );

  it.each([
    // oxlint-disable-next-line eslint/no-script-url -- AL-2728: isSafeExternalHref must reject this script URL as a navigation address.
    "javascript:alert(1)",
    "data:text/html,x",
    "//x.test",
    "/a",
    "https:/x",
    "",
    " https://x.test",
    "https://x.test/a b",
    "https:\\\\x.test",
    "mailto:a@x.test",
    "ftp://x.test",
    "http://",
  ])("refuses %j", (href) => {
    expect(isSafeExternalHref(href)).toBe(false);
  });

  it("refuses both a page and an address, neither, and an empty address; keeps exactly one", () => {
    expect(paths([{ label: "a", page: "p", href: "https://x.test" }])).toEqual([
      "items.0",
    ]);
    expect(paths([{ label: "a" }])).toEqual(["items.0"]);
    expect(paths([{ label: "a", href: "" }])).toEqual(["items.0.href"]);
    expect(paths([{ label: "a", page: "p", href: null }])).toEqual([]);
    expect(paths([{ label: "a", href: "https://x.test" }])).toEqual([]);
  });
});

describe("F6: a row holds exactly one of page and href, and an href is a string that passes the safe-address rule", () => {
  it.each([12_345, true, { url: "https://x.test" }, ["https://x.test"]])(
    "refuses a page beside an href of %j",
    (href) => {
      expect(paths([{ label: "a", page: "p", href }])).toEqual(["items.0"]);
    },
  );

  it.each([12_345, true, { url: "https://x.test" }, ["https://x.test"]])(
    "refuses an href of %j on its own",
    (href) => {
      expect(paths([{ label: "a", href }])).toEqual(["items.0.href"]);
    },
  );
});
