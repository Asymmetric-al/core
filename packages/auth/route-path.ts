import { hasDotOrBackslashSegment } from "./front";

export type RouteTransport = "none" | "rsc" | "segment";

export interface ResolvedRoutePath {
  readonly pathname: string;
  readonly transport: RouteTransport;
}

export const NEXT_RSC_SEGMENTS_DIR_SUFFIX = ".segments";
export const NEXT_RSC_SEGMENT_SUFFIX = ".segment.rsc";
export const NEXT_RSC_SUFFIX = ".rsc";

export const NEXT_RSC_SEGMENT_STRIPPED_SUFFIX = NEXT_RSC_SEGMENT_SUFFIX.slice(
  0,
  -NEXT_RSC_SUFFIX.length,
);

export const NEXT_ROOT_TRANSPORT_PATH = "/index";

const INDEX_ADDRESS = /^\/index(?:\/?$|\.rsc$|\.segments\/)/i;

const SEGMENTS_MARKER = `${NEXT_RSC_SEGMENTS_DIR_SUFFIX}/`;

function denormalizeTransportPagePath(pagePath: string): string {
  return pagePath === NEXT_ROOT_TRANSPORT_PATH ? "/" : pagePath;
}

export function resolveRoutePath(pathname: string): ResolvedRoutePath | null {
  if (/%2f/i.test(pathname)) {
    return null;
  }

  let decoded: string;

  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (
    (INDEX_ADDRESS.test(decoded) && !INDEX_ADDRESS.test(pathname)) ||
    hasDotOrBackslashSegment(decoded) ||
    decoded.includes("//") ||
    decoded.includes("%")
  ) {
    return null;
  }

  if (decoded.includes(SEGMENTS_MARKER)) {
    if (!pathname.includes(SEGMENTS_MARKER)) {
      return null;
    }

    const idx = decoded.indexOf(SEGMENTS_MARKER);
    const pagePart = decoded.slice(0, idx);
    const rest = decoded.slice(idx + SEGMENTS_MARKER.length);

    if (
      rest.includes(SEGMENTS_MARKER) ||
      !pagePart.startsWith("/") ||
      pagePart.length <= 1 ||
      pagePart.endsWith("/")
    ) {
      return null;
    }

    let segmentName: string;

    if (pathname.endsWith(NEXT_RSC_SEGMENT_SUFFIX)) {
      segmentName = rest.slice(0, -NEXT_RSC_SEGMENT_SUFFIX.length);
    } else if (pathname.endsWith(NEXT_RSC_SEGMENT_STRIPPED_SUFFIX)) {
      segmentName = rest.slice(0, -NEXT_RSC_SEGMENT_STRIPPED_SUFFIX.length);
    } else {
      return null;
    }

    if (
      segmentName.length === 0 ||
      segmentName.startsWith("/") ||
      segmentName.endsWith("/")
    ) {
      return null;
    }

    return {
      pathname: denormalizeTransportPagePath(pagePart),
      transport: "segment",
    };
  }

  if (decoded.endsWith(NEXT_RSC_SUFFIX)) {
    if (!pathname.endsWith(NEXT_RSC_SUFFIX)) {
      return null;
    }

    const pagePart = decoded.slice(0, -NEXT_RSC_SUFFIX.length);

    if (
      !pagePart.startsWith("/") ||
      pagePart.length <= 1 ||
      pagePart.endsWith("/") ||
      pagePart.endsWith(NEXT_RSC_SUFFIX)
    ) {
      return null;
    }

    return {
      pathname: denormalizeTransportPagePath(pagePart),
      transport: "rsc",
    };
  }

  const normalized =
    decoded.length > 1 && decoded.endsWith("/")
      ? decoded.slice(0, -1)
      : decoded;

  return { pathname: normalized, transport: "none" };
}

export function encodedPathname(pathname: string): string {
  const url = new URL("http://localhost");
  url.pathname = pathname;

  return url.pathname;
}
