import { z } from "zod";
import { describe, expect, it } from "vitest";

import {
  createDefaultExtensions,
  viewerExtensions,
} from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/extensions";

function getExtension(
  extensions: ReturnType<typeof createDefaultExtensions>,
  name: string,
) {
  return extensions.find((extension) => extension.name === name);
}

const starterOptions = z.object({
  link: z.object({
    openOnClick: z.unknown(),
    HTMLAttributes: z.object({ target: z.unknown(), rel: z.unknown() }),
    isAllowedUri: z.function({ input: [z.string()], output: z.boolean() }),
    defaultProtocol: z.unknown(),
  }),
  heading: z.object({ levels: z.unknown() }),
});

function starterKit(extensions: ReturnType<typeof createDefaultExtensions>) {
  return starterOptions.parse(getExtension(extensions, "starterKit")?.options);
}

describe("rich-text-editor/extensions", () => {
  it("builds default editor extensions with starterKit, image, and placeholder", () => {
    const extensions = createDefaultExtensions({ placeholder: "Custom body" });

    expect(getExtension(extensions, "starterKit")).toBeTruthy();
    expect(getExtension(extensions, "image")).toBeTruthy();
    expect(getExtension(extensions, "placeholder")).toBeTruthy();
  });

  it("configures editor links as non-clickable and viewer links as clickable", () => {
    const editorLinkOptions = starterKit(createDefaultExtensions()).link;
    const viewerLinkOptions = starterKit(viewerExtensions).link;

    expect(editorLinkOptions?.openOnClick).toBe(false);
    expect(viewerLinkOptions?.openOnClick).toBe(true);
  });

  it("keeps image allowBase64 disabled and heading limited to h1/h2", () => {
    const { heading } = starterKit(createDefaultExtensions());

    const image = z
      .object({ allowBase64: z.unknown() })
      .parse(getExtension(createDefaultExtensions(), "image")?.options);

    expect(heading?.levels).toEqual([1, 2]);
    expect(image.allowBase64).toBe(false);
  });

  it("applies secure link HTML attributes and URL guards", () => {
    const { HTMLAttributes: htmlAttributes, isAllowedUri } = starterKit(
      createDefaultExtensions(),
    ).link;

    expect(htmlAttributes.target).toBe("_blank");
    expect(htmlAttributes.rel).toBe("noopener noreferrer");
    expect(isAllowedUri).toBeTypeOf("function");
    expect(isAllowedUri("https://example.com")).toBe(true);
    // oxlint-disable-next-line eslint/no-script-url -- AL-2728: The StarterKit link guard must reject this script URL.
    expect(isAllowedUri("javascript:alert(1)")).toBe(false);
  });

  it("prompts in plain sentence case and names an empty heading by its level", () => {
    const { placeholder } = z
      .object({
        placeholder: z.function({
          input: [
            z.object({
              node: z.object({
                type: z.object({ name: z.string() }),
                attrs: z.object({ level: z.number().optional() }),
              }),
            }),
          ],
          output: z.string(),
        }),
      })
      .parse(getExtension(createDefaultExtensions(), "placeholder")?.options);

    expect(
      placeholder({ node: { type: { name: "paragraph" }, attrs: {} } }),
    ).toBe("Write something…");
    expect(
      placeholder({ node: { type: { name: "heading" }, attrs: { level: 2 } } }),
    ).toBe("Heading 2");
  });

  it("autolinks bare domains over https", () => {
    const { link } = starterKit(createDefaultExtensions());

    expect(link.defaultProtocol).toBe("https");
  });
});
