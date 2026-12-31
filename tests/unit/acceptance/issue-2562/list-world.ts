import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { World } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { staffTenant } from "../issue-2552/harness";
import type { Arguments } from "../issue-2552/harness";

export interface Seed {
  readonly id?: string;
  readonly tenant?: "A" | "B";
  readonly kind?: string;
  readonly status?: string;
  readonly name?: string;
  readonly at?: string;
  readonly by?: "staff" | "colleague" | "unnamed" | "restricted" | "highRisk";
  readonly rows?: number;
  readonly added?: number;
  readonly notAdded?: number;
  readonly filledIn?: number;
  readonly notFilledIn?: number;
  readonly noChange?: number;
  readonly kept?: number;
  readonly leftOut?: number;
  readonly held?: number;
  readonly deadline?: string;
  readonly renamed?: {
    readonly by: keyof typeof NAMES;
    readonly at: string;
  };
  readonly environment?: "other";
}

export interface ListWorld {
  readonly world: World;
  readonly seed: (...imports: readonly Seed[]) => Promise<void>;
  readonly starter: (by: NonNullable<Seed["by"]>) => string;
}

export const NAMES = {
  staff: "Ana Reyes",
  colleague: "Bo Lindqvist",
  restricted: "Dee Marsh",
  highRisk: "Eli Stone",
} as const;

export const STATUS_NEEDS_ATTENTION = {
  draft: false,
  checking_file: false,
  ready_to_review: false,
  discarded: false,
  waiting_to_start: false,
  importing: false,
  stopping: false,
  done: false,
  needs_attention: true,
  stopped: true,
  failed: true,
} as const;

export const STARTED = new Set([
  "importing",
  "stopping",
  "done",
  "needs_attention",
  "failed",
]);

const LISTED = new Set(["people_import", "gift_file", "switch_run"]);
const ATTENTION = new Set(["needs_attention", "stopped", "failed"]);
const HOUR = 3_600_000;

const wantedSchema = z.object({
  p_tenant_id: z.guid(),
  p_needs_attention: z.boolean(),
  p_kind: z.string().nullable(),
  p_status: z.string().nullable(),
  p_started_by: z.guid().nullable(),
  p_from: z.iso.date().nullable(),
  p_to: z.iso.date().nullable(),
  p_page: z.int().positive(),
  p_page_size: z.int().positive().max(100),
});

const bangkokDay = (at: string) =>
  new Date(Date.parse(at) + 7 * HOUR).toISOString().slice(0, 10);

const present = (values: readonly string[]) =>
  [...new Set(values)].toSorted((first, second) => first.localeCompare(second));

