import { budgetLimit } from "./capacity-profile";
import { z } from "zod";

import { codePointCount } from "./public-menu";

export const MAX_EXTRA_QUESTIONS = budgetLimit("form.extraQuestions");
export const MAX_FORM_CHOICES = budgetLimit("form.choices");
export const MAX_SHORT_ANSWER = budgetLimit("form.shortAnswerCharacters");
export const MAX_LONG_ANSWER = budgetLimit("form.longAnswerCharacters");

export const FORM_PRIVACY =
  "We’ll use your email to reply. Please leave out passwords, payment details and sensitive information.";

export const MISSING_FORM =
  "This form is missing. Choose another form or remove this section.";

export const DELIVERY_NOTICE =
  "Not connected yet. Visitors can't use this form until messages have a place to arrive. You can prepare and preview it now.";

export const questionTypes = {
  short: "Short text",
  long: "Long text",
  single: "One choice",
  multiple: "Several choices",
  checkbox: "Checkbox",
  date: "Date",
};

export type ExtraQuestionType = keyof typeof questionTypes;

function copyProblem(text: string, limit: number, optional: boolean) {
  if (!optional && text.trim() === "") {
    return "Write something here.";
  }

  if (/[<>]|\{\{|\}\}/u.test(text)) {
    return "Leave out these signs: < > {{ }}.";
  }

  if (/\p{Cs}/u.test(text)) {
    return "One character can't be saved. Type it again.";
  }

  return codePointCount(text) > limit ? `Use up to ${limit} characters.` : null;
}

function copy(limit: number, optional = false) {
  return z.string().superRefine((text, ctx) => {
    const message = copyProblem(text, limit, optional);

    if (message) {
      ctx.addIssue({ code: "custom", message });
    }
  });
}

const choice = z.strictObject({
  id: z.guid(),
  label: copy(budgetLimit("form.choiceCharacters")),
});

const question = z.strictObject({
  id: z.union([z.guid(), z.enum(["email", "message", "name", "resource"])]),
  type: z.enum([
    "email",
    "short",
    "long",
    "single",
    "multiple",
    "checkbox",
    "date",
  ]),
  label: copy(budgetLimit("form.questionCharacters")),
  help: copy(budgetLimit("form.helpCharacters"), true),
  required: z.boolean(),
  choices: z.array(choice).min(2).max(MAX_FORM_CHOICES).optional(),
});

export type FormQuestion = z.infer<typeof question>;

const email: FormQuestion = {
  id: "email",
  type: "email",
  label: "Email for our reply",
  help: "",
  required: true,
};

const name: FormQuestion = {
  id: "name",
  type: "short",
  label: "Name",
  help: "",
  required: false,
};

export const formPurposes = {
  general_inquiry: {
    title: "General inquiry",
    description:
      "Ask for a message and an email address so your team can reply.",
    questions: [
      email,
      {
        id: "message",
        type: "long",
        label: "How can we help?",
        help: "",
        required: true,
      },
      name,
    ],
  },
  resource_request: {
    title: "Resource request",
    description: "Ask people what they would like and how to reach them.",
    questions: [
      email,
      { ...name, required: true },
      {
        id: "resource",
        type: "short",
        label: "What would you like?",
        help: "",
        required: true,
      },
    ],
  },
} satisfies Record<
  string,
  { title: string; description: string; questions: FormQuestion[] }
>;

export type FormPurpose = keyof typeof formPurposes;

export const publicFormDefinition = z
  .strictObject({
    purpose: z.enum(["general_inquiry", "resource_request"]),
    version: z.literal(1),
    introduction: copy(budgetLimit("form.introductionCharacters"), true),
    questions: z
      .array(question)
      .min(3)
      .max(3 + MAX_EXTRA_QUESTIONS),
    submitLabel: copy(budgetLimit("form.buttonCharacters")),
    confirmation: copy(budgetLimit("form.confirmationCharacters")),
  })
  .superRefine(({ purpose, questions }, ctx) => {
    const ids = new Set<string>();

    for (const [index, item] of questions.entries()) {
      const choices = item.choices ?? [];
      const selects = item.type === "single" || item.type === "multiple";

      if (
        ids.has(item.id) ||
        selects !== Boolean(item.choices) ||
        new Set(choices.map((option) => option.id)).size !== choices.length ||
        new Set(choices.map((option) => option.label.trim())).size !==
          choices.length ||
        (item.type === "email" && item.id !== "email")
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["questions", index],
          message: "Give each question and choice its own place and wording.",
        });
      }

      ids.add(item.id);
    }

    for (const fixed of formPurposes[purpose].questions) {
      const match = questions.find((item) => item.id === fixed.id);

      if (
        !match ||
        match.required !== fixed.required ||
        (match.type !== fixed.type &&
          !(fixed.id === "resource" && match.type === "single"))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["questions"],
          message: `Keep the original question for “${fixed.label}”.`,
        });
      }
    }

    if (ids.has(purpose === "general_inquiry" ? "resource" : "message")) {
      ctx.addIssue({
        code: "custom",
        path: ["questions"],
        message: "Choose questions for this purpose.",
      });
    }
  });

