import {
  createNode,
  createServerFeature,
  lexicalEditor,
} from "@payloadcms/richtext-lexical";

import { VideoNode } from "./video-node";

const videoFeature = createServerFeature({
  key: "pageVideo",
  feature: {
    ClientFeature:
      "/src/cms-ui/web-studio/pages/document/PageVideo.tsx#PageVideo",
    nodes: [createNode({ node: VideoNode })],
  },
});

export const pageEditor: ReturnType<typeof lexicalEditor> = lexicalEditor({
  features: ({ defaultFeatures }) => [...defaultFeatures, videoFeature()],
});
