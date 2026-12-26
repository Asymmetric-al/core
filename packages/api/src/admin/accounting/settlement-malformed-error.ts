export class SettlementEvidenceMalformedError extends Error {
  readonly objectId: string | null;

  constructor(objectId: string | null) {
    super(`settlement_evidence_malformed ${objectId ?? "unnamed"}`);
    this.name = "SettlementEvidenceMalformedError";
    this.objectId = objectId;
  }
}
