import { describe, expect, it } from "vitest";

import {
  bodyFromPageCopy,
  trackOpenDocument,
} from "../../e2e/helpers/received-bodies";

import type { PageCopy } from "../../e2e/helpers/received-bodies";

const response = { url: "POST /web-studio", status: 200 };

function copy(overrides: Partial<PageCopy>): PageCopy {
  return {
    method: "POST",
    url: "http://127.0.0.1/web-studio",
    status: 200,
    text: "",
    done: true,
    ...overrides,
  };
}

describe("a body the page copied", () => {
  it("is unread when the page's read of it failed half way", () => {
    expect(
      bodyFromPageCopy(
        response,
        copy({ text: '0:{"items":[{"title":"Alpha', error: "network error" }),
      ),
    ).toEqual({
      ...response,
      unread: "the page's read failed: network error",
    });
  });

  it("is unread when the page had not received it whole", () => {
    expect(
      bodyFromPageCopy(
        response,
        copy({ text: '0:{"items":[{"title":"Alpha', done: false }),
      ),
    ).toEqual({ ...response, unread: "the page had not received it whole" });
  });

  it("is unread when the page holds no copy of it", () => {
    expect(bodyFromPageCopy(response, undefined)).toEqual({
      ...response,
      unread: "no copy of it in the page",
    });
  });

  it("is the empty text when the page read an empty body whole", () => {
    expect(bodyFromPageCopy(response, copy({ text: "" }))).toEqual({
      ...response,
      text: "",
    });
  });

  it("is its whole text when the page read it whole", () => {
    expect(
      bodyFromPageCopy(response, copy({ text: '0:{"items":[]}' })),
    ).toEqual({ ...response, text: '0:{"items":[]}' });
  });
});

describe("the document a call belongs to", () => {
  it("is the open one, until the test asks for the next page", () => {
    const documents = trackOpenDocument<string>();
    documents.called("own call");

    expect(documents.isFromOpenDocument("own call")).toBe(true);

    documents.leaving();

    expect(documents.isFromOpenDocument("own call")).toBe(false);
  });

  it("is the page being left while the next one has not opened", () => {
    const documents = trackOpenDocument<string>();
    documents.leaving();
    documents.called("late poll of the old page");

    expect(documents.isFromOpenDocument("late poll of the old page")).toBe(
      false,
    );
  });

  it("is the next page once that has opened", () => {
    const documents = trackOpenDocument<string>();
    documents.leaving();
    documents.called("late poll of the old page");
    documents.opened();
    documents.called("call of the new page");

    expect(documents.isFromOpenDocument("late poll of the old page")).toBe(
      false,
    );
    expect(documents.isFromOpenDocument("call of the new page")).toBe(true);
  });
});
