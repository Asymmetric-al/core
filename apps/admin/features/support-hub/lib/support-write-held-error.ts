import { UnknownOutcomeError } from "@/features/mission-control/route-answer";

export class SupportWriteHeldError extends UnknownOutcomeError {
  override readonly name = "SupportWriteHeldError";
}
