import type { ImportTextEncoding } from "./types";

export interface DecodedText {
  readonly content: string;
  readonly encoding: ImportTextEncoding;
}

const UNDEFINED_IN_WINDOWS_1252 = /[\u0081\u008D\u008F\u0090\u009D]/u;

function markedEncoding(bytes: Uint8Array): ImportTextEncoding | null {
  const [first, second, third] = bytes;

  if (first === 0xef && second === 0xbb && third === 0xbf) {
    return "utf-8";
  }

  if (first === 0xff && second === 0xfe) {
    return "utf-16le";
  }

  return first === 0xfe && second === 0xff ? "utf-16be" : null;
}

export function decodeText(
  bytes: Uint8Array,
  chosen: "windows-1252" | undefined,
  sampleBytes = bytes.length,
): DecodedText | null {
  const marked = markedEncoding(bytes);

  if (chosen !== undefined && marked !== null) {
    return null;
  }

  const encoding = chosen ?? marked ?? "utf-8";

  try {
    const content = new TextDecoder(encoding, { fatal: true }).decode(
      bytes.subarray(0, sampleBytes),
      { stream: sampleBytes < bytes.length },
    );

    if (
      content.includes("\0") ||
      (encoding === "windows-1252" && UNDEFINED_IN_WINDOWS_1252.test(content))
    ) {
      return null;
    }

    return { content, encoding };
  } catch (error) {
    if (error instanceof TypeError) {
      return null;
    }

    throw error;
  }
}
