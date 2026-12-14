import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  FieldError,
  FieldLabel,
  FieldSeparator,
} from "@asym/ui/components/shadcn/field";
import { Label } from "@asym/ui/components/shadcn/label";

describe("FieldError", () => {
  it("shows its children ahead of any errors", () => {
    const markup = renderToStaticMarkup(
      <FieldError errors={[{ message: "Ignored" }]}>Enter a name</FieldError>,
    );

    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Enter a name");
    expect(markup).not.toContain("Ignored");
  });

  it("renders nothing without children or errors", () => {
    expect(renderToStaticMarkup(<FieldError />)).toBe("");
    expect(renderToStaticMarkup(<FieldError errors={[]} />)).toBe("");
  });

  it("renders nothing when the only error has no message", () => {
    expect(renderToStaticMarkup(<FieldError errors={[{}]} />)).toBe("");
    expect(
      renderToStaticMarkup(<FieldError errors={[{ message: "" }]} />),
    ).toBe("");
    expect(renderToStaticMarkup(<FieldError errors={[undefined]} />)).toBe("");
  });

  it("shows one repeated message once, as text", () => {
    const markup = renderToStaticMarkup(
      <FieldError
        errors={[{ message: "Required" }, { message: "Required" }]}
      />,
    );

    expect(markup).toContain(">Required</div>");
    expect(markup).not.toContain("<ul");
  });

  it("lists distinct messages and skips the ones without text", () => {
    const markup = renderToStaticMarkup(
      <FieldError
        errors={[
          { message: "Too short" },
          undefined,
          { message: "Needs a digit" },
          { message: "Too short" },
        ]}
      />,
    );

    expect(markup).toContain("<li>Too short</li><li>Needs a digit</li>");
    expect(markup.match(/<li>/gu)).toHaveLength(2);
  });
});

describe("FieldSeparator", () => {
  it("marks and renders its content when it has some", () => {
    const markup = renderToStaticMarkup(<FieldSeparator>or</FieldSeparator>);

    expect(markup).toContain('data-content="true"');
    expect(markup).toContain('data-slot="field-separator-content"');
    expect(markup).toContain(">or</span>");
  });

  it("renders a bare rule without content", () => {
    const markup = renderToStaticMarkup(<FieldSeparator />);

    expect(markup).toContain('data-content="false"');
    expect(markup).not.toContain('data-slot="field-separator-content"');
  });
});

describe("Label and FieldLabel", () => {
  it("point at their control and render their text", () => {
    const label = renderToStaticMarkup(<Label htmlFor="email">Email</Label>);

    const fieldLabel = renderToStaticMarkup(
      <FieldLabel htmlFor="name">Name</FieldLabel>,
    );

    expect(label).toMatch(/^<label [^>]*>Email<\/label>$/u);
    expect(label).toContain(' for="email"');
    expect(label).toContain(' data-slot="label"');
    expect(fieldLabel).toMatch(/^<label [^>]*>Name<\/label>$/u);
    expect(fieldLabel).toContain(' for="name"');
    expect(fieldLabel).toContain(' data-slot="field-label"');
  });
});
