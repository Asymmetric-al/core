import { describe, expect, it } from "vitest";

import { lateInPlace } from "../../e2e/helpers/late-parts";
import { documentMarkup } from "../../e2e/helpers/public-answers";

const timer =
  "<script>requestAnimationFrame(function(){$RT=performance.now()});</script>";

const runtime =
  "$RB=[];$RV=function(a){a.length=0};\n$RC=function(a,b){$RB.push(a,b)};";

function page(portal: string, after = "") {
  return `<body><footer>${portal}<p>Example Mission</p></footer><script src="/app.js"></script>${after}</body>`;
}

function late(id: number, content: string, script = "") {
  return `<div hidden id="S:${id}">${content}</div><script>${script}$RC("B:${id}","S:${id}")</script>`;
}

const link = '<div><a href="/portal">Donor Portal</a></div>';
const together = page(`<!--$-->${link}<!--/$-->`);

describe("parts of a page that the server sent late", () => {
  function apart(fallback: string) {
    return page(
      `<!--$?--><template id="B:0"></template>${fallback}<!--/$-->`,
      timer + late(0, link, runtime),
    );
  }

  it("puts a late part in the empty place that was kept for it", () => {
    expect(lateInPlace(apart(""))).toBe(together);
    expect(documentMarkup(apart(""))).toEqual(documentMarkup(together));
  });

  it("keeps whatever visitors could see or run until the late part came", () => {
    const fallbacks = [
      "",
      "<p>Loading</p>",
      '<a href="/dashboard">My account</a>',
      "<script>showBanner()</script>",
    ];

    for (const compare of [lateInPlace, documentMarkup]) {
      const answers = fallbacks.map((fallback) =>
        JSON.stringify(compare(apart(fallback))),
      );

      expect(new Set(answers).size).toBe(fallbacks.length);
      expect(answers.slice(1)).not.toContain(JSON.stringify(compare(together)));
    }
  });

  describe("when the place showed a first version", () => {
    const privacy = '<a href="/privacy">Privacy</a>';
    const whole = `<nav>${link}${privacy}<p>Terms</p></nav>`;
    const atOnce = page(`<!--$-->${whole}<!--/$-->`);

    function replaced(first: string, content = whole) {
      return page(
        `<!--$?--><template id="B:0"></template>${first}<!--/$-->`,
        timer + late(0, content, runtime),
      );
    }

    it.each([
      `<nav>${privacy}<p>Terms</p></nav>`,
      `<nav>${privacy}</nav>`,
      "<nav></nav>",
    ])("counts as one page if the late part only adds to %s", (first) => {
      expect(lateInPlace(replaced(first))).toBe(atOnce);
      expect(documentMarkup(replaced(first))).toEqual(documentMarkup(atOnce));
    });

    it.each([
      '<nav><a href="/privacy">Your privacy</a></nav>',
      '<nav><a href="/private">Privacy</a></nav>',
      '<nav><a href="/portal">Privacy</a></nav>',
      '<nav><div></div><a href="/portal">Donor Portal</a></nav>',
      "</nav><p>Seen before</p>",
      "<nav>Seen before",
      `<nav><p>Terms</p>${privacy}</nav>`,
      `<nav>${privacy}${privacy}</nav>`,
      `<nav><!--$-->${privacy}<!--/$--></nav>`,
    ])("keeps %s, which the late part doesn't hold like this", (first) => {
      expect(lateInPlace(replaced(first))).toBe(
        replaced(first).replace(timer, ""),
      );
      expect(documentMarkup(replaced(first))).not.toEqual(
        documentMarkup(atOnce),
      );
    });

    const script = "<script>showBanner()</script>";

    it.each([script, `<nav>${script}</nav>`])(
      "keeps %s, which ran once more before the late part came",
      (first) => {
        const content = `<nav>${script}<p>Terms</p></nav>`;
        const twice = replaced(first, content);

        expect(lateInPlace(twice)).toBe(twice.replace(timer, ""));
        expect(documentMarkup(twice)).not.toEqual(
          documentMarkup(page(`<!--$-->${content}<!--/$-->`)),
        );
      },
    );
  });

  it("puts several late parts in their own places", () => {
    const split = page(
      '<!--$?--><template id="B:0"></template><!--/$--><!--$?--><template id="B:1"></template><!--/$-->',
      late(1, "<p>Second</p>", runtime) + late(0, "<p>First</p>"),
    );

    expect(lateInPlace(split)).toBe(
      page("<!--$--><p>First</p><!--/$--><!--$--><p>Second</p><!--/$-->"),
    );
  });

  it("leaves a page that arrived at once, and still shows a different late part", () => {
    const other = page(
      '<!--$?--><template id="B:0"></template><!--/$-->',
      late(0, link.replace("Donor", "Staff"), runtime),
    );

    expect(lateInPlace(together)).toBe(together);
    expect(lateInPlace(other)).not.toBe(together);
  });

  it.each([
    page("", late(0, link, runtime)),
    page(
      '<!--$?--><template id="B:0"></template><!--/$-->',
      late(0, link, "showBanner();"),
    ),
  ])("keeps what React did not send as a late part: %s", (html) => {
    expect(lateInPlace(html)).toBe(html);
  });
});
