import type {
  ImportTargetProfile,
  ImportTextOptions,
  ImportTextSource,
} from "@asym/lib/import/text";

const encoder = new TextEncoder();

export const d17Profile: ImportTargetProfile = {
  id: "fixture-d17",
  version: "1",
  purpose: "fixture-contacts",
  fields: [
    { key: "label", cardinality: "single", kind: "text" },
    { key: "email", cardinality: "multiple", kind: "email" },
    { key: "phone", cardinality: "multiple", kind: "phone" },
    { key: "postal", cardinality: "single", kind: "postal_code" },
  ],
  bounds: {
    maxRows: 10_000,
    maxSlots: 500_000,
    maxCellBytes: 32_768,
    maxColumns: 16_384,
  },
};

export const comma: ImportTextOptions = { separator: ",", headerRow: 1 };

export function sourceOf(content: string | Uint8Array): ImportTextSource {
  return {
    sourceRef: "ref-1",
    sourceDigest: "digest-1",
    bytes: content instanceof Uint8Array ? content : encoder.encode(content),
  };
}

export function utf16(content: string, order: "le" | "be"): Uint8Array {
  const bytes = new Uint8Array(content.length * 2 + 2);
  const view = new DataView(bytes.buffer);

  view.setUint16(0, 0xfe_ff, order === "le");

  for (let index = 0; index < content.length; index += 1) {
    view.setUint16(
      index * 2 + 2,
      content.codePointAt(index) ?? 0,
      order === "le",
    );
  }

  return bytes;
}

export function withBom(content: string): Uint8Array {
  return Uint8Array.from([0xef, 0xbb, 0xbf, ...encoder.encode(content)]);
}
