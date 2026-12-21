import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

const staffPostedPageArgs = z
  .object({
    p_donor_id: z.string().nullish(),
    p_fund_id: z.string().nullish(),
    p_worker_id: z.string().nullish(),
    p_from: z.string().nullish(),
    p_to: z.string().nullish(),
    p_after_date: z.string().nullish(),
    p_after_gift_id: z.string().nullish(),
    p_after_line: z.number().int().nullish(),
    p_take: z.number().int().min(1).max(1000),
  })
  .strict()
  .refine(
    (args) =>
      [args.p_after_date, args.p_after_gift_id, args.p_after_line].filter(
        (part) => part !== undefined && part !== null,
      ).length %
        3 ===
      0,
    "The cursor is given whole or not at all",
  );

export type StaffPostedPageArgs = z.infer<typeof staffPostedPageArgs>;

type PostedLineRow = Readonly<JsonObject>;

const givenLineNumber = z.number().int().optional();

const postedGiftKey = z.object({
  gift_date: z.string(),
  posted_gift_id: z.string(),
});

export type NumberedPostedLineRow<Row extends PostedLineRow> = Row & {
  line_number: number;
};

type PostedLineKey = {
  giftDate: string;
  giftId: string;
  lineNumber: number;
};

function textOrder(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

function newestFirst(left: PostedLineKey, right: PostedLineKey): number {
  return (
    textOrder(right.giftDate, left.giftDate) ||
    textOrder(right.giftId, left.giftId) ||
    right.lineNumber - left.lineNumber
  );
}

function keyOf(row: NumberedPostedLineRow<PostedLineRow>): PostedLineKey {
  const key = postedGiftKey.parse(row);

  return {
    giftDate: key.gift_date,
    giftId: key.posted_gift_id,
    lineNumber: row.line_number,
  };
}

export function numberPostedLines<Row extends PostedLineRow>(
  rows: readonly Row[],
): NumberedPostedLineRow<Row>[] {
  const seen = new Map<string, number>();

  return rows.map((row) => {
    const giftId = postedGiftKey.parse(row).posted_gift_id;
    const next = (seen.get(giftId) ?? 0) + 1;
    seen.set(giftId, next);

    return {
      ...row,
      line_number: givenLineNumber.parse(row.line_number) ?? next,
    };
  });
}

export function staffPostedLinesPage<Row extends PostedLineRow>(
  rows: readonly Row[],
  body: unknown,
): NumberedPostedLineRow<Row>[] {
  const args = staffPostedPageArgs.parse(body);

  const ordered = numberPostedLines(rows).sort((left, right) =>
    newestFirst(keyOf(left), keyOf(right)),
  );

  const cursor: PostedLineKey | null =
    args.p_after_date &&
    args.p_after_gift_id &&
    args.p_after_line !== undefined &&
    args.p_after_line !== null
      ? {
          giftDate: args.p_after_date,
          giftId: args.p_after_gift_id,
          lineNumber: args.p_after_line,
        }
      : null;

  return ordered
    .filter((row) => cursor === null || newestFirst(cursor, keyOf(row)) < 0)
    .slice(0, args.p_take);
}

export async function staffPostedPageBody(
  init: RequestInit | undefined,
): Promise<StaffPostedPageArgs> {
  return staffPostedPageArgs.parse(
    await new Response(init?.body ?? "{}").json(),
  );
}
