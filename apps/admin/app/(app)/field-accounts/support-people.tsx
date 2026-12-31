"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";

import { runDetached } from "../_lib/route-guards";
import { Moment } from "../_lib/moment";
import {
  isNoAccess,
  loadSupportPeople,
  supportPeopleQueryKey,
} from "./field-accounts-api";
import { ReadProblem } from "./read-problem";
import { useShowMore } from "./show-more";
import { SupportPersonForm } from "./support-person-forms";
import type { PersonForm } from "./support-person-forms";
import {
  ASSOCIATED,
  END_REASONS,
  MAY_USE,
  NO_ACCESS,
  associationsOf,
} from "./support-person-words";
import { PersonUpdates } from "./support-updates/person-updates";
import type { ObservedPerson } from "./support-person-words";

import type { SupportPerson } from "@asym/api/field-accounts/answer";

const FIRST_PAGE: string | null = null;

type OpenForm = (event: MouseEvent, form: PersonForm) => void;

function AssociationFacts({ person }: { person: ObservedPerson }) {
  const { present, later } = associationsOf(person, person.observedAt);

  let state = "Not associated with this support balance";

  if (present) {
    state = ASSOCIATED;
  } else if (later) {
    state = "Not associated with this support balance yet";
  }

  return (
    <div className="flex flex-col gap-0.5">
      <p>{state}</p>
      {person.associations.map(
        ({ participantId, startsAt, endsAt, reason }) => (
          <p key={participantId} className="text-muted-foreground">
            From <Moment at={startsAt} />
            {endsAt ? (
              <>
                {" "}
                until <Moment at={endsAt} />
              </>
            ) : null}
            {reason ? <>. {END_REASONS[reason]}</> : null}
          </p>
        ),
      )}
    </div>
  );
}

function AccessFacts({ access }: Pick<SupportPerson, "access">) {
  return access.length === 0 ? (
    <p>{NO_ACCESS}</p>
  ) : (
    <div className="flex flex-col gap-0.5">
      <p>{MAY_USE}</p>
      {access.map(({ membershipId, grantedAt }) => (
        <p key={membershipId} className="text-muted-foreground">
          Since <Moment at={grantedAt} />
        </p>
      ))}
    </div>
  );
}

function RowAction({
  text,
  name,
  disabled,
  onClick,
}: {
  text: ReactNode;
  name: string;
  disabled: boolean;
  onClick: (event: MouseEvent) => void;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled}
      focusableWhenDisabled
      onClick={onClick}
    >
      {text} <span className="sr-only">{name}</span>
    </Button>
  );
}

function PersonActions({
  person,
  disabled,
  onOpen,
}: {
  person: ObservedPerson;
  disabled: boolean;
  onOpen: OpenForm;
}) {
  const { name, workerId, access, observedAt } = person;
  const { open, unended } = associationsOf(person, observedAt);
  const plannedEnds = open.filter(({ endsAt }) => endsAt !== null).length;

  return (
    <div className="flex basis-full flex-wrap gap-2">
      {open.map((association) => (
        <RowAction
          key={association.participantId}
          text={
            association.endsAt ? (
              <>
                Change the end
                {plannedEnds > 1 ? (
                  <>
                    , <Moment at={association.endsAt} />
                  </>
                ) : null}
              </>
            ) : (
              "End association"
            )
          }
          name={`of ${name}`}
          disabled={disabled}
          onClick={(event) =>
            onOpen(event, { kind: "end", person, association })
          }
        />
      ))}
      {workerId && !unended ? (
        <RowAction
          text="Associate"
          name={name}
          disabled={disabled}
          onClick={(event) =>
            onOpen(event, { kind: "associate", person: { workerId, name } })
          }
        />
      ) : null}
      {access.map(({ membershipId, grantVersion }) => (
        <RowAction
          key={membershipId}
          text="Withdraw access"
          name={`of ${name}`}
          disabled={disabled}
          onClick={(event) =>
            onOpen(event, {
              kind: "withdraw",
              name,
              membershipId,
              grantVersion,
            })
          }
        />
      ))}
      {workerId && access.length === 0 ? (
        <RowAction
          text="Give access"
          name={`to ${name}`}
          disabled={disabled}
          onClick={(event) =>
            onOpen(event, { kind: "give", person: { workerId, name } })
          }
        />
      ) : null}
    </div>
  );
}

