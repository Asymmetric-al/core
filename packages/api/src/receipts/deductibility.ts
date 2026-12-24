import { z } from "zod";

export const DEDUCTIBILITY_TEXT_MAX = 200;

export const GOODS_SERVICES_FMV_MAX = 99_999_999;

const shortText = z.string().trim().min(1).max(DEDUCTIBILITY_TEXT_MAX);

export const deductibilityAnswerSchema = z.discriminatedUnion(
  "deductibility_policy",
  [
    z.strictObject({ deductibility_policy: z.literal("fully_deductible") }),
    z.strictObject({
      deductibility_policy: z.literal("has_goods_services"),
      goods_services_fmv: z.number().int().min(1).max(GOODS_SERVICES_FMV_MAX),
      quid_pro_quo: shortText,
    }),
    z.strictObject({ deductibility_policy: z.literal("non_deductible") }),
    z.strictObject({
      deductibility_policy: z.literal("in_kind"),
      in_kind_description: shortText,
    }),
  ],
);

export const deductibilityDefaultSchema = z.enum([
  "fully_deductible",
  "non_deductible",
]);

export type DeductibilityAnswer = z.infer<typeof deductibilityAnswerSchema>;

export type DeductibilityDefault = z.infer<typeof deductibilityDefaultSchema>;

interface AnswerHolder {
  id: string;
  answer: DeductibilityAnswer | null;
}

export interface DeductibilityLine {
  line_id: string;
  amount: number;
  is_fee_cover: boolean;
  override: DeductibilityAnswer | null;
  is_shared?: boolean;
  designation: AnswerHolder | null;
  fund: AnswerHolder | null;
}

export interface DeductibilityInput {
  lines: readonly DeductibilityLine[];
  legal_entity_default: DeductibilityDefault | null;
  tenant_default: DeductibilityDefault | null;
}

export const deductibilityFactsSchema = z.object({
  line_id: z.string(),
  deductibility_policy: z.enum([
    "fully_deductible",
    "has_goods_services",
    "non_deductible",
    "in_kind",
  ]),
  deductible_amount: z.number().nullable(),
  goods_services_fmv: z.number().nullable(),
  quid_pro_quo: z.string().nullable(),
  in_kind_description: z.string().nullable(),
  is_deductible: z.boolean(),
  source: z.enum([
    "line",
    "designation",
    "fund",
    "legal_entity",
    "tenant",
    "built_in",
    "fee_cover",
  ]),
  is_confirmed: z.boolean(),
});

export type DeductibilityFacts = z.infer<typeof deductibilityFactsSchema>;

export interface GiftDeductibility {
  lines: DeductibilityFacts[];
  deductible_total: number;
  is_confirmed: boolean;
}

interface Decision {
  source: Exclude<DeductibilityFacts["source"], "fee_cover">;
  holder: string;
  answer: DeductibilityAnswer;
}

function decide(line: DeductibilityLine, input: DeductibilityInput): Decision {
  if (line.override) {
    return {
      source: "line",
      holder: line.is_shared ? "" : line.line_id,
      answer: line.override,
    };
  }

  if (line.designation?.answer) {
    return {
      source: "designation",
      holder: line.designation.id,
      answer: line.designation.answer,
    };
  }

  if (line.fund?.answer) {
    return {
      source: "fund",
      holder: line.fund.id,
      answer: line.fund.answer,
    };
  }

  if (input.legal_entity_default) {
    return {
      source: "legal_entity",
      holder: "",
      answer: { deductibility_policy: input.legal_entity_default },
    };
  }

  if (input.tenant_default) {
    return {
      source: "tenant",
      holder: "",
      answer: { deductibility_policy: input.tenant_default },
    };
  }

  return {
    source: "built_in",
    holder: "",
    answer: { deductibility_policy: "fully_deductible" },
  };
}

interface DecidedLine {
  line: DeductibilityLine;
  decision: Decision;
}

function valuesByLine(decided: readonly DecidedLine[]): Map<string, number> {
  const groups = new Map<string, DecidedLine[]>();

  for (const item of decided) {
    const key = `${item.decision.source}:${item.decision.holder}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const values = new Map<string, number>();

  for (const group of groups.values()) {
    const answer = group[0]?.decision.answer;

    if (answer?.deductibility_policy !== "has_goods_services") {
      continue;
    }

    let left = answer.goods_services_fmv;

    for (const [index, { line }] of group.entries()) {
      const value =
        index === group.length - 1 ? left : Math.min(left, line.amount);

      values.set(line.line_id, value);
      left -= value;
    }
  }

  return values;
}

function factsOf(
  line: DeductibilityLine,
  { answer, source }: Decision,
  value: number,
): DeductibilityFacts {
  const facts = {
    line_id: line.line_id,
    deductibility_policy: answer.deductibility_policy,
    goods_services_fmv: null,
    quid_pro_quo: null,
    in_kind_description: null,
    source,
    is_confirmed: source !== "built_in",
  };

  if (answer.deductibility_policy === "has_goods_services") {
    const deductible = Math.max(0, line.amount - value);

    return {
      ...facts,
      deductible_amount: deductible,
      goods_services_fmv: value,
      quid_pro_quo: answer.quid_pro_quo,
      is_deductible: deductible > 0,
    };
  }

  if (answer.deductibility_policy === "in_kind") {
    return {
      ...facts,
      deductible_amount: null,
      in_kind_description: answer.in_kind_description,
      is_deductible: false,
    };
  }

  const isDeductible = answer.deductibility_policy === "fully_deductible";

  return {
    ...facts,
    deductible_amount: isDeductible ? line.amount : 0,
    is_deductible: isDeductible,
  };
}

function feeCoverFacts(
  line: DeductibilityLine,
  donorLines: readonly DeductibilityFacts[],
): DeductibilityFacts {
  const isDeductible =
    donorLines.some((item) => (item.deductible_amount ?? 0) > 0) ||
    (donorLines.length > 0 && donorLines.every((item) => item.is_deductible));

  return {
    line_id: line.line_id,
    deductibility_policy: isDeductible ? "fully_deductible" : "non_deductible",
    deductible_amount: isDeductible ? line.amount : 0,
    goods_services_fmv: null,
    quid_pro_quo: null,
    in_kind_description: null,
    is_deductible: isDeductible,
    source: "fee_cover",
    is_confirmed:
      donorLines.length > 0 && donorLines.every((item) => item.is_confirmed),
  };
}

export function resolveDeductibility(
  input: DeductibilityInput,
): GiftDeductibility {
  const decided = input.lines
    .filter((line) => !line.is_fee_cover || line.override !== null)
    .map((line) => ({ line, decision: decide(line, input) }));

  const values = valuesByLine(decided);

  const answered = new Map(
    decided.map(({ line, decision }) => [
      line.line_id,
      factsOf(line, decision, values.get(line.line_id) ?? 0),
    ]),
  );

  const donorLines = input.lines.flatMap((line) => {
    const facts = line.is_fee_cover ? undefined : answered.get(line.line_id);

    return facts ? [facts] : [];
  });

  const lines = input.lines.map(
    (line) => answered.get(line.line_id) ?? feeCoverFacts(line, donorLines),
  );

  let total = 0;

  for (const line of lines) {
    if (line.is_deductible && line.deductible_amount !== null) {
      total += line.deductible_amount;
    }
  }

  return {
    lines,
    deductible_total: total,
    is_confirmed: lines.length > 0 && lines.every((line) => line.is_confirmed),
  };
}
