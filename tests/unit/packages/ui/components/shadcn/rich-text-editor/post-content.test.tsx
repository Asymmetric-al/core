/** @vitest-environment jsdom */

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  normalizeStoredPostContent,
  withholdPostImages,
} from "@asym/lib/posts/link-policy";
import { PostContent } from "@asym/ui/components/shadcn/rich-text-editor/post-content";

afterEach(cleanup);

test("renders only legacy text, formatting and navigable links from either a stored row or a projection", () => {
  const input =
    '<p title="a<b<c" background="" style="color:red">News <strong>today</strong><input type="image"><picture><source srcset=""></picture><audio src="">Fallback</audio><video poster=""><track></video><iframe></iframe><object></object><embed><svg></svg><math></math><img alt=it\'s> <a href="https://example.org">Visit</a></p>';

  for (const value of [
    input,
    withholdPostImages(normalizeStoredPostContent(input)),
  ]) {
    const { container, unmount } = render(<PostContent value={value} />);
    expect(container.textContent).toBe("News today Visit");
    expect(container.querySelector("strong")?.textContent).toBe("today");
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.org",
    );
    expect(
      container.querySelector(
        "img, picture, source, video, audio, track, input, iframe, object, embed, svg, math, [style], [src], [srcset], [poster], [background]",
      ),
    ).toBeNull();
    unmount();
  }
});
