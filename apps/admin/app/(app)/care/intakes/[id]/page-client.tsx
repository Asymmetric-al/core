"use client";

import { useMC } from "@asym/lib/mission-control/context";
import { useParams } from "next/navigation";

import { CareNoAccessState } from "@/features/mission-control/care/components/care-no-access-state";
import { SealedIntakeView } from "@/features/mission-control/care/components/sealed-care/intake-view";

export default function SealedIntakePage() {
  const { capabilities } = useMC();
  const { id } = useParams<{ id: string }>();

  return capabilities.includes("care.access") ? (
    <SealedIntakeView key={id} intakeId={id} />
  ) : (
    <CareNoAccessState title="Conversation from Support" />
  );
}
