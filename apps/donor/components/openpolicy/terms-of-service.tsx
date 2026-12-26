"use client";

import { TermsOfService } from "@openpolicy/react";

import { policyComponents, policyDocumentStyle } from "./policy-component-map";

export function TermsOfServiceDocument() {
  return (
    <TermsOfService components={policyComponents} style={policyDocumentStyle} />
  );
}
