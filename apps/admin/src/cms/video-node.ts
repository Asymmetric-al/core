import { videoNode } from "@asym/database/cms-video";
import type { CmsVideo } from "@asym/database/cms-video";
import { DecoratorNode } from "@payloadcms/richtext-lexical/lexical";
import type {
  NodeKey,
  SerializedLexicalNode,
} from "@payloadcms/richtext-lexical/lexical";
import type { ReactElement } from "react";

export class VideoNode extends DecoratorNode<ReactElement | null> {
  readonly __video: CmsVideo;

  constructor(video: CmsVideo, key?: NodeKey) {
    super(key);
    this.__video = video;
  }

  static override getType() {
    return "video";
  }

  static override clone(node: VideoNode) {
    return new this(node.__video, node.__key);
  }

  static override importJSON(value: SerializedLexicalNode) {
    return new this(videoNode.parse(value));
  }

  override exportJSON() {
    return this.__video;
  }

  override getTextContent() {
    return this.__video.children[0].text;
  }

  override createDOM() {
    return document.createElement("div");
  }

  override decorate(): ReactElement | null {
    return null;
  }

  override isInline() {
    return false;
  }

  override updateDOM() {
    return false;
  }
}
