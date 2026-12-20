// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import purify from "../../../../../packages/lib/html/purify.browser";

describe("AL-2671 issue 2874 item 32, point 6: the browser's sanitizer is DOMPurify on the page's own window", () => {
  it("works in the page's window and answers its nodes, not those of a window of its own", () => {
    expect(purify.isSupported).toBe(true);

    const body = purify.sanitize("<p>ok<img src=x onerror=alert(1)></p>", {
      RETURN_DOM: true,
    });

    expect(body).toBeInstanceOf(window.HTMLElement);
    expect(body.innerHTML).toBe('<p>ok<img src="x"></p>');
  });
});
