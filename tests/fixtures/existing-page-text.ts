import type { JsonBodyObject } from "../../apps/admin/lib/value-guards";

export function pageVideo(text: string, provider = "youtube", start = 0) {
  return {
    type: "video",
    version: 1,
    provider,
    videoId: provider === "youtube" ? "Qx9_rBdf-H0" : "123456789",
    start,
    disposition: "captions",
    children: [{ type: "text", version: 1, text }],
  };
}

export function prose(...children: JsonBodyObject[]) {
  return { root: { type: "root", version: 1, children } };
}

export function textWithPageLink(page: string, words: string) {
  const text = { type: "text", version: 1, text: words };

  const link = {
    type: "link",
    version: 3,
    fields: {
      linkType: "internal",
      newTab: false,
      doc: { relationTo: "pages", value: page },
    },
    children: [text],
  };

  return prose({ type: "paragraph", version: 1, children: [link] });
}

export function existingPageText(media: string) {
  const base = { direction: null, format: "", indent: 0, version: 1 };

  const element = (
    type: string,
    children: JsonBodyObject[],
    fields: JsonBodyObject = {},
  ) => ({ ...base, type, children, ...fields });

  const text = {
    type: "text",
    detail: 0,
    mode: "normal",
    style: "",
    version: 1,
  };

  const word = (textValue: string, format = 0) => ({
    ...text,
    text: textValue,
    format,
  });

  const url = "https://library.example.org";

  const item = element("listitem", [word("Books delivered")], {
    checked: true,
    value: 1,
  });

  const link = element("autolink", [word(url)], {
    version: 3,
    fields: { linkType: "custom", url, newTab: false },
  });

  const picture = {
    type: "relationship",
    relationTo: "media",
    value: media,
    format: "",
    version: 2,
  };

  return {
    root: element("root", [
      element("heading", [word("Library news", 8)], {
        tag: "h1",
        format: "center",
      }),
      picture,
      { type: "horizontalrule", version: 1 },
      element("list", [item], { tag: "ul", listType: "check", start: 1 }),
      element("paragraph", [link, word(" welcomes readers.")], {
        textFormat: 0,
        textStyle: "",
      }),
    ]),
  };
}