function PersonItem({
  person,
  children,
}: {
  person: ObservedPerson;
  children: ReactNode;
}) {
  return (
    <Item variant="muted" size="sm" tabIndex={-1}>
      <ItemContent className="min-w-0 basis-full gap-2 sm:basis-0">
        <ItemTitle>{person.name}</ItemTitle>
        <AssociationFacts person={person} />
        <AccessFacts access={person.access} />
      </ItemContent>
      {children}
    </Item>
  );
}

function usePeople(supportAssignmentId: string, onPageDenied: () => void) {
  const client = useQueryClient();
  const items = useRef<HTMLDivElement>(null);
  const [askingForMore, setAskingForMore] = useState(false);

  const query = useInfiniteQuery({
    queryKey: supportPeopleQueryKey(supportAssignmentId),
    initialPageParam: FIRST_PAGE,
    queryFn: async ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, typeof FIRST_PAGE>) => {
      try {
        return await loadSupportPeople(supportAssignmentId, pageParam, signal);
      } catch (error) {
        if (
          error instanceof Error &&
          isNoAccess(error) &&
          (pageParam === FIRST_PAGE ||
            ("status" in error && error.status === 403))
        ) {
          return null;
        }

        throw error;
      }
    },
    getNextPageParam: (page) =>
      page?.hasMore ? page.people.at(-1)?.personId : undefined,
    gcTime: 0,
    retry: false,
  });

  const noAccess =
    query.data?.pages.includes(null) ||
    (!askingForMore && isNoAccess(query.error));

  const moreDisabled =
    query.isFetching || askingForMore || query.isRefetchError;

  const people: ObservedPerson[] = noAccess
    ? []
    : (query.data?.pages.flatMap(
        (page) =>
          page?.people.map((person) => ({
            ...person,
            observedAt: page.observedAt,
          })) ?? [],
      ) ?? []);

  const askForMore = async () => {
    if (moreDisabled) {
      return false;
    }

    setAskingForMore(true);
    const more = await query.fetchNextPage({ cancelRefetch: false });

    const denied = more.data?.pages.at(-1) === null;

    if (denied) {
      onPageDenied();
      client.setQueryData(supportPeopleQueryKey(supportAssignmentId), {
        pageParams: [FIRST_PAGE],
        pages: [null],
      });
    }

    if (denied || isNoAccess(more.error)) {
      await query.refetch();
    }

    setAskingForMore(false);

    return !denied && !more.isFetchNextPageError;
  };

  return {
    items,
    query,
    people,
    readable: query.data !== undefined && !noAccess,
    noAccess,
    askingForMore,
    moreDisabled,
    showMore: useShowMore(items, people.length, askForMore),
  };
}

type PeopleQuery = ReturnType<typeof usePeople>["query"];

function ReadState({
  query,
  noAccess,
  askingForMore,
}: {
  query: PeopleQuery;
  noAccess: boolean;
  askingForMore: boolean;
}) {
  if (query.isPending) {
    return (
      <div role="status">
        <span className="sr-only">Loading people</span>
        <Skeleton className="h-16 rounded-lg" />
      </div>
    );
  }

  if (noAccess) {
    return (
      <ReadProblem
        title="You can’t see these people"
        description="Your active assignment can’t open this support assignment."
      />
    );
  }

  if (query.isLoadingError) {
    return (
      <ReadProblem
        title="The people couldn’t load"
        description="Check your connection, then use Refresh to try again."
      />
    );
  }

  return query.isRefetchError && !askingForMore ? (
    <ReadProblem
      warning
      title="Couldn’t refresh the people"
      description="This is the last reading. Use Refresh before you change anything."
    />
  ) : null;
}

