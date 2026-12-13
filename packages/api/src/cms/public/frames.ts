import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/server";
import {
  isReleaseAssetId,
  readReleaseImage,
} from "@asym/lib/cms/release-image";
import type { ReleaseImage } from "@asym/lib/cms/release-image";
import { z } from "zod";

import type { SiteFunctions } from "@asym/database/types";

export interface PublicWorkerUpdate {
  position: number;
  images: readonly ReleaseImage[];
  title: string | null;
  paragraphs: readonly string[];
  createdAt: string | null;
}

export interface PublicWorkerFrame {
  workerId: string;
  photoAssetId: string | null;
  name: string | null;
  tagline: string | null;
  story: readonly string[];
  updates: readonly PublicWorkerUpdate[];
}

export interface PublicProjectFrame {
  fundId: string;
  name: string;
  publicNote: string | null;
}

type FrameRead = "read_public_worker_frame" | "read_public_project_frame";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;
const DIRECTION = /\p{Bidi_Control}/gu;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const MAX_PARAGRAPHS = 40;
const MAX_PARAGRAPH = 4000;
const MAX_UPDATE_IMAGES = 10;
const MAX_IMAGE_ALT = 500;

const text = z.string().nullable();

const workerRow = z.object({
  worker_id: z.string().regex(UUID),
  photo_asset_id: z.unknown().optional(),
  name: text,
  tagline: text,
  story: text,
  updates: z.array(z.unknown()).max(3),
});

const updateRow = z.object({
  title: text,
  content: text,
  created_at: text,
});

const projectRow = z.object({
  fund_id: z.string().regex(UUID),
  name: z.string(),
  public_note: text,
});

function shownText(value: string | null, maxLength: number): string | null {
  if (value === null || value.trim() === "") {
    return null;
  }

  if ([...value].length > maxLength || UNSHOWABLE.test(value)) {
    return null;
  }

  return value;
}

function cleanAuthoredText(value: string): string {
  return value
    .replaceAll(DIRECTION, "")
    .replaceAll(CONTROL, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function paragraphsOf(value: string): string[] {
  return value
    .replaceAll(/\r\n?/g, "\n")
    .split(/\n[^\S\n]*\n/)
    .map(cleanAuthoredText)
    .filter((paragraph) => paragraph !== "")
    .slice(0, MAX_PARAGRAPHS)
    .map((paragraph) => [...paragraph].slice(0, MAX_PARAGRAPH).join(""));
}

type RichTextNode = {
  attrs?: unknown;
  type?: unknown;
  text?: unknown;
  content?: unknown;
};

const isNode = (value: unknown): value is RichTextNode =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const BLOCKS = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "listItem",
  "taskItem",
  "tableCell",
  "tableHeader",
]);

function documentText(node: unknown, images: ReleaseImage[]): string {
  if (!isNode(node)) {
    return "";
  }

  if (node.type === "image") {
    if (images.length >= MAX_UPDATE_IMAGES) {
      return "";
    }

    const attrs = node.attrs;

    if (
      attrs &&
      typeof attrs === "object" &&
      "src" in attrs &&
      typeof attrs.src === "string"
    ) {
      const match =
        /^\/api\/media\/([^/?]+)(?:\?variant=w(?:320|960|1600))?$/.exec(
          attrs.src,
        );

      const image = readReleaseImage(
        match?.[1],
        "alt" in attrs ? attrs.alt : null,
      );

      if (image) {
        const alt = [...cleanAuthoredText(image.alt)]
          .slice(0, MAX_IMAGE_ALT)
          .join("");

        images.push({ assetId: image.assetId, alt });
      }
    }

    return "";
  }

  if (node.type === "text") {
    return typeof node.text === "string" ? node.text : "";
  }

  if (node.type === "hardBreak") {
    return "\n";
  }

  const children = Array.isArray(node.content)
    ? node.content.map((child) => documentText(child, images)).join("")
    : "";

  return typeof node.type === "string" && BLOCKS.has(node.type)
    ? `${children}\n\n`
    : children;
}

function storedDocument(content: string): RichTextNode | null {
  if (!content.trimStart().startsWith("{")) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(content);

    return isNode(parsed) && parsed.type === "doc" ? parsed : null;
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: String.fromCharCode(160),
};

