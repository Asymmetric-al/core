import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
  decode,
  documentMarkup,
  flightRows,
  renderedMarkup,
  renderedRegions,
} from "../../e2e/helpers/public-answers";

function browserAnswer(body: string, head = "", sent = "") {
  const { window } = new JSDOM(
    `<!doctype html><head>${head}</head><body></body>`,
  );

  try {
    vi.stubGlobal("document", window.document);
    window.document.body.innerHTML = body;

    return renderedMarkup(renderedRegions(sent));
  } finally {
    vi.unstubAllGlobals();
    window.close();
  }
}

describe("the public answer comparison", () => {
  it("decodes uppercase hexadecimal character references", () => {
    expect(decode("&#X41;")).toBe("A");
  });

  it.each([
    '<link rel="alternate" href="/other">',
    '<script type="application/ld+json">{"id":2}</script>',
    '<script src="/analytics.js"></script>',
    "<script>showBanner()</script>",
    '<main data-group="west"><form action="/west"></form></main>',
    '<body data-id="visitor">',
  ])("keeps %s", (markup) => {
    expect(documentMarkup(markup)).not.toEqual(documentMarkup(""));
  });

  it.each([
    '<script type="application/ld+json">{"name":"About"}</script>',
    '<script type="application/json">{"language":"en"}</script>',
  ])("keeps the contents and position of %s after hydration", (script) => {
    const inside = browserAnswer(`<main>${script}</main>`);

    expect(inside).not.toEqual(browserAnswer("<main></main>"));
    expect(inside).not.toEqual(browserAnswer(`<main></main>${script}`));
  });

  it.each([
    "<title>About</title>",
    '<meta name="description" content="About">',
    '<link rel="canonical" href="/about">',
  ])("compares streamed %s even without an icon", (metadata) => {
    for (const icon of ["", '<link rel="icon" href="/icon">']) {
      expect(browserAnswer(metadata, icon)).not.toEqual(
        browserAnswer("", icon),
      );
      expect(browserAnswer(metadata, icon)).toEqual(
        browserAnswer("", metadata + icon),
      );
    }
  });

  it.each([
    ["HTML", documentMarkup],
    ["browser", browserAnswer],
  ] as const)(
    "compares the set of %s chunk scripts by address",
    (_, compare) => {
      const first =
        '<script src="/_next/static/chunks/one.js" async=""></script>';

      const second = '<script src="/_next/static/chunks/two.js"></script>';

      expect(compare(first)).not.toEqual(compare(""));
      expect(compare(first)).not.toEqual(compare(second));
      expect(compare(first + second)).toEqual(compare(second + first + first));
    },
  );

  it.each([
    ["HTML", documentMarkup],
    ["browser", (tags: string) => browserAnswer("", tags)],
  ] as const)(
    "compares the address of every %s stylesheet and preload",
    (_, compare) => {
      for (const tag of [
        '<link rel="stylesheet" href="/_next/static/chunks/public.css">',
        '<link rel="preload" as="script" href="/_next/static/chunks/public.js">',
      ]) {
        expect(compare(tag)).toEqual(compare(tag));
        expect(compare(tag)).not.toEqual(
          compare(tag.replace("public.", "member.")),
        );
      }
    },
  );

  it.each([
    ["HTML", documentMarkup],
    ["browser", (tags: string) => browserAnswer("", tags)],
  ] as const)("compares the order of the %s stylesheets", (_, compare) => {
    const sheet = (name: string) =>
      `<link rel="stylesheet" href="/_next/static/chunks/${name}.css" data-precedence="next">`;

    const base = sheet("base");
    const override = sheet("override");

    expect(compare(base + override)).toEqual(compare(base + override));
    expect(compare(base + override)).not.toEqual(compare(override + base));
  });

  it("keeps every inline script that the server's answer doesn't contain", () => {
    const script = "<script>showBanner()</script>";
    const empty = browserAnswer("");

    const served = `<body>${script}</body>`;

    expect(browserAnswer(script)).not.toEqual(empty);
    expect(browserAnswer(script, "", served)).toEqual(empty);
    expect(browserAnswer(script + script, "", served)).not.toEqual(empty);
    expect(browserAnswer(script, "", "<p>showBanner()</p>")).not.toEqual(empty);
  });

  it("compares browser chunks across the head and body together", () => {
    const script = '<script src="/_next/static/chunks/one.js"></script>';

    expect(browserAnswer("", script)).not.toEqual(browserAnswer(""));
    expect(browserAnswer("", script)).toEqual(browserAnswer(script, script));
  });

  it.each([
    '1:I[42,[],"Card"]\n',
    "2:T4,é\nx",
    '3:E{"digest":"error"}\n',
    '4:["$","aside",null,{"id":1}]\n',
  ])("retains a change in Flight row %s", (row) => {
    expect(flightRows(row)).not.toEqual(flightRows(""));
    expect(flightRows(row)).not.toEqual(flightRows(row + row));
  });

  it("preserves which component each reference selects across reordered rows", () => {
    const start = '0:["$L1","$L2"]\n';
    const modules = '1:I[1,[],"One"]\n2:I[2,[],"Two"]\n';
    expect(flightRows(start + modules)).toEqual(flightRows(modules + start));
    expect(flightRows(start + modules)).not.toEqual(
      flightRows(`0:["$L2","$L1"]\n${modules}`),
    );
  });
});
