"use client";

import type { Agent, ConnectionRequest } from "@asym/api/admin/agents/answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import {
  COMMAND_LINE,
  PROGRAM_NAME_LABEL,
  ProgramName,
  hasWebAddress,
} from "../agent-connections";
import { NotDone, Problem } from "../agent-parts";
import { AgentRightsDialog } from "../agent-rights-dialog";
import { inDays, rightWords, usableRights } from "../agent-text";
import { allowConnection, refuseConnection } from "../agents-api";
import { useAgentDates } from "../use-agent-dates";
import type { Decided } from "./page-client";

const CONNECTION_DAYS = 90;

interface Choice {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
}

function useChoice<T extends { id: string }>(choices: readonly T[]) {
  const [id, choose] = useState(
    choices.length === 1 ? choices[0]?.id : undefined,
  );

  const selected = choices.find((choice) => choice.id === id);
  const [lastShownId, setLastShownId] = useState(selected?.id);

  if (lastShownId !== selected?.id) {
    setLastShownId(selected?.id);

    if (!selected) {
      choose(undefined);
    }
  }

  return [selected, choose] as const;
}

function Choices({
  legend,
  choices,
  value,
  disabled,
  onChange,
}: {
  legend: string;
  choices: readonly Choice[];
  value: string | undefined;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const id = useId();

  return (
    <FieldSet disabled={disabled}>
      <FieldLegend id={`${id}-legend`} variant="label">
        {legend}
      </FieldLegend>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        value={value ?? ""}
        disabled={disabled}
        onValueChange={(next) => {
          const chosen = choices.find((choice) => choice.id === next);

          if (chosen) {
            onChange(chosen.id);
          }
        }}
      >
        {choices.map((choice) => (
          <Field key={choice.id} orientation="horizontal">
            <RadioGroupItem
              id={`${id}-${choice.id}`}
              value={choice.id}
              aria-describedby={
                choice.hint ? `${id}-${choice.id}-hint` : undefined
              }
            />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${choice.id}`}>
                <bdi className="wrap-anywhere">{choice.label}</bdi>
              </FieldLabel>
              {choice.hint ? (
                <FieldDescription id={`${id}-${choice.id}-hint`}>
                  {choice.hint}
                </FieldDescription>
              ) : null}
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </FieldSet>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm font-medium">{term}</dt>
      <dd className="text-sm text-muted-foreground wrap-anywhere">
        {children}
      </dd>
    </div>
  );
}

function Program({ request }: { request: ConnectionRequest }) {
  const { tenant } = useMC();
  const { program, goesTo, address } = request;
  const organization = tenant?.name.trim();

  return (
    <section className="flex flex-col gap-4" aria-label="The program">
      <div className="flex flex-col gap-1">
        <p className="text-2xl font-semibold wrap-anywhere">{program.host}</p>
        <p className="text-sm text-muted-foreground">wants to connect.</p>
      </div>
      <dl className="flex flex-col gap-3">
        {hasWebAddress(program) ? (
          <>
            {program.name === null ? null : (
              <Fact term={PROGRAM_NAME_LABEL}>
                <ProgramName name={program.name} />
              </Fact>
            )}
            <Fact term="Its full address">{program.clientId}</Fact>
          </>
        ) : (
          <Fact term="What it is">{COMMAND_LINE}</Fact>
        )}
        <Fact term="Where the key goes">
          {goesTo.kind === "this_computer"
            ? "To a program on this computer. Only continue if you just started it."
            : `To ${goesTo.host}.`}
        </Fact>
        <Fact term="Your organization">
          {organization ? `${organization}, ${address}` : address}
        </Fact>
      </dl>
    </section>
  );
}

export function Consent({
  request,
  agents,
  readProblem,
  rightsToGive,
  onReadAgain,
  onDecided,
}: {
  request: ConnectionRequest;
  agents: readonly Agent[];
  readProblem: ReactElement | null;
  rightsToGive: readonly string[];
  onReadAgain: () => Promise<void>;
  onDecided: (decided: Decided) => void;
}) {
  const dates = useAgentDates();
  const { legalEntities, capabilitiesAsked: asked } = request;
  const [editing, setEditing] = useState<{ agent: Agent | null } | null>(null);
  const [agent, setAgentId] = useChoice(agents);
  const [entity, setEntityId] = useChoice(legalEntities);
  const [latest] = useState(() => inDays(CONNECTION_DAYS));

  const rights = agent
    ? usableRights(agent).filter(
        (capability) => asked === null || asked.includes(capability),
      )
    : [];

  const earlierRightsEnd =
    agent?.expiresAt && Date.parse(agent.expiresAt) < latest.getTime()
      ? agent.expiresAt
      : null;

  const allow = useMutation({
    mutationFn: allowConnection,
    onSuccess: ({ location }) => {
      if (location !== null) {
        onDecided({ kind: "allowed", location });
      }
    },
    onError: onReadAgain,
  });

  const refuse = useMutation({
    mutationFn: refuseConnection,
    onSuccess: ({ location }) => onDecided({ kind: "refused", location }),
    onError: onReadAgain,
  });

  const isBusy = allow.isPending || refuse.isPending;
  const failed = allow.error ?? refuse.error;

  const consent = (
    <div className="flex flex-col gap-8">
      <Program request={request} />
      {agents.length === 0 ? (
        <section className="flex flex-col items-start gap-3">
          <p className="text-sm">
            A program works here as one of your agents, and you have none yet.
          </p>
          <Button type="button" onClick={() => setEditing({ agent: null })}>
            New agent
          </Button>
        </section>
      ) : (
        <Choices
          legend="Which of your agents it works as"
          choices={agents.map(({ id, name }) => ({ id, label: name }))}
          value={agent?.id}
          disabled={isBusy}
          onChange={setAgentId}
        />
      )}
      {legalEntities.length === 0 ? (
        <Problem
          title="You don’t work in a Legal Entity"
          message="A program reads the books of one Legal Entity. Ask an administrator to give you one."
        />
      ) : (
        <Choices
          legend="Whose books it can read"
          choices={legalEntities.map(({ id, name }) => ({ id, label: name }))}
          value={entity?.id}
          disabled={isBusy}
          onChange={setEntityId}
        />
      )}
      {agent ? (
        <section className="flex flex-col gap-3" aria-label="What it can do">
          <h2 className="text-sm font-medium">What it can do</h2>
          {rights.length > 0 ? (
            <>
              <ul className="flex flex-col gap-2 text-sm">
                {rights.map((capability) => {
                  const words = rightWords(capability);

                  return (
                    <li key={capability}>
                      <p>{words.label}</p>
                      <p className="text-muted-foreground">{words.detail}</p>
                    </li>
                  );
                })}
              </ul>
              <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                <p>
                  The program can stay connected for up to {CONNECTION_DAYS}{" "}
                  days. It can use each right listed above only while you and
                  the agent both have it.
                </p>
                {earlierRightsEnd ? (
                  <p>
                    The agent’s current rights expire at{" "}
                    {dates.rightsEnd(earlierRightsEnd)}. Renewing them can
                    extend the program’s access.
                  </p>
                ) : null}
                <p>
                  In Agents, open Programs and choose Disconnect to end the
                  connection sooner.
                </p>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm">
                {agent.name} can’t use any right this program asks for.
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditing({ agent })}
              >
                Change its rights
              </Button>
            </div>
          )}
        </section>
      ) : null}
      {failed ? (
        <NotDone
          title={
            allow.error ? "The program wasn’t allowed" : "This didn’t work"
          }
          error={failed}
          again="Allow"
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={isBusy || !agent || !entity || rights.length === 0}
          onClick={() => {
            if (agent && entity) {
              refuse.reset();
              allow.mutate({
                requestId: request.requestId,
                agentId: agent.id,
                legalEntityId: entity.id,
                capabilities: rights,
              });
            }
          }}
        >
          {allow.isPending ? "Allowing…" : "Allow"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isBusy}
          onClick={() => {
            allow.reset();
            refuse.mutate(request.requestId);
          }}
        >
          {refuse.isPending ? "Refusing…" : "Refuse"}
        </Button>
        <ButtonLink
          variant="ghost"
          render={<Link href="/settings/agents" target="_blank" />}
        >
          See your agents
        </ButtonLink>
      </div>
    </div>
  );

  return (
    <>
      {readProblem ?? consent}
      {editing ? (
        <AgentRightsDialog
          agent={editing.agent}
          lendable={rightsToGive}
          suspended={readProblem !== null}
          onClose={() => setEditing(null)}
          onReadAgain={onReadAgain}
          onSaved={setAgentId}
        />
      ) : null}
    </>
  );
}
