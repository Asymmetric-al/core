import type { EmailJsonObject } from "../types";

export interface UnlayerMergeTags {
  [category: string]: {
    name: string;
    mergeTags: {
      [key: string]: {
        name: string;
        value: string;
        sample?: string;
      };
    };
  };
}

export interface UnlayerDesignJSON {
  counters?: Record<string, number>;
  body: {
    id?: string;
    rows: unknown[];
    headers?: unknown[];
    footers?: unknown[];
    values: EmailJsonObject;
  };
  schemaVersion?: number;
}

export interface UnlayerExportHTML {
  design: UnlayerDesignJSON;
  html: string;
  chunks?: {
    body: string;
    css: string;
    js?: string;
    fonts?: string[];
  };
}

export interface UnlayerTextEditorFeatures {
  spellChecker?: boolean;
  tables?: boolean;
  cleanPaste?: boolean;
  emojis?: boolean;
}

export interface UnlayerAppearance {
  theme?: "modern_light" | "modern_dark" | "classic_light" | "classic_dark";
  panels?: {
    tools?: {
      dock?: "left" | "right";
      collapsible?: boolean;
      defaultUncollapsed?: boolean;
    };
  };
  features?: {
    preview?: boolean;
    imageEditor?: boolean;
    stockImages?: boolean;
    userUploads?: boolean;
    audit?: boolean;
    undoRedo?: boolean;
    textEditor?: UnlayerTextEditorFeatures;
  };
  loader?: {
    html?: string;
    css?: string;
  };
}
