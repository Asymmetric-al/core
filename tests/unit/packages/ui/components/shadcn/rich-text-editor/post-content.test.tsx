/** @vitest-environment jsdom */

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import {
  normalizeStoredPostContent,
  withholdPostImages,
} from "@asym/lib/posts/link-policy";
import { PostContent } from "@asym/ui/components/shadcn/rich-text-editor/post-content";

afterEach(cleanup);

it("renders only legacy text, formatting and navigable links from either a stored row or a projection", () => {
  const input =
    '<p style="color:red">News <strong>today</strong><input type="image"><picture><source></picture><audio></audio><video></video><img alt=it\'s> <a href="https://example.org">Visit</a></p>';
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