export type PublicFormDefinition = z.infer<typeof publicFormDefinition>;

export function newPublicForm(purpose: FormPurpose): PublicFormDefinition {
  return {
    purpose,
    version: 1,
    introduction: "",
    questions: formPurposes[purpose].questions.map((item) => ({ ...item })),
    submitLabel:
      purpose === "general_inquiry" ? "Send message" : "Request resource",
    confirmation: "Thank you for getting in touch.",
  };
}

export const formPreview = z.object({
  title: copy(budgetLimit("form.titleCharacters")),
  definition: publicFormDefinition,
});

const wordingPlace = z.union([
  z
    .tuple([z.literal("questions"), z.number(), z.literal("help")])
    .transform(([, index]) => `Question ${index + 1}, help: `),
  z
    .tuple([
      z.literal("questions"),
      z.number(),
      z.literal("choices"),
      z.number(),
    ])
    .rest(z.string())
    .transform(
      ([, index, , choiceIndex]) =>
        `Question ${index + 1}, choice ${choiceIndex + 1}: `,
    ),
  z
    .tuple([z.literal("questions"), z.number()])
    .rest(z.literal("label"))
    .transform(([, index]) => `Question ${index + 1}: `),
  z.tuple([z.literal("introduction")]).transform(() => "Introduction: "),
  z.tuple([z.literal("submitLabel")]).transform(() => "Send button: "),
  z
    .tuple([z.literal("confirmation")])
    .transform(() => "Message after sending: "),
]);

export function formProblem(error: z.ZodError) {
  const [issue] = error.issues;

  if (issue?.code !== "custom") {
    return "Check the questions and wording for this form.";
  }

  const place = wordingPlace.safeParse(
    issue.path[0] === "definition" ? issue.path.slice(1) : issue.path,
  );

  return `${place.success ? place.data : ""}${issue.message}`;
}

export type FormAnswers = Record<string, string | string[] | boolean>;

export type FormErrors = Record<string, string>;

function mailbox(value: string) {
  const [local, domain, ...more] = value.split("@");
  const bytes = new TextEncoder();

  return Boolean(
    local &&
    domain &&
    more.length === 0 &&
    bytes.encode(value).length <= 254 &&
    bytes.encode(local).length <= 64 &&
    value.normalize("NFKC") === value &&
    !/[\s\p{Cc}\p{Cf}\p{Cs}。<>()[\]\\,;:"]/u.test(value) &&
    !/^\.|\.\.|\.$/.test(local) &&
    domain.includes(".") &&
    domain
      .split(".")
      .every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)),
  );
}

function answerProblem(
  item: FormQuestion,
  value: FormAnswers[string] | undefined,
) {
  const empty =
    value === undefined ||
    value === "" ||
    (item.type === "multiple" && Array.isArray(value) && value.length === 0) ||
    (item.type === "checkbox" && value === false);

  if (empty) {
    return item.required ? "Answer this question." : null;
  }

  if (item.type === "checkbox") {
    return value === true ? null : "Check this box.";
  }

  if (item.choices) {
    const selected = item.type === "multiple" ? value : [value];

    return Array.isArray(selected) &&
      selected.length === new Set(selected).size &&
      selected.every((id) => item.choices?.some((option) => option.id === id))
      ? null
      : "Choose from the options shown.";
  }

  if (
    Array.isArray(value) ||
    value === true ||
    value === false ||
    !value.trim() ||
    /\p{Cs}/u.test(value)
  ) {
    return "Enter an answer.";
  }

  if (item.type === "email") {
    return mailbox(value)
      ? null
      : "Enter one email address, like sam@example.org.";
  }

  if (item.type === "date") {
    return z.iso.date().safeParse(value).success ? null : "Enter a date.";
  }

  const limit = item.type === "long" ? MAX_LONG_ANSWER : MAX_SHORT_ANSWER;
  const normalized = value.replaceAll(/\r\n?/g, "\n");

  if (item.type === "short" && normalized.includes("\n")) {
    return "Use one line.";
  }

  return codePointCount(normalized) > limit
    ? `Use up to ${limit} characters.`
    : null;
}

export function validatePublicFormAnswers(
  definition: PublicFormDefinition,
  answers: FormAnswers,
) {
  const errors: FormErrors = {};

  if (
    Object.keys(answers).some(
      (key) => !definition.questions.some((item) => item.id === key),
    )
  ) {
    errors.form = "Check the questions on this form.";
  }

  for (const item of definition.questions) {
    const message = answerProblem(item, answers[item.id]);

    if (message) {
      errors[item.id] = message;
    }
  }

  return errors;
}
