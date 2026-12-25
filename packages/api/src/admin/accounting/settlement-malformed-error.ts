export class SettlementEvidenceMalformedError extends Error {
  constructor(objectId: string) {
    super(`settlement_evidence_malformed ${objectId}`);
    this.name = "SettlementEvidenceMalformedError";
  }
}
