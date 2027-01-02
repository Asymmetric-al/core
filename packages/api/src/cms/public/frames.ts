import { budgetLimit, safeLimit } from "@asym/lib/cms/capacity-profile";
import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { codePointCount } from "@asym/lib/cms/public-menu";
import {
  isReleaseAssetId,
  readReleaseImage,
} from "@asym/lib/cms/release-image";
import type { ReleaseImage } from "@asym/lib/cms/release-image";
import { z } from "zod";

import type { Json, SiteFunctions } from "@asym/database/types";

export interface PublicWorkerUpdate {
  position: number;
  images: readonly ReleaseImage[];
  title: string | null;
  paragraphs: readonly string[];
  createdAt: string | null;
  timeZone: string | null;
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
const MAX_PARAGRAPHS = budgetLimit("public.updateParagraphs");
const MAX_PARAGRAPH = budgetLimit("public.paragraphCharacters");
const MAX_UPDATE_IMAGES = budgetLimit("public.updatePictures");
const MAX_IMAGE_ALT = budgetLimit("public.pictureTextCharacters");

const text = z.string().nullable();

const workerRow = z.object({
  worker_id: z.string().regex(UUID),
  photo_asset_id: z.unknown().optional(),
  name: text,
  tagline: text,
  story: text,
  updates: z.array(z.json()).max(budgetLimit("public.workerUpdates")),
});

const updateRow = z.object({
  title: text,
  content: text,
  created_at: text,
  time_zone: text.optional().catch(null),
});

const projectRow = z.object({
  fund_id: z.string().regex(UUID),
  name: z.string(),
  public_note: text,
});

const imageAttrsSchema = z.object({
  src: z.string(),
  alt: text.catch(null),
});

const richTextNodeSchema = z.object({
  attrs: z.json().optional().catch(undefined),
  type: z.string().optional().catch(undefined),
  text: z.string().optional().catch(undefined),
  content: z.array(z.json()).optional().catch(undefined),
});

type RichTextNode = z.infer<typeof richTextNodeSchema>;

function sliceCodePoints(value: string, maxCodePoints: number): string {
  let count = 0;
  let index = 0;

  while (index < value.length && count < maxCodePoints) {
    index += (value.codePointAt(index) ?? 0) > 65_535 ? 2 : 1;
    count += 1;
  }

  return value.slice(0, index);
}

function shownText(value: string | null, maxLength: number): string | null {
  if (value === null || value.trim() === "") {
    return null;
  }

  if (codePointCount(value) > maxLength || UNSHOWABLE.test(value)) {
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
    .map((paragraph) => sliceCodePoints(paragraph, MAX_PARAGRAPH));
}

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

function documentText(node: RichTextNode, images: ReleaseImage[]): string {
  if (node.type === "image") {
    if (images.length >= MAX_UPDATE_IMAGES) {
      return "";
    }

    const attrs = imageAttrsSchema.safeParse(node.attrs);

    if (attrs.success) {
      const match =
        /^\/api\/media\/([^/?]+)(?:\?variant=w(?:320|960|1600))?$/.exec(
          attrs.data.src,
        );

      const image = readReleaseImage(match?.[1], attrs.data.alt ?? null);

      if (image) {
        const alt = sliceCodePoints(
          cleanAuthoredText(image.alt),
          MAX_IMAGE_ALT,
        );

        images.push({ assetId: image.assetId, alt });
      }
    }

    return "";
  }

  if (node.type === "text") {
    return node.text ?? "";
  }

  if (node.type === "hardBreak") {
    return "\n";
  }

  const children = (node.content ?? [])
    .map((child) => {
      const parsedChild = richTextNodeSchema.safeParse(child);

      return parsedChild.success ? documentText(parsedChild.data, images) : "";
    })
    .join("");

  return node.type !== undefined && BLOCKS.has(node.type)
    ? `${children}\n\n`
    : children;
}

function storedDocument(content: string): RichTextNode | null {
  if (!content.trimStart().startsWith("{")) {
    return null;
  }

  try {
    const parsed = richTextNodeSchema.safeParse(JSON.parse(content));

    return parsed.success && parsed.data.type === "doc" ? parsed.data : null;
  } catch {
    return null;
  }
}

const ENTITIES = new Map<string, string>([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", String.fromCodePoint(160)],
]);

function decodeEntities(value: string): string {
  return value.replaceAll(
    /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi,
    (entity, name: string) => {
      if (!name.startsWith("#")) {
        return ENTITIES.get(name.toLowerCase()) ?? entity;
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

function updateOf(value: Json, position: number): PublicWorkerUpdate[] {
  const update = updateRow.safeParse(value);

  if (!update.success) {
    return [];
  }

  try {
    return [
      {
        position,
        title: shownText(
          update.data.title,
          budgetLimit("public.updateTitleCharacters"),
        ),
        ...updateBody(update.data.content),
        createdAt: update.data.created_at,
        timeZone: update.data.time_zone ?? null,
      },
    ];
  } catch {
    return [];
  }
}

async function askForFrame<F extends FrameRead, T>(
  fn: F,
  args: SiteFunctions[F]["Args"],
  schema: z.ZodType<T>,
): Promise<T | null> {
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

    const parsed = schema.safeParse(data[0]);

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readPublicWorkerFrame(
  tenantHost: string,
  path: string,
  releaseId: string,
): Promise<PublicWorkerFrame | null> {
  const row = await askForFrame(
    "read_public_worker_frame",
    {
      p_host: tenantHost,
      p_path: path,
      p_release_id: releaseId,
    },
    workerRow,
  );

  if (row === null) {
    return null;
  }

  return {
    workerId: row.worker_id,
    photoAssetId: isReleaseAssetId(row.photo_asset_id)
      ? row.photo_asset_id
      : null,
    name: shownText(row.name, budgetLimit("public.workerNameCharacters")),
    tagline: shownText(row.tagline, budgetLimit("public.taglineCharacters")),
    story: row.story === null ? [] : paragraphsOf(row.story),
    updates: row.updates.flatMap(updateOf),
  };
}

export async function readPublicProjectFrame(
  tenantHost: string,
  path: string,
  releaseId: string,
): Promise<PublicProjectFrame | null> {
  const row = await askForFrame(
    "read_public_project_frame",
    {
      p_host: tenantHost,
      p_path: path,
      p_release_id: releaseId,
    },
    projectRow,
  );

  if (row === null) {
    return null;
  }

  const name = shownText(row.name, safeLimit("public.projectNameCharacters"));

  if (name === null) {
    return null;
  }

  return {
    fundId: row.fund_id,
    name,
    publicNote: shownText(
      row.public_note,
      budgetLimit("public.projectNoteCharacters"),
    ),
  };
}
