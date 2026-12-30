export interface Activity {
  id: string;
  type: string;
  date: string | null;
  title: string;
  description?: string;
  amount?: number | null;
  currency: string | null;
  status?: string;
  gift_type?: string;
  note?: string;
}

export interface RecurringDonation {
  id: string;
  amount: number;
  currency: string | null;
  frequency: string;
  status: string;
  start_date: string | null;
  end_date?: string;
  next_payment_date?: string;
  total_paid: number;
  total_expected: number;
  payments_completed: number;
  payments_remaining: number;
}

export interface Address {
  street?: string;
  street2?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface Donor {
  id: string;
  name: string;
  initials: string;
  type: "Person" | "Household" | "Organization" | "Church" | null;
  status: "Active" | "Lapsed" | "New" | "At Risk";
  total_given: number | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
  has_gift_history?: boolean | null;
  updates_removed?: boolean | null;
  frequency: string;
  email: string;
  phone: string;
  mobile?: string;
  work_phone?: string;
  preferred_contact: "email" | "phone" | "text" | null;
  avatar_url?: string;
  location: string;
  address: Address;
  work_address?: Address;
  website?: string;
  legal_name?: string;
  org_type?: string;
  title?: string;
  joined_date: string;
  birthday?: string;
  anniversary?: string;
  notes?: string;
  tags: string[];
  score: number;
  activities: Activity[];
  recurring_donations: RecurringDonation[];
  has_active_pledge: boolean;
  own_partner?: boolean;
  can_edit?: boolean;
  contact_wish?: "no_contact" | "no_email" | null;
  /** True when the row is redacted because the donor is anonymous to this missionary. */
  is_anonymous?: boolean;
}
