export type UpdateImageFixture = {
  label: string;
  content: (asset: string, decoy: string) => string;
  expected: (asset: string, decoy: string) => string[];
};

const path = (id: string) => `/api/media/${id}`;

export const UPDATE_IMAGE_FIXTURES: readonly UpdateImageFixture[] = [
  {
    label: "image node nested inside blockquote content",
    content: (asset) =>
      JSON.stringify({
        type: "doc",
        content: [
          {
            type: "blockquote",
            content: [{ type: "image", attrs: { src: path(asset) } }],
          },
        ],
      }),
    expected: (asset) => [asset],
  },
  {
    label: "image-typed object hidden inside paragraph attrs",
    content: (asset) =>
      JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: {
              x: { type: "image", attrs: { src: path(asset) } },
            },
            content: [{ type: "text", text: "Visible text" }],
          },
        ],
      }),
    expected: () => [],
  },
  {
    label: "image-typed object hidden inside text marks",
    content: (asset) =>
      JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Visible text",
                marks: [{ type: "image", attrs: { src: path(asset) } }],
              },
            ],
          },
        ],
      }),
    expected: () => [],
  },
  {
    label: "image-typed object under a non-content key on doc",
    content: (asset) =>
      JSON.stringify({
        type: "doc",
        extra: [{ type: "image", attrs: { src: path(asset) } }],
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
        ],
      }),
    expected: () => [],
  },
  {
    label: "image-typed object nested inside an image node's own content",
    content: (asset, decoy) =>
      JSON.stringify({
        type: "doc",
        content: [
          {
            type: "image",
            attrs: { src: path(asset) },
            content: [{ type: "image", attrs: { src: path(decoy) } }],
          },
        ],
      }),
    expected: (asset) => [asset],
  },
  {
    label: "top-level image object that is not a doc",
    content: (asset) =>
      JSON.stringify({
        type: "image",
        attrs: { src: path(asset) },
      }),
    expected: () => [],
  },
  {
    label: "paragraph carrying a direct src attribute",
    content: (asset) =>
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", attrs: { src: path(asset) } }],
      }),
    expected: () => [],
  },
];
