import { NextResponse } from "next/server";

import { extensionsForType } from "./content-type";
import type { FileContentType } from "./content-type";

export interface OpenedFile {
  readonly body: ReadableStream<Uint8Array>;
  readonly fileName: string;
  readonly contentType: FileContentType;
  readonly byteSize: number;
}

function safeFileName(given: string, type: FileContentType): string {
  const extensions = extensionsForType(type);

  const name = (given.split(/[\\/]/).at(-1) ?? "")
    .replaceAll(/[\p{C}\p{Zl}\p{Zp}"<>:|?*]/gu, "")
    .trim();

  const own = extensions.find((extension) =>
    name.toLowerCase().endsWith(`.${extension}`),
  );

  const stem = own === undefined ? name : name.slice(0, -(own.length + 1));

  return `${stem === "" ? "file" : stem}.${extensions[0]}`;
}

function attachment(fileName: string): string {
  const plain = fileName.replaceAll(/[^\w .()-]/g, "_");

  const encoded = encodeURIComponent(fileName).replaceAll(
    /['()*]/g,
    (character) => `%${character.codePointAt(0)?.toString(16).toUpperCase()}`,
  );

  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

export function fileDownloadResponse(file: OpenedFile): NextResponse {
  return new NextResponse(file.body, {
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": attachment(
        safeFileName(file.fileName, file.contentType),
      ),
      "content-length": String(file.byteSize),
      "content-security-policy": "default-src 'none'; sandbox",
      "content-type": file.contentType,
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
    },
  });
}
