export type Category =
  "General" | "Financials" | "Donations" | "Partners" | "Account";

export interface FAQItem {
  question: string;
  answer: string;
  category: Category;
}

export const FAQ_DATA: FAQItem[] = [
  {
    category: "Financials",
    question: "How much of my donation actually goes to the field?",
    answer:
      "The Financials page uses a sample budget with 85% allocated to program services. For a particular gift, review its designation at checkout and ask the organization how it applies fees and support costs.",
  },
  {
    category: "Financials",
    question: "How do you ensure financial accountability?",
    answer:
      "The Financials page describes the demo organization’s sample budget. Ask the organization for its current financial reports or audited accounts.",
  },
  {
    category: "Financials",
    question: "Are my donations tax-deductible?",
    answer:
      "Eligibility depends on the gift and its issuing organization. In Giving history, look for an available receipt beside a paid gift. Ask the organization about documentation for your gift.",
  },
  {
    category: "Donations",
    question: "Can I designate my gift to a specific project?",
    answer:
      "Choose a missionary or fund that is available at checkout. Review the designation, amount and schedule before confirming.",
  },
  {
    category: "Donations",
    question: "Do you accept stock or cryptocurrency?",
    answer:
      "Ways to give lists the methods available online. Ask the organization for its current instructions before transferring stock or cryptocurrency.",
  },
  {
    category: "Donations",
    question: "Can I set up a recurring monthly donation?",
    answer:
      "Choose a missionary and select the monthly option when it is available. Review the amount, frequency and payment method at checkout.",
  },
  {
    category: "Donations",
    question: "What happens if a project is fully funded?",
    answer:
      "Ask the organization how it handles gifts to a funded project before confirming your designation.",
  },
  {
    category: "Partners",
    question: "How do you vet your field partners?",
    answer:
      "Profiles in this directory are samples. Ask the organization about its screening process before supporting a partner.",
  },
  {
    category: "Partners",
    question: "Do field workers receive 100% of the funds raised for them?",
    answer:
      "Check the designation at checkout. Ask the organization which fees or program costs apply to that designation.",
  },
  {
    category: "Partners",
    question: "Can I communicate directly with the people I support?",
    answer:
      "Open Updates in the donor portal to read messages shared by the missionaries you support. An organization can tell you how to reach a particular worker.",
  },
  {
    category: "Account",
    question: "How do I update my credit card information?",
    answer:
      "Open Payment methods in the donor portal to see the methods linked to your account and the available management options.",
  },
  {
    category: "Account",
    question: "Where can I find my year-end tax statement?",
    answer:
      "Giving history offers available receipts and a yearly activity download. Ask the organization for any official tax document you need.",
  },
  {
    category: "Account",
    question: "How do I cancel my monthly pledge?",
    answer:
      "Open Recurring gifts in the donor portal to review the gift’s schedule and status. Contact the organization about changing or stopping it.",
  },
];
