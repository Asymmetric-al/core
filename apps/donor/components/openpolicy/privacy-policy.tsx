"use client";

import { PrivacyPolicy } from "@openpolicy/react";

import { policyComponents, policyDocumentStyle } from "./policy-component-map";

export function PrivacyPolicyDocument() {
  return (
    <PrivacyPolicy components={policyComponents} style={policyDocumentStyle} />
  );
}
