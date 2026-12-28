import { setImmediate as nextTurn } from "node:timers/promises";

import { SaxesParser } from "saxes";

import type { ImportWorkbookBounds } from "../text";
import { blocksInParts } from "../text/blocks";
import { createDecoder } from "../text/encoding";
import type { ImportTextEncoding } from "../text/types";
import type { WorkbookBounds } from "./bounds";
import { WorkbookStopError } from "./stop";
import { detached, longestRawText } from "./text";
import { contentOf } from "./zip";
import type { ZipMember } from "./zip";

export type XmlAttributes = Readonly<Record<string, string>>;

type Qualified = (namespace: string, name: string) => string | undefined;

export interface XmlNode {
  readonly open?: (attributes: XmlAttributes, qualified: Qualified) => void;
  readonly text?: (piece: string) => void;
  readonly close?: () => void;
  readonly children?: Readonly<Record<string, XmlNode>>;
  readonly fallback?: XmlNode;
}

interface XmlSchema {
  readonly namespace: string;
  readonly root: Readonly<Record<string, XmlNode>>;
}

type HiddenPrefixes = ReadonlyMap<string, string | undefined>;

const NAMESPACE_ATTRIBUTE = /^xmlns(?::|$)/u;

const COMPATIBILITY =
  "http://schemas.openxmlformats.org/markup-compatibility/2006";

const STRICT = "http://purl.oclc.org/ooxml/";

const FIVE_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

Object.setPrototypeOf(FIVE_ENTITIES, null);

function namesEncoding(declared: string, encoding: ImportTextEncoding) {
  const name = declared.toLowerCase();

  return (
    name === encoding || (name === "utf-16" && encoding.startsWith("utf-16"))
  );
}

function createPrefixes({
  maxXmlPrefixes,
  maxNameLength,
}: ImportWorkbookBounds) {
  const known = new Map([["", ""]]);
  const scopes: (HiddenPrefixes | null)[] = [];

  return {
    known,
    open(attributes: XmlAttributes | null) {
      if (attributes === null) {
        scopes.push(null);

        return;
      }

      const hidden = new Map<string, string | undefined>();

      for (const [name, namespace] of Object.entries(attributes)) {
        if (NAMESPACE_ATTRIBUTE.test(name)) {
          const prefix = detached(name.slice(6));

          if (namespace.length > maxNameLength) {
            throw new WorkbookStopError("xml_unsafe");
          }

          hidden.set(prefix, known.get(prefix));
          known.set(prefix, detached(namespace));
        }
      }

      if (known.size > maxXmlPrefixes) {
        throw new WorkbookStopError("xml_unsafe");
      }

      scopes.push(hidden);
    },
    close() {
      for (const [prefix, namespace] of scopes.pop() ?? []) {
        if (namespace === undefined) {
          known.delete(prefix);
        } else {
          known.set(prefix, namespace);
        }
      }
    },
  };
}

function createWalker(schema: XmlSchema, bounds: ImportWorkbookBounds) {
  const nodes: (XmlNode | undefined)[] = [];
  const prefixes = createPrefixes(bounds);

  const childOf = (uri: string, local: string): XmlNode | undefined => {
    const parent = nodes.at(-1);
    const siblings = nodes.length === 0 ? schema.root : parent?.children;

    if (uri === COMPATIBILITY) {
      if (local === "Fallback") {
        return parent?.fallback;
      }

      return local === "AlternateContent" && parent !== undefined
        ? { fallback: { children: parent.children ?? {} } }
        : undefined;
    }

    return siblings !== undefined &&
      uri === schema.namespace &&
      Object.hasOwn(siblings, local)
      ? siblings[local]
      : undefined;
  };

  return {
    current: () => nodes.at(-1),
    open(name: string, attributes: XmlAttributes, declares: boolean) {
      if (nodes.length === bounds.maxXmlDepth) {
        throw new WorkbookStopError("xml_unsafe");
      }

      if (nodes.at(-1)?.text !== undefined) {
        throw new WorkbookStopError("workbook_damaged");
      }

      prefixes.open(declares ? attributes : null);

      const colon = name.indexOf(":");
      const uri = prefixes.known.get(colon === -1 ? "" : name.slice(0, colon));

      if (uri === undefined) {
        throw new WorkbookStopError("workbook_damaged");
      }

      const node = childOf(uri, name.slice(colon + 1));

      if (nodes.length === 0 && node === undefined) {
        throw new WorkbookStopError(
          uri.startsWith(STRICT) ? "workbook_strict" : "workbook_damaged",
        );
      }

      nodes.push(node);

      node?.open?.(
        attributes,
        (namespace, local) =>
          Object.entries(attributes).find(([attribute]) => {
            const at = attribute.indexOf(":");

            return (
              at > 0 &&
              attribute.slice(at + 1) === local &&
              prefixes.known.get(attribute.slice(0, at)) === namespace
            );
          })?.[1],
      );
    },
    close() {
      nodes.pop()?.close?.();
      prefixes.close();
    },
  };
}

