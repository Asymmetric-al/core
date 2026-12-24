export interface ListingPage {
  files: { key: string; size: number }[];
  next: string | null;
}

const NAMED = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

const decode = (text: string) =>
  text.replaceAll(
    /&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi,
    (whole, hex?: string, decimal?: string, name?: string) => {
      if (name !== undefined) {
        return NAMED.get(name) ?? whole;
      }

      return String.fromCodePoint(
        hex === undefined ? Number(decimal) : Number.parseInt(hex, 16),
      );
    },
  );

function valueOf(xml: string, name: string) {
  const found = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];

  return found === undefined ? null : decode(found);
}

export function readListingPage(xml: string): ListingPage {
  const blocks = xml.match(/<Contents>.*?<\/Contents>/gs) ?? [];
  const truncated = valueOf(xml, "IsTruncated");
  const count = valueOf(xml, "KeyCount");

  if (
    !/<ListBucketResult[\s>]/.test(xml) ||
    !xml.trimEnd().endsWith("</ListBucketResult>") ||
    (truncated !== "true" && truncated !== "false") ||
    (count !== null && Number(count) !== blocks.length)
  ) {
    throw new Error("A listing is not complete or not a listing.");
  }

  const files = blocks.map((block) => {
    const key = valueOf(block, "Key");
    const size = valueOf(block, "Size");

    if (!key || size === null || !/^\d+$/.test(size)) {
      throw new Error("A listing gave a file without its key or size.");
    }

    return { key, size: Number(size) };
  });

  if (truncated === "false") {
    return { files, next: null };
  }

  const next = valueOf(xml, "NextContinuationToken");

  if (!next) {
    throw new Error("A listing broke off before its end.");
  }

  return { files, next };
}
