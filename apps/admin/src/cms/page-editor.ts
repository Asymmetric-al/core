import { sanitizePublicCmsHref } from "@asym/lib/cms/public-page";
import {
  createNode,
  createServerFeature,
  lexicalEditor,
  LinkFeature,
} from "@payloadcms/richtext-lexical";

import { isString } from "../../lib/value-guards";
import { VideoNode } from "./video-node";

import type { FieldAffectingData, FieldHook } from "payload";

const videoFeature = createServerFeature({
  key: "pageVideo",
  feature: {
    ClientFeature:
      "/src/cms-ui/web-studio/pages/document/PageVideo.tsx#PageVideo",
    nodes: [createNode({ node: VideoNode })],
  },
});

const keepPublicAddress =
  (change: FieldHook): FieldHook =>
  (args) => {
    const address: unknown = args.value;
    const kept = isString(address) ? sanitizePublicCmsHref(address) : null;
    const stored: unknown = kept ?? change(args);

    return stored;
  };

const keepLinkAddress = (field: FieldAffectingData): FieldAffectingData =>
  field.type === "text" && field.name === "url"
    ? {
        ...field,
        hooks: {
          ...field.hooks,
          beforeChange: field.hooks?.beforeChange?.map(keepPublicAddress),
        },
      }
    : field;

const linkFeature = LinkFeature({
  fields: ({ defaultFields }) => defaultFields.map(keepLinkAddress),
});

export const pageEditor: ReturnType<typeof lexicalEditor> = lexicalEditor({
  features: ({ defaultFeatures }) => [
    ...defaultFeatures.map((feature) =>
      feature.key === linkFeature.key ? linkFeature : feature,
    ),
    videoFeature(),
  ],
});
