import { z } from "zod";

const ANONYMOUS_PARTNER_NAME = "Anonymous partner";
const ANONYMOUS_PARTNER_INITIALS = "AP";

const partnerAddressSchema = z.object({
  street: z.string().optional(),
  street2: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  country: z.string().optional(),
});

const partnerActivitySchema = z.object({
  id: z.string(),
  type: z.string(),
  date: z.string().nullable(),
  title: z.string(),
  description: z.string().optional(),
  amount: z.number().nullish(),
  currency: z.string().nullable(),
  status: z.string().optional(),
  gift_type: z.string().optional(),
  note: z.string().optional(),
});

const partnerRecurringGiftSchema = z.object({
  id: z.string(),
  amount: z.number(),
  currency: z.string().nullable(),
  frequency: z.string(),
  status: z.string(),
  start_date: z.string().nullable(),
  end_date: z.string().optional(),
  next_payment_date: z.string().optional(),
  total_paid: z.number(),
  total_expected: z.number(),
  payments_completed: z.number(),
  payments_remaining: z.number(),
});

const amountWithoutCurrency = z
  .number()
  .nullable()
  .transform(() => null);

const sharedFields = {
  id: z.string(),
  status: z.enum(["Active", "Lapsed", "New", "At Risk"]),
  total_given: amountWithoutCurrency,
  last_gift_date: z.string().nullable(),
  last_gift_amount: amountWithoutCurrency,
  frequency: z.string(),
  joined_date: z.string(),
  score: z.number(),
  has_active_pledge: z.boolean(),
  own_partner: z.boolean().optional(),
};

const namedPartnerSchema = z
  .object({
    ...sharedFields,
    is_anonymous: z.literal(false),
    name: z.string(),
    initials: z.string(),
    type: z.enum(["Person", "Household", "Organization", "Church"]).nullable(),
    has_gift_history: z.boolean().nullish(),
    updates_removed: z.boolean().nullish(),
    email: z.string(),
    phone: z.string(),
    mobile: z.string().optional(),
    work_phone: z.string().optional(),
    preferred_contact: z.enum(["email", "phone", "text"]).nullable(),
    avatar_url: z.string().optional(),
    location: z.string(),
    address: partnerAddressSchema,
    work_address: partnerAddressSchema.optional(),
    website: z.string().optional(),
    legal_name: z.string().optional(),
    org_type: z.string().optional(),
    title: z.string().optional(),
    birthday: z.string().optional(),
    anniversary: z.string().optional(),
    notes: z.string().optional(),
    tags: z.array(z.string()),
    activities: z.array(partnerActivitySchema),
    recurring_donations: z.array(partnerRecurringGiftSchema),
    can_edit: z.boolean().optional(),
    contact_wish: z.enum(["no_contact", "no_email"]).nullish(),
  })
  .transform((row) => ({
    ...row,
    has_gift_history: row.has_gift_history ?? null,
    updates_removed: row.updates_removed ?? null,
    contact_wish: row.contact_wish ?? null,
    own_partner: row.own_partner ?? null,
    can_edit: row.own_partner !== undefined && row.can_edit === true,
  }));

const anonymousPartnerSchema = z
  .object({ ...sharedFields, is_anonymous: z.literal(true) })
  .transform((row) => ({
    ...row,
    name: ANONYMOUS_PARTNER_NAME,
    initials: ANONYMOUS_PARTNER_INITIALS,
    type: null,
    has_gift_history: null,
    updates_removed: null,
    email: "" as const,
    phone: "" as const,
    mobile: undefined,
    work_phone: undefined,
    preferred_contact: "email" as const,
    avatar_url: undefined,
    location: "" as const,
    address: {},
    work_address: undefined,
    website: undefined,
    legal_name: undefined,
    org_type: undefined,
    title: undefined,
    birthday: undefined,
    anniversary: undefined,
    notes: undefined,
    tags: new Array<never>(),
    activities: new Array<never>(),
    recurring_donations: new Array<never>(),
    own_partner: row.own_partner ?? null,
    can_edit: false as const,
    contact_wish: null,
  }));

const partnerSchema = z.discriminatedUnion("is_anonymous", [
  namedPartnerSchema,
  anonymousPartnerSchema,
]);

export function partnersPageAt<Row extends z.ZodType>(
  row: Row,
  offset: number,
) {
  return z
    .object({
      donors: z.array(row),
      hasMore: z.boolean(),
      nextOffset: z.int().nullable(),
      listMark: z.string().nullish(),
    })
    .refine(
      ({ hasMore, nextOffset }) =>
        hasMore
          ? nextOffset !== null && nextOffset > offset
          : nextOffset === null,
      {
        path: ["nextOffset"],
        error: "The next offset contradicts the rest of the page",
      },
    );
}

export function partnerListPageAt(offset: number) {
  return partnersPageAt(partnerSchema, offset);
}

export type PartnerActivity = z.output<typeof partnerActivitySchema>;

export type PartnerAddress = z.output<typeof partnerAddressSchema>;

export type PartnerRecurringGift = z.output<typeof partnerRecurringGiftSchema>;

export type NamedPartnerRow = z.output<typeof namedPartnerSchema>;

export type PartnerRow = z.output<typeof partnerSchema>;

export type PartnerListPage = z.output<ReturnType<typeof partnerListPageAt>>;
