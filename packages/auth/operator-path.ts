import {
  ADDRESS_HEAD_LENGTH,
  addressPrefixEnds as defaultPrefixEnds,
} from "./tenant-address";
import type { AddressPrefixEnds } from "./tenant-address";

export const OPERATOR_AREA_ROOT = "/operator";
export const OPERATOR_API_ROOT = "/api/operator";
export const EVE_API_ROOT = "/api/admin/eve";
export const EVE_PAGE_ROOT = "/settings/eve";

const ROOTS = [
  OPERATOR_AREA_ROOT,
  OPERATOR_API_ROOT,
  `${OPERATOR_API_ROOT}/domains`,
  EVE_API_ROOT,
  EVE_PAGE_ROOT,
];

const AREA = 0b0_0001;
const API = 0b0_0010;
const DOMAINS = 0b0_0100;
const EVE = 0b1_1000;
const OPERATOR = AREA | API;

const NORMALIZE_ROUNDS = 4;
const SEGMENTS_MARKER = ".segments/";
const RSC_SUFFIX = ".rsc";
const DATA_PREFIX = "/_next/data/";
const DATA_SUFFIX = ".json";
const NO_ADDRESS: AddressPrefixEnds = { tenant: [], subRole: [] };

export interface OperatorPathReach {
  area: boolean;
  api: boolean;
  domains: boolean;
  eve: boolean;
}

export interface OperatorPathFacts extends OperatorPathReach {
  behindTenant: boolean;
  behindSubRole: boolean;
}

type AddressKind = keyof AddressPrefixEnds;

interface IndexedPath {
  text: string;
  head: AddressPrefixEnds;
  marker: number;
  data: number;
  dataHead: AddressPrefixEnds;
  dataBreak: number;
  stripped: Map<number, number>;
}

interface Source {
  kind: AddressKind;
  text: string;
  start: number;
  cuts: number[];
}

interface Branch {
  pieces: readonly string[];
  first: number;
  last: number;
}

function decodeAsciiEscapes(text: string): string {
  return text.replaceAll(/%([0-7][0-9A-Fa-f])/g, (_escape, hex: string) =>
    String.fromCodePoint(Number.parseInt(hex, 16)),
  );
}

function decodedPath(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return decodeAsciiEscapes(text);
  }
}

function decodedForms(pathname: string): string[] {
  const forms = [pathname];
  let current = pathname;

  for (let round = 0; round < NORMALIZE_ROUNDS; round += 1) {
    const next = decodedPath(current);

    if (next === current) {
      break;
    }

    forms.push(next);
    current = next;
  }

  return forms;
}

