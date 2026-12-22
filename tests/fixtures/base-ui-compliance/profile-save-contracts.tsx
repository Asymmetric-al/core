import React, { useRef, useState } from "react";

import {
  ProfileHeaderActions,
  UnsavedChangesBar,
} from "../../../apps/missionary/app/profile/profile-primitives";
import { Button } from "../../../packages/ui/components/shadcn/button";
import { Input } from "../../../packages/ui/components/shadcn/input";

export function ProfileSaveContracts() {
  const header = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState("Sam Ortiz");
  const [draft, setDraft] = useState("Sam Ortiz");
  const [isSaving, setIsSaving] = useState(false);
  const [submits, setSubmits] = useState(0);
  const hasChanges = draft !== saved;

  const actions = (
    <ProfileHeaderActions
      hasChanges={hasChanges}
      isSaving={isSaving}
      saveSuccess={false}
      onDiscard={() => setDraft(saved)}
      form="fixture-profile-form"
    />
  );

  return (
    <section
      aria-label="Giving page save contracts"
      className="my-8 grid gap-4 rounded-xl border p-4"
    >
      <h2>Giving page save contracts</h2>
      <Button variant="outline">Before giving page</Button>
      <div ref={header} tabIndex={-1}>
        {actions}
      </div>
      <form
        id="fixture-profile-form"
        tabIndex={-1}
        onSubmit={(event) => {
          event.preventDefault();
          setSubmits((count) => count + 1);
          setIsSaving(true);
        }}
      >
        <label htmlFor="fixture-display-name">Public display name</label>
        <Input
          id="fixture-display-name"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </form>
      {hasChanges ? (
        <UnsavedChangesBar returnFocusTo={header}>{actions}</UnsavedChangesBar>
      ) : null}
      <output aria-label="Giving page submits">{submits}</output>
      <Button
        variant="outline"
        onClick={() => {
          setSaved(draft);
          setIsSaving(false);
        }}
      >
        Finish giving page save
      </Button>
    </section>
  );
}