function createParser(schema: XmlSchema, bounds: WorkbookBounds) {
  const parser = new SaxesParser({
    xmlns: false,
    position: false,
    forceXMLVersion: true,
    defaultXMLVersion: "1.0",
  });

  const walker = createWalker(schema, bounds.workbook);
  const longest = longestRawText(bounds);
  let encoding: ImportTextEncoding = "utf-8";
  let attributes = 0;
  let attributesLength = 0;
  let quiet = 0;
  let declares = false;

  const heard = () => {
    quiet = 0;
  };

  const text = (piece: string) => {
    heard();
    walker.current()?.text?.(piece);
  };

  parser.ENTITIES = FIVE_ENTITIES;

  parser.on("error", () => {
    throw new WorkbookStopError("workbook_damaged");
  });
  parser.on("doctype", () => {
    throw new WorkbookStopError("xml_unsafe");
  });
  parser.on("xmldecl", ({ encoding: declared }) => {
    if (declared !== undefined && !namesEncoding(declared, encoding)) {
      throw new WorkbookStopError("encoding_unknown");
    }
  });
  parser.on("opentagstart", () => {
    heard();
    attributes = 0;
    attributesLength = 0;
    declares = false;
  });
  parser.on("attribute", ({ name, value }) => {
    heard();
    declares ||= NAMESPACE_ATTRIBUTE.test(name);
    attributes += 1;
    attributesLength += name.length + value.length;

    if (
      name.length > bounds.workbook.maxNameLength ||
      attributes > bounds.workbook.maxXmlAttributes ||
      attributesLength > longest
    ) {
      throw new WorkbookStopError("xml_unsafe");
    }
  });
  parser.on("opentag", (tag) => {
    heard();

    if (tag.name.length > bounds.workbook.maxNameLength) {
      throw new WorkbookStopError("xml_unsafe");
    }

    walker.open(tag.name, tag.attributes, declares);
    tag.attributes = {};
  });
  parser.on("closetag", () => {
    heard();
    walker.close();
  });
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("comment", heard);
  parser.on("processinginstruction", heard);

  return {
    write(content: string, decodedAs: ImportTextEncoding, last: boolean) {
      encoding = decodedAs;
      quiet += content.length;

      const before = quiet;

      parser.write(content);

      if (quiet === before && quiet > longest) {
        throw new WorkbookStopError(
          walker.current()?.text === undefined ? "xml_unsafe" : "cell_exceeded",
        );
      }

      if (last) {
        parser.close();
      }
    },
  };
}

export async function* parseXml(
  member: ZipMember,
  schema: XmlSchema,
  bounds: WorkbookBounds,
): AsyncGenerator<number, void> {
  const parser = createParser(schema, bounds);
  const decode = createDecoder(undefined);

  for await (const block of blocksInParts(contentOf(member))) {
    await member.checkpoint?.();
    const decoded = decode(block);

    if (decoded === null) {
      throw new WorkbookStopError("encoding_unknown");
    }

    parser.write(decoded.content, decoded.encoding, block.last);

    await nextTurn();

    yield block.bytes.length;
  }
}

export async function readXml(
  ...given: Parameters<typeof parseXml>
): Promise<void> {
  const blocks = parseXml(...given);
  let block = await blocks.next();

  while (block.done !== true) {
    block = await blocks.next();
  }
}
