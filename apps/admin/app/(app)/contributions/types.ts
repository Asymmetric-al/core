import type { HeldWrite } from "@/features/mission-control/use-reread-after-unknown";
import type {
  ContributionGridPaymentMethod,
  ContributionGridRow,
  ContributionGridSource,
  ContributionGridStatus,
} from "@asym/api/admin/contributions/types";

export type ContributionStatus = ContributionGridStatus;

export type PaymentMethod = ContributionGridPaymentMethod;

export type ContributionSource = ContributionGridSource;

export type Contribution = ContributionGridRow;

export interface GiftWriteHold {
  unavailable: boolean;
  held: (thing: string) => boolean;
  write: HeldWrite | undefined;
  readFailed: boolean;
  readAgain: () => void;
  afterWriteError: (error: Error, thing?: string) => void;
}
