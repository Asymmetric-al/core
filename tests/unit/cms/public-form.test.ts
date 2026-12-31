import type { FormQuestion } from "@asym/lib/cms/public-form";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  formPreview,
  formProblem,
  newPublicForm,
  publicFormDefinition,
  validatePublicFormAnswers,
} from "@asym/lib/cms/public-form";

const inquiry = newPublicForm("general_inquiry");
const resource = newPublicForm("resource_request");
const answers = { email: "Sam+1@example.org", message: "Hello" };

const short = (): FormQuestion => ({
  id: randomUUID(),
  type: "short",
  label: "Where?",
  help: "",
  required: false,
});

describe("Questions for a website form", () => {
  it("keeps purpose, fixed fields, requiredness and answer meanings under the catalogue's control", () => {
    expect(publicFormDefinition.parse(inquiry)).toEqual(inquiry);
    expect(publicFormDefinition.parse(resource)).toEqual(resource);

    for (const change of [
      { purpose: "donation" },
      { version: 2 },
      { recipients: [] },
      { confirmation: "{{name}}" },
      { introduction: "<img src=x>" },
      { questions: inquiry.questions.slice(1) },
      { questions: inquiry.questions.map((q) => ({ ...q, required: false })) },
      { questions: [...inquiry.questions, { ...short(), type: "file" }] },
      { questions: [...inquiry.questions, { ...short(), condition: true }] },
    ]) {
      expect(
        publicFormDefinition.safeParse({ ...inquiry, ...change }).success,
      ).toBe(false);
    }
  });

  it("allows five additional questions and keeps identities when choices are edited or reordered", () => {
    const first = { id: randomUUID(), label: "Book" };
    const second = { id: randomUUID(), label: "Map" };

    const questions = resource.questions.map((q) =>
      q.id === "resource"
        ? {
            ...q,
            type: "single",
            choices: [second, { ...first, label: "Booklet" }],
          }
        : q,
    );

    questions.push(...Array.from({ length: 5 }, short));
    const parsed = publicFormDefinition.parse({ ...resource, questions });
    const input = { email: answers.email, name: "Sam", resource: first.id };

    expect(validatePublicFormAnswers(parsed, input)).toEqual({});
    expect(
      validatePublicFormAnswers(parsed, { ...input, resource: "Booklet" }),
    ).toHaveProperty("resource");
    expect(
      publicFormDefinition.safeParse({
        ...resource,
        questions: [...questions, short()],
      }).success,
    ).toBe(false);
  });

  it("counts line endings, four-byte letters and combining marks without silently changing the input", () => {
    const name = "e\u0301".repeat(100);
    const message = "🌿\r\n".repeat(5000);

    expect(
      validatePublicFormAnswers(inquiry, { ...answers, name, message }),
    ).toEqual({});
    expect(
      validatePublicFormAnswers(inquiry, {
        ...answers,
        name: `${name}a`,
        message: `${message}a`,
      }),
    ).toMatchObject({
      name: "Use up to 200 characters.",
      message: "Use up to 10000 characters.",
    });
    expect(
      validatePublicFormAnswers(inquiry, { ...answers, message: " \r\n " }),
    ).toHaveProperty("message");
    expect(
      validatePublicFormAnswers(inquiry, { ...answers, recipient: "admin" }),
    ).toHaveProperty("form");
  });

  it.each([
    " Sam@example.org",
    "a@b.org,c@d.org",
    "a@b.org\n",
    "a <a@b.org>",
    "a..b@example.org",
    "@example.org",
  ])("refuses %s instead of correcting it", (email) => {
    expect(
      validatePublicFormAnswers(inquiry, { ...answers, email }),
    ).toHaveProperty("email");
  });
});