function canonicalPath(text: string): string {
  return text
    .replaceAll(/;[^/]*/g, "")
    .replaceAll(/\/{2,}/g, "/")
    .replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function isLineBreak(unit: string): boolean {
  return (
    unit === "\n" || unit === "\r" || unit === "\u2028" || unit === "\u2029"
  );
}

type PrefixReader = typeof defaultPrefixEnds;

function indexPath(text: string, addressPrefixEnds: PrefixReader): IndexedPath {
  const dataPage = text.startsWith(DATA_PREFIX);
  const slash = dataPage ? text.indexOf("/", DATA_PREFIX.length) : -1;
  const data = slash > DATA_PREFIX.length ? slash : -1;
  let dataBreak = text.length;

  if (data !== -1) {
    for (let index = data + 1; index < text.length; index += 1) {
      if (isLineBreak(text.charAt(index))) {
        dataBreak = index;
        break;
      }
    }
  }

  return {
    text,
    head: dataPage
      ? NO_ADDRESS
      : addressPrefixEnds(text.slice(0, ADDRESS_HEAD_LENGTH)),
    marker: text.indexOf(SEGMENTS_MARKER),
    data,
    dataHead:
      data === -1
        ? NO_ADDRESS
        : addressPrefixEnds(text.slice(data, data + ADDRESS_HEAD_LENGTH)),
    dataBreak,
    stripped: new Map(),
  };
}

function rootsAt(text: string, start: number, end: number): number {
  let reach = 0;
  ROOTS.forEach((root, index) => {
    const after = start + root.length;

    if (
      after <= end &&
      text.startsWith(root, start) &&
      (after === end || text[after] === "/")
    ) {
      reach |= 1 << index;
    }
  });

  return reach;
}

function addressEnd(
  text: string,
  start: number,
  end: number,
  lengths: readonly number[],
): number {
  for (const length of lengths) {
    const at = start + length;

    if (at <= end && (at === end || text[at] === "/")) {
      return at;
    }
  }

  return -1;
}

function targetReach(
  text: string,
  start: number,
  end: number,
  ends: AddressPrefixEnds,
): number {
  let reach = rootsAt(text, start, end);

  for (const lengths of [ends.tenant, ends.subRole]) {
    const at = addressEnd(text, start, end, lengths);

    if (at !== -1) {
      const inner = rootsAt(text, at, end);
      reach |= inner;
    }
  }

  return reach;
}

function strippedEnd(path: IndexedPath, end: number): number {
  const walked: number[] = [];
  let at = end;

  while (
    at >= RSC_SUFFIX.length &&
    path.text.startsWith(RSC_SUFFIX, at - RSC_SUFFIX.length)
  ) {
    const known = path.stripped.get(at);

    if (known !== undefined) {
      at = known;
      break;
    }

    walked.push(at);
    at -= RSC_SUFFIX.length;
  }

  for (const from of walked) {
    path.stripped.set(from, at);
  }

  return at;
}

function dataEnd(path: IndexedPath, end: number): number {
  const groupEnd = end - DATA_SUFFIX.length;

  return path.data !== -1 &&
    groupEnd >= path.data + 2 &&
    path.text.startsWith(DATA_SUFFIX, groupEnd) &&
    path.dataBreak >= groupEnd
    ? groupEnd
    : -1;
}

function reachAt(path: IndexedPath, end: number): number {
  let targetEnd = strippedEnd(path, end);

  if (path.marker !== -1 && path.marker + SEGMENTS_MARKER.length <= end) {
    targetEnd = Math.min(targetEnd, path.marker);
  }

  let reach = targetReach(path.text, 0, targetEnd, path.head);
  const groupEnd = dataEnd(path, end);

  if (groupEnd !== -1) {
    const page = targetReach(path.text, path.data, groupEnd, path.dataHead);
    reach |= page;
  }

  return reach;
}

function levelOnePaths(pathname: string, prefix: PrefixReader): IndexedPath[] {
  return [...new Set(decodedForms(pathname).map(canonicalPath))].map((text) =>
    indexPath(text, prefix),
  );
}

function reachOf(paths: readonly IndexedPath[]): OperatorPathReach {
  let reach = 0;

  for (const path of paths) {
    const matches = reachAt(path, path.text.length);
    reach |= matches;
  }

  return {
    area: (reach & AREA) !== 0,
    api: (reach & API) !== 0,
    domains: (reach & DOMAINS) !== 0,
    eve: (reach & EVE) !== 0,
  };
}

interface CanonicalImages {
  text: string;
  images: number[];
}

function canonicalImages(
  pieces: readonly string[],
  count: number,
): CanonicalImages {
  const parts: string[] = [];
  const images = [0];
  let length = 0;
  let parameter = false;
  let slash = false;

  for (const piece of pieces.slice(0, count)) {
    let part = "";

    for (let at = 0; at < piece.length; at += 1) {
      const unit = piece.charAt(at);

      if (parameter && unit !== "/") {
        continue;
      }

      parameter = false;

      if (unit === ";") {
        parameter = true;
      } else if (unit === "/") {
        if (!slash) {
          part += unit;
        }

        slash = true;
      } else {
        part += unit >= "A" && unit <= "Z" ? unit.toLowerCase() : unit;
        slash = false;
      }
    }

    parts.push(part);
    length += part.length;
    images.push(length);
  }

  return { text: parts.join(""), images };
}

function changed(
  before: readonly string[],
  after: readonly string[],
  count: number,
): boolean {
  for (let index = 0; index < count; index += 1) {
    if (before[index] !== after[index]) {
      return true;
    }
  }

  return false;
}

function primaryPieces(pieces: readonly string[], count: number): string[] {
  const decoded: string[] = [];

  for (const piece of pieces.slice(0, count)) {
    try {
      decoded.push(decodeURIComponent(piece));
    } catch {
      break;
    }
  }

  return decoded;
}

function childrenOf(branch: Branch): Branch[] {
  const { pieces, first, last } = branch;
  const primary = primaryPieces(pieces, last);
  const valid = primary.length;
  const children: Branch[] = [];

  if (valid >= first && changed(pieces, primary, valid)) {
    children.push({ pieces: primary, first, last: valid });
  }

  if (valid < last) {
    const ascii = pieces.slice(0, last).map(decodeAsciiEscapes);

    if (changed(pieces, ascii, last)) {
      children.push({ pieces: ascii, first: Math.max(first, valid + 1), last });
    }
  }

  return children;
}

function reachesOperator(
  branch: Branch,
  round: number,
  parses: (cut: number) => boolean,
  prefix: PrefixReader,
): boolean {
  const { text, images } = canonicalImages(branch.pieces, branch.last);
  const path = indexPath(text, prefix);

  for (let cut = branch.first; cut <= branch.last; cut += 1) {
    const image = images[cut];

    if (
      parses(cut) &&
      image !== undefined &&
      (reachAt(path, image) & OPERATOR) !== 0
    ) {
      return true;
    }
  }

  return (
    round < NORMALIZE_ROUNDS &&
    childrenOf(branch).some((child) =>
      reachesOperator(child, round + 1, parses, prefix),
    )
  );
}

function authorityAt(text: string): number {
  for (let index = 1; index < text.length; index += 1) {
    const unit = text.charAt(index);

    if (unit === "\t" || unit === "\n" || unit === "\r") {
      continue;
    }

    return unit === "/" || unit === "\\" ? index : -1;
  }

  return -1;
}

function addressParses(pieces: readonly string[]): (cut: number) => boolean {
  const raw = authorityAt(pieces.join(""));
  const decoded = primaryPieces(pieces, pieces.length);
  const decodedAt = authorityAt(decoded.join(""));
  const rawEnds = [0];
  const decodedEnds = [0];
  let rawLength = 0;
  let decodedLength = 0;

  for (const [index, piece] of pieces.entries()) {
    rawLength += piece.length;
    rawEnds.push(rawLength);

    const decodedPiece = decoded[index];

    if (decodedPiece !== undefined) {
      decodedLength += decodedPiece.length;
      decodedEnds.push(decodedLength);
    }
  }

  return (cut) => {
    const rawEnd = rawEnds[cut];
    const decodedEnd = decodedEnds[cut];

    return (
      !(raw !== -1 && rawEnd !== undefined && rawEnd > raw) &&
      !(
        cut <= decoded.length &&
        decodedAt !== -1 &&
        decodedEnd !== undefined &&
        decodedEnd > decodedAt
      )
    );
  };
}

function operatorBehind(source: Source, prefix: PrefixReader): boolean {
  const { text, start, cuts } = source;

  const pieces = cuts.map((cut, index) =>
    text.slice(index === 0 ? start : cuts[index - 1], cut),
  );

  return reachesOperator(
    { pieces, first: 1, last: pieces.length },
    0,
    addressParses(pieces),
    prefix,
  );
}

function transportCuts(text: string): number[] {
  const cuts = new Set<number>();

  for (
    let at = text.indexOf(SEGMENTS_MARKER);
    at !== -1;
    at = text.indexOf(SEGMENTS_MARKER, at + 1)
  ) {
    cuts.add(at);
  }

  for (
    let end = text.length;
    end >= RSC_SUFFIX.length &&
    text.startsWith(RSC_SUFFIX, end - RSC_SUFFIX.length);
    end -= RSC_SUFFIX.length
  ) {
    cuts.add(end - RSC_SUFFIX.length);
  }

  cuts.add(text.length);

  return [...cuts].sort((left, right) => left - right);
}

function addressSource(
  text: string,
  start: number,
  end: number,
  ends: AddressPrefixEnds,
  cuts: readonly number[],
): Source | null {
  for (const kind of ["tenant", "subRole"] as const) {
    const at = addressEnd(text, start, end, ends[kind]);

    if (at === -1) {
      continue;
    }

    if (at === end) {
      return null;
    }

    return {
      kind,
      text: text.slice(0, end),
      start: at,
      cuts: cuts.filter((cut) => cut > at),
    };
  }

  return null;
}

function sourcesOf(path: IndexedPath): Source[] {
  const { text } = path;

  const sources = [
    addressSource(text, 0, text.length, path.head, transportCuts(text)),
  ];

  const groupEnd = dataEnd(path, text.length);

  if (groupEnd !== -1) {
    sources.push(
      addressSource(text, path.data, groupEnd, path.dataHead, [groupEnd]),
    );
  }

  return sources.filter((source) => source !== null);
}

export function operatorPathReach(
  pathname: string,
  prefix: PrefixReader = defaultPrefixEnds,
): OperatorPathReach {
  return reachOf(levelOnePaths(pathname, prefix));
}

export function operatorPathFacts(
  pathname: string,
  prefix: PrefixReader = defaultPrefixEnds,
): OperatorPathFacts {
  const paths = levelOnePaths(pathname, prefix);
  const behind = { tenant: false, subRole: false };

  for (const source of paths.flatMap(sourcesOf)) {
    if (!behind[source.kind] && operatorBehind(source, prefix)) {
      behind[source.kind] = true;
    }
  }

  return {
    ...reachOf(paths),
    behindTenant: behind.tenant,
    behindSubRole: behind.subRole,
  };
}