export function listWorldOn(base: World): ListWorld {
  const stored: (Required<
    Omit<Seed, "environment" | "tenant" | "by" | "deadline" | "renamed">
  > & {
    readonly tenantId: string;
    readonly startedBy: string;
    readonly deadline: string | null;
    readonly renamed: Seed["renamed"];
  })[] = [];

  const starters = {
    staff: randomUUID(),
    colleague: randomUUID(),
    unnamed: randomUUID(),
    restricted: randomUUID(),
    highRisk: randomUUID(),
  };

  const isProtected = (id: string) =>
    id === starters.restricted || id === starters.highRisk;

  const nameOf = (id: string) => {
    if (id === starters.staff) {
      return NAMES.staff;
    }

    return id === starters.colleague ? NAMES.colleague : null;
  };

  const list = (args: Arguments) => {
    const wanted = wantedSchema.parse(args);

    const listed = stored
      .filter(
        ({ tenantId, kind }) =>
          tenantId === wanted.p_tenant_id && LISTED.has(kind),
      )
      .toSorted(
        (first, second) =>
          Date.parse(second.at) - Date.parse(first.at) ||
          (second.id < first.id ? -1 : 1),
      );

    const people = [
      ...new Set(listed.map(({ startedBy }) => startedBy)),
    ].filter((id) => !isProtected(id));

    const matched = listed.filter(
      ({ kind, status, startedBy, at }) =>
        (!wanted.p_needs_attention || ATTENTION.has(status)) &&
        (wanted.p_kind === null || kind === wanted.p_kind) &&
        (wanted.p_status === null || status === wanted.p_status) &&
        (wanted.p_started_by === null ||
          startedBy === wanted.p_started_by ||
          !people.includes(wanted.p_started_by)) &&
        (wanted.p_from === null || bangkokDay(at) >= wanted.p_from) &&
        (wanted.p_to === null || bangkokDay(at) <= wanted.p_to),
    );

    const page = Math.min(
      wanted.p_page,
      Math.max(1, Math.ceil(matched.length / wanted.p_page_size)),
    );

    return {
      outcome: "found",
      tenant_id: wanted.p_tenant_id,
      time_zone: "Asia/Bangkok",
      any: listed.length > 0,
      total: matched.length,
      page,
      kinds: present(listed.map(({ kind }) => kind)),
      statuses: present(listed.map(({ status }) => status)),
      people: people
        .map((id) => ({ id, name: nameOf(id) }))
        .toSorted((first, second) =>
          (first.name ?? "~").localeCompare(second.name ?? "~"),
        ),
      imports: matched
        .slice((page - 1) * wanted.p_page_size, page * wanted.p_page_size)
        .map(({ id, kind, name, status, startedBy, at, ...counts }) => ({
          id,
          kind,
          name,
          status,
          started_by_name: nameOf(startedBy),
          created_at: at,
          discard_at:
            kind !== "switch_run" &&
            ["draft", "checking_file", "ready_to_review"].includes(status)
              ? new Date(
                  Date.parse(counts.renamed?.at ?? at) + 14 * 24 * HOUR,
                ).toISOString()
              : null,
          discarded_at: status === "discarded" ? at : null,
          row_count: counts.rows === 0 ? null : counts.rows,
          outcomes:
            STARTED.has(status) ||
            status === "waiting_to_start" ||
            status === "stopped"
              ? {
                  added: counts.added,
                  not_added: counts.notAdded,
                  filled_in: counts.filledIn,
                  not_filled_in: counts.notFilledIn,
                  no_change: counts.noChange,
                  kept: counts.kept,
                  left_out: counts.leftOut,
                  held: counts.held,
                  waiting:
                    status === "waiting_to_start"
                      ? counts.rows - counts.kept - counts.leftOut
                      : 0,
                  not_reached:
                    status === "stopped"
                      ? counts.rows - counts.kept - counts.leftOut
                      : 0,
                }
              : null,
          reversal_deadline: counts.deadline,
          last_rename: counts.renamed
            ? {
                version: 1,
                renamed_at: counts.renamed.at,
                renamed_by_name: nameOf(starters[counts.renamed.by]),
              }
            : null,
        })),
    };
  };

  return {
    world: {
      ...base,
      backend: async (caller, name, args) => {
        if (name !== "read_data_imports") {
          return await base.backend(caller, name, args);
        }

        return staffTenant(caller) === args.p_tenant_id
          ? { data: list(args) }
          : { code: "42501", message: "refused" };
      },
    },
    starter: (by) => starters[by],
    seed: async (...imports) => {
      await Promise.resolve();

      for (const each of imports) {
        if (each.environment === undefined) {
          stored.push({
            id: each.id ?? randomUUID(),
            tenantId: each.tenant === "B" ? base.B : base.A,
            kind: each.kind ?? "people_import",
            status: each.status ?? "draft",
            name: each.name ?? "People import, 4 Nov 2026, 10:42",
            at: each.at ?? "2026-11-04T03:42:00.000Z",
            startedBy: starters[each.by ?? "staff"],
            rows: each.rows ?? 0,
            added: each.added ?? 0,
            notAdded: each.notAdded ?? 0,
            filledIn: each.filledIn ?? 0,
            notFilledIn: each.notFilledIn ?? 0,
            noChange: each.noChange ?? 0,
            kept: each.kept ?? 0,
            leftOut: each.leftOut ?? 0,
            held: each.held ?? 0,
            deadline: each.deadline ?? null,
            renamed: each.renamed,
          });
        }
      }
    },
  };
}

export const listMemoryWorld = (
  ...given: Parameters<typeof memoryWorld>
): ListWorld => listWorldOn(memoryWorld(...given));