describe("Website form boundaries", () => {
  it.each<[string, object, string]>([
    [
      "an empty send button",
      { submitLabel: " " },
      "Send button: Write something here.",
    ],
    [
      "a message that is too long",
      { confirmation: "x".repeat(501) },
      "Message after sending: Use up to 500 characters.",
    ],
    [
      "signs in a question",
      { questions: [...inquiry.questions, { ...short(), label: "Age < 18?" }] },
      "Question 4: Leave out these signs: < > {{ }}.",
    ],
    [
      "signs in the help of a question",
      { questions: [{ ...inquiry.questions[0], help: "Hi {{name}}" }] },
      "Question 1, help: Leave out these signs: < > {{ }}.",
    ],
    [
      "an empty choice",
      {
        questions: [
          ...inquiry.questions,
          {
            ...short(),
            type: "single",
            choices: [
              { id: randomUUID(), label: "Yes" },
              { id: randomUUID(), label: "" },
            ],
          },
        ],
      },
      "Question 4, choice 2: Write something here.",
    ],
    [
      "two choices with the same wording",
      {
        questions: [
          ...inquiry.questions,
          {
            ...short(),
            type: "single",
            choices: [
              { id: randomUUID(), label: "Yes" },
              { id: randomUUID(), label: "Yes" },
            ],
          },
        ],
      },
      "Question 4: Give each question and choice its own place and wording.",
    ],
    [
      "a form this app can't read",
      { version: 2 },
      "Check the questions and wording for this form.",
    ],
  ])("names the place and the reason for %s", (_name, change, message) => {
    const definition = { ...inquiry, ...change };
    const own = publicFormDefinition.safeParse(definition);
    const saved = formPreview.safeParse({ title: "Contact", definition });

    expect(own.error && formProblem(own.error)).toBe(message);
    expect(saved.error && formProblem(saved.error)).toBe(message);
  });

  it.each([
    ["introduction", 1000],
    ["submitLabel", 60],
    ["confirmation", 500],
  ] as const)("limits %s in code points", (key, size) => {
    const wording = "🌱".repeat(size);
    expect(
      publicFormDefinition.safeParse({ ...inquiry, [key]: wording }).success,
    ).toBe(true);
    expect(
      publicFormDefinition.safeParse({ ...inquiry, [key]: `${wording}x` })
        .success,
    ).toBe(false);
  });

  it("checks the form title, labels, help, question and choice identities and choice counts", () => {
    const title = "🌱".repeat(200);
    const help = "x".repeat(500);
    expect(formPreview.safeParse({ title, definition: inquiry }).success).toBe(
      true,
    );
    expect(
      formPreview.safeParse({ title: `${title}x`, definition: inquiry })
        .success,
    ).toBe(false);

    const choices = Array.from({ length: 12 }, (_, n) => ({
      id: randomUUID(),
      label: "x".repeat(118) + String(n).padStart(2, "0"),
    }));

    const item = { ...short(), type: "multiple", label: title, help, choices };

    const check = (...items: object[]) =>
      publicFormDefinition.safeParse({
        ...inquiry,
        questions: [...inquiry.questions, ...items],
      }).success;

    expect(check(item)).toBe(true);
    expect(check(item, item)).toBe(false);
    expect(check({ ...item, label: `${title}x` })).toBe(false);
    expect(check({ ...item, help: `${help}x` })).toBe(false);
    expect(check({ ...item, choices: choices.slice(0, 1) })).toBe(false);
    expect(
      check({
        ...item,
        choices: [...choices, { id: randomUUID(), label: "Last" }],
      }),
    ).toBe(false);
    expect(
      check({
        ...item,
        choices: [choices[0], { ...choices[0], label: "Another" }],
      }),
    ).toBe(false);
    expect(
      check({
        ...item,
        choices: [choices[0], { id: randomUUID(), label: "x".repeat(121) }],
      }),
    ).toBe(false);
  });

  it("limits mailbox, local part and domain labels in bytes", () => {
    const local = "é".repeat(32);
    const part = "x".repeat(63);
    const domain = [part, part, "x".repeat(61)].join(".");

    const check = (email: string) =>
      validatePublicFormAnswers(inquiry, { ...answers, email });

    expect(check(`${local}@${domain}`)).toEqual({});
    expect(check(`${local}@${domain}x`)).toHaveProperty("email");
    expect(check(`${local}x@example.org`)).toHaveProperty("email");
    expect(check(`a@${part}x.org`)).toHaveProperty("email");
  });
});
