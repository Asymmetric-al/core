import type { MissionaryNamedDonorRow } from "@asym/database/hooks";

export type {
  MissionaryDonorActivity as Activity,
  MissionaryDonorAddress as Address,
  MissionaryRecurringDonation as RecurringDonation,
} from "@asym/database/hooks";

type UnknownWhenMissing =
  | "contact_wish"
  | "has_gift_history"
  | "updates_removed";

export interface Donor
  extends
    Omit<MissionaryNamedDonorRow, "is_anonymous" | UnknownWhenMissing>,
    Partial<Pick<MissionaryNamedDonorRow, UnknownWhenMissing>> {
  /** True when the row is redacted because the donor is anonymous to this missionary. */
  is_anonymous: boolean;
}
