"use client";

import { useMC } from "@asym/lib/mission-control/context";
import { useParams } from "next/navigation";

import { CareNoAccessState } from "@/features/mission-control/care/components/care-no-access-state";
import { SealedCaseView } from "@/features/mission-control/care/components/sealed-care/sealed-case-view";

export default function SealedCasePage() {
  const { capabilities } = useMC();
  const { id } = useParams<{ id: string }>();

  return capabilities.includes("care.access") ? (
    <SealedCaseView key={id} caseId={id} />
  ) : (
    <CareNoAccessState title="Sealed case" />
  );
}
