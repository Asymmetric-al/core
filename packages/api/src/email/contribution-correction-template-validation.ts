import {
  CONTRIBUTION_CORRECTION_TEMPLATE_FAMILIES,
  getContributionCorrectionRequiredTags,
} from "@asym/email/contribution-correction-tags";
import type {
  ContributionCorrectionTemplateFamily,
  ContributionCorrectionTemplateVariant,
} from "@asym/email/contribution-correction-tags";
import {
  parseMergeTags,
  validateMergeTags,
} from "@asym/email/merge-tag-render";
import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

const contributionCorrectionBindingSchema = z.object({
  family: z.string().min(1),
  variant: z.string().min(1),
});

export function isContributionCorrectionTemplateFamily(
  value: string,
): value is ContributionCorrectionTemplateFamily {
  return value in CONTRIBUTION_CORRECTION_TEMPLATE_FAMILIES;
}

export function isContributionCorrectionTemplateVariantForFamily(input: {
  family: ContributionCorrectionTemplateFamily;
  variant: string;
}): input is {
  family: ContributionCorrectionTemplateFamily;
  variant: ContributionCorrectionTemplateVariant;
} {
  const family = CONTRIBUTION_CORRECTION_TEMPLATE_FAMILIES[input.family];

  return input.variant in family.variants;
}

export function getContributionCorrectionTemplateBinding(
  metadata: JsonObject | null | undefined,
): {
  family: string;
  variant: string;
} | null {
  const parsed = contributionCorrectionBindingSchema.safeParse(
    metadata?.contributionCorrection,
  );

  return parsed.success ? parsed.data : null;
}

export function validateContributionCorrectionTemplate(input: {
  family: ContributionCorrectionTemplateFamily;
  variant: string;
  html: string;
  text: string;
  active: boolean;
}) {
  const variantRef = {
    family: input.family,
    variant: input.variant,
  };

  if (!isContributionCorrectionTemplateVariantForFamily(variantRef)) {
    return {
      valid: false,
      errors: ["Unknown contribution correction template variant."],
      missingRequiredTags: [],
      requiredTags: [],
      usedTags: parseMergeTags(`${input.html}\n${input.text}`),
    };
  }

  const requiredTags = getContributionCorrectionRequiredTags(variantRef);

  const usedTags = parseMergeTags(`${input.html}\n${input.text}`);

  const mergeTagValidation = validateMergeTags(`${input.html}\n${input.text}`, {
    messageType: "transactional",
  });

  const missingRequiredTags = requiredTags.filter(
    (tag) => !usedTags.includes(tag),
  );

  const errors = [
    ...mergeTagValidation.errors,
    ...(input.active
      ? missingRequiredTags.map((tag) => `Missing required merge tag: ${tag}`)
      : []),
  ];

  return {
    valid: errors.length === 0,
    errors,
    missingRequiredTags,
    requiredTags,
    usedTags,
  };
}
