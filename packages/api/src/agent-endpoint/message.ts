import type { Json } from "@asym/database/types";
import { z } from "zod";

const MAX_BYTES = 64 * 1024;

const MOST_LEVELS = 32;

const STATED_VERSION = "io.modelcontextprotocol/protocolVersion";

const STATED_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

const CURRENT = "2026-07-28";

const WITH_HANDSHAKE = ["2025-11-25", "2025-06-18"] as const;

export const VERSIONS = [CURRENT, ...WITH_HANDSHAKE] as const;

export const handshakeVersion = (asked: string | undefined) =>
  WITH_HANDSHAKE.find((version) => version === asked) ?? WITH_HANDSHAKE[0];

const idSchema = z.union([z.string().max(200), z.int()]);

const withIdSchema = z.object({ id: idSchema });

const messageSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: idSchema.optional(),
  method: z.string().min(1).max(100),
  params: z
    .object({
      _meta: z
        .object({
          [STATED_VERSION]: z.string().optional().catch(undefined),
          [STATED_CAPABILITIES]: z.looseObject({}).optional().catch(undefined),
        })
        .optional(),
      protocolVersion: z.string().optional(),
      name: z.string().optional(),
      arguments: z.json().optional(),
    })
    .optional(),
});

export type Message = z.infer<typeof messageSchema>;

export type MessageId = z.infer<typeof idSchema> | undefined;

export const CODES = {
  notReadable: -32_700,
  notARequest: -32_600,
  noSuchMethod: -32_601,
  wrongParams: -32_602,
  failed: -32_603,
  refused: 1,
  headersDiffer: -32_020,
  versionUnknown: -32_022,
} as const;

export function errorAnswer(
  id: MessageId,
  status: number,
  error: { code: number; message: string; data?: Json },
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { jsonrpc: "2.0", id, error },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

async function textOf(request: Request): Promise<string | Response> {
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for await (const chunk of request.body?.values() ?? []) {
      size += chunk.byteLength;

      if (size > MAX_BYTES) {
        return errorAnswer(undefined, 413, {
          code: CODES.notARequest,
          message: "The request is larger than 64 kilobytes.",
        });
      }

      chunks.push(chunk);
    }
  } catch {
    return errorAnswer(undefined, 400, {
      code: CODES.notReadable,
      message: "The request broke off.",
    });
  }

  return Buffer.concat(chunks).toString("utf-8");
}

function jsonOf(text: string): { readonly value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

const TEXTS_AND_BRACKETS = /"(?:[^"\\]|\\.)*"|[[\]{}]/g;

function isTooDeep(json: string): boolean {
  let levels = 0;

  for (const [mark] of json.matchAll(TEXTS_AND_BRACKETS)) {
    if (mark === "[" || mark === "{") {
      levels += 1;
    } else if (mark === "]" || mark === "}") {
      levels -= 1;
    }

    if (levels > MOST_LEVELS) {
      return true;
    }
  }

  return false;
}

export async function readMessage(
  request: Request,
): Promise<Message | Response> {
  const type = request.headers.get("content-type")?.split(";", 1)[0];

  if (
    type?.trim().toLowerCase() !== "application/json" ||
    request.headers.has("content-encoding")
  ) {
    return errorAnswer(undefined, 415, {
      code: CODES.notARequest,
      message: "Send application/json without compression.",
    });
  }

  const text = await textOf(request);

  if (text instanceof Response) {
    return text;
  }

  const json = jsonOf(text);

  if (json === null) {
    return errorAnswer(undefined, 400, {
      code: CODES.notReadable,
      message: "The request is not JSON.",
    });
  }

  if (isTooDeep(text)) {
    return errorAnswer(undefined, 400, {
      code: CODES.notARequest,
      message: `The request is nested deeper than ${MOST_LEVELS} levels.`,
    });
  }

  const message = messageSchema.safeParse(json.value);

  return message.success
    ? message.data
    : errorAnswer(withIdSchema.safeParse(json.value).data?.id, 400, {
        code: CODES.notARequest,
        message: "Send one JSON-RPC 2.0 request.",
      });
}

const ENCODED = /^=\?base64\?(?<text>[A-Za-z0-9+/=]*)\?=$/;

function headerText(value: string | null): string | null {
  const encoded = ENCODED.exec(value ?? "")?.groups?.text;

  return encoded === undefined
    ? value
    : Buffer.from(encoded, "base64").toString("utf-8");
}

function differingHeader(headers: Headers, message: Message): string | null {
  if (headers.get("mcp-method") !== message.method) {
    return "Mcp-Method";
  }

  return message.method === "tools/call" &&
    headerText(headers.get("mcp-name")) !== (message.params?.name ?? null)
    ? "Mcp-Name"
    : null;
}

export function checkVersion(
  { headers }: Request,
  message: Message,
): { readonly current: boolean } | Response {
  const { id } = message;
  const version = headers.get("mcp-protocol-version");
  const about = message.params?._meta;
  const stated = about?.[STATED_VERSION];

  const differs = (name: string) =>
    errorAnswer(id, 400, {
      code: CODES.headersDiffer,
      message: `The header ${name} is missing or differs from the request.`,
    });

  if (version === null) {
    return message.method === "initialize" && stated === undefined
      ? { current: false }
      : differs("MCP-Protocol-Version");
  }

  if (!VERSIONS.some((known) => known === version)) {
    return errorAnswer(id, 400, {
      code: CODES.versionUnknown,
      message: "Unsupported protocol version",
      data: { supported: [...VERSIONS], requested: version.slice(0, 100) },
    });
  }

  if (version !== CURRENT) {
    return stated === undefined || stated === version
      ? { current: false }
      : differs("MCP-Protocol-Version");
  }

  if (stated !== undefined && stated !== version) {
    return differs("MCP-Protocol-Version");
  }

  if (
    id !== undefined &&
    (stated === undefined || about?.[STATED_CAPABILITIES] === undefined)
  ) {
    return errorAnswer(id, 400, {
      code: CODES.wrongParams,
      message: `State ${STATED_VERSION} and ${STATED_CAPABILITIES} in params._meta.`,
    });
  }

  const other = differingHeader(headers, message);

  return other === null ? { current: true } : differs(other);
}
