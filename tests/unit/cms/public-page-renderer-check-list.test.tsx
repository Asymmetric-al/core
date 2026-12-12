// @vitest-environment jsdom

import { screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { renderPublicCmsPageContent } from "@asym/lib/cms/public-page-renderer";

afterEach(() => {
  document.body.replaceChildren();
});

function checkItem(label: string, checked: boolean) {
  return {
    type: "listitem",
    checked,
    children: [{ type: "text", text: label }],
  };
}

describe("a published check list", () => {
  it("shows each item's state in a disabled checkbox named by the item", () => {
    document.body.innerHTML = renderToStaticMarkup(
      <>
        {renderPublicCmsPageContent(
          {
            root: {
              children: [
                {
                  type: "list",
                  listType: "check",
                  children: [
                    checkItem("Visa approved", true),
                    checkItem("Flights booked", false),
                  ],
                },
              ],
            },
          },
          "trip",
        )}
      </>,
    );

    const approved = screen.getByRole("checkbox", { name: "Visa approved" });
    const booked = screen.getByRole("checkbox", { name: "Flights booked" });

    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(approved).toHaveProperty("checked", true);
    expect(booked).toHaveProperty("checked", false);
    expect(approved).toHaveProperty("disabled", true);
    expect(booked).toHaveProperty("disabled", true);
  });
});
