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
