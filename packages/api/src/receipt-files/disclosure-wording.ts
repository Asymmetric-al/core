import { z } from "zod";

export const receiptLineStatementSchema = z.object({
  source: z.enum([
    "line",
    "fund",
    "legal_entity",
    "tenant",
    "built_in",
    "fee_cover",
  ]),
  holder: z.string().min(1),
  policy: z
    .enum([
      "fully_deductible",
      "non_deductible",
      "has_goods_services",
      "in_kind",
    ])
    .nullable(),
  value_cents: z.number().int().nullable(),
  received: z.string().nullable(),
  item: z.string().nullable(),
  is_confirmed: z.boolean(),
});

export type ReceiptLineStatement = z.infer<typeof receiptLineStatementSchema>;

export interface StatedLine {
  name: string;
  amountCents: number;
  statement: ReceiptLineStatement;
}

export const RECEIPT_DISCLOSURE_WORDING = {
  heading: "Goods or services received",
  none: (part: string | null) =>
    part
      ? `No goods or services were provided in exchange for your contribution of ${part}.`
      : "No goods or services were provided in exchange for your contribution.",
  given: (part: string | null, description: string, value: string) =>
    `In exchange for your contribution${part ? ` ${part}` : ""}, we gave you the following: ${description}. Our good faith estimate of its total fair market value is ${value}.`,
  deductibleLimit:
    "The amount of your contribution that is deductible for federal income tax purposes is limited to the excess of the money you contributed over the value of the goods or services we provided.",
  notDeductible: (part: string | null) =>
    part
      ? `Your contribution of ${part} is not tax-deductible.`
      : "Your contribution is not tax-deductible.",
  inKind: (name: string | null, description: string) =>
    `You gave the following${name ? ` to ${name}` : ""}: ${description}. This receipt does not state its value.`,
  notValued: "Not valued",
} as const;

export function isInKind(statement: ReceiptLineStatement): boolean {
  return statement.is_confirmed && statement.policy === "in_kind";
}

function withoutFullStop(value: string | null): string {
  const text = value?.trim().replace(/\.+$/, "") ?? "";

  if (!text) {
    throw new Error("A receipt statement needs its description.");
  }

  return text;
}

function listOf(parts: string[]): string {
  return parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function goodsSentence(
  lines: StatedLine[],
  isWholeGift: boolean,
  money: (cents: number) => string,
): string {
  const [first] = lines;
  let value = 0;

  for (const { statement } of lines) {
    if (statement.value_cents === null) {
      throw new Error("A receipt statement needs the value of the benefit.");
    }

    value += statement.value_cents;
  }

  const paid = lines.filter((line) => line.amountCents > 0);

  const part =
    paid.length > 0
      ? `of ${listOf(paid.map((line) => `${money(line.amountCents)} to ${line.name}`))}`
      : `to ${first?.name}`;

  return RECEIPT_DISCLOSURE_WORDING.given(
    isWholeGift ? null : part,
    withoutFullStop(first?.statement.received ?? null),
    money(value),
  );
}

export function receiptStatementSentences(
  lines: StatedLine[],
  money: (cents: number) => string,
): string[] {
  const asked = lines.filter(
    (line) =>
      line.statement.source !== "fee_cover" &&
      (line.amountCents > 0 ||
        line.statement.policy === "has_goods_services" ||
        line.statement.policy === "in_kind"),
  );

  const answered = asked.filter((line) => line.statement.is_confirmed);

  const none = answered.filter(
    (line) => line.statement.policy === "fully_deductible",
  );

  const notDeductible = answered.filter(
    (line) => line.statement.policy === "non_deductible",
  );

  const inKind = answered.filter((line) => line.statement.policy === "in_kind");

  const isShared = (line: StatedLine) => line.statement.holder === "shared";
  const sharedItem = inKind.filter(isShared);

  const items = inKind.flatMap((line) => {
    if (!isShared(line)) {
      return [[line]];
    }

    return line === sharedItem[0] ? [sharedItem] : [];
  });

  const goods = new Map<string, StatedLine[]>();

  for (const line of answered) {
    if (line.statement.policy === "has_goods_services") {
      goods.set(line.statement.holder, [
        ...(goods.get(line.statement.holder) ?? []),
        line,
      ]);
    }
  }

  const isWholeGift = (group: StatedLine[]) => group.length === asked.length;

  const partOf = (group: StatedLine[]) =>
    isWholeGift(group)
      ? null
      : listOf(
          group.map((line) => `${money(line.amountCents)} to ${line.name}`),
        );

  return [
    ...(none.length > 0 ? [RECEIPT_DISCLOSURE_WORDING.none(partOf(none))] : []),
    ...[...goods.values()].map((group) =>
      goodsSentence(group, isWholeGift(group), money),
    ),
    ...(goods.size > 0 ? [RECEIPT_DISCLOSURE_WORDING.deductibleLimit] : []),
    ...(notDeductible.length > 0
      ? [RECEIPT_DISCLOSURE_WORDING.notDeductible(partOf(notDeductible))]
      : []),
    ...items.map((group) =>
      RECEIPT_DISCLOSURE_WORDING.inKind(
        isWholeGift(group) ? null : listOf(group.map((line) => line.name)),
        withoutFullStop(group[0]?.statement.item ?? null),
      ),
    ),
  ];
}