export function SupportPeople({
  id,
  supportAssignmentId,
  label,
  canManage,
}: {
  id: string;
  supportAssignmentId: string;
  label: string;
  canManage: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [form, setForm] = useState<PersonForm | null>(null);
  const [notice, setNotice] = useState("");

  const discardDetails = () => {
    setForm(null);
    setNotice("");
  };

  const {
    items,
    query,
    people,
    readable,
    noAccess,
    askingForMore,
    moreDisabled,
    showMore,
  } = usePeople(supportAssignmentId, discardDetails);

  if (noAccess && (form || notice)) {
    discardDetails();
  }

  const openForm: OpenForm = (event, next) => {
    if (event.currentTarget instanceof HTMLElement) {
      opener.current = event.currentTarget;
    }

    setNotice("");
    setForm(next);
  };

  const cancel = () => {
    setForm(null);
    requestAnimationFrame(() =>
      (opener.current?.isConnected
        ? opener.current
        : addButton.current
      )?.focus(),
    );
  };

  const saved = (words: string) => {
    setForm(null);
    setNotice(words);
    heading.current?.focus();
  };

  return (
    <section
      id={id}
      aria-labelledby={headingId}
      aria-busy={query.isPending}
      className="flex min-w-0 basis-full flex-col gap-4 border-t pt-4"
    >
      <div className="flex flex-col gap-1">
        <h3
          ref={heading}
          id={headingId}
          tabIndex={-1}
          className="text-base font-medium"
        >
          People & access for {label}
        </h3>
        <p className="max-w-prose text-muted-foreground">
          Taking part and being able to look are two separate answers. Changing
          one never changes the other.
        </p>
        <p role="status">{readable ? notice : null}</p>
      </div>
      <ReadState
        query={query}
        noAccess={noAccess}
        askingForMore={askingForMore}
      />
      {readable && canManage && !form ? (
        <Button
          ref={addButton}
          size="sm"
          className="self-start"
          disabled={query.isRefetchError}
          focusableWhenDisabled
          onClick={(event) => openForm(event, { kind: "add" })}
        >
          <UserPlus aria-hidden="true" />
          Add a person
        </Button>
      ) : null}
      {readable && canManage && form ? (
        <SupportPersonForm
          key={form.kind}
          form={form}
          supportAssignmentId={supportAssignmentId}
          readFailed={query.isRefetchError}
          listed={people}
          onSaved={saved}
          onCancel={cancel}
          onWithdraw={setForm}
        />
      ) : null}
      {readable && !canManage ? (
        <p className="text-muted-foreground">
          Finance staff add people and give access.
        </p>
      ) : null}
      {readable && people.length === 0 && !form ? (
        <p className="text-muted-foreground">Nobody has been added yet</p>
      ) : null}
      {readable && people.length > 0 ? (
        <ItemGroup ref={items} aria-labelledby={headingId} className="gap-2">
          {people.map((person) => (
            <PersonItem key={person.personId} person={person}>
              {canManage ? (
                <PersonActions
                  person={person}
                  disabled={form !== null || query.isRefetchError}
                  onOpen={openForm}
                />
              ) : null}
              <PersonUpdates
                supportAssignmentId={supportAssignmentId}
                person={person}
                canManage={canManage}
                disabled={form !== null || query.isRefetchError}
              />
            </PersonItem>
          ))}
        </ItemGroup>
      ) : null}
      {query.isFetchNextPageError && !askingForMore && !noAccess ? (
        <ReadProblem
          title="More people couldn’t load"
          description="Check your connection, then use Show more people to try again."
        />
      ) : null}
      {readable && query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={moreDisabled}
          focusableWhenDisabled
          onClick={() => runDetached(showMore())}
        >
          Show more people
        </Button>
      ) : null}
    </section>
  );
}