function decodeEntities(value: string): string {
  return value.replaceAll(
    /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi,
    (entity, name: string) => {
      if (!name.startsWith("#")) {
        return ENTITIES[name.toLowerCase()] ?? entity;
      }

      const code = Number.parseInt(
        name[1] === "x" || name[1] === "X" ? name.slice(2) : name.slice(1),
        name[1] === "x" || name[1] === "X" ? 16 : 10,
      );

      return code > 0 &&
        code <= 0x10_ff_ff &&
        (code < 0xd8_00 || code > 0xdf_ff)
        ? String.fromCodePoint(code)
        : "";
    },
  );
}

function markupText(content: string): string {
  return decodeEntities(
    content
      .replaceAll(
        /<(script|style|iframe|object|embed|template)\b[\s\S]*?<\/\1\s*>/gi,
        "",
      )
      .replaceAll(/<br\s*\/?>/gi, "\n")
      .replaceAll(
        /<\/(p|div|li|h[1-6]|blockquote|pre|tr|section|article)\s*>/gi,
        "\n\n",
      )
      .replaceAll(/<!--[\s\S]*?(?:-->|$)/g, "")
      .replaceAll(/<[/!?]?[a-z][^>]*(?:>|$)/gi, ""),
  );
}

function updateBody(content: string | null) {
  const images: ReleaseImage[] = [];

  if (content === null) {
    return { paragraphs: [], images };
  }

  const stored = storedDocument(content);

  const paragraphs = paragraphsOf(
    stored ? documentText(stored, images) : markupText(content),
  );

  return { paragraphs, images };
}

export function plainUpdateParagraphs(content: string | null): string[] {
  return updateBody(content).paragraphs;
}

function updateOf(value: unknown, position: number): PublicWorkerUpdate[] {
  const update = updateRow.safeParse(value);

  if (!update.success) {
    return [];
  }

  try {
    return [
      {
        position,
        title: shownText(update.data.title, 300),
        ...updateBody(update.data.content),
        createdAt: update.data.created_at,
      },
    ];
  } catch {
    return [];
  }
}

async function askForFrame<F extends FrameRead>(
  fn: F,
  args: SiteFunctions[F]["Args"],
): Promise<unknown | null> {
  const client = createAnonymousClient();

  if (!client) {
    return null;
  }

  try {
    const answer = await withinPublicReadDeadline((signal) =>
      client.rpc(fn, args).abortSignal(signal),
    );

    if (!answer) {
      return null;
    }

    const { data, error } = answer;

    if (error || !Array.isArray(data) || data.length !== 1) {
      return null;
    }

    return data[0];
  } catch {
    return null;
  }
}

export async function readPublicWorkerFrame(
  tenantHost: string,
  path: string,
  releaseId: string,
): Promise<PublicWorkerFrame | null> {
  const row = workerRow.safeParse(
    await askForFrame("read_public_worker_frame", {
      p_host: tenantHost,
      p_path: path,
      p_release_id: releaseId,
    }),
  );

  if (!row.success) {
    return null;
  }

  return {
    workerId: row.data.worker_id,
    photoAssetId: isReleaseAssetId(row.data.photo_asset_id)
      ? row.data.photo_asset_id
      : null,
    name: shownText(row.data.name, 160),
    tagline: shownText(row.data.tagline, 300),
    story: row.data.story === null ? [] : paragraphsOf(row.data.story),
    updates: row.data.updates.flatMap(updateOf),
  };
}

export async function readPublicProjectFrame(
  tenantHost: string,
  path: string,
  releaseId: string,
): Promise<PublicProjectFrame | null> {
  const row = projectRow.safeParse(
    await askForFrame("read_public_project_frame", {
      p_host: tenantHost,
      p_path: path,
      p_release_id: releaseId,
    }),
  );

  if (!row.success) {
    return null;
  }

  const name = shownText(row.data.name, 160);

  if (name === null) {
    return null;
  }

  return {
    fundId: row.data.fund_id,
    name,
    publicNote: shownText(row.data.public_note, 500),
  };
}
