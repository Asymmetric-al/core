import { z } from "zod";

import { hasVisibleText } from "./cms-text";

export const SECOND_VIDEO =
  "Use one video here. For more videos, put one in each Rich Text section and copy any Body text into those sections before publishing.";

export const VIDEO_START_LIMIT = 86_400;

export const visibleTitle = z
  .string()
  .min(1)
  .max(120)
  .refine(
    (text) =>
      text.trim() === text && hasVisibleText(text) && !/[<>\p{Cc}]/u.test(text),
  );

const video = {
  type: z.literal("video"),
  version: z.literal(1),
  start: z.int().min(0).max(VIDEO_START_LIMIT),
  disposition: z.enum(["captions", "equivalent"]),
  children: z.tuple([
    z.strictObject({
      type: z.literal("text"),
      version: z.literal(1),
      text: visibleTitle,
    }),
  ]),
};

export const videoNode = z.discriminatedUnion("provider", [
  z.strictObject({
    ...video,
    provider: z.literal("youtube"),
    videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
  }),
  z.strictObject({
    ...video,
    provider: z.literal("vimeo"),
    videoId: z.string().regex(/^[1-9]\d{0,14}$/),
    hash: z
      .string()
      .regex(/^[a-f\d]{10}$/i)
      .optional(),
  }),
]);

export type CmsVideo = z.infer<typeof videoNode>;

function startSeconds(value: string | undefined) {
  if (value === undefined) {
    return 0;
  }

  if (/^\d{1,5}s?$/i.test(value)) {
    return Number.parseInt(value, 10);
  }

  const parts = /^(?:(\d{1,2})h)?(?:(\d{1,4})m)?(?:(\d{1,2})s)?$/i.exec(value);

  if (!parts || !value) {
    return null;
  }

  return (
    Number(parts[1] ?? 0) * 3600 +
    Number(parts[2] ?? 0) * 60 +
    Number(parts[3] ?? 0)
  );
}

function videoIdentity(url: URL) {
  const host = url.hostname;
  const path = url.pathname.replace(/\/$/, "");
  const id = url.searchParams.get("v");
  const hash = url.searchParams.get("h");

  if (["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(host)) {
    const parts =
      host === "player.vimeo.com"
        ? /^\/video\/(\d+)$/.exec(path)
        : (/^\/(?:manage\/videos\/)?(\d+)(?:\/([a-f0-9]+))?$/i.exec(path) ??
          /^\/(?:channels\/[\w-]+|groups\/[\w-]+\/videos|showcase\/\d+\/video)\/(\d+)$/.exec(
            path,
          ));

    if (!parts || id !== null || (hash !== null && parts[2])) {
      return null;
    }

    const privateHash = hash ?? parts[2];

    const identity = { provider: "vimeo", videoId: parts[1] };

    return privateHash === undefined
      ? identity
      : { ...identity, hash: privateHash };
  }

  if (hash !== null) {
    return null;
  }

  const youtube = /^(?:(?:www|m|music)\.)?youtube\.com$/.test(host);

  if (youtube && path === "/watch") {
    return { provider: "youtube", videoId: id };
  }

  if (id !== null) {
    return null;
  }

  if (host === "youtu.be") {
    return { provider: "youtube", videoId: path.slice(1) };
  }

  if (youtube || /^(?:www\.)?youtube-nocookie\.com$/.test(host)) {
    const format = youtube
      ? /^\/(?:shorts|live|embed|v)\/([^/]+)$/
      : /^\/embed\/([^/]+)$/;

    return { provider: "youtube", videoId: format.exec(path)?.[1] };
  }

  return null;
}

export function videoFromLink(
  address: string,
  title: string,
  disposition: string,
  start?: number,
): CmsVideo | null {
  const input = address.trim();

  if (
    input.length > 2048 ||
    !/^https:\/\/[a-z0-9.-]+\//i.test(input) ||
    /[\s\\<>]|\/\.{1,2}\//.test(input) ||
    !URL.canParse(input)
  ) {
    return null;
  }

  const url = new URL(input);

  const query = url.searchParams;
  const times = [...query.getAll("t"), ...query.getAll("start")];

  if (url.hash) {
    if (!url.hash.startsWith("#t=")) {
      return null;
    }

    times.push(url.hash.slice(3));
  }

  const seconds = startSeconds(times[0]);
  const identity = videoIdentity(url);

  if (
    query.getAll("v").length > 1 ||
    query.getAll("h").length > 1 ||
    times.length > 1 ||
    seconds === null ||
    seconds > VIDEO_START_LIMIT ||
    !identity
  ) {
    return null;
  }

  const parsed = videoNode.safeParse({
    ...identity,
    type: "video",
    version: 1,
    start: start ?? seconds,
    disposition,
    children: [{ type: "text", version: 1, text: title.trim() }],
  });

  return parsed.success ? parsed.data : null;
}

export function videoUrls(node: CmsVideo) {
  const { videoId, start } = node;

  if (node.provider === "youtube") {
    return {
      name: "YouTube",
      watch: `https://www.youtube.com/watch?v=${videoId}${start ? `&t=${start}s` : ""}`,
      embed: `https://www.youtube-nocookie.com/embed/${videoId}${start ? `?start=${start}` : ""}`,
    };
  }

  const time = start ? `#t=${start}s` : "";

  return {
    name: "Vimeo",
    watch: `https://vimeo.com/${videoId}${node.hash ? `/${node.hash}` : ""}${time}`,
    embed: `https://player.vimeo.com/video/${videoId}?${node.hash ? `h=${node.hash}&` : ""}dnt=1${time}`,
  };
}
