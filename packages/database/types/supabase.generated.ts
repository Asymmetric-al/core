export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      account_claim_requests: {
        Row: {
          created_at: string;
          donor_email_at_issue: string | null;
          donor_email_revision_at_issue: number | null;
          donor_id: string | null;
          email: string;
          email_normalized: string | null;
          id: string;
          match_confidence: string | null;
          match_type: string | null;
          reason: string | null;
          requested_by: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          status: string;
          tenant_id: string;
          token_expires_at: string | null;
          token_redeemed_at: string | null;
          token_sha256: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          donor_email_at_issue?: string | null;
          donor_email_revision_at_issue?: number | null;
          donor_id?: string | null;
          email: string;
          email_normalized?: never;
          id?: string;
          match_confidence?: string | null;
          match_type?: string | null;
          reason?: string | null;
          requested_by?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          status?: string;
          tenant_id: string;
          token_expires_at?: string | null;
          token_redeemed_at?: string | null;
          token_sha256?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          donor_email_at_issue?: string | null;
          donor_email_revision_at_issue?: number | null;
          donor_id?: string | null;
          email?: string;
          email_normalized?: never;
          id?: string;
          match_confidence?: string | null;
          match_type?: string | null;
          reason?: string | null;
          requested_by?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          status?: string;
          tenant_id?: string;
          token_expires_at?: string | null;
          token_redeemed_at?: string | null;
          token_sha256?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "account_claim_requests_donor_same_tenant_fk";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "account_claim_requests_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      account_links: {
        Row: {
          created_at: string;
          id: string;
          linked_via: string;
          party_id: string;
          tenant_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          linked_via: string;
          party_id: string;
          tenant_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          linked_via?: string;
          party_id?: string;
          tenant_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "account_links_party_same_tenant_fk";
            columns: ["tenant_id", "party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "account_links_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      accounting_roots: {
        Row: {
          legal_entity_id: string;
          revision: number;
          start_command_id: string;
          started_at: string;
          started_by: string;
          started_by_assignment_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          legal_entity_id: string;
          revision?: number;
          start_command_id: string;
          started_at?: string;
          started_by: string;
          started_by_assignment_id: string;
          tenant_id: string;
        };
        Update: {
          legal_entity_id?: string;
          revision?: number;
          start_command_id?: string;
          started_at?: string;
          started_by?: string;
          started_by_assignment_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "accounting_roots_legal_entity_same_tenant_fk";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: true;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "accounting_roots_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      assets: {
        Row: {
          created_at: string | null;
          format: string | null;
          height: number | null;
          id: string;
          metadata: Json | null;
          public_id: string;
          purpose: string | null;
          resource_type: string | null;
          secure_url: string;
          tenant_id: string | null;
          updated_at: string | null;
          user_id: string | null;
          width: number | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          format?: string | null;
          height?: number | null;
          id?: string;
          metadata?: Json | null;
          public_id: string;
          purpose?: string | null;
          resource_type?: string | null;
          secure_url: string;
          tenant_id?: string | null;
          updated_at?: string | null;
          user_id?: string | null;
          width?: number | null;
        };
        Update: {
          created_at?: string | null;
          format?: string | null;
          height?: number | null;
          id?: string;
          metadata?: Json | null;
          public_id?: string;
          purpose?: string | null;
          resource_type?: string | null;
          secure_url?: string;
          tenant_id?: string | null;
          updated_at?: string | null;
          user_id?: string | null;
          width?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "assets_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      audit_logs: {
        Row: {
          acted_by_agent: string | null;
          action: string;
          created_at: string | null;
          details: Json | null;
          human_owner_id: string | null;
          id: string;
          ip_address: string | null;
          resource_id: string | null;
          resource_type: string;
          tenant_id: string | null;
          token_id: string | null;
          user_agent: string | null;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          acted_by_agent?: string | null;
          action: string;
          created_at?: string | null;
          details?: Json | null;
          human_owner_id?: string | null;
          id?: string;
          ip_address?: string | null;
          resource_id?: string | null;
          resource_type: string;
          tenant_id?: string | null;
          token_id?: string | null;
          user_agent?: string | null;
          user_id?: string | null;
        };
        Update: {
          acted_by_agent?: string | null;
          action?: string;
          created_at?: string | null;
          details?: Json | null;
          human_owner_id?: string | null;
          id?: string;
          ip_address?: string | null;
          resource_id?: string | null;
          resource_type?: string;
          tenant_id?: string | null;
          token_id?: string | null;
          user_agent?: string | null;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "audit_logs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      campaigns: {
        Row: {
          audience_filter: NonNullable<Json>;
          channel: string;
          created_at: string;
          created_by: string | null;
          creator_donor_id: string;
          currency: string;
          current_amount: number;
          end_date: string | null;
          goal_amount: number;
          id: string;
          metadata: NonNullable<Json>;
          missionary_id: string;
          scheduled_for: string | null;
          sent_at: string | null;
          share_url: string | null;
          slug: string | null;
          start_date: string | null;
          status: string;
          story: string | null;
          tenant_id: string;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          audience_filter?: NonNullable<Json>;
          channel?: string;
          created_at?: string;
          created_by?: string | null;
          creator_donor_id: string;
          currency?: string;
          current_amount?: number;
          end_date?: string | null;
          goal_amount?: number;
          id?: string;
          metadata?: NonNullable<Json>;
          missionary_id: string;
          scheduled_for?: string | null;
          sent_at?: string | null;
          share_url?: string | null;
          slug?: string | null;
          start_date?: string | null;
          status?: string;
          story?: string | null;
          tenant_id: string;
          title: string;
          updated_at?: string;
        };
        Update: {
          audience_filter?: NonNullable<Json>;
          channel?: string;
          created_at?: string;
          created_by?: string | null;
          creator_donor_id?: string;
          currency?: string;
          current_amount?: number;
          end_date?: string | null;
          goal_amount?: number;
          id?: string;
          metadata?: NonNullable<Json>;
          missionary_id?: string;
          scheduled_for?: string | null;
          sent_at?: string | null;
          share_url?: string | null;
          slug?: string | null;
          start_date?: string | null;
          status?: string;
          story?: string | null;
          tenant_id?: string;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "campaigns_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_creator_donor_id_fkey";
            columns: ["creator_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_currency_iso_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "campaigns_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      communication_event_relations: {
        Row: {
          created_at: string;
          event_id: string;
          related_id: string;
          related_type: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          event_id: string;
          related_id: string;
          related_type: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          event_id?: string;
          related_id?: string;
          related_type?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "communication_event_relations_tenant_id_event_id_fkey";
            columns: ["tenant_id", "event_id"];
            isOneToOne: false;
            referencedRelation: "communication_events";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "communication_event_relations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      communication_events: {
        Row: {
          actor_kind: string;
          actor_user_id: string | null;
          channel: string;
          complained_at: string | null;
          consent_snapshot: Json | null;
          correlation_id: string;
          created_at: string;
          delivery_conflict: string | null;
          delivery_conflict_at: string | null;
          direction: string;
          email_send_log_id: string | null;
          id: string;
          idempotency_key: string;
          kind: string;
          occurred_at: string;
          reason: string | null;
          recipient_conversation_id: string | null;
          recipient_kind: string;
          recipient_party_id: string | null;
          recipient_user_id: string | null;
          rendered_locale: string | null;
          retention_class: string;
          scope_kind: string;
          scope_owner_id: string;
          site_id: string | null;
          status: string;
          support_message_id: string | null;
          tenant_id: string;
          updated_at: string;
          visibility: string;
        };
        ComputedFields: never;
        Insert: {
          actor_kind: string;
          actor_user_id?: string | null;
          channel: string;
          complained_at?: string | null;
          consent_snapshot?: Json | null;
          correlation_id?: string;
          created_at?: string;
          delivery_conflict?: string | null;
          delivery_conflict_at?: string | null;
          direction: string;
          email_send_log_id?: string | null;
          id?: string;
          idempotency_key: string;
          kind: string;
          occurred_at: string;
          reason?: string | null;
          recipient_conversation_id?: string | null;
          recipient_kind: string;
          recipient_party_id?: string | null;
          recipient_user_id?: string | null;
          rendered_locale?: string | null;
          retention_class: string;
          scope_kind?: string;
          scope_owner_id?: never;
          site_id?: string | null;
          status: string;
          support_message_id?: string | null;
          tenant_id: string;
          updated_at?: string;
          visibility?: string;
        };
        Update: {
          actor_kind?: string;
          actor_user_id?: string | null;
          channel?: string;
          complained_at?: string | null;
          consent_snapshot?: Json | null;
          correlation_id?: string;
          created_at?: string;
          delivery_conflict?: string | null;
          delivery_conflict_at?: string | null;
          direction?: string;
          email_send_log_id?: string | null;
          id?: string;
          idempotency_key?: string;
          kind?: string;
          occurred_at?: string;
          reason?: string | null;
          recipient_conversation_id?: string | null;
          recipient_kind?: string;
          recipient_party_id?: string | null;
          recipient_user_id?: string | null;
          rendered_locale?: string | null;
          retention_class?: string;
          scope_kind?: string;
          scope_owner_id?: never;
          site_id?: string | null;
          status?: string;
          support_message_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
          visibility?: string;
        };
        Relationships: [
          {
            foreignKeyName: "communication_events_tenant_id_email_send_log_id_fkey";
            columns: ["tenant_id", "email_send_log_id"];
            isOneToOne: false;
            referencedRelation: "email_send_logs";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "communication_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "communication_events_tenant_id_recipient_conversation_id_fkey";
            columns: ["tenant_id", "recipient_conversation_id"];
            isOneToOne: false;
            referencedRelation: "support_conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "communication_events_tenant_id_recipient_party_id_fkey";
            columns: ["tenant_id", "recipient_party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "communication_events_tenant_id_site_id_fkey";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "communication_events_tenant_id_support_message_id_fkey";
            columns: ["tenant_id", "support_message_id"];
            isOneToOne: false;
            referencedRelation: "support_messages";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      contribution_adjustments: {
        Row: {
          actor_profile_id: string | null;
          adjustment_type: string;
          base_revision: string | null;
          correction_id: string | null;
          created_at: string;
          donation_id: string;
          effective_values: NonNullable<Json>;
          id: string;
          idempotency_key: string | null;
          reason: string;
          receipt_action: string | null;
          receipt_decision: string | null;
          source_surface: string;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_profile_id?: string | null;
          adjustment_type: string;
          base_revision?: string | null;
          correction_id?: string | null;
          created_at?: string;
          donation_id: string;
          effective_values?: NonNullable<Json>;
          id?: string;
          idempotency_key?: string | null;
          reason: string;
          receipt_action?: string | null;
          receipt_decision?: string | null;
          source_surface: string;
          status?: string;
          tenant_id: string;
        };
        Update: {
          actor_profile_id?: string | null;
          adjustment_type?: string;
          base_revision?: string | null;
          correction_id?: string | null;
          created_at?: string;
          donation_id?: string;
          effective_values?: NonNullable<Json>;
          id?: string;
          idempotency_key?: string | null;
          reason?: string;
          receipt_action?: string | null;
          receipt_decision?: string | null;
          source_surface?: string;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_adjustments_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_adjustments_correction_id_fkey";
            columns: ["correction_id"];
            isOneToOne: false;
            referencedRelation: "contribution_corrections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_adjustments_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_adjustments_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_approval_notification_preferences: {
        Row: {
          created_at: string;
          email_enabled: boolean;
          id: string;
          in_app_enabled: boolean;
          profile_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email_enabled?: boolean;
          id?: string;
          in_app_enabled?: boolean;
          profile_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          email_enabled?: boolean;
          id?: string;
          in_app_enabled?: boolean;
          profile_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_approval_notification_preferences_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_approval_notification_preferences_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_approval_notification_settings: {
        Row: {
          create_approval_task: boolean;
          created_at: string;
          email_enabled: boolean;
          in_app_enabled: boolean;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          create_approval_task?: boolean;
          created_at?: string;
          email_enabled?: boolean;
          in_app_enabled?: boolean;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          create_approval_task?: boolean;
          created_at?: string;
          email_enabled?: boolean;
          in_app_enabled?: boolean;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_approval_notification_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_approval_notification_settings_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_approval_notifications: {
        Row: {
          channel: string;
          correction_request_id: string;
          created_at: string;
          dedupe_key: string;
          id: string;
          kind: string;
          payload: NonNullable<Json>;
          recipient_profile_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          channel: string;
          correction_request_id: string;
          created_at?: string;
          dedupe_key: string;
          id?: string;
          kind: string;
          payload?: NonNullable<Json>;
          recipient_profile_id?: string | null;
          tenant_id: string;
        };
        Update: {
          channel?: string;
          correction_request_id?: string;
          created_at?: string;
          dedupe_key?: string;
          id?: string;
          kind?: string;
          payload?: NonNullable<Json>;
          recipient_profile_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_approval_notifications_correction_request_id_fkey";
            columns: ["correction_request_id"];
            isOneToOne: false;
            referencedRelation: "contribution_correction_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_approval_notifications_recipient_profile_id_fkey";
            columns: ["recipient_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_approval_notifications_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_approval_policies: {
        Row: {
          auto_posting_enabled: boolean;
          auto_posting_updated_at: string | null;
          auto_posting_updated_by: string | null;
          auto_posting_version: number;
          created_at: string;
          escalation_hours: number | null;
          large_gift_threshold_cents: number | null;
          ownership_mode: string;
          reminder_hours: number;
          second_approver_amount_cents: number | null;
          stronger_approval_categories: string[];
          suppressed_gates: string[];
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          auto_posting_enabled?: boolean;
          auto_posting_updated_at?: string | null;
          auto_posting_updated_by?: string | null;
          auto_posting_version?: number;
          created_at?: string;
          escalation_hours?: number | null;
          large_gift_threshold_cents?: number | null;
          ownership_mode?: string;
          reminder_hours?: number;
          second_approver_amount_cents?: number | null;
          stronger_approval_categories?: string[];
          suppressed_gates?: string[];
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          auto_posting_enabled?: boolean;
          auto_posting_updated_at?: string | null;
          auto_posting_updated_by?: string | null;
          auto_posting_version?: number;
          created_at?: string;
          escalation_hours?: number | null;
          large_gift_threshold_cents?: number | null;
          ownership_mode?: string;
          reminder_hours?: number;
          second_approver_amount_cents?: number | null;
          stronger_approval_categories?: string[];
          suppressed_gates?: string[];
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_approval_policies_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_approval_policies_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_correction_requests: {
        Row: {
          action_type: string;
          applied_adjustment_id: string | null;
          approval_task_id: string | null;
          created_at: string;
          decided_at: string | null;
          decided_by_profile_id: string | null;
          decision_reason: string | null;
          donation_id: string | null;
          escalated_at: string | null;
          expected_revision: string | null;
          follow_up_task_id: string | null;
          id: string;
          idempotency_key: string | null;
          last_reminder_at: string | null;
          payload: NonNullable<Json>;
          posted_gift_id: string | null;
          reason: string;
          receipt_delivery_proposal: NonNullable<Json>;
          request_command_id: string | null;
          requested_by_profile_id: string | null;
          requester_assignment_id: string | null;
          source_surface: string;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          action_type: string;
          applied_adjustment_id?: string | null;
          approval_task_id?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decided_by_profile_id?: string | null;
          decision_reason?: string | null;
          donation_id?: string | null;
          escalated_at?: string | null;
          expected_revision?: string | null;
          follow_up_task_id?: string | null;
          id?: string;
          idempotency_key?: string | null;
          last_reminder_at?: string | null;
          payload?: NonNullable<Json>;
          posted_gift_id?: string | null;
          reason: string;
          receipt_delivery_proposal?: NonNullable<Json>;
          request_command_id?: string | null;
          requested_by_profile_id?: string | null;
          requester_assignment_id?: string | null;
          source_surface: string;
          status?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          action_type?: string;
          applied_adjustment_id?: string | null;
          approval_task_id?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decided_by_profile_id?: string | null;
          decision_reason?: string | null;
          donation_id?: string | null;
          escalated_at?: string | null;
          expected_revision?: string | null;
          follow_up_task_id?: string | null;
          id?: string;
          idempotency_key?: string | null;
          last_reminder_at?: string | null;
          payload?: NonNullable<Json>;
          posted_gift_id?: string | null;
          reason?: string;
          receipt_delivery_proposal?: NonNullable<Json>;
          request_command_id?: string | null;
          requested_by_profile_id?: string | null;
          requester_assignment_id?: string | null;
          source_surface?: string;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_change_posted_gift_fk";
            columns: ["tenant_id", "posted_gift_id"];
            isOneToOne: false;
            referencedRelation: "posted_gifts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_correction_requests_applied_adjustment_id_fkey";
            columns: ["applied_adjustment_id"];
            isOneToOne: false;
            referencedRelation: "contribution_adjustments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_correction_requests_approval_task_id_fkey";
            columns: ["approval_task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_correction_requests_decided_by_profile_id_fkey";
            columns: ["decided_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_correction_requests_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_correction_requests_follow_up_task_id_fkey";
            columns: ["follow_up_task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_correction_requests_requested_by_profile_id_fkey";
            columns: ["requested_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_correction_requests_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_corrections: {
        Row: {
          actor_profile_id: string | null;
          after_summary: NonNullable<Json>;
          applied_at: string | null;
          audit_event_id: string | null;
          before_summary: NonNullable<Json>;
          correction_type: string;
          created_at: string;
          donation_id: string;
          donor_visible_effect: NonNullable<Json>;
          failed_at: string | null;
          id: string;
          provider_outcome: NonNullable<Json>;
          reason: string;
          receipt_effect: NonNullable<Json>;
          source_surface: string;
          staged_gift_id: string | null;
          statement_effect: NonNullable<Json>;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_profile_id?: string | null;
          after_summary?: NonNullable<Json>;
          applied_at?: string | null;
          audit_event_id?: string | null;
          before_summary?: NonNullable<Json>;
          correction_type: string;
          created_at?: string;
          donation_id: string;
          donor_visible_effect?: NonNullable<Json>;
          failed_at?: string | null;
          id?: string;
          provider_outcome?: NonNullable<Json>;
          reason: string;
          receipt_effect?: NonNullable<Json>;
          source_surface: string;
          staged_gift_id?: string | null;
          statement_effect?: NonNullable<Json>;
          status?: string;
          tenant_id: string;
        };
        Update: {
          actor_profile_id?: string | null;
          after_summary?: NonNullable<Json>;
          applied_at?: string | null;
          audit_event_id?: string | null;
          before_summary?: NonNullable<Json>;
          correction_type?: string;
          created_at?: string;
          donation_id?: string;
          donor_visible_effect?: NonNullable<Json>;
          failed_at?: string | null;
          id?: string;
          provider_outcome?: NonNullable<Json>;
          reason?: string;
          receipt_effect?: NonNullable<Json>;
          source_surface?: string;
          staged_gift_id?: string | null;
          statement_effect?: NonNullable<Json>;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_corrections_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_corrections_audit_event_id_fkey";
            columns: ["audit_event_id"];
            isOneToOne: false;
            referencedRelation: "contribution_operation_audit_events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_corrections_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_corrections_staged_gift_id_fkey";
            columns: ["staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_corrections_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_dating_facts: {
        Row: {
          corrected_by_assignment_id: string | null;
          corrected_by_user_id: string | null;
          correction_reason: string | null;
          currency: string;
          delivery_basis: string;
          evidence_ref: string | null;
          gift_date: string;
          gift_method: string | null;
          id: string;
          idempotency_key: string;
          legal_entity_id: string;
          policy_digest: string | null;
          policy_identity: string | null;
          policy_version: number | null;
          posted_gift_id: string;
          resolved_at: string;
          revision: number;
          settlement_at: string | null;
          source_digest: string;
          supersedes_dating_fact_id: string | null;
          tax_year: number;
          tenant_id: string;
          time_zone: string | null;
        };
        ComputedFields: never;
        Insert: {
          corrected_by_assignment_id?: string | null;
          corrected_by_user_id?: string | null;
          correction_reason?: string | null;
          currency: string;
          delivery_basis: string;
          evidence_ref?: string | null;
          gift_date: string;
          gift_method?: string | null;
          id?: string;
          idempotency_key: string;
          legal_entity_id: string;
          policy_digest?: string | null;
          policy_identity?: string | null;
          policy_version?: number | null;
          posted_gift_id: string;
          resolved_at?: string;
          revision?: number;
          settlement_at?: string | null;
          source_digest: string;
          supersedes_dating_fact_id?: string | null;
          tax_year: number;
          tenant_id: string;
          time_zone?: string | null;
        };
        Update: {
          corrected_by_assignment_id?: string | null;
          corrected_by_user_id?: string | null;
          correction_reason?: string | null;
          currency?: string;
          delivery_basis?: string;
          evidence_ref?: string | null;
          gift_date?: string;
          gift_method?: string | null;
          id?: string;
          idempotency_key?: string;
          legal_entity_id?: string;
          policy_digest?: string | null;
          policy_identity?: string | null;
          policy_version?: number | null;
          posted_gift_id?: string;
          resolved_at?: string;
          revision?: number;
          settlement_at?: string | null;
          source_digest?: string;
          supersedes_dating_fact_id?: string | null;
          tax_year?: number;
          tenant_id?: string;
          time_zone?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_dating_facts_gift_fk";
            columns: [
              "tenant_id",
              "posted_gift_id",
              "legal_entity_id",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "posted_gifts";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "currency",
            ];
          },
          {
            foreignKeyName: "contribution_dating_facts_supersedes_fk";
            columns: [
              "tenant_id",
              "posted_gift_id",
              "supersedes_dating_fact_id",
            ];
            isOneToOne: false;
            referencedRelation: "contribution_dating_facts";
            referencedColumns: ["tenant_id", "posted_gift_id", "id"];
          },
          {
            foreignKeyName: "contribution_dating_facts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_notification_events: {
        Row: {
          action_type: string;
          correction_id: string | null;
          created_at: string;
          decision: string;
          email_send_log_id: string | null;
          error_code: string | null;
          error_message: string | null;
          id: string;
          idempotency_key: string;
          operation_audit_event_id: string | null;
          personal_note_present: boolean;
          policy_snapshot: NonNullable<Json>;
          provider_message_id: string | null;
          provider_status: string | null;
          recipient_donor_id: string | null;
          recipient_email: string | null;
          sent_at: string | null;
          suppression_reason: string | null;
          task_ids: string[];
          template_family: string | null;
          template_id: string | null;
          template_variant: string | null;
          template_version: number | null;
          template_version_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          action_type: string;
          correction_id?: string | null;
          created_at?: string;
          decision: string;
          email_send_log_id?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          id?: string;
          idempotency_key: string;
          operation_audit_event_id?: string | null;
          personal_note_present?: boolean;
          policy_snapshot?: NonNullable<Json>;
          provider_message_id?: string | null;
          provider_status?: string | null;
          recipient_donor_id?: string | null;
          recipient_email?: string | null;
          sent_at?: string | null;
          suppression_reason?: string | null;
          task_ids?: string[];
          template_family?: string | null;
          template_id?: string | null;
          template_variant?: string | null;
          template_version?: number | null;
          template_version_id?: string | null;
          tenant_id: string;
        };
        Update: {
          action_type?: string;
          correction_id?: string | null;
          created_at?: string;
          decision?: string;
          email_send_log_id?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          id?: string;
          idempotency_key?: string;
          operation_audit_event_id?: string | null;
          personal_note_present?: boolean;
          policy_snapshot?: NonNullable<Json>;
          provider_message_id?: string | null;
          provider_status?: string | null;
          recipient_donor_id?: string | null;
          recipient_email?: string | null;
          sent_at?: string | null;
          suppression_reason?: string | null;
          task_ids?: string[];
          template_family?: string | null;
          template_id?: string | null;
          template_variant?: string | null;
          template_version?: number | null;
          template_version_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_notification_events_correction_id_fkey";
            columns: ["correction_id"];
            isOneToOne: false;
            referencedRelation: "contribution_corrections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_notification_events_email_send_log_id_fkey";
            columns: ["tenant_id", "email_send_log_id"];
            isOneToOne: false;
            referencedRelation: "email_send_logs";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_notification_events_operation_audit_event_id_fkey";
            columns: ["operation_audit_event_id"];
            isOneToOne: false;
            referencedRelation: "contribution_operation_audit_events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_notification_events_recipient_donor_id_fkey";
            columns: ["recipient_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_notification_events_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "email_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_notification_events_template_version_id_fkey";
            columns: ["template_version_id"];
            isOneToOne: false;
            referencedRelation: "email_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_notification_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_notification_settings: {
        Row: {
          action_type: string;
          created_at: string;
          id: string;
          mode: string;
          suppression_reason_required: boolean;
          task_assignment_mode: string;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          action_type: string;
          created_at?: string;
          id?: string;
          mode?: string;
          suppression_reason_required?: boolean;
          task_assignment_mode?: string;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          action_type?: string;
          created_at?: string;
          id?: string;
          mode?: string;
          suppression_reason_required?: boolean;
          task_assignment_mode?: string;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_notification_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_notification_settings_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_operation_audit_events: {
        Row: {
          actor_profile_id: string | null;
          after_snapshot: NonNullable<Json>;
          before_snapshot: NonNullable<Json>;
          confirmation_label: string | null;
          correction_id: string | null;
          correlation_id: string;
          created_at: string;
          donation_id: string | null;
          donor_id: string | null;
          downstream_effects: NonNullable<Json>;
          id: string;
          operation: string;
          policy_snapshot: NonNullable<Json>;
          provider_outcome: NonNullable<Json>;
          reason: string | null;
          related_batch_id: string | null;
          related_task_ids: string[];
          resource_id: string | null;
          resource_type: string;
          source_surface: string;
          staged_gift_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_profile_id?: string | null;
          after_snapshot?: NonNullable<Json>;
          before_snapshot?: NonNullable<Json>;
          confirmation_label?: string | null;
          correction_id?: string | null;
          correlation_id?: string;
          created_at?: string;
          donation_id?: string | null;
          donor_id?: string | null;
          downstream_effects?: NonNullable<Json>;
          id?: string;
          operation: string;
          policy_snapshot?: NonNullable<Json>;
          provider_outcome?: NonNullable<Json>;
          reason?: string | null;
          related_batch_id?: string | null;
          related_task_ids?: string[];
          resource_id?: string | null;
          resource_type?: string;
          source_surface: string;
          staged_gift_id?: string | null;
          tenant_id: string;
        };
        Update: {
          actor_profile_id?: string | null;
          after_snapshot?: NonNullable<Json>;
          before_snapshot?: NonNullable<Json>;
          confirmation_label?: string | null;
          correction_id?: string | null;
          correlation_id?: string;
          created_at?: string;
          donation_id?: string | null;
          donor_id?: string | null;
          downstream_effects?: NonNullable<Json>;
          id?: string;
          operation?: string;
          policy_snapshot?: NonNullable<Json>;
          provider_outcome?: NonNullable<Json>;
          reason?: string | null;
          related_batch_id?: string | null;
          related_task_ids?: string[];
          resource_id?: string | null;
          resource_type?: string;
          source_surface?: string;
          staged_gift_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_operation_audit_events_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_operation_audit_events_correction_id_fkey";
            columns: ["correction_id"];
            isOneToOne: false;
            referencedRelation: "contribution_corrections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_operation_audit_events_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_operation_audit_events_donor_id_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_operation_audit_events_staged_gift_id_fkey";
            columns: ["staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_operation_audit_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_operation_batch_items: {
        Row: {
          batch_id: string;
          created_at: string;
          donation_id: string | null;
          error_code: string | null;
          error_message: string | null;
          id: string;
          operation_audit_event_id: string | null;
          payload: NonNullable<Json>;
          processed_at: string | null;
          record_index: number;
          resource_id: string | null;
          resource_type: string;
          result: NonNullable<Json>;
          skip_reason: string | null;
          staged_gift_id: string | null;
          status: string;
          task_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          batch_id: string;
          created_at?: string;
          donation_id?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          id?: string;
          operation_audit_event_id?: string | null;
          payload?: NonNullable<Json>;
          processed_at?: string | null;
          record_index?: number;
          resource_id?: string | null;
          resource_type?: string;
          result?: NonNullable<Json>;
          skip_reason?: string | null;
          staged_gift_id?: string | null;
          status?: string;
          task_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          batch_id?: string;
          created_at?: string;
          donation_id?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          id?: string;
          operation_audit_event_id?: string | null;
          payload?: NonNullable<Json>;
          processed_at?: string | null;
          record_index?: number;
          resource_id?: string | null;
          resource_type?: string;
          result?: NonNullable<Json>;
          skip_reason?: string | null;
          staged_gift_id?: string | null;
          status?: string;
          task_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_operation_batch_item_operation_audit_event_id_fkey";
            columns: ["tenant_id", "operation_audit_event_id"];
            isOneToOne: false;
            referencedRelation: "contribution_operation_audit_events";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_operation_batch_items_batch_id_fkey";
            columns: ["tenant_id", "batch_id"];
            isOneToOne: false;
            referencedRelation: "contribution_operation_batches";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_operation_batch_items_donation_id_fkey";
            columns: ["tenant_id", "donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_operation_batch_items_staged_gift_id_fkey";
            columns: ["tenant_id", "staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_operation_batch_items_task_id_fkey";
            columns: ["tenant_id", "task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_operation_batch_items_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_operation_batches: {
        Row: {
          activity_audit_event_id: string | null;
          cancelled_at: string | null;
          confirmation_snapshot: NonNullable<Json>;
          created_at: string;
          created_by_profile_id: string | null;
          execution_mode: string;
          failed_count: number;
          finished_at: string | null;
          follow_up_task_count: number;
          id: string;
          operation: string;
          preview_skipped: boolean;
          preview_snapshot: NonNullable<Json>;
          processed_count: number;
          reason: string | null;
          risk_level: string;
          selection_snapshot: NonNullable<Json>;
          skipped_count: number;
          source_surface: string;
          started_at: string | null;
          status: string;
          succeeded_count: number;
          tenant_id: string;
          total_count: number;
        };
        ComputedFields: never;
        Insert: {
          activity_audit_event_id?: string | null;
          cancelled_at?: string | null;
          confirmation_snapshot?: NonNullable<Json>;
          created_at?: string;
          created_by_profile_id?: string | null;
          execution_mode?: string;
          failed_count?: number;
          finished_at?: string | null;
          follow_up_task_count?: number;
          id?: string;
          operation: string;
          preview_skipped?: boolean;
          preview_snapshot?: NonNullable<Json>;
          processed_count?: number;
          reason?: string | null;
          risk_level?: string;
          selection_snapshot?: NonNullable<Json>;
          skipped_count?: number;
          source_surface?: string;
          started_at?: string | null;
          status?: string;
          succeeded_count?: number;
          tenant_id: string;
          total_count?: number;
        };
        Update: {
          activity_audit_event_id?: string | null;
          cancelled_at?: string | null;
          confirmation_snapshot?: NonNullable<Json>;
          created_at?: string;
          created_by_profile_id?: string | null;
          execution_mode?: string;
          failed_count?: number;
          finished_at?: string | null;
          follow_up_task_count?: number;
          id?: string;
          operation?: string;
          preview_skipped?: boolean;
          preview_snapshot?: NonNullable<Json>;
          processed_count?: number;
          reason?: string | null;
          risk_level?: string;
          selection_snapshot?: NonNullable<Json>;
          skipped_count?: number;
          source_surface?: string;
          started_at?: string | null;
          status?: string;
          succeeded_count?: number;
          tenant_id?: string;
          total_count?: number;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_operation_batches_activity_audit_event_id_fkey";
            columns: ["tenant_id", "activity_audit_event_id"];
            isOneToOne: false;
            referencedRelation: "contribution_operation_audit_events";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contribution_operation_batches_created_by_profile_id_fkey";
            columns: ["created_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_operation_batches_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_operation_prompt_settings: {
        Row: {
          allow_user_reason_prompt_reduction: boolean;
          created_at: string;
          default_reason_mode: string;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          allow_user_reason_prompt_reduction?: boolean;
          created_at?: string;
          default_reason_mode?: string;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          allow_user_reason_prompt_reduction?: boolean;
          created_at?: string;
          default_reason_mode?: string;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_operation_prompt_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_operation_prompt_settings_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_operation_user_preferences: {
        Row: {
          created_at: string;
          id: string;
          profile_id: string;
          reduce_reason_prompts: boolean;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          profile_id: string;
          reduce_reason_prompts?: boolean;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          profile_id?: string;
          reduce_reason_prompts?: boolean;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_operation_user_preferences_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_operation_user_preferences_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_receipt_delivery_policies: {
        Row: {
          allow_defer: boolean;
          created_at: string;
          default_choice: string;
          defer_reason_required: boolean;
          email_capability: string;
          pdf_capability: string;
          require_delivery_action: boolean;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          allow_defer?: boolean;
          created_at?: string;
          default_choice?: string;
          defer_reason_required?: boolean;
          email_capability?: string;
          pdf_capability?: string;
          require_delivery_action?: boolean;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          allow_defer?: boolean;
          created_at?: string;
          default_choice?: string;
          defer_reason_required?: boolean;
          email_capability?: string;
          pdf_capability?: string;
          require_delivery_action?: boolean;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_receipt_delivery_policies_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_receipt_delivery_policies_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_receipt_snapshots: {
        Row: {
          adjustment_id: string | null;
          content: NonNullable<Json>;
          created_at: string;
          donation_id: string;
          id: string;
          kind: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          adjustment_id?: string | null;
          content?: NonNullable<Json>;
          created_at?: string;
          donation_id: string;
          id?: string;
          kind: string;
          tenant_id: string;
        };
        Update: {
          adjustment_id?: string | null;
          content?: NonNullable<Json>;
          created_at?: string;
          donation_id?: string;
          id?: string;
          kind?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_receipt_snapshots_adjustment_id_fkey";
            columns: ["adjustment_id"];
            isOneToOne: false;
            referencedRelation: "contribution_adjustments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_receipt_snapshots_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_receipt_snapshots_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contribution_refund_attempts: {
        Row: {
          claimed_at: string;
          correction_id: string | null;
          created_at: string;
          donation_id: string;
          finalized_at: string | null;
          id: string;
          idempotency_key: string;
          provider_outcome: Json | null;
          provider_reference_id: string | null;
          recovery_context: Json | null;
          requested_amount: number;
          state: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          claimed_at?: string;
          correction_id?: string | null;
          created_at?: string;
          donation_id: string;
          finalized_at?: string | null;
          id?: string;
          idempotency_key: string;
          provider_outcome?: Json | null;
          provider_reference_id?: string | null;
          recovery_context?: Json | null;
          requested_amount: number;
          state?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          claimed_at?: string;
          correction_id?: string | null;
          created_at?: string;
          donation_id?: string;
          finalized_at?: string | null;
          id?: string;
          idempotency_key?: string;
          provider_outcome?: Json | null;
          provider_reference_id?: string | null;
          recovery_context?: Json | null;
          requested_amount?: number;
          state?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contribution_refund_attempts_correction_id_fkey";
            columns: ["correction_id"];
            isOneToOne: false;
            referencedRelation: "contribution_corrections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_refund_attempts_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "contribution_refund_attempts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_audit_events: {
        Row: {
          actor_kind: string;
          actor_profile_id: string | null;
          changed_fields: string[];
          created_at: string;
          id: string;
          left_out: string[];
          operation: string;
          resource_id: string;
          resource_type: string;
          source_surface: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_kind: string;
          actor_profile_id?: string | null;
          changed_fields: string[];
          created_at?: string;
          id?: string;
          left_out?: string[];
          operation: string;
          resource_id: string;
          resource_type: string;
          source_surface: string;
          tenant_id: string;
        };
        Update: {
          actor_kind?: string;
          actor_profile_id?: string | null;
          changed_fields?: string[];
          created_at?: string;
          id?: string;
          left_out?: string[];
          operation?: string;
          resource_id?: string;
          resource_type?: string;
          source_surface?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_audit_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_command_logs: {
        Row: {
          action: string;
          actor_profile_id: string | null;
          actor_user_id: string;
          command_payload: NonNullable<Json>;
          created_at: string;
          error_message: string | null;
          id: string;
          idempotency_key: string | null;
          request_id: string | null;
          resource_id: string | null;
          resource_type: string;
          result_summary: NonNullable<Json>;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_profile_id?: string | null;
          actor_user_id: string;
          command_payload?: NonNullable<Json>;
          created_at?: string;
          error_message?: string | null;
          id?: string;
          idempotency_key?: string | null;
          request_id?: string | null;
          resource_id?: string | null;
          resource_type: string;
          result_summary?: NonNullable<Json>;
          status: string;
          tenant_id: string;
        };
        Update: {
          action?: string;
          actor_profile_id?: string | null;
          actor_user_id?: string;
          command_payload?: NonNullable<Json>;
          created_at?: string;
          error_message?: string | null;
          id?: string;
          idempotency_key?: string | null;
          request_id?: string | null;
          resource_id?: string | null;
          resource_type?: string;
          result_summary?: NonNullable<Json>;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_command_logs_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "crm_command_logs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_notes: {
        Row: {
          author_name: string;
          author_profile_id: string | null;
          body: string;
          created_at: string;
          id: string;
          idempotency_key: string | null;
          linked_record_id: string | null;
          linked_record_label: string | null;
          linked_record_type: string | null;
          tenant_id: string;
          title: string;
          updated_at: string;
          visibility: string;
        };
        ComputedFields: never;
        Insert: {
          author_name?: string;
          author_profile_id?: string | null;
          body: string;
          created_at?: string;
          id?: string;
          idempotency_key?: string | null;
          linked_record_id?: string | null;
          linked_record_label?: string | null;
          linked_record_type?: string | null;
          tenant_id: string;
          title: string;
          updated_at?: string;
          visibility: string;
        };
        Update: {
          author_name?: string;
          author_profile_id?: string | null;
          body?: string;
          created_at?: string;
          id?: string;
          idempotency_key?: string | null;
          linked_record_id?: string | null;
          linked_record_label?: string | null;
          linked_record_type?: string | null;
          tenant_id?: string;
          title?: string;
          updated_at?: string;
          visibility?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_notes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_person_receipts: {
        Row: {
          created_at: string;
          erased_at: string | null;
          identity: string;
          party_id: string | null;
          separation_digest: string | null;
          tenant_id: string;
          values_digest: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          erased_at?: string | null;
          identity: string;
          party_id?: string | null;
          separation_digest?: string | null;
          tenant_id: string;
          values_digest?: string | null;
        };
        Update: {
          created_at?: string;
          erased_at?: string | null;
          identity?: string;
          party_id?: string | null;
          separation_digest?: string | null;
          tenant_id?: string;
          values_digest?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "crm_person_receipts_party_fkey";
            columns: ["tenant_id", "party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "crm_person_receipts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_record_links: {
        Row: {
          asym_entity_id: string;
          asym_entity_type: Database["public"]["Enums"]["crm_link_entity_type"];
          confidence: number;
          created_at: string;
          crm_provider: string;
          id: string;
          last_seen_at: string | null;
          link_status: Database["public"]["Enums"]["crm_link_status"];
          metadata: NonNullable<Json>;
          relationship_type: string;
          tenant_id: string;
          twenty_object_name: string;
          twenty_record_id: string;
          updated_at: string;
          verified_at: string | null;
          verified_by_profile_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          asym_entity_id: string;
          asym_entity_type: Database["public"]["Enums"]["crm_link_entity_type"];
          confidence?: number;
          created_at?: string;
          crm_provider?: string;
          id?: string;
          last_seen_at?: string | null;
          link_status?: Database["public"]["Enums"]["crm_link_status"];
          metadata?: NonNullable<Json>;
          relationship_type?: string;
          tenant_id: string;
          twenty_object_name: string;
          twenty_record_id: string;
          updated_at?: string;
          verified_at?: string | null;
          verified_by_profile_id?: string | null;
        };
        Update: {
          asym_entity_id?: string;
          asym_entity_type?: Database["public"]["Enums"]["crm_link_entity_type"];
          confidence?: number;
          created_at?: string;
          crm_provider?: string;
          id?: string;
          last_seen_at?: string | null;
          link_status?: Database["public"]["Enums"]["crm_link_status"];
          metadata?: NonNullable<Json>;
          relationship_type?: string;
          tenant_id?: string;
          twenty_object_name?: string;
          twenty_record_id?: string;
          updated_at?: string;
          verified_at?: string | null;
          verified_by_profile_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "crm_record_links_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "crm_record_links_verified_by_profile_id_fkey";
            columns: ["verified_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_relationship_types: {
        Row: {
          created_at: string;
          forward_label: string;
          from_party_kinds: string[];
          id: string;
          inverse_label: string;
          is_system: boolean;
          key: string;
          requires_staff_from: boolean;
          role_vocabulary: string[] | null;
          tenant_id: string;
          to_party_kinds: string[];
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          forward_label: string;
          from_party_kinds: string[];
          id?: string;
          inverse_label: string;
          is_system?: boolean;
          key: string;
          requires_staff_from?: boolean;
          role_vocabulary?: string[] | null;
          tenant_id: string;
          to_party_kinds: string[];
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          forward_label?: string;
          from_party_kinds?: string[];
          id?: string;
          inverse_label?: string;
          is_system?: boolean;
          key?: string;
          requires_staff_from?: boolean;
          role_vocabulary?: string[] | null;
          tenant_id?: string;
          to_party_kinds?: string[];
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_relationship_types_tenant_fk";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_relationships: {
        Row: {
          created_at: string;
          ended_at: string | null;
          from_party_id: string;
          id: string;
          is_primary: boolean;
          relationship_role: string | null;
          relationship_type_id: string;
          staff_from: boolean;
          started_at: string;
          tenant_id: string;
          to_party_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          ended_at?: string | null;
          from_party_id: string;
          id?: string;
          is_primary?: boolean;
          relationship_role?: string | null;
          relationship_type_id: string;
          staff_from: boolean;
          started_at?: string;
          tenant_id: string;
          to_party_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          ended_at?: string | null;
          from_party_id?: string;
          id?: string;
          is_primary?: boolean;
          relationship_role?: string | null;
          relationship_type_id?: string;
          staff_from?: boolean;
          started_at?: string;
          tenant_id?: string;
          to_party_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_relationships_from_fk";
            columns: ["tenant_id", "from_party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "crm_relationships_tenant_fk";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "crm_relationships_to_fk";
            columns: ["tenant_id", "to_party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "crm_relationships_type_fk";
            columns: ["tenant_id", "relationship_type_id", "staff_from"];
            isOneToOne: false;
            referencedRelation: "crm_relationship_types";
            referencedColumns: ["tenant_id", "id", "requires_staff_from"];
          },
        ];
      };
      crm_shared_mailboxes: {
        Row: {
          created_at: string;
          email_normalized: string;
          identity: string;
          party_id: string;
          separate_from: string[] | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email_normalized: string;
          identity: string;
          party_id: string;
          separate_from?: string[] | null;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          email_normalized?: string;
          identity?: string;
          party_id?: string;
          separate_from?: string[] | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_shared_mailboxes_party_fkey";
            columns: ["tenant_id", "party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "crm_shared_mailboxes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_table_named_views: {
        Row: {
          created_at: string;
          id: string;
          is_default: boolean;
          is_system: boolean;
          name: string;
          pinned_action_id: string | null;
          position: number | null;
          profile_id: string | null;
          schema_version: number;
          settings: NonNullable<Json>;
          system_key: string | null;
          table_id: string;
          tenant_id: string;
          updated_at: string;
          view_type: string;
          visibility: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          is_default?: boolean;
          is_system?: boolean;
          name: string;
          pinned_action_id?: string | null;
          position?: number | null;
          profile_id?: string | null;
          schema_version?: number;
          settings?: NonNullable<Json>;
          system_key?: string | null;
          table_id: string;
          tenant_id: string;
          updated_at?: string;
          view_type?: string;
          visibility?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          is_default?: boolean;
          is_system?: boolean;
          name?: string;
          pinned_action_id?: string | null;
          position?: number | null;
          profile_id?: string | null;
          schema_version?: number;
          settings?: NonNullable<Json>;
          system_key?: string | null;
          table_id?: string;
          tenant_id?: string;
          updated_at?: string;
          view_type?: string;
          visibility?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_table_named_views_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "crm_table_named_views_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_table_preference_audit_events: {
        Row: {
          actor_profile_id: string | null;
          after_snapshot: NonNullable<Json>;
          before_snapshot: NonNullable<Json>;
          created_at: string;
          id: string;
          scope: string;
          table_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_profile_id?: string | null;
          after_snapshot?: NonNullable<Json>;
          before_snapshot?: NonNullable<Json>;
          created_at?: string;
          id?: string;
          scope?: string;
          table_id: string;
          tenant_id: string;
        };
        Update: {
          actor_profile_id?: string | null;
          after_snapshot?: NonNullable<Json>;
          before_snapshot?: NonNullable<Json>;
          created_at?: string;
          id?: string;
          scope?: string;
          table_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_table_preference_audit_events_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "crm_table_preference_audit_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_table_tenant_defaults: {
        Row: {
          created_at: string;
          id: string;
          pinned_action_id: string | null;
          schema_version: number;
          settings: NonNullable<Json>;
          table_id: string;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          pinned_action_id?: string | null;
          schema_version?: number;
          settings?: NonNullable<Json>;
          table_id: string;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          pinned_action_id?: string | null;
          schema_version?: number;
          settings?: NonNullable<Json>;
          table_id?: string;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "crm_table_tenant_defaults_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "crm_table_tenant_defaults_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      crm_table_user_preferences: {
        Row: {
          created_at: string;
          id: string;
          pinned_action_id: string | null;
          profile_id: string;
          schema_version: number;
          settings: NonNullable<Json>;
          table_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          pinned_action_id?: string | null;
          profile_id: string;
          schema_version?: number;
          settings?: NonNullable<Json>;
          table_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          pinned_action_id?: string | null;
          profile_id?: string;
          schema_version?: number;
          settings?: NonNullable<Json>;
          table_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "crm_table_user_preferences_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "crm_table_user_preferences_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      currency_metadata: {
        Row: {
          code: string;
          exponent: number;
          stripe_charge_exponent: number;
          stripe_charge_multiple: number;
          stripe_payout_exponent: number;
          stripe_payout_multiple: number;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          exponent: number;
          stripe_charge_exponent: number;
          stripe_charge_multiple: number;
          stripe_payout_exponent: number;
          stripe_payout_multiple: number;
        };
        Update: {
          code?: string;
          exponent?: number;
          stripe_charge_exponent?: number;
          stripe_charge_multiple?: number;
          stripe_payout_exponent?: number;
          stripe_payout_multiple?: number;
        };
        Relationships: [];
      };
      currency_rate_snapshots: {
        Row: {
          exchange_rate: number | null;
          fee_minor: number | null;
          id: string;
          net_minor: number | null;
          observed_at: string | null;
          presentment_amount_minor: number | null;
          presentment_currency: string | null;
          provider_balance_transaction_id: string | null;
          provider_evidence_id: string | null;
          settled_amount_minor: number | null;
          settlement_currency: string | null;
          tenant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          exchange_rate?: number | null;
          fee_minor?: number | null;
          id?: string;
          net_minor?: number | null;
          observed_at?: string | null;
          presentment_amount_minor?: number | null;
          presentment_currency?: string | null;
          provider_balance_transaction_id?: string | null;
          provider_evidence_id?: string | null;
          settled_amount_minor?: number | null;
          settlement_currency?: string | null;
          tenant_id?: string | null;
        };
        Update: {
          exchange_rate?: number | null;
          fee_minor?: number | null;
          id?: string;
          net_minor?: number | null;
          observed_at?: string | null;
          presentment_amount_minor?: number | null;
          presentment_currency?: string | null;
          provider_balance_transaction_id?: string | null;
          provider_evidence_id?: string | null;
          settled_amount_minor?: number | null;
          settlement_currency?: string | null;
          tenant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "currency_rate_snapshots_presentment_currency_fkey";
            columns: ["presentment_currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "currency_rate_snapshots_settlement_currency_fkey";
            columns: ["settlement_currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "currency_rate_snapshots_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donation_crm_links: {
        Row: {
          allocation_id: string | null;
          created_at: string;
          crm_provider: string;
          crm_record_link_id: string | null;
          donation_id: string | null;
          id: string;
          last_error: string | null;
          link_status: string;
          linked_at: string;
          metadata: NonNullable<Json>;
          scope: string;
          staged_gift_id: string | null;
          tenant_id: string;
          twenty_object_name: string | null;
          twenty_record_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          allocation_id?: string | null;
          created_at?: string;
          crm_provider?: string;
          crm_record_link_id?: string | null;
          donation_id?: string | null;
          id?: string;
          last_error?: string | null;
          link_status?: string;
          linked_at?: string;
          metadata?: NonNullable<Json>;
          scope?: string;
          staged_gift_id?: string | null;
          tenant_id: string;
          twenty_object_name?: string | null;
          twenty_record_id?: string | null;
          updated_at?: string;
        };
        Update: {
          allocation_id?: string | null;
          created_at?: string;
          crm_provider?: string;
          crm_record_link_id?: string | null;
          donation_id?: string | null;
          id?: string;
          last_error?: string | null;
          link_status?: string;
          linked_at?: string;
          metadata?: NonNullable<Json>;
          scope?: string;
          staged_gift_id?: string | null;
          tenant_id?: string;
          twenty_object_name?: string | null;
          twenty_record_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donation_crm_links_allocation_id_fkey";
            columns: ["allocation_id"];
            isOneToOne: false;
            referencedRelation: "staged_gift_allocations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donation_crm_links_crm_record_link_id_fkey";
            columns: ["crm_record_link_id"];
            isOneToOne: false;
            referencedRelation: "crm_record_links";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donation_crm_links_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donation_crm_links_staged_gift_id_fkey";
            columns: ["staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donation_crm_links_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donation_intake_contacts: {
        Row: {
          actor_email: string | null;
          actor_email_confirmed: boolean | null;
          actor_user_id: string | null;
          address: Json | null;
          created_at: string;
          donation_id: string;
          email: string | null;
          first_name: string | null;
          last_name: string | null;
          legal_entity_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_email?: string | null;
          actor_email_confirmed?: boolean | null;
          actor_user_id?: string | null;
          address?: Json | null;
          created_at?: string;
          donation_id: string;
          email?: string | null;
          first_name?: string | null;
          last_name?: string | null;
          legal_entity_id: string;
          tenant_id: string;
        };
        Update: {
          actor_email?: string | null;
          actor_email_confirmed?: boolean | null;
          actor_user_id?: string | null;
          address?: Json | null;
          created_at?: string;
          donation_id?: string;
          email?: string | null;
          first_name?: string | null;
          last_name?: string | null;
          legal_entity_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donation_intake_contacts_intake_fk";
            columns: ["tenant_id", "donation_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "donation_intake_contacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donation_intake_lines: {
        Row: {
          amount: number;
          created_at: string;
          deductibility_policy: string | null;
          donation_id: string;
          fund_id: string | null;
          goods_services_fmv: number | null;
          id: string;
          in_kind_description: string | null;
          is_fee_cover: boolean;
          legal_entity_id: string;
          line_number: number;
          missionary_id: string | null;
          purpose_snapshot: Json | null;
          quid_pro_quo: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          created_at?: string;
          deductibility_policy?: string | null;
          donation_id: string;
          fund_id?: string | null;
          goods_services_fmv?: number | null;
          id?: string;
          in_kind_description?: string | null;
          is_fee_cover: boolean;
          legal_entity_id: string;
          line_number: number;
          missionary_id?: string | null;
          purpose_snapshot?: Json | null;
          quid_pro_quo?: string | null;
          tenant_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          deductibility_policy?: string | null;
          donation_id?: string;
          fund_id?: string | null;
          goods_services_fmv?: number | null;
          id?: string;
          in_kind_description?: string | null;
          is_fee_cover?: boolean;
          legal_entity_id?: string;
          line_number?: number;
          missionary_id?: string | null;
          purpose_snapshot?: Json | null;
          quid_pro_quo?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donation_intake_lines_fund_fk";
            columns: [
              "tenant_id",
              "fund_id",
              "legal_entity_id",
              "is_fee_cover",
            ];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "is_reserved_fee_cover",
            ];
          },
          {
            foreignKeyName: "donation_intake_lines_intake_fk";
            columns: ["tenant_id", "donation_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "donation_intake_lines_missionary_fk";
            columns: ["tenant_id", "missionary_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "donation_intake_lines_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donation_intake_requests: {
        Row: {
          created_at: string;
          donation_id: string;
          key_digest: string;
          request_digest: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          donation_id: string;
          key_digest: string;
          request_digest: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          donation_id?: string;
          key_digest?: string;
          request_digest?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donation_intake_requests_intake_fk";
            columns: ["donation_id"];
            isOneToOne: true;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donation_intake_requests_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donation_saga_outbox: {
        Row: {
          amount: number;
          attempt_count: number;
          checkout_amount: number | null;
          created_at: string;
          currency: string;
          donation_id: string;
          donor_id: string | null;
          fee_extras: NonNullable<Json>;
          first_sent_at: string | null;
          fund_id: string | null;
          gateway_response: NonNullable<Json>;
          id: string;
          idempotency_key: string;
          kind: string;
          last_error_code: string | null;
          last_error_message: string | null;
          lease_expires_at: string | null;
          livemode: boolean | null;
          max_attempts: number;
          missionary_id: string | null;
          next_attempt_at: string;
          outcome_unknown: boolean;
          park_reason: string | null;
          parked_at: string | null;
          processor_lock_id: string | null;
          processor_locked_at: string | null;
          provider_account_ref: string | null;
          provider_object_id: string | null;
          request_digest: string | null;
          request_kind: string | null;
          request_params: Json | null;
          send_deadline: string | null;
          status: string;
          stripe_customer_id: string | null;
          stripe_payment_intent_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          attempt_count?: number;
          checkout_amount?: never;
          created_at?: string;
          currency?: string;
          donation_id: string;
          donor_id?: string | null;
          fee_extras?: NonNullable<Json>;
          first_sent_at?: string | null;
          fund_id?: string | null;
          gateway_response?: NonNullable<Json>;
          id?: string;
          idempotency_key: string;
          kind: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          livemode?: boolean | null;
          max_attempts?: number;
          missionary_id?: string | null;
          next_attempt_at?: string;
          outcome_unknown?: boolean;
          park_reason?: string | null;
          parked_at?: string | null;
          processor_lock_id?: string | null;
          processor_locked_at?: string | null;
          provider_account_ref?: string | null;
          provider_object_id?: string | null;
          request_digest?: string | null;
          request_kind?: string | null;
          request_params?: Json | null;
          send_deadline?: string | null;
          status?: string;
          stripe_customer_id?: string | null;
          stripe_payment_intent_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          amount?: number;
          attempt_count?: number;
          checkout_amount?: never;
          created_at?: string;
          currency?: string;
          donation_id?: string;
          donor_id?: string | null;
          fee_extras?: NonNullable<Json>;
          first_sent_at?: string | null;
          fund_id?: string | null;
          gateway_response?: NonNullable<Json>;
          id?: string;
          idempotency_key?: string;
          kind?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          livemode?: boolean | null;
          max_attempts?: number;
          missionary_id?: string | null;
          next_attempt_at?: string;
          outcome_unknown?: boolean;
          park_reason?: string | null;
          parked_at?: string | null;
          processor_lock_id?: string | null;
          processor_locked_at?: string | null;
          provider_account_ref?: string | null;
          provider_object_id?: string | null;
          request_digest?: string | null;
          request_kind?: string | null;
          request_params?: Json | null;
          send_deadline?: string | null;
          status?: string;
          stripe_customer_id?: string | null;
          stripe_payment_intent_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donation_saga_outbox_account_fk";
            columns: [
              "tenant_id",
              "donation_id",
              "provider_account_ref",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: [
              "tenant_id",
              "id",
              "provider_account_ref",
              "livemode",
            ];
          },
          {
            foreignKeyName: "donation_saga_outbox_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donation_saga_outbox_donation_same_tenant_fk";
            columns: ["tenant_id", "donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donation_saga_outbox_donor_id_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donation_saga_outbox_fund_same_tenant_fk";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donation_saga_outbox_intake_amount_fk";
            columns: [
              "tenant_id",
              "donation_id",
              "provider_account_ref",
              "livemode",
              "checkout_amount",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: [
              "tenant_id",
              "id",
              "provider_account_ref",
              "livemode",
              "amount",
              "currency",
            ];
          },
          {
            foreignKeyName: "donation_saga_outbox_missionary_same_tenant_fk";
            columns: ["tenant_id", "missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donation_saga_outbox_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donations: {
        Row: {
          abandoned_by: string | null;
          amount: number;
          campaign_id: string | null;
          completed_at: string | null;
          created_at: string | null;
          currency: string;
          donation_type: string | null;
          donor_id: string | null;
          entry_surface: string | null;
          error_code: string | null;
          error_message: string | null;
          failed_at: string | null;
          fund_id: string | null;
          gift_date: string;
          id: string;
          intake_format: string;
          is_anonymous: boolean | null;
          is_recurring: boolean | null;
          legal_entity_id: string | null;
          livemode: boolean | null;
          missionary_id: string | null;
          notes: string | null;
          payment_account_binding_id: string | null;
          payment_method: string | null;
          pledge_id: string | null;
          processed_at: string | null;
          provider_account_ref: string | null;
          recurring_interval: string | null;
          refund_amount: number;
          refunded_at: string | null;
          site_id: string | null;
          source: string | null;
          source_code_id: string | null;
          status: string | null;
          stripe_charge_id: string | null;
          stripe_payment_intent_id: string | null;
          stripe_refund_ids: string[];
          tenant_id: string;
          unlisted_source_code: string | null;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          abandoned_by?: string | null;
          amount?: number;
          campaign_id?: string | null;
          completed_at?: string | null;
          created_at?: string | null;
          currency?: string;
          donation_type?: string | null;
          donor_id?: string | null;
          entry_surface?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          failed_at?: string | null;
          fund_id?: string | null;
          gift_date?: string;
          id?: string;
          intake_format: string;
          is_anonymous?: boolean | null;
          is_recurring?: boolean | null;
          legal_entity_id?: string | null;
          livemode?: boolean | null;
          missionary_id?: string | null;
          notes?: string | null;
          payment_account_binding_id?: string | null;
          payment_method?: string | null;
          pledge_id?: string | null;
          processed_at?: string | null;
          provider_account_ref?: string | null;
          recurring_interval?: string | null;
          refund_amount?: number;
          refunded_at?: string | null;
          site_id?: string | null;
          source?: string | null;
          source_code_id?: string | null;
          status?: string | null;
          stripe_charge_id?: string | null;
          stripe_payment_intent_id?: string | null;
          stripe_refund_ids?: string[];
          tenant_id: string;
          unlisted_source_code?: string | null;
          updated_at?: string | null;
        };
        Update: {
          abandoned_by?: string | null;
          amount?: number;
          campaign_id?: string | null;
          completed_at?: string | null;
          created_at?: string | null;
          currency?: string;
          donation_type?: string | null;
          donor_id?: string | null;
          entry_surface?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          failed_at?: string | null;
          fund_id?: string | null;
          gift_date?: string;
          id?: string;
          intake_format?: string;
          is_anonymous?: boolean | null;
          is_recurring?: boolean | null;
          legal_entity_id?: string | null;
          livemode?: boolean | null;
          missionary_id?: string | null;
          notes?: string | null;
          payment_account_binding_id?: string | null;
          payment_method?: string | null;
          pledge_id?: string | null;
          processed_at?: string | null;
          provider_account_ref?: string | null;
          recurring_interval?: string | null;
          refund_amount?: number;
          refunded_at?: string | null;
          site_id?: string | null;
          source?: string | null;
          source_code_id?: string | null;
          status?: string | null;
          stripe_charge_id?: string | null;
          stripe_payment_intent_id?: string | null;
          stripe_refund_ids?: string[];
          tenant_id?: string;
          unlisted_source_code?: string | null;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "donations_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donations_currency_iso_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "donations_donor_same_tenant_fk";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donations_entity_currency_fk";
            columns: ["tenant_id", "legal_entity_id", "currency"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id", "currency"];
          },
          {
            foreignKeyName: "donations_frozen_binding_fk";
            columns: [
              "tenant_id",
              "payment_account_binding_id",
              "legal_entity_id",
              "provider_account_ref",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "payment_account_bindings";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "provider_account_ref",
              "livemode",
            ];
          },
          {
            foreignKeyName: "donations_fund_same_tenant_fk";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donations_missionary_same_tenant_fk";
            columns: ["tenant_id", "missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donations_pledge_id_fkey";
            columns: ["pledge_id"];
            isOneToOne: false;
            referencedRelation: "donor_pledges";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donations_site_fk";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donations_source_code_fk";
            columns: ["tenant_id", "source_code_id"];
            isOneToOne: false;
            referencedRelation: "giving_source_codes";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_account_brands: {
        Row: {
          display_name: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          display_name: string;
          tenant_id: string;
        };
        Update: {
          display_name?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_account_brands_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donor_account_brands_tenant_id_fkey1";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "donor_portal_hosts";
            referencedColumns: ["tenant_id"];
          },
        ];
      };
      donor_activities: {
        Row: {
          amount: number | null;
          created_at: string | null;
          date: string | null;
          description: string | null;
          donor_id: string | null;
          gift_type: string | null;
          id: string;
          note: string | null;
          status: string | null;
          tenant_id: string;
          title: string;
          type: string;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount?: number | null;
          created_at?: string | null;
          date?: string | null;
          description?: string | null;
          donor_id?: string | null;
          gift_type?: string | null;
          id?: string;
          note?: string | null;
          status?: string | null;
          tenant_id: string;
          title: string;
          type: string;
          updated_at?: string | null;
        };
        Update: {
          amount?: number | null;
          created_at?: string | null;
          date?: string | null;
          description?: string | null;
          donor_id?: string | null;
          gift_type?: string | null;
          id?: string;
          note?: string | null;
          status?: string | null;
          tenant_id?: string;
          title?: string;
          type?: string;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "donor_activities_donor_same_tenant_fk";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_activities_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_avatar_clears: {
        Row: {
          cleared_at: string;
          donor_id: string;
          tenant_id: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          cleared_at?: string;
          donor_id: string;
          tenant_id: string;
          user_id: string;
        };
        Update: {
          cleared_at?: string;
          donor_id?: string;
          tenant_id?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_avatar_clears_donor_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_avatar_clears_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_avatar_uploads: {
        Row: {
          asset_id: string;
          attached_at: string | null;
          created_at: string;
          detached_at: string | null;
          donor_id: string;
          is_current: boolean;
          tenant_id: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          asset_id: string;
          attached_at?: string | null;
          created_at?: string;
          detached_at?: string | null;
          donor_id: string;
          is_current?: boolean;
          tenant_id: string;
          user_id: string;
        };
        Update: {
          asset_id?: string;
          attached_at?: string | null;
          created_at?: string;
          detached_at?: string | null;
          donor_id?: string;
          is_current?: boolean;
          tenant_id?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_avatar_uploads_asset_fkey";
            columns: ["tenant_id", "asset_id"];
            isOneToOne: true;
            referencedRelation: "media_assets";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_avatar_uploads_donor_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_avatar_uploads_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_feed_preferences: {
        Row: {
          created_at: string | null;
          donor_id: string | null;
          email_missionary_posts: boolean | null;
          email_org_posts: boolean | null;
          follow_org: boolean | null;
          id: string;
          push_missionary_posts: boolean | null;
          push_org_posts: boolean | null;
          show_missionary_posts: boolean | null;
          show_org_posts: boolean | null;
          tenant_id: string | null;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          donor_id?: string | null;
          email_missionary_posts?: boolean | null;
          email_org_posts?: boolean | null;
          follow_org?: boolean | null;
          id?: string;
          push_missionary_posts?: boolean | null;
          push_org_posts?: boolean | null;
          show_missionary_posts?: boolean | null;
          show_org_posts?: boolean | null;
          tenant_id?: string | null;
          updated_at?: string | null;
        };
        Update: {
          created_at?: string | null;
          donor_id?: string | null;
          email_missionary_posts?: boolean | null;
          email_org_posts?: boolean | null;
          follow_org?: boolean | null;
          id?: string;
          push_missionary_posts?: boolean | null;
          push_org_posts?: boolean | null;
          show_missionary_posts?: boolean | null;
          show_org_posts?: boolean | null;
          tenant_id?: string | null;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "donor_feed_preferences_donor_id_fkey";
            columns: ["donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donor_feed_preferences_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_merge_audit: {
        Row: {
          actor_id: string;
          actor_type: string;
          affected_records: NonNullable<Json>;
          confidence_signals: NonNullable<Json>;
          decided_at: string;
          id: string;
          merged_donor_id: string;
          reason: string;
          surviving_donor_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          actor_type: string;
          affected_records?: NonNullable<Json>;
          confidence_signals?: NonNullable<Json>;
          decided_at?: string;
          id?: string;
          merged_donor_id: string;
          reason: string;
          surviving_donor_id: string;
          tenant_id: string;
        };
        Update: {
          actor_id?: string;
          actor_type?: string;
          affected_records?: NonNullable<Json>;
          confidence_signals?: NonNullable<Json>;
          decided_at?: string;
          id?: string;
          merged_donor_id?: string;
          reason?: string;
          surviving_donor_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_merge_audit_merged_donor_same_tenant_fk";
            columns: ["tenant_id", "merged_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_merge_audit_surviving_donor_same_tenant_fk";
            columns: ["tenant_id", "surviving_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_merge_audit_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_merge_candidates: {
        Row: {
          confidence: string;
          created_at: string;
          existing_donor_id: string;
          id: string;
          incoming_donor_id: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          signals: NonNullable<Json>;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          confidence: string;
          created_at?: string;
          existing_donor_id: string;
          id?: string;
          incoming_donor_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          signals?: NonNullable<Json>;
          status?: string;
          tenant_id: string;
        };
        Update: {
          confidence?: string;
          created_at?: string;
          existing_donor_id?: string;
          id?: string;
          incoming_donor_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          signals?: NonNullable<Json>;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_merge_candidates_existing_donor_same_tenant_fk";
            columns: ["tenant_id", "existing_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_merge_candidates_incoming_donor_same_tenant_fk";
            columns: ["tenant_id", "incoming_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_merge_candidates_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_merge_redirects: {
        Row: {
          merged_at: string;
          merged_donor_id: string;
          surviving_donor_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          merged_at?: string;
          merged_donor_id: string;
          surviving_donor_id: string;
          tenant_id: string;
        };
        Update: {
          merged_at?: string;
          merged_donor_id?: string;
          surviving_donor_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_merge_redirects_merged_donor_same_tenant_fk";
            columns: ["tenant_id", "merged_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_merge_redirects_surviving_donor_same_tenant_fk";
            columns: ["tenant_id", "surviving_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_merge_redirects_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_pledges: {
        Row: {
          amount: number;
          billing_day_of_month: number | null;
          billing_timezone: string | null;
          created_at: string | null;
          currency: string;
          donor_id: string | null;
          end_date: string | null;
          failed_charge_count: number;
          frequency: string | null;
          fund_id: string | null;
          id: string;
          last_charge_at: string | null;
          last_charge_attempt: string | null;
          missionary_id: string | null;
          next_charge_at: string | null;
          next_payment_date: string | null;
          pause_reason: string | null;
          paused_at: string | null;
          payment_method: string | null;
          payments_completed: number | null;
          payments_remaining: number | null;
          retry_count: number;
          start_date: string | null;
          status: string | null;
          stripe_payment_method_id: string | null;
          stripe_subscription_id: string | null;
          tenant_id: string | null;
          total_expected: number;
          total_paid: number;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount?: number;
          billing_day_of_month?: number | null;
          billing_timezone?: string | null;
          created_at?: string | null;
          currency?: string;
          donor_id?: string | null;
          end_date?: string | null;
          failed_charge_count?: number;
          frequency?: string | null;
          fund_id?: string | null;
          id?: string;
          last_charge_at?: string | null;
          last_charge_attempt?: string | null;
          missionary_id?: string | null;
          next_charge_at?: string | null;
          next_payment_date?: string | null;
          pause_reason?: string | null;
          paused_at?: string | null;
          payment_method?: string | null;
          payments_completed?: number | null;
          payments_remaining?: number | null;
          retry_count?: number;
          start_date?: string | null;
          status?: string | null;
          stripe_payment_method_id?: string | null;
          stripe_subscription_id?: string | null;
          tenant_id?: string | null;
          total_expected?: number;
          total_paid?: number;
          updated_at?: string | null;
        };
        Update: {
          amount?: number;
          billing_day_of_month?: number | null;
          billing_timezone?: string | null;
          created_at?: string | null;
          currency?: string;
          donor_id?: string | null;
          end_date?: string | null;
          failed_charge_count?: number;
          frequency?: string | null;
          fund_id?: string | null;
          id?: string;
          last_charge_at?: string | null;
          last_charge_attempt?: string | null;
          missionary_id?: string | null;
          next_charge_at?: string | null;
          next_payment_date?: string | null;
          pause_reason?: string | null;
          paused_at?: string | null;
          payment_method?: string | null;
          payments_completed?: number | null;
          payments_remaining?: number | null;
          retry_count?: number;
          start_date?: string | null;
          status?: string | null;
          stripe_payment_method_id?: string | null;
          stripe_subscription_id?: string | null;
          tenant_id?: string | null;
          total_expected?: number;
          total_paid?: number;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "donor_pledges_currency_iso_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "donor_pledges_donor_id_fkey";
            columns: ["donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donor_pledges_fund_same_tenant_fk";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_pledges_missionary_same_tenant_fk";
            columns: ["tenant_id", "missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_pledges_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_portal_hosts: {
        Row: {
          id: string;
          primary_domain: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          primary_domain?: string | null;
          tenant_id: string;
        };
        Update: {
          id?: string;
          primary_domain?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_portal_hosts_primary_domain_fk";
            columns: ["tenant_id", "primary_domain"];
            isOneToOne: false;
            referencedRelation: "site_domains";
            referencedColumns: ["tenant_id", "host"];
          },
          {
            foreignKeyName: "donor_portal_hosts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      donor_provider_customers: {
        Row: {
          binding_id: string;
          created_at: string;
          customer_id: string;
          donor_id: string;
          id: string;
          livemode: boolean;
          provider_account_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          binding_id: string;
          created_at?: string;
          customer_id: string;
          donor_id: string;
          id?: string;
          livemode: boolean;
          provider_account_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          binding_id?: string;
          created_at?: string;
          customer_id?: string;
          donor_id?: string;
          id?: string;
          livemode?: boolean;
          provider_account_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "donor_provider_customers_tenant_id_binding_id_fkey";
            columns: ["tenant_id", "binding_id"];
            isOneToOne: false;
            referencedRelation: "payment_account_bindings";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_provider_customers_tenant_id_donor_id_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donor_provider_customers_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donor_provider_customers_tenant_id_provider_account_id_liv_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
        ];
      };
      donors: {
        Row: {
          address: Json | null;
          anniversary: string | null;
          avatar_url: string | null;
          birthday: string | null;
          created_at: string | null;
          default_update_frequency: string | null;
          do_not_contact: boolean;
          do_not_email: boolean;
          email: string | null;
          email_normalized: string | null;
          email_verified_at: string | null;
          first_gift_date: string | null;
          frequency: string | null;
          gift_count: number;
          giving_preferences: Json | null;
          has_active_pledge: boolean | null;
          id: string;
          import_batch_id: string | null;
          joined_date: string | null;
          last_gift_amount: number | null;
          last_gift_date: string | null;
          location: string | null;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          mobile: string | null;
          name: string | null;
          notes: string | null;
          organization: string | null;
          party_id: string;
          phone: string | null;
          preferred_contact: string | null;
          preferred_language: string;
          profile_id: string | null;
          receipt_email_frequency: string;
          score: number | null;
          spouse: string | null;
          status: string | null;
          stripe_customer_id: string | null;
          tags: string[] | null;
          tenant_id: string | null;
          title: string | null;
          total_given: number | null;
          type: string | null;
          updated_at: string | null;
          website: string | null;
          work_address: Json | null;
          work_phone: string | null;
          donor_is_restricted_party: boolean | null;
        };
        ComputedFields: "donor_is_restricted_party";
        Insert: {
          address?: Json | null;
          anniversary?: string | null;
          avatar_url?: string | null;
          birthday?: string | null;
          created_at?: string | null;
          default_update_frequency?: string | null;
          do_not_contact?: boolean;
          do_not_email?: boolean;
          email?: string | null;
          email_normalized?: never;
          email_verified_at?: string | null;
          first_gift_date?: string | null;
          frequency?: string | null;
          gift_count?: number;
          giving_preferences?: Json | null;
          has_active_pledge?: boolean | null;
          id?: string;
          import_batch_id?: string | null;
          joined_date?: string | null;
          last_gift_amount?: number | null;
          last_gift_date?: string | null;
          location?: string | null;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          mobile?: string | null;
          name?: string | null;
          notes?: string | null;
          organization?: string | null;
          party_id: string;
          phone?: string | null;
          preferred_contact?: string | null;
          preferred_language?: string;
          profile_id?: string | null;
          receipt_email_frequency?: string;
          score?: number | null;
          spouse?: string | null;
          status?: string | null;
          stripe_customer_id?: string | null;
          tags?: string[] | null;
          tenant_id?: string | null;
          title?: string | null;
          total_given?: number | null;
          type?: string | null;
          updated_at?: string | null;
          website?: string | null;
          work_address?: Json | null;
          work_phone?: string | null;
        };
        Update: {
          address?: Json | null;
          anniversary?: string | null;
          avatar_url?: string | null;
          birthday?: string | null;
          created_at?: string | null;
          default_update_frequency?: string | null;
          do_not_contact?: boolean;
          do_not_email?: boolean;
          email?: string | null;
          email_normalized?: never;
          email_verified_at?: string | null;
          first_gift_date?: string | null;
          frequency?: string | null;
          gift_count?: number;
          giving_preferences?: Json | null;
          has_active_pledge?: boolean | null;
          id?: string;
          import_batch_id?: string | null;
          joined_date?: string | null;
          last_gift_amount?: number | null;
          last_gift_date?: string | null;
          location?: string | null;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          mobile?: string | null;
          name?: string | null;
          notes?: string | null;
          organization?: string | null;
          party_id?: string;
          phone?: string | null;
          preferred_contact?: string | null;
          preferred_language?: string;
          profile_id?: string | null;
          receipt_email_frequency?: string;
          score?: number | null;
          spouse?: string | null;
          status?: string | null;
          stripe_customer_id?: string | null;
          tags?: string[] | null;
          tenant_id?: string | null;
          title?: string | null;
          total_given?: number | null;
          type?: string | null;
          updated_at?: string | null;
          website?: string | null;
          work_address?: Json | null;
          work_phone?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "donors_assignment_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donors_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donors_party_same_tenant_fk";
            columns: ["tenant_id", "party_id"];
            isOneToOne: true;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "donors_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "donors_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_events: {
        Row: {
          bounce_reason: string | null;
          bounce_type: string | null;
          campaign_id: string | null;
          click_url: string | null;
          created_at: string;
          event_type: string;
          failure_reason: string | null;
          id: string;
          ip_address: string | null;
          occurred_at: string;
          raw_event: NonNullable<Json>;
          recipient_email: string | null;
          resend_event_id: string | null;
          resend_message_id: string;
          tenant_id: string;
          user_agent: string | null;
        };
        ComputedFields: never;
        Insert: {
          bounce_reason?: string | null;
          bounce_type?: string | null;
          campaign_id?: string | null;
          click_url?: string | null;
          created_at?: string;
          event_type: string;
          failure_reason?: string | null;
          id?: string;
          ip_address?: string | null;
          occurred_at: string;
          raw_event?: NonNullable<Json>;
          recipient_email?: string | null;
          resend_event_id?: string | null;
          resend_message_id: string;
          tenant_id: string;
          user_agent?: string | null;
        };
        Update: {
          bounce_reason?: string | null;
          bounce_type?: string | null;
          campaign_id?: string | null;
          click_url?: string | null;
          created_at?: string;
          event_type?: string;
          failure_reason?: string | null;
          id?: string;
          ip_address?: string | null;
          occurred_at?: string;
          raw_event?: NonNullable<Json>;
          recipient_email?: string | null;
          resend_event_id?: string | null;
          resend_message_id?: string;
          tenant_id?: string;
          user_agent?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "email_events_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_inbound_messages: {
        Row: {
          attachment_count: number;
          attachment_retrieval_attempts: number;
          attachment_retrieval_error: string | null;
          attachment_retrieval_status: string;
          attachments_retrieved_at: string | null;
          bcc_recipients: string[];
          body_retrieval_attempts: number;
          body_retrieval_error: string | null;
          body_retrieval_status: string;
          body_retrieved_at: string | null;
          cc_recipients: string[];
          conversation_id: string | null;
          created_at: string;
          event_type: string;
          from_email: string;
          id: string;
          in_reply_to_header: string | null;
          initial_dispatch_request_id: string | null;
          message_id_header: string | null;
          parsed_html: string | null;
          parsed_text: string | null;
          payload: NonNullable<Json>;
          received_at: string | null;
          received_via_connection: boolean;
          references_headers: string[];
          reply_kind: string | null;
          reply_to_addresses: string[] | null;
          resend_email_id: string;
          routing_failure_dispatch_id: string | null;
          subject: string | null;
          support_message_id: string | null;
          tenant_id: string | null;
          to_recipients: string[];
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          attachment_count?: number;
          attachment_retrieval_attempts?: number;
          attachment_retrieval_error?: string | null;
          attachment_retrieval_status?: string;
          attachments_retrieved_at?: string | null;
          bcc_recipients?: string[];
          body_retrieval_attempts?: number;
          body_retrieval_error?: string | null;
          body_retrieval_status?: string;
          body_retrieved_at?: string | null;
          cc_recipients?: string[];
          conversation_id?: string | null;
          created_at?: string;
          event_type?: string;
          from_email: string;
          id?: string;
          in_reply_to_header?: string | null;
          initial_dispatch_request_id?: string | null;
          message_id_header?: string | null;
          parsed_html?: string | null;
          parsed_text?: string | null;
          payload?: NonNullable<Json>;
          received_at?: string | null;
          received_via_connection?: boolean;
          references_headers?: string[];
          reply_kind?: string | null;
          reply_to_addresses?: string[] | null;
          resend_email_id: string;
          routing_failure_dispatch_id?: string | null;
          subject?: string | null;
          support_message_id?: string | null;
          tenant_id?: string | null;
          to_recipients?: string[];
          withdrawn_at?: string | null;
        };
        Update: {
          attachment_count?: number;
          attachment_retrieval_attempts?: number;
          attachment_retrieval_error?: string | null;
          attachment_retrieval_status?: string;
          attachments_retrieved_at?: string | null;
          bcc_recipients?: string[];
          body_retrieval_attempts?: number;
          body_retrieval_error?: string | null;
          body_retrieval_status?: string;
          body_retrieved_at?: string | null;
          cc_recipients?: string[];
          conversation_id?: string | null;
          created_at?: string;
          event_type?: string;
          from_email?: string;
          id?: string;
          in_reply_to_header?: string | null;
          initial_dispatch_request_id?: string | null;
          message_id_header?: string | null;
          parsed_html?: string | null;
          parsed_text?: string | null;
          payload?: NonNullable<Json>;
          received_at?: string | null;
          received_via_connection?: boolean;
          references_headers?: string[];
          reply_kind?: string | null;
          reply_to_addresses?: string[] | null;
          resend_email_id?: string;
          routing_failure_dispatch_id?: string | null;
          subject?: string | null;
          support_message_id?: string | null;
          tenant_id?: string | null;
          to_recipients?: string[];
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "email_inbound_messages_initial_dispatch_request_id_fkey";
            columns: ["initial_dispatch_request_id"];
            isOneToOne: false;
            referencedRelation: "workflow_dispatch_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_inbound_messages_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_send_logs: {
        Row: {
          artifact_id: string | null;
          campaign_id: string | null;
          claimed_at: string | null;
          consent: Json | null;
          correlation_id: string;
          error_code: string | null;
          error_message: string | null;
          id: string;
          idempotency_key: string;
          message_type: string;
          metadata: NonNullable<Json>;
          purpose: string | null;
          recipient_count: number;
          recipient_id: string | null;
          recipient_kind: string | null;
          request_digest: string | null;
          requested_at: string;
          resend_message_id: string | null;
          resend_of: string | null;
          retry_count: number;
          sent_at: string | null;
          source_id: string | null;
          source_kind: string | null;
          staged_gift_id: string | null;
          status: string;
          template_builder: string | null;
          template_id: string | null;
          template_version_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          artifact_id?: string | null;
          campaign_id?: string | null;
          claimed_at?: string | null;
          consent?: Json | null;
          correlation_id: string;
          error_code?: string | null;
          error_message?: string | null;
          id?: string;
          idempotency_key: string;
          message_type?: string;
          metadata?: NonNullable<Json>;
          purpose?: string | null;
          recipient_count?: number;
          recipient_id?: string | null;
          recipient_kind?: string | null;
          request_digest?: string | null;
          requested_at?: string;
          resend_message_id?: string | null;
          resend_of?: string | null;
          retry_count?: number;
          sent_at?: string | null;
          source_id?: string | null;
          source_kind?: string | null;
          staged_gift_id?: string | null;
          status?: string;
          template_builder?: string | null;
          template_id?: string | null;
          template_version_id?: string | null;
          tenant_id: string;
        };
        Update: {
          artifact_id?: string | null;
          campaign_id?: string | null;
          claimed_at?: string | null;
          consent?: Json | null;
          correlation_id?: string;
          error_code?: string | null;
          error_message?: string | null;
          id?: string;
          idempotency_key?: string;
          message_type?: string;
          metadata?: NonNullable<Json>;
          purpose?: string | null;
          recipient_count?: number;
          recipient_id?: string | null;
          recipient_kind?: string | null;
          request_digest?: string | null;
          requested_at?: string;
          resend_message_id?: string | null;
          resend_of?: string | null;
          retry_count?: number;
          sent_at?: string | null;
          source_id?: string | null;
          source_kind?: string | null;
          staged_gift_id?: string | null;
          status?: string;
          template_builder?: string | null;
          template_id?: string | null;
          template_version_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "email_send_logs_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_send_logs_resend_of_fkey";
            columns: ["resend_of"];
            isOneToOne: false;
            referencedRelation: "email_send_logs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_send_logs_staged_gift_id_fkey";
            columns: ["staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_send_logs_template_version_id_fkey";
            columns: ["template_version_id"];
            isOneToOne: false;
            referencedRelation: "email_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_send_logs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_suppression_groups: {
        Row: {
          created_at: string;
          description: string | null;
          id: string;
          is_default: boolean;
          name: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          description?: string | null;
          id?: string;
          is_default?: boolean;
          name: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          description?: string | null;
          id?: string;
          is_default?: boolean;
          name?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "email_suppression_groups_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_suppressions: {
        Row: {
          created_at: string;
          email: string;
          group_id: string | null;
          id: string;
          reason: string | null;
          source: string | null;
          suppression_type: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email: string;
          group_id?: string | null;
          id?: string;
          reason?: string | null;
          source?: string | null;
          suppression_type: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          email?: string;
          group_id?: string | null;
          id?: string;
          reason?: string | null;
          source?: string | null;
          suppression_type?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "email_suppressions_group_id_fkey";
            columns: ["tenant_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "email_suppression_groups";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "email_suppressions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_template_system_bindings: {
        Row: {
          created_at: string;
          family_key: string;
          id: string;
          is_active: boolean;
          required_merge_tags: string[];
          template_id: string;
          tenant_id: string;
          updated_at: string;
          variant_key: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          family_key: string;
          id?: string;
          is_active?: boolean;
          required_merge_tags?: string[];
          template_id: string;
          tenant_id: string;
          updated_at?: string;
          variant_key: string;
        };
        Update: {
          created_at?: string;
          family_key?: string;
          id?: string;
          is_active?: boolean;
          required_merge_tags?: string[];
          template_id?: string;
          tenant_id?: string;
          updated_at?: string;
          variant_key?: string;
        };
        Relationships: [
          {
            foreignKeyName: "email_template_system_bindings_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "email_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_template_system_bindings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_template_versions: {
        Row: {
          builder: string;
          builder_version: string | null;
          created_at: string;
          created_by: string | null;
          design_json: NonNullable<Json>;
          editor_metadata: NonNullable<Json>;
          html_content: string | null;
          id: string;
          preheader: string | null;
          subject: string | null;
          template_id: string;
          tenant_id: string;
          text_content: string | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          builder: string;
          builder_version?: string | null;
          created_at?: string;
          created_by?: string | null;
          design_json: NonNullable<Json>;
          editor_metadata?: NonNullable<Json>;
          html_content?: string | null;
          id?: string;
          preheader?: string | null;
          subject?: string | null;
          template_id: string;
          tenant_id: string;
          text_content?: string | null;
          version: number;
        };
        Update: {
          builder?: string;
          builder_version?: string | null;
          created_at?: string;
          created_by?: string | null;
          design_json?: NonNullable<Json>;
          editor_metadata?: NonNullable<Json>;
          html_content?: string | null;
          id?: string;
          preheader?: string | null;
          subject?: string | null;
          template_id?: string;
          tenant_id?: string;
          text_content?: string | null;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "email_template_versions_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_template_versions_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "email_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_template_versions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      email_templates: {
        Row: {
          builder: string;
          builder_version: string | null;
          category: string;
          created_at: string;
          created_by: string | null;
          default_preheader: string | null;
          default_subject: string | null;
          description: string | null;
          design_json: NonNullable<Json>;
          editor_metadata: NonNullable<Json>;
          html_content: string | null;
          html_exported_at: string | null;
          id: string;
          is_active: boolean;
          is_system: boolean;
          legacy_unlayer_project_id: number | null;
          name: string;
          tenant_id: string;
          text_content: string | null;
          text_exported_at: string | null;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          builder?: string;
          builder_version?: string | null;
          category?: string;
          created_at?: string;
          created_by?: string | null;
          default_preheader?: string | null;
          default_subject?: string | null;
          description?: string | null;
          design_json?: NonNullable<Json>;
          editor_metadata?: NonNullable<Json>;
          html_content?: string | null;
          html_exported_at?: string | null;
          id?: string;
          is_active?: boolean;
          is_system?: boolean;
          legacy_unlayer_project_id?: number | null;
          name: string;
          tenant_id: string;
          text_content?: string | null;
          text_exported_at?: string | null;
          updated_at?: string;
          version?: number;
        };
        Update: {
          builder?: string;
          builder_version?: string | null;
          category?: string;
          created_at?: string;
          created_by?: string | null;
          default_preheader?: string | null;
          default_subject?: string | null;
          description?: string | null;
          design_json?: NonNullable<Json>;
          editor_metadata?: NonNullable<Json>;
          html_content?: string | null;
          html_exported_at?: string | null;
          id?: string;
          is_active?: boolean;
          is_system?: boolean;
          legacy_unlayer_project_id?: number | null;
          name?: string;
          tenant_id?: string;
          text_content?: string | null;
          text_exported_at?: string | null;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "email_templates_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "email_templates_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_action_approvals: {
        Row: {
          action_id: string;
          approval_level: string;
          created_at: string;
          decided_by_profile_id: string | null;
          decision_reason: string | null;
          expires_at: string;
          id: string;
          requested_by_profile_id: string;
          status: string;
          target_key: string;
          tenant_id: string;
          trust_zone: string;
          updated_at: string;
          used_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          action_id: string;
          approval_level: string;
          created_at?: string;
          decided_by_profile_id?: string | null;
          decision_reason?: string | null;
          expires_at?: string;
          id?: string;
          requested_by_profile_id: string;
          status?: string;
          target_key: string;
          tenant_id: string;
          trust_zone: string;
          updated_at?: string;
          used_at?: string | null;
        };
        Update: {
          action_id?: string;
          approval_level?: string;
          created_at?: string;
          decided_by_profile_id?: string | null;
          decision_reason?: string | null;
          expires_at?: string;
          id?: string;
          requested_by_profile_id?: string;
          status?: string;
          target_key?: string;
          tenant_id?: string;
          trust_zone?: string;
          updated_at?: string;
          used_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "eve_action_approvals_action_id_fkey";
            columns: ["action_id"];
            isOneToOne: false;
            referencedRelation: "eve_action_policy_catalog";
            referencedColumns: ["action_id"];
          },
          {
            foreignKeyName: "eve_action_approvals_decided_by_profile_id_fkey";
            columns: ["decided_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_action_approvals_requested_by_profile_id_fkey";
            columns: ["requested_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_action_approvals_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_action_policy_catalog: {
        Row: {
          action_id: string;
          budget_scope_id: string;
          budget_scope_type: string;
          created_at: string;
          governance_domain: string;
          input_token_cost: number;
          is_active: boolean;
          output_token_cost: number;
          request_cost: number;
          trust_zone: string;
          usd_micros_cost: number;
          write_class: string;
        };
        ComputedFields: never;
        Insert: {
          action_id: string;
          budget_scope_id: string;
          budget_scope_type: string;
          created_at?: string;
          governance_domain: string;
          input_token_cost: number;
          is_active?: boolean;
          output_token_cost: number;
          request_cost: number;
          trust_zone: string;
          usd_micros_cost: number;
          write_class: string;
        };
        Update: {
          action_id?: string;
          budget_scope_id?: string;
          budget_scope_type?: string;
          created_at?: string;
          governance_domain?: string;
          input_token_cost?: number;
          is_active?: boolean;
          output_token_cost?: number;
          request_cost?: number;
          trust_zone?: string;
          usd_micros_cost?: number;
          write_class?: string;
        };
        Relationships: [];
      };
      eve_admin_memory_entries: {
        Row: {
          category: string;
          content: string;
          created_at: string;
          deleted_at: string | null;
          id: string;
          is_deleted: boolean;
          owner_profile_id: string | null;
          scope_type: string;
          search_vector: unknown;
          source: string;
          tenant_id: string;
          title: string;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          category: string;
          content: string;
          created_at?: string;
          deleted_at?: string | null;
          id?: string;
          is_deleted?: boolean;
          owner_profile_id?: string | null;
          scope_type?: string;
          search_vector?: never;
          source?: string;
          tenant_id: string;
          title: string;
          updated_at?: string;
          version?: number;
        };
        Update: {
          category?: string;
          content?: string;
          created_at?: string;
          deleted_at?: string | null;
          id?: string;
          is_deleted?: boolean;
          owner_profile_id?: string | null;
          scope_type?: string;
          search_vector?: never;
          source?: string;
          tenant_id?: string;
          title?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "eve_admin_memory_entries_owner_profile_id_fkey";
            columns: ["owner_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_admin_memory_entries_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_admin_memory_history: {
        Row: {
          action: string;
          category: string;
          changed_at: string;
          changed_by_profile_id: string;
          content: string;
          entry_id: string;
          id: string;
          owner_profile_id: string;
          source: string;
          tenant_id: string;
          title: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          category: string;
          changed_at?: string;
          changed_by_profile_id: string;
          content: string;
          entry_id: string;
          id?: string;
          owner_profile_id: string;
          source: string;
          tenant_id: string;
          title: string;
          version: number;
        };
        Update: {
          action?: string;
          category?: string;
          changed_at?: string;
          changed_by_profile_id?: string;
          content?: string;
          entry_id?: string;
          id?: string;
          owner_profile_id?: string;
          source?: string;
          tenant_id?: string;
          title?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "eve_admin_memory_history_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_admin_memory_settings: {
        Row: {
          auto_save_enabled: boolean;
          category: string;
          created_at: string;
          deleted_memory_retention_days: number;
          id: string;
          memory_history_retention_days: number;
          owner_profile_id: string;
          tenant_id: string;
          updated_at: string;
          updated_by_profile_id: string;
        };
        ComputedFields: never;
        Insert: {
          auto_save_enabled?: boolean;
          category: string;
          created_at?: string;
          deleted_memory_retention_days?: number;
          id?: string;
          memory_history_retention_days?: number;
          owner_profile_id: string;
          tenant_id: string;
          updated_at?: string;
          updated_by_profile_id: string;
        };
        Update: {
          auto_save_enabled?: boolean;
          category?: string;
          created_at?: string;
          deleted_memory_retention_days?: number;
          id?: string;
          memory_history_retention_days?: number;
          owner_profile_id?: string;
          tenant_id?: string;
          updated_at?: string;
          updated_by_profile_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_admin_memory_settings_owner_profile_id_fkey";
            columns: ["owner_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_admin_memory_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_admin_memory_settings_updated_by_profile_id_fkey";
            columns: ["updated_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_ai_settings_grants: {
        Row: {
          created_at: string;
          granted_by_profile_id: string | null;
          id: string;
          is_active: boolean;
          permission: string;
          profile_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          granted_by_profile_id?: string | null;
          id?: string;
          is_active?: boolean;
          permission?: string;
          profile_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          granted_by_profile_id?: string | null;
          id?: string;
          is_active?: boolean;
          permission?: string;
          profile_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_ai_settings_grants_granted_by_profile_id_fkey";
            columns: ["granted_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_ai_settings_grants_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_ai_settings_grants_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_approval_policies: {
        Row: {
          created_at: string;
          operational_mode: string;
          trust_zone: string;
          updated_at: string;
          updated_by_profile_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          operational_mode: string;
          trust_zone: string;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Update: {
          created_at?: string;
          operational_mode?: string;
          trust_zone?: string;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "eve_approval_policies_updated_by_profile_id_fkey";
            columns: ["updated_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_audit_events: {
        Row: {
          action: string;
          actor_id: string;
          actor_profile_id: string | null;
          actor_role: string | null;
          change_summary: string;
          created_at: string;
          debug_metadata: NonNullable<Json>;
          decision_summary: string;
          evidence_summary: string;
          expires_at: string;
          governance_state_version: number | null;
          id: string;
          identity_mode: string;
          initiator_id: string;
          initiator_type: string;
          model_role: string;
          policy_id: string;
          policy_status: string;
          redaction_version: string;
          result: string;
          retention_category: string;
          run_id: string | null;
          subagent_name: string | null;
          target: string | null;
          tenant_id: string | null;
          tool_name: string | null;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_id: string;
          actor_profile_id?: string | null;
          actor_role?: string | null;
          change_summary: string;
          created_at?: string;
          debug_metadata?: NonNullable<Json>;
          decision_summary: string;
          evidence_summary: string;
          expires_at?: string;
          governance_state_version?: number | null;
          id?: string;
          identity_mode: string;
          initiator_id: string;
          initiator_type: string;
          model_role?: string;
          policy_id: string;
          policy_status: string;
          redaction_version?: string;
          result: string;
          retention_category?: string;
          run_id?: string | null;
          subagent_name?: string | null;
          target?: string | null;
          tenant_id?: string | null;
          tool_name?: string | null;
        };
        Update: {
          action?: string;
          actor_id?: string;
          actor_profile_id?: string | null;
          actor_role?: string | null;
          change_summary?: string;
          created_at?: string;
          debug_metadata?: NonNullable<Json>;
          decision_summary?: string;
          evidence_summary?: string;
          expires_at?: string;
          governance_state_version?: number | null;
          id?: string;
          identity_mode?: string;
          initiator_id?: string;
          initiator_type?: string;
          model_role?: string;
          policy_id?: string;
          policy_status?: string;
          redaction_version?: string;
          result?: string;
          retention_category?: string;
          run_id?: string | null;
          subagent_name?: string | null;
          target?: string | null;
          tenant_id?: string | null;
          tool_name?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "eve_audit_events_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_audit_events_retention_category_fkey";
            columns: ["retention_category"];
            isOneToOne: false;
            referencedRelation: "eve_retention_categories";
            referencedColumns: ["category"];
          },
          {
            foreignKeyName: "eve_audit_events_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "eve_run_summaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_audit_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_budget_emergency_overrides: {
        Row: {
          additional_input_tokens: number;
          additional_output_tokens: number;
          additional_requests: number;
          additional_usd_micros: number;
          budget_id: string;
          created_at: string;
          created_by_profile_id: string;
          expires_at: string;
          id: string;
          reason: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          additional_input_tokens?: number;
          additional_output_tokens?: number;
          additional_requests?: number;
          additional_usd_micros?: number;
          budget_id: string;
          created_at?: string;
          created_by_profile_id: string;
          expires_at: string;
          id?: string;
          reason: string;
          tenant_id: string;
        };
        Update: {
          additional_input_tokens?: number;
          additional_output_tokens?: number;
          additional_requests?: number;
          additional_usd_micros?: number;
          budget_id?: string;
          created_at?: string;
          created_by_profile_id?: string;
          expires_at?: string;
          id?: string;
          reason?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_budget_emergency_overrides_budget_id_fkey";
            columns: ["budget_id"];
            isOneToOne: false;
            referencedRelation: "eve_operational_budgets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_budget_emergency_overrides_created_by_profile_id_fkey";
            columns: ["created_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_budget_emergency_overrides_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_budget_usage_windows: {
        Row: {
          budget_id: string;
          id: string;
          tenant_id: string;
          updated_at: string;
          used_input_tokens: number;
          used_output_tokens: number;
          used_requests: number;
          used_usd_micros: number;
          window_started_at: string;
        };
        ComputedFields: never;
        Insert: {
          budget_id: string;
          id?: string;
          tenant_id: string;
          updated_at?: string;
          used_input_tokens?: number;
          used_output_tokens?: number;
          used_requests?: number;
          used_usd_micros?: number;
          window_started_at: string;
        };
        Update: {
          budget_id?: string;
          id?: string;
          tenant_id?: string;
          updated_at?: string;
          used_input_tokens?: number;
          used_output_tokens?: number;
          used_requests?: number;
          used_usd_micros?: number;
          window_started_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_budget_usage_windows_budget_id_fkey";
            columns: ["budget_id"];
            isOneToOne: false;
            referencedRelation: "eve_operational_budgets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_budget_usage_windows_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_engineering_findings: {
        Row: {
          created_at: string;
          decision_summary: string;
          dedupe_key: string;
          downstream_outcome: NonNullable<Json>;
          first_observed_at: string;
          id: string;
          last_observed_at: string;
          monitor_id: string;
          observation_count: number;
          policy_version: number;
          run_id: string;
          safe_evidence: NonNullable<Json>;
          severity: string;
          signal_type: string;
          status: string;
          target_id: string;
          target_revision: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          decision_summary: string;
          dedupe_key: string;
          downstream_outcome?: NonNullable<Json>;
          first_observed_at: string;
          id: string;
          last_observed_at: string;
          monitor_id: string;
          observation_count?: number;
          policy_version: number;
          run_id: string;
          safe_evidence: NonNullable<Json>;
          severity: string;
          signal_type: string;
          status: string;
          target_id: string;
          target_revision: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          decision_summary?: string;
          dedupe_key?: string;
          downstream_outcome?: NonNullable<Json>;
          first_observed_at?: string;
          id?: string;
          last_observed_at?: string;
          monitor_id?: string;
          observation_count?: number;
          policy_version?: number;
          run_id?: string;
          safe_evidence?: NonNullable<Json>;
          severity?: string;
          signal_type?: string;
          status?: string;
          target_id?: string;
          target_revision?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_engineering_findings_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "eve_engineering_monitor_runs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_engineering_findings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_engineering_findings_tenant_id_monitor_id_fkey";
            columns: ["tenant_id", "monitor_id"];
            isOneToOne: false;
            referencedRelation: "eve_engineering_monitor_configs";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      eve_engineering_monitor_configs: {
        Row: {
          checkpoint: string | null;
          created_at: string;
          dedupe_window_seconds: number;
          destination_policy: NonNullable<Json>;
          enabled: boolean;
          freshness_window_seconds: number;
          id: string;
          last_error_summary: string | null;
          last_run_at: string | null;
          lease_expires_at: string | null;
          lease_token: string | null;
          monitor_type: string;
          next_run_at: string;
          owner_key: string;
          paused: boolean;
          policy_version: number;
          repo_name: string;
          repo_owner: string;
          schedule: string;
          severity_rules: NonNullable<Json>;
          source_type: string;
          tenant_id: string;
          threshold: NonNullable<Json>;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          checkpoint?: string | null;
          created_at?: string;
          dedupe_window_seconds: number;
          destination_policy?: NonNullable<Json>;
          enabled?: boolean;
          freshness_window_seconds: number;
          id: string;
          last_error_summary?: string | null;
          last_run_at?: string | null;
          lease_expires_at?: string | null;
          lease_token?: string | null;
          monitor_type: string;
          next_run_at: string;
          owner_key: string;
          paused?: boolean;
          policy_version: number;
          repo_name: string;
          repo_owner: string;
          schedule: string;
          severity_rules?: NonNullable<Json>;
          source_type: string;
          tenant_id: string;
          threshold?: NonNullable<Json>;
          updated_at?: string;
        };
        Update: {
          checkpoint?: string | null;
          created_at?: string;
          dedupe_window_seconds?: number;
          destination_policy?: NonNullable<Json>;
          enabled?: boolean;
          freshness_window_seconds?: number;
          id?: string;
          last_error_summary?: string | null;
          last_run_at?: string | null;
          lease_expires_at?: string | null;
          lease_token?: string | null;
          monitor_type?: string;
          next_run_at?: string;
          owner_key?: string;
          paused?: boolean;
          policy_version?: number;
          repo_name?: string;
          repo_owner?: string;
          schedule?: string;
          severity_rules?: NonNullable<Json>;
          source_type?: string;
          tenant_id?: string;
          threshold?: NonNullable<Json>;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_engineering_monitor_configs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_engineering_monitor_runs: {
        Row: {
          completed_at: string | null;
          created_at: string;
          finding_count: number;
          id: string;
          monitor_id: string;
          policy_version: number;
          reason: string | null;
          session_id: string;
          started_at: string;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          created_at?: string;
          finding_count?: number;
          id: string;
          monitor_id: string;
          policy_version: number;
          reason?: string | null;
          session_id: string;
          started_at: string;
          status: string;
          tenant_id: string;
        };
        Update: {
          completed_at?: string | null;
          created_at?: string;
          finding_count?: number;
          id?: string;
          monitor_id?: string;
          policy_version?: number;
          reason?: string | null;
          session_id?: string;
          started_at?: string;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_engineering_monitor_runs_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "eve_session_ownership";
            referencedColumns: ["session_id"];
          },
          {
            foreignKeyName: "eve_engineering_monitor_runs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_engineering_monitor_runs_tenant_id_monitor_id_fkey";
            columns: ["tenant_id", "monitor_id"];
            isOneToOne: false;
            referencedRelation: "eve_engineering_monitor_configs";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      eve_governance_state: {
        Row: {
          created_at: string;
          emergency_off: boolean;
          id: string;
          kill_switch_state: NonNullable<Json>;
          policy_status: string;
          policy_summary: string | null;
          release_enabled: boolean;
          state_version: number;
          updated_at: string;
          updated_by_profile_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          emergency_off?: boolean;
          id?: string;
          kill_switch_state?: NonNullable<Json>;
          policy_status?: string;
          policy_summary?: string | null;
          release_enabled?: boolean;
          state_version?: number;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Update: {
          created_at?: string;
          emergency_off?: boolean;
          id?: string;
          kill_switch_state?: NonNullable<Json>;
          policy_status?: string;
          policy_summary?: string | null;
          release_enabled?: boolean;
          state_version?: number;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "eve_governance_state_updated_by_profile_id_fkey";
            columns: ["updated_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_launch_manifests: {
        Row: {
          audit_id: string;
          content_hash: string;
          created_at: string;
          created_by_profile_id: string;
          deployment_id: string;
          document: NonNullable<Json>;
          environment: string;
          eval_config_revision: string;
          evaluation: NonNullable<Json>;
          expires_at: string;
          generated_at: string;
          governance_state_version: number;
          id: string;
          migration_version: string;
          model_policy_revision: string;
          policy_version: number;
          retention_category: string;
          retention_expires_at: string;
          revision: string;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          audit_id: string;
          content_hash: string;
          created_at?: string;
          created_by_profile_id: string;
          deployment_id: string;
          document: NonNullable<Json>;
          environment: string;
          eval_config_revision: string;
          evaluation: NonNullable<Json>;
          expires_at: string;
          generated_at: string;
          governance_state_version: number;
          id?: string;
          migration_version: string;
          model_policy_revision: string;
          policy_version: number;
          retention_category?: string;
          retention_expires_at: string;
          revision: string;
          status: string;
          tenant_id: string;
        };
        Update: {
          audit_id?: string;
          content_hash?: string;
          created_at?: string;
          created_by_profile_id?: string;
          deployment_id?: string;
          document?: NonNullable<Json>;
          environment?: string;
          eval_config_revision?: string;
          evaluation?: NonNullable<Json>;
          expires_at?: string;
          generated_at?: string;
          governance_state_version?: number;
          id?: string;
          migration_version?: string;
          model_policy_revision?: string;
          policy_version?: number;
          retention_category?: string;
          retention_expires_at?: string;
          revision?: string;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_launch_manifests_audit_id_fkey";
            columns: ["audit_id"];
            isOneToOne: false;
            referencedRelation: "eve_audit_events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_manifests_created_by_profile_id_fkey";
            columns: ["created_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_manifests_retention_category_fkey";
            columns: ["retention_category"];
            isOneToOne: false;
            referencedRelation: "eve_retention_categories";
            referencedColumns: ["category"];
          },
          {
            foreignKeyName: "eve_launch_manifests_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_launch_permission_grants: {
        Row: {
          created_at: string;
          granted_by_profile_id: string;
          id: string;
          is_active: boolean;
          permission: string;
          profile_id: string;
          reason: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          granted_by_profile_id: string;
          id?: string;
          is_active?: boolean;
          permission: string;
          profile_id: string;
          reason: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          granted_by_profile_id?: string;
          id?: string;
          is_active?: boolean;
          permission?: string;
          profile_id?: string;
          reason?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_launch_permission_grants_granted_by_profile_id_fkey";
            columns: ["granted_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_permission_grants_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_permission_grants_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_launch_records: {
        Row: {
          activated_at: string;
          activated_by_profile_id: string;
          activation_audit_id: string;
          canary_deadline: string;
          canary_results: Json | null;
          close_audit_id: string | null;
          closed_at: string | null;
          created_at: string;
          id: string;
          manifest_id: string;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          activated_at?: string;
          activated_by_profile_id: string;
          activation_audit_id: string;
          canary_deadline: string;
          canary_results?: Json | null;
          close_audit_id?: string | null;
          closed_at?: string | null;
          created_at?: string;
          id?: string;
          manifest_id: string;
          status: string;
          tenant_id: string;
        };
        Update: {
          activated_at?: string;
          activated_by_profile_id?: string;
          activation_audit_id?: string;
          canary_deadline?: string;
          canary_results?: Json | null;
          close_audit_id?: string | null;
          closed_at?: string | null;
          created_at?: string;
          id?: string;
          manifest_id?: string;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_launch_records_activated_by_profile_id_fkey";
            columns: ["activated_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_records_activation_audit_id_fkey";
            columns: ["activation_audit_id"];
            isOneToOne: false;
            referencedRelation: "eve_audit_events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_records_close_audit_id_fkey";
            columns: ["close_audit_id"];
            isOneToOne: false;
            referencedRelation: "eve_audit_events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_records_manifest_id_fkey";
            columns: ["manifest_id"];
            isOneToOne: true;
            referencedRelation: "eve_launch_manifests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_records_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_launch_reviews: {
        Row: {
          audit_id: string;
          created_at: string;
          decision: string;
          id: string;
          manifest_id: string;
          reviewer_profile_id: string;
          reviewer_role: string;
          summary: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          audit_id: string;
          created_at?: string;
          decision: string;
          id?: string;
          manifest_id: string;
          reviewer_profile_id: string;
          reviewer_role: string;
          summary: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          audit_id?: string;
          created_at?: string;
          decision?: string;
          id?: string;
          manifest_id?: string;
          reviewer_profile_id?: string;
          reviewer_role?: string;
          summary?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_launch_reviews_audit_id_fkey";
            columns: ["audit_id"];
            isOneToOne: false;
            referencedRelation: "eve_audit_events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_reviews_manifest_id_fkey";
            columns: ["manifest_id"];
            isOneToOne: false;
            referencedRelation: "eve_launch_manifests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_reviews_reviewer_profile_id_fkey";
            columns: ["reviewer_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_launch_reviews_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_model_budget_overrides: {
        Row: {
          additional_input_tokens: number;
          additional_output_tokens: number;
          additional_requests: number;
          additional_usd_micros: number;
          created_at: string;
          created_by_profile_id: string;
          expires_at: string;
          id: string;
          policy_id: string;
          reason: string;
          scope_id: string;
          scope_type: string;
        };
        ComputedFields: never;
        Insert: {
          additional_input_tokens?: number;
          additional_output_tokens?: number;
          additional_requests?: number;
          additional_usd_micros?: number;
          created_at?: string;
          created_by_profile_id: string;
          expires_at: string;
          id?: string;
          policy_id: string;
          reason: string;
          scope_id: string;
          scope_type: string;
        };
        Update: {
          additional_input_tokens?: number;
          additional_output_tokens?: number;
          additional_requests?: number;
          additional_usd_micros?: number;
          created_at?: string;
          created_by_profile_id?: string;
          expires_at?: string;
          id?: string;
          policy_id?: string;
          reason?: string;
          scope_id?: string;
          scope_type?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_model_budget_overrides_created_by_profile_id_fkey";
            columns: ["created_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_model_budget_overrides_policy_id_fkey";
            columns: ["policy_id"];
            isOneToOne: false;
            referencedRelation: "eve_model_policies";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_model_policies: {
        Row: {
          activated_at: string | null;
          created_at: string;
          created_by_profile_id: string;
          eval_status: string;
          eval_summary: Json | null;
          evaluated_at: string | null;
          id: string;
          policy: NonNullable<Json>;
          policy_hash: string;
          previous_policy_id: string | null;
          scope_type: string;
          status: string;
          tenant_id: string | null;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          activated_at?: string | null;
          created_at?: string;
          created_by_profile_id: string;
          eval_status?: string;
          eval_summary?: Json | null;
          evaluated_at?: string | null;
          id?: string;
          policy: NonNullable<Json>;
          policy_hash: string;
          previous_policy_id?: string | null;
          scope_type?: string;
          status?: string;
          tenant_id?: string | null;
          updated_at?: string;
          version: number;
        };
        Update: {
          activated_at?: string | null;
          created_at?: string;
          created_by_profile_id?: string;
          eval_status?: string;
          eval_summary?: Json | null;
          evaluated_at?: string | null;
          id?: string;
          policy?: NonNullable<Json>;
          policy_hash?: string;
          previous_policy_id?: string | null;
          scope_type?: string;
          status?: string;
          tenant_id?: string | null;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "eve_model_policies_created_by_profile_id_fkey";
            columns: ["created_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_model_policies_previous_policy_id_fkey";
            columns: ["previous_policy_id"];
            isOneToOne: false;
            referencedRelation: "eve_model_policies";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_model_policies_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_notification_attempts: {
        Row: {
          attempt_number: number;
          created_at: string;
          error_code: string | null;
          id: string;
          notification_id: string;
          provider_response_class: string;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          attempt_number: number;
          created_at?: string;
          error_code?: string | null;
          id?: string;
          notification_id: string;
          provider_response_class: string;
          status: string;
          tenant_id: string;
        };
        Update: {
          attempt_number?: number;
          created_at?: string;
          error_code?: string | null;
          id?: string;
          notification_id?: string;
          provider_response_class?: string;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_notification_attempts_notification_id_fkey";
            columns: ["notification_id"];
            isOneToOne: false;
            referencedRelation: "eve_notification_records";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_notification_attempts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_notification_channel_configs: {
        Row: {
          channel: string;
          created_at: string;
          dedupe_window_seconds: number;
          destination_key: string;
          enabled: boolean;
          max_attempts: number;
          minimum_severity: string;
          paused: boolean;
          policy_version: number;
          retry_base_seconds: number;
          rich_detail_enabled: boolean;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          channel: string;
          created_at?: string;
          dedupe_window_seconds: number;
          destination_key: string;
          enabled?: boolean;
          max_attempts: number;
          minimum_severity: string;
          paused?: boolean;
          policy_version: number;
          retry_base_seconds: number;
          rich_detail_enabled?: boolean;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          channel?: string;
          created_at?: string;
          dedupe_window_seconds?: number;
          destination_key?: string;
          enabled?: boolean;
          max_attempts?: number;
          minimum_severity?: string;
          paused?: boolean;
          policy_version?: number;
          retry_base_seconds?: number;
          rich_detail_enabled?: boolean;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_notification_channel_configs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_notification_recipient_configs: {
        Row: {
          created_at: string;
          enabled: boolean;
          opted_out: boolean;
          profile_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          enabled?: boolean;
          opted_out?: boolean;
          profile_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          enabled?: boolean;
          opted_out?: boolean;
          profile_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_notification_recipient_configs_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_notification_recipient_configs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_notification_records: {
        Row: {
          attempt_count: number;
          channel: string;
          created_at: string;
          dedupe_key: string;
          delivery_expires_at: string;
          destination_class: string;
          finding_id: string | null;
          id: string;
          idempotency_key: string;
          last_error_code: string | null;
          lease_expires_at: string | null;
          lease_token: string | null;
          next_attempt_at: string;
          provider_message_id: string | null;
          provider_response_class: string | null;
          recipient_profile_id: string | null;
          retention_category: string;
          retention_expires_at: string;
          safe_envelope: NonNullable<Json>;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          attempt_count?: number;
          channel: string;
          created_at?: string;
          dedupe_key: string;
          delivery_expires_at: string;
          destination_class: string;
          finding_id?: string | null;
          id: string;
          idempotency_key: string;
          last_error_code?: string | null;
          lease_expires_at?: string | null;
          lease_token?: string | null;
          next_attempt_at: string;
          provider_message_id?: string | null;
          provider_response_class?: string | null;
          recipient_profile_id?: string | null;
          retention_category: string;
          retention_expires_at: string;
          safe_envelope: NonNullable<Json>;
          status: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          attempt_count?: number;
          channel?: string;
          created_at?: string;
          dedupe_key?: string;
          delivery_expires_at?: string;
          destination_class?: string;
          finding_id?: string | null;
          id?: string;
          idempotency_key?: string;
          last_error_code?: string | null;
          lease_expires_at?: string | null;
          lease_token?: string | null;
          next_attempt_at?: string;
          provider_message_id?: string | null;
          provider_response_class?: string | null;
          recipient_profile_id?: string | null;
          retention_category?: string;
          retention_expires_at?: string;
          safe_envelope?: NonNullable<Json>;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_notification_records_finding_fkey";
            columns: ["tenant_id", "finding_id"];
            isOneToOne: false;
            referencedRelation: "eve_engineering_findings";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "eve_notification_records_recipient_profile_id_fkey";
            columns: ["recipient_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_notification_records_retention_category_fkey";
            columns: ["retention_category"];
            isOneToOne: false;
            referencedRelation: "eve_retention_categories";
            referencedColumns: ["category"];
          },
          {
            foreignKeyName: "eve_notification_records_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_operational_budgets: {
        Row: {
          created_at: string;
          id: string;
          max_input_tokens: number;
          max_output_tokens: number;
          max_requests: number;
          max_usd_micros: number;
          scope_id: string;
          scope_type: string;
          updated_at: string;
          window_seconds: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          max_input_tokens: number;
          max_output_tokens: number;
          max_requests: number;
          max_usd_micros: number;
          scope_id: string;
          scope_type: string;
          updated_at?: string;
          window_seconds: number;
        };
        Update: {
          created_at?: string;
          id?: string;
          max_input_tokens?: number;
          max_output_tokens?: number;
          max_requests?: number;
          max_usd_micros?: number;
          scope_id?: string;
          scope_type?: string;
          updated_at?: string;
          window_seconds?: number;
        };
        Relationships: [];
      };
      eve_policy_decisions: {
        Row: {
          action_id: string;
          actor_id: string | null;
          actor_profile_id: string | null;
          approval_id: string | null;
          budget_id: string | null;
          created_at: string;
          decision: string;
          id: string;
          identity_mode: string | null;
          reason: string;
          session_id: string | null;
          target_key: string;
          tenant_id: string;
          trust_zone: string;
          write_class: string;
        };
        ComputedFields: never;
        Insert: {
          action_id: string;
          actor_id?: string | null;
          actor_profile_id?: string | null;
          approval_id?: string | null;
          budget_id?: string | null;
          created_at?: string;
          decision: string;
          id?: string;
          identity_mode?: string | null;
          reason: string;
          session_id?: string | null;
          target_key: string;
          tenant_id: string;
          trust_zone: string;
          write_class: string;
        };
        Update: {
          action_id?: string;
          actor_id?: string | null;
          actor_profile_id?: string | null;
          approval_id?: string | null;
          budget_id?: string | null;
          created_at?: string;
          decision?: string;
          id?: string;
          identity_mode?: string | null;
          reason?: string;
          session_id?: string | null;
          target_key?: string;
          tenant_id?: string;
          trust_zone?: string;
          write_class?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_policy_decisions_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_policy_decisions_approval_id_fkey";
            columns: ["approval_id"];
            isOneToOne: false;
            referencedRelation: "eve_action_approvals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_policy_decisions_budget_id_fkey";
            columns: ["budget_id"];
            isOneToOne: false;
            referencedRelation: "eve_operational_budgets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_policy_decisions_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "eve_session_ownership";
            referencedColumns: ["session_id"];
          },
          {
            foreignKeyName: "eve_policy_decisions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_policy_permission_grants: {
        Row: {
          created_at: string;
          granted_by_profile_id: string;
          id: string;
          is_active: boolean;
          permission: string;
          profile_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          granted_by_profile_id: string;
          id?: string;
          is_active?: boolean;
          permission: string;
          profile_id: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          granted_by_profile_id?: string;
          id?: string;
          is_active?: boolean;
          permission?: string;
          profile_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_policy_permission_grants_granted_by_profile_id_fkey";
            columns: ["granted_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_policy_permission_grants_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_policy_permission_grants_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_policy_tracer_artifacts: {
        Row: {
          action_id: string;
          created_at: string;
          created_by_profile_id: string;
          id: string;
          target_key: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          action_id: string;
          created_at?: string;
          created_by_profile_id: string;
          id?: string;
          target_key: string;
          tenant_id: string;
        };
        Update: {
          action_id?: string;
          created_at?: string;
          created_by_profile_id?: string;
          id?: string;
          target_key?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_policy_tracer_artifacts_action_id_fkey";
            columns: ["action_id"];
            isOneToOne: false;
            referencedRelation: "eve_action_policy_catalog";
            referencedColumns: ["action_id"];
          },
          {
            foreignKeyName: "eve_policy_tracer_artifacts_created_by_profile_id_fkey";
            columns: ["created_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_policy_tracer_artifacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_replay_artifacts: {
        Row: {
          artifact_kind: string;
          byte_size: number | null;
          category: string;
          content_type: string | null;
          created_at: string;
          deletion_started_at: string | null;
          expires_at: string;
          id: string;
          owner_profile_id: string;
          redacted_summary: string;
          redaction_version: string;
          run_id: string | null;
          sha256: string | null;
          status: string;
          storage_bucket: string;
          storage_deleted_at: string | null;
          storage_path: string;
          tenant_id: string;
          updated_at: string;
          uploaded_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          artifact_kind: string;
          byte_size?: number | null;
          category?: string;
          content_type?: string | null;
          created_at?: string;
          deletion_started_at?: string | null;
          expires_at: string;
          id?: string;
          owner_profile_id: string;
          redacted_summary: string;
          redaction_version?: string;
          run_id?: string | null;
          sha256?: string | null;
          status?: string;
          storage_bucket?: string;
          storage_deleted_at?: string | null;
          storage_path: string;
          tenant_id: string;
          updated_at?: string;
          uploaded_at?: string | null;
        };
        Update: {
          artifact_kind?: string;
          byte_size?: number | null;
          category?: string;
          content_type?: string | null;
          created_at?: string;
          deletion_started_at?: string | null;
          expires_at?: string;
          id?: string;
          owner_profile_id?: string;
          redacted_summary?: string;
          redaction_version?: string;
          run_id?: string | null;
          sha256?: string | null;
          status?: string;
          storage_bucket?: string;
          storage_deleted_at?: string | null;
          storage_path?: string;
          tenant_id?: string;
          updated_at?: string;
          uploaded_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "eve_replay_artifacts_category_fkey";
            columns: ["category"];
            isOneToOne: false;
            referencedRelation: "eve_retention_categories";
            referencedColumns: ["category"];
          },
          {
            foreignKeyName: "eve_replay_artifacts_owner_profile_id_fkey";
            columns: ["owner_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_replay_artifacts_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "eve_run_summaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_replay_artifacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_retention_categories: {
        Row: {
          category: string;
          created_at: string;
          description: string;
          metadata_only: boolean;
          retention_days: number;
          updated_at: string;
          updated_by_profile_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          category: string;
          created_at?: string;
          description: string;
          metadata_only?: boolean;
          retention_days: number;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Update: {
          category?: string;
          created_at?: string;
          description?: string;
          metadata_only?: boolean;
          retention_days?: number;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "eve_retention_categories_updated_by_profile_id_fkey";
            columns: ["updated_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_retention_holds: {
        Row: {
          cleared_at: string | null;
          cleared_by_profile_id: string | null;
          cleared_reason: string | null;
          created_at: string;
          hold_type: string;
          id: string;
          reason: string;
          scope_type: string;
          set_by_profile_id: string;
          status: string;
          target_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cleared_at?: string | null;
          cleared_by_profile_id?: string | null;
          cleared_reason?: string | null;
          created_at?: string;
          hold_type: string;
          id?: string;
          reason: string;
          scope_type: string;
          set_by_profile_id: string;
          status?: string;
          target_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          cleared_at?: string | null;
          cleared_by_profile_id?: string | null;
          cleared_reason?: string | null;
          created_at?: string;
          hold_type?: string;
          id?: string;
          reason?: string;
          scope_type?: string;
          set_by_profile_id?: string;
          status?: string;
          target_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_retention_holds_cleared_by_profile_id_fkey";
            columns: ["cleared_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_retention_holds_set_by_profile_id_fkey";
            columns: ["set_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_retention_holds_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_retention_lifecycle_events: {
        Row: {
          action: string;
          actor_profile_id: string | null;
          created_at: string;
          detail: NonNullable<Json>;
          id: string;
          target_id: string;
          target_type: string;
          tenant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_profile_id?: string | null;
          created_at?: string;
          detail?: NonNullable<Json>;
          id?: string;
          target_id: string;
          target_type: string;
          tenant_id?: string | null;
        };
        Update: {
          action?: string;
          actor_profile_id?: string | null;
          created_at?: string;
          detail?: NonNullable<Json>;
          id?: string;
          target_id?: string;
          target_type?: string;
          tenant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "eve_retention_lifecycle_events_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_retention_lifecycle_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_run_summaries: {
        Row: {
          accountable_trigger: string | null;
          action: string;
          created_at: string;
          decision_reason: string;
          expires_at: string;
          governance_decision: string;
          id: string;
          initiated_by_profile_id: string | null;
          retention_category: string;
          state_version: number | null;
          status: string;
          summary: NonNullable<Json>;
          target: string | null;
          tenant_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          accountable_trigger?: string | null;
          action: string;
          created_at?: string;
          decision_reason: string;
          expires_at?: string;
          governance_decision: string;
          id?: string;
          initiated_by_profile_id?: string | null;
          retention_category?: string;
          state_version?: number | null;
          status: string;
          summary?: NonNullable<Json>;
          target?: string | null;
          tenant_id?: string | null;
          updated_at?: string;
        };
        Update: {
          accountable_trigger?: string | null;
          action?: string;
          created_at?: string;
          decision_reason?: string;
          expires_at?: string;
          governance_decision?: string;
          id?: string;
          initiated_by_profile_id?: string | null;
          retention_category?: string;
          state_version?: number | null;
          status?: string;
          summary?: NonNullable<Json>;
          target?: string | null;
          tenant_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_run_summaries_initiated_by_profile_id_fkey";
            columns: ["initiated_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_run_summaries_retention_category_fkey";
            columns: ["retention_category"];
            isOneToOne: false;
            referencedRelation: "eve_retention_categories";
            referencedColumns: ["category"];
          },
          {
            foreignKeyName: "eve_run_summaries_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_session_ownership: {
        Row: {
          actor_role: string | null;
          created_at: string;
          identity_mode: string;
          initiator_id: string;
          initiator_type: string;
          owner_actor_id: string;
          owner_profile_id: string | null;
          session_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          actor_role?: string | null;
          created_at?: string;
          identity_mode: string;
          initiator_id: string;
          initiator_type: string;
          owner_actor_id: string;
          owner_profile_id?: string | null;
          session_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          actor_role?: string | null;
          created_at?: string;
          identity_mode?: string;
          initiator_id?: string;
          initiator_type?: string;
          owner_actor_id?: string;
          owner_profile_id?: string | null;
          session_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_session_ownership_owner_profile_id_fkey";
            columns: ["owner_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_session_ownership_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_shared_context_claims: {
        Row: {
          accountable_run_id: string;
          category: string;
          confidence_bps: number;
          created_at: string;
          evidence: NonNullable<Json>;
          field_path: string;
          id: string;
          provenance: NonNullable<Json>;
          related_claim_ids: string[];
          relationship: string;
          risk: string;
          root_session_id: string;
          schema_version: number;
          session_id: string;
          tenant_id: string;
          value: NonNullable<Json>;
          writer_subagent_id: string;
        };
        ComputedFields: never;
        Insert: {
          accountable_run_id: string;
          category: string;
          confidence_bps: number;
          created_at?: string;
          evidence: NonNullable<Json>;
          field_path: string;
          id: string;
          provenance: NonNullable<Json>;
          related_claim_ids?: string[];
          relationship: string;
          risk: string;
          root_session_id: string;
          schema_version: number;
          session_id: string;
          tenant_id: string;
          value: NonNullable<Json>;
          writer_subagent_id: string;
        };
        Update: {
          accountable_run_id?: string;
          category?: string;
          confidence_bps?: number;
          created_at?: string;
          evidence?: NonNullable<Json>;
          field_path?: string;
          id?: string;
          provenance?: NonNullable<Json>;
          related_claim_ids?: string[];
          relationship?: string;
          risk?: string;
          root_session_id?: string;
          schema_version?: number;
          session_id?: string;
          tenant_id?: string;
          value?: NonNullable<Json>;
          writer_subagent_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_shared_context_claims_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_shared_context_conflicts: {
        Row: {
          claim_ids: string[];
          created_at: string;
          field_path: string;
          id: string;
          risk: string;
          root_session_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          claim_ids: string[];
          created_at?: string;
          field_path: string;
          id: string;
          risk: string;
          root_session_id: string;
          tenant_id: string;
        };
        Update: {
          claim_ids?: string[];
          created_at?: string;
          field_path?: string;
          id?: string;
          risk?: string;
          root_session_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_shared_context_conflicts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      eve_shared_context_resolutions: {
        Row: {
          conflict_id: string;
          created_at: string;
          evidence: NonNullable<Json>;
          id: string;
          outcome: string;
          policy_id: string;
          resolver_actor_id: string;
          selected_claim_ids: string[];
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          conflict_id: string;
          created_at?: string;
          evidence: NonNullable<Json>;
          id: string;
          outcome: string;
          policy_id: string;
          resolver_actor_id: string;
          selected_claim_ids: string[];
          tenant_id: string;
        };
        Update: {
          conflict_id?: string;
          created_at?: string;
          evidence?: NonNullable<Json>;
          id?: string;
          outcome?: string;
          policy_id?: string;
          resolver_actor_id?: string;
          selected_claim_ids?: string[];
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "eve_shared_context_resolutions_conflict_id_fkey";
            columns: ["conflict_id"];
            isOneToOne: true;
            referencedRelation: "eve_shared_context_conflicts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "eve_shared_context_resolutions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      external_identifiers: {
        Row: {
          created_at: string;
          donor_id: string | null;
          external_id: string;
          fund_id: string | null;
          id: string;
          import_batch_id: string | null;
          missionary_id: string | null;
          party_id: string | null;
          source: string;
          target_id: string;
          target_type: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          donor_id?: string | null;
          external_id: string;
          fund_id?: string | null;
          id?: string;
          import_batch_id?: string | null;
          missionary_id?: string | null;
          party_id?: string | null;
          source: string;
          target_id: string;
          target_type: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          donor_id?: string | null;
          external_id?: string;
          fund_id?: string | null;
          id?: string;
          import_batch_id?: string | null;
          missionary_id?: string | null;
          party_id?: string | null;
          source?: string;
          target_id?: string;
          target_type?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "external_identifiers_donor_same_tenant_fk";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "external_identifiers_fund_same_tenant_fk";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "external_identifiers_missionary_same_tenant_fk";
            columns: ["tenant_id", "missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "external_identifiers_party_same_tenant_fk";
            columns: ["tenant_id", "party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "external_identifiers_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      field_policies: {
        Row: {
          editable: boolean;
          exportable: boolean;
          field_key: string;
          record_type: string;
          sensitivity_category: Database["public"]["Enums"]["field_sensitivity_category"];
          surface: string;
          tenant_id: string | null;
          visible: boolean;
        };
        ComputedFields: never;
        Insert: {
          editable?: boolean;
          exportable?: boolean;
          field_key: string;
          record_type: string;
          sensitivity_category?: Database["public"]["Enums"]["field_sensitivity_category"];
          surface: string;
          tenant_id?: string | null;
          visible?: boolean;
        };
        Update: {
          editable?: boolean;
          exportable?: boolean;
          field_key?: string;
          record_type?: string;
          sensitivity_category?: Database["public"]["Enums"]["field_sensitivity_category"];
          surface?: string;
          tenant_id?: string | null;
          visible?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "field_policies_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      follower_requests: {
        Row: {
          access_level: string | null;
          created_at: string | null;
          donor_id: string | null;
          id: string;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          resolved_at: string | null;
          status: string | null;
          tenant_id: string;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          access_level?: string | null;
          created_at?: string | null;
          donor_id?: string | null;
          id?: string;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          resolved_at?: string | null;
          status?: string | null;
          tenant_id: string;
          updated_at?: string | null;
        };
        Update: {
          access_level?: string | null;
          created_at?: string | null;
          donor_id?: string | null;
          id?: string;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          resolved_at?: string | null;
          status?: string | null;
          tenant_id?: string;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "follower_requests_assignment_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "follower_requests_donor_id_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "follower_requests_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "follower_requests_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      follows: {
        Row: {
          approved_at: string | null;
          created_at: string | null;
          donor_id: string | null;
          id: string;
          is_donor: boolean;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          muted: boolean;
          notification_frequency: string | null;
          removal_hidden: boolean;
          status: string;
          status_before_removal: string | null;
          tenant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          approved_at?: string | null;
          created_at?: string | null;
          donor_id?: string | null;
          id?: string;
          is_donor?: boolean;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          muted?: boolean;
          notification_frequency?: string | null;
          removal_hidden?: boolean;
          status?: string;
          status_before_removal?: string | null;
          tenant_id?: string | null;
        };
        Update: {
          approved_at?: string | null;
          created_at?: string | null;
          donor_id?: string | null;
          id?: string;
          is_donor?: boolean;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          muted?: boolean;
          notification_frequency?: string | null;
          removal_hidden?: boolean;
          status?: string;
          status_before_removal?: string | null;
          tenant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "follows_assignment_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "follows_donor_id_fkey";
            columns: ["donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "follows_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "follows_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      funds: {
        Row: {
          created_at: string | null;
          currency: string | null;
          current_amount: number;
          deductibility_policy: string | null;
          description: string | null;
          end_date: string | null;
          fund_code: string;
          fund_kind: string;
          goal_amount: number;
          goods_services_fmv: number | null;
          id: string;
          import_batch_id: string | null;
          in_kind_description: string | null;
          is_active: boolean | null;
          is_reserved_fee_cover: boolean;
          legal_entity_id: string;
          missionary_id: string | null;
          name: string;
          public_note: string | null;
          public_visibility: string;
          quid_pro_quo: string | null;
          restriction_class: string;
          shortcut_rank: number | null;
          start_date: string | null;
          system_purpose: string | null;
          target_amount: number;
          tenant_id: string;
          updated_at: string | null;
          donor_fund_label: string | null;
        };
        ComputedFields: "donor_fund_label";
        Insert: {
          created_at?: string | null;
          currency?: string | null;
          current_amount?: number;
          deductibility_policy?: string | null;
          description?: string | null;
          end_date?: string | null;
          fund_code: string;
          fund_kind: string;
          goal_amount?: number;
          goods_services_fmv?: number | null;
          id?: string;
          import_batch_id?: string | null;
          in_kind_description?: string | null;
          is_active?: boolean | null;
          is_reserved_fee_cover?: never;
          legal_entity_id: string;
          missionary_id?: string | null;
          name: string;
          public_note?: string | null;
          public_visibility?: string;
          quid_pro_quo?: string | null;
          restriction_class?: string;
          shortcut_rank?: number | null;
          start_date?: string | null;
          system_purpose?: string | null;
          target_amount?: number;
          tenant_id: string;
          updated_at?: string | null;
        };
        Update: {
          created_at?: string | null;
          currency?: string | null;
          current_amount?: number;
          deductibility_policy?: string | null;
          description?: string | null;
          end_date?: string | null;
          fund_code?: string;
          fund_kind?: string;
          goal_amount?: number;
          goods_services_fmv?: number | null;
          id?: string;
          import_batch_id?: string | null;
          in_kind_description?: string | null;
          is_active?: boolean | null;
          is_reserved_fee_cover?: never;
          legal_entity_id?: string;
          missionary_id?: string | null;
          name?: string;
          public_note?: string | null;
          public_visibility?: string;
          quid_pro_quo?: string | null;
          restriction_class?: string;
          shortcut_rank?: number | null;
          start_date?: string | null;
          system_purpose?: string | null;
          target_amount?: number;
          tenant_id?: string;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "funds_currency_iso_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "funds_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "funds_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "funds_tenant_id_legal_entity_id_fkey";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      gift_disputes: {
        Row: {
          amount_cents: number;
          currency: string;
          dispute_id: string;
          donation_id: string;
          gift_cents: number;
          id: string;
          last_event_id: string;
          livemode: boolean;
          loss_posted: boolean;
          observed_at: string;
          payment_intent_id: string;
          provider_account_ref: string;
          reinstatement_fact_id: string | null;
          reinstates_void_id: string | null;
          reserved_cents: number;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          currency: string;
          dispute_id: string;
          donation_id: string;
          gift_cents: number;
          id?: string;
          last_event_id: string;
          livemode: boolean;
          loss_posted?: boolean;
          observed_at: string;
          payment_intent_id: string;
          provider_account_ref: string;
          reinstatement_fact_id?: string | null;
          reinstates_void_id?: string | null;
          reserved_cents?: never;
          status: string;
          tenant_id: string;
        };
        Update: {
          amount_cents?: number;
          currency?: string;
          dispute_id?: string;
          donation_id?: string;
          gift_cents?: number;
          id?: string;
          last_event_id?: string;
          livemode?: boolean;
          loss_posted?: boolean;
          observed_at?: string;
          payment_intent_id?: string;
          provider_account_ref?: string;
          reinstatement_fact_id?: string | null;
          reinstates_void_id?: string | null;
          reserved_cents?: never;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "gift_disputes_tenant_id_donation_id_provider_account_ref_l_fkey";
            columns: [
              "tenant_id",
              "donation_id",
              "provider_account_ref",
              "livemode",
              "payment_intent_id",
            ];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: [
              "tenant_id",
              "id",
              "provider_account_ref",
              "livemode",
              "stripe_payment_intent_id",
            ];
          },
          {
            foreignKeyName: "gift_disputes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "gift_disputes_tenant_id_last_event_id_provider_account_ref_fkey";
            columns: [
              "tenant_id",
              "last_event_id",
              "provider_account_ref",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "stripe_connect_events";
            referencedColumns: [
              "tenant_id",
              "id",
              "provider_account_id",
              "livemode",
            ];
          },
          {
            foreignKeyName: "gift_disputes_tenant_id_reinstatement_fact_id_fkey";
            columns: ["tenant_id", "reinstatement_fact_id"];
            isOneToOne: false;
            referencedRelation: "gift_receipt_facts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "gift_disputes_tenant_id_reinstates_void_id_fkey";
            columns: ["tenant_id", "reinstates_void_id"];
            isOneToOne: false;
            referencedRelation: "gift_receipt_facts";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      gift_receipt_facts: {
        Row: {
          created_at: string;
          currency: string;
          dating_fact_id: string | null;
          dating_fact_revision: number | null;
          dating_fact_source_digest: string | null;
          disclosure: string;
          donor_address: Json | null;
          donor_id: string;
          donor_legal_name: string;
          fact_reason: string;
          facts_version: number;
          gift_date: string;
          gift_date_time_zone: string | null;
          id: string;
          issued_at: string;
          issuer_country_code: string;
          issuer_legal_name: string;
          issuer_tax_id: string;
          legal_entity_id: string;
          lines_snapshot: NonNullable<Json>;
          posted_gift_id: string;
          receipt_number: number;
          tax_deductible_amount_cents: number;
          tenant_id: string;
          total_amount_cents: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          currency: string;
          dating_fact_id?: string | null;
          dating_fact_revision?: number | null;
          dating_fact_source_digest?: string | null;
          disclosure?: string;
          donor_address?: Json | null;
          donor_id: string;
          donor_legal_name: string;
          fact_reason: string;
          facts_version?: number;
          gift_date: string;
          gift_date_time_zone?: string | null;
          id?: string;
          issued_at?: string;
          issuer_country_code: string;
          issuer_legal_name: string;
          issuer_tax_id: string;
          legal_entity_id: string;
          lines_snapshot: NonNullable<Json>;
          posted_gift_id: string;
          receipt_number: number;
          tax_deductible_amount_cents: number;
          tenant_id: string;
          total_amount_cents: number;
        };
        Update: {
          created_at?: string;
          currency?: string;
          dating_fact_id?: string | null;
          dating_fact_revision?: number | null;
          dating_fact_source_digest?: string | null;
          disclosure?: string;
          donor_address?: Json | null;
          donor_id?: string;
          donor_legal_name?: string;
          fact_reason?: string;
          facts_version?: number;
          gift_date?: string;
          gift_date_time_zone?: string | null;
          id?: string;
          issued_at?: string;
          issuer_country_code?: string;
          issuer_legal_name?: string;
          issuer_tax_id?: string;
          legal_entity_id?: string;
          lines_snapshot?: NonNullable<Json>;
          posted_gift_id?: string;
          receipt_number?: number;
          tax_deductible_amount_cents?: number;
          tenant_id?: string;
          total_amount_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "gift_receipt_facts_dating_fact_fk";
            columns: ["tenant_id", "posted_gift_id", "dating_fact_id"];
            isOneToOne: false;
            referencedRelation: "contribution_dating_facts";
            referencedColumns: ["tenant_id", "posted_gift_id", "id"];
          },
          {
            foreignKeyName: "gift_receipt_facts_donor_same_tenant_fk";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "gift_receipt_facts_gift_fk";
            columns: [
              "tenant_id",
              "posted_gift_id",
              "legal_entity_id",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "posted_gifts";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "currency",
            ];
          },
          {
            foreignKeyName: "gift_receipt_facts_legal_entity_fk";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "gift_receipt_facts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      gift_receipt_files: {
        Row: {
          attempts: number;
          byte_size: number | null;
          claim_token: string | null;
          claimed_at: string | null;
          created_at: string;
          facts_id: string;
          id: string;
          next_attempt_at: string | null;
          pending_reason: string | null;
          prior_delivery_checked_at: string | null;
          prior_delivery_event_id: string | null;
          rendered_at: string | null;
          sha256: string | null;
          status: string;
          storage_key: string | null;
          template_version: number;
          tenant_id: string;
          updated_at: string;
          receipt_file_frozen_projection: string | null;
          receipt_file_reissue_pending: boolean | null;
        };
        ComputedFields:
          | "receipt_file_frozen_projection"
          | "receipt_file_reissue_pending";
        Insert: {
          attempts?: number;
          byte_size?: number | null;
          claim_token?: string | null;
          claimed_at?: string | null;
          created_at?: string;
          facts_id: string;
          id?: string;
          next_attempt_at?: string | null;
          pending_reason?: string | null;
          prior_delivery_checked_at?: string | null;
          prior_delivery_event_id?: string | null;
          rendered_at?: string | null;
          sha256?: string | null;
          status?: string;
          storage_key?: never;
          template_version?: number;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          byte_size?: number | null;
          claim_token?: string | null;
          claimed_at?: string | null;
          created_at?: string;
          facts_id?: string;
          id?: string;
          next_attempt_at?: string | null;
          pending_reason?: string | null;
          prior_delivery_checked_at?: string | null;
          prior_delivery_event_id?: string | null;
          rendered_at?: string | null;
          sha256?: string | null;
          status?: string;
          storage_key?: never;
          template_version?: number;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "gift_receipt_files_facts_fk";
            columns: ["tenant_id", "facts_id"];
            isOneToOne: false;
            referencedRelation: "gift_receipt_facts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "gift_receipt_files_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      gift_receipt_records: {
        Row: {
          created_at: string;
          donation_id: string;
          id: string;
          is_test: boolean;
          payment_method: string | null;
          receipt_number: string;
          snapshot: NonNullable<Json>;
          snapshot_version: number;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          donation_id: string;
          id?: string;
          is_test?: boolean;
          payment_method?: string | null;
          receipt_number: string;
          snapshot?: NonNullable<Json>;
          snapshot_version?: number;
          status: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          donation_id?: string;
          id?: string;
          is_test?: boolean;
          payment_method?: string | null;
          receipt_number?: string;
          snapshot?: NonNullable<Json>;
          snapshot_version?: number;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "gift_receipt_records_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "gift_receipt_records_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      giving_reconciliation_runs: {
        Row: {
          checked_counts: NonNullable<Json>;
          created_at: string;
          findings: NonNullable<Json>;
          finished_at: string | null;
          id: string;
          last_error: string | null;
          requested_by_profile_id: string | null;
          run_type: string;
          started_at: string;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          checked_counts?: NonNullable<Json>;
          created_at?: string;
          findings?: NonNullable<Json>;
          finished_at?: string | null;
          id?: string;
          last_error?: string | null;
          requested_by_profile_id?: string | null;
          run_type: string;
          started_at?: string;
          status?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          checked_counts?: NonNullable<Json>;
          created_at?: string;
          findings?: NonNullable<Json>;
          finished_at?: string | null;
          id?: string;
          last_error?: string | null;
          requested_by_profile_id?: string | null;
          run_type?: string;
          started_at?: string;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "giving_reconciliation_runs_requested_by_profile_id_fkey";
            columns: ["requested_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "giving_reconciliation_runs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      giving_source_codes: {
        Row: {
          code: string;
          created_at: string;
          id: string;
          is_active: boolean;
          label: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          created_at?: string;
          id?: string;
          is_active?: boolean;
          label: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          id?: string;
          is_active?: boolean;
          label?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "giving_source_codes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      giving_target_entity_locks: {
        Row: {
          fund_id: string | null;
          id: string;
          legal_entity_id: string;
          missionary_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          fund_id?: string | null;
          id?: string;
          legal_entity_id: string;
          missionary_id?: string | null;
          tenant_id: string;
        };
        Update: {
          fund_id?: string | null;
          id?: string;
          legal_entity_id?: string;
          missionary_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "giving_target_entity_locks_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "giving_target_entity_locks_tenant_id_fund_id_legal_entity__fkey";
            columns: ["tenant_id", "fund_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "giving_target_entity_locks_tenant_id_missionary_id_legal_e_fkey";
            columns: ["tenant_id", "missionary_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
        ];
      };
      household_members: {
        Row: {
          created_at: string;
          ended_at: string | null;
          household_id: string;
          id: string;
          include_in_greeting: boolean;
          include_in_name: boolean;
          member_party_id: string;
          member_party_kind: string;
          role: string | null;
          started_at: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          ended_at?: string | null;
          household_id: string;
          id?: string;
          include_in_greeting?: boolean;
          include_in_name?: boolean;
          member_party_id: string;
          member_party_kind?: never;
          role?: string | null;
          started_at?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          ended_at?: string | null;
          household_id?: string;
          id?: string;
          include_in_greeting?: boolean;
          include_in_name?: boolean;
          member_party_id?: string;
          member_party_kind?: never;
          role?: string | null;
          started_at?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "household_members_household_fk";
            columns: ["tenant_id", "household_id"];
            isOneToOne: false;
            referencedRelation: "households";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "household_members_member_fk";
            columns: ["tenant_id", "member_party_id", "member_party_kind"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id", "party_kind"];
          },
          {
            foreignKeyName: "household_members_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      households: {
        Row: {
          created_at: string;
          head_party_id: string | null;
          head_party_kind: string;
          id: string;
          include_in_greeting: boolean;
          include_in_name: boolean;
          party_kind: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          head_party_id?: string | null;
          head_party_kind?: never;
          id: string;
          include_in_greeting?: boolean;
          include_in_name?: boolean;
          party_kind?: never;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          head_party_id?: string | null;
          head_party_kind?: never;
          id?: string;
          include_in_greeting?: boolean;
          include_in_name?: boolean;
          party_kind?: never;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "households_head_fk";
            columns: ["tenant_id", "head_party_id", "head_party_kind"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id", "party_kind"];
          },
          {
            foreignKeyName: "households_party_fk";
            columns: ["tenant_id", "id", "party_kind"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id", "party_kind"];
          },
          {
            foreignKeyName: "households_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_deletion_log: {
        Row: {
          artifact_id: string;
          artifact_retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          deleted_at: string;
          environment: string;
          id: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version: number;
          size_bytes: number;
          tenant_id: string;
          verification_result: string;
          verified_at: string;
        };
        ComputedFields: never;
        Insert: {
          artifact_id: string;
          artifact_retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          deleted_at: string;
          environment: string;
          id?: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version: number;
          size_bytes: number;
          tenant_id: string;
          verification_result: string;
          verified_at: string;
        };
        Update: {
          artifact_id?: string;
          artifact_retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          deleted_at?: string;
          environment?: string;
          id?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version?: number;
          size_bytes?: number;
          tenant_id?: string;
          verification_result?: string;
          verified_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_deletion_log_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_gate_evidence: {
        Row: {
          environment: string;
          evidence_reference: string;
          gate_id: string;
          id: string;
          operator_id: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          target: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          evidence_reference: string;
          gate_id: string;
          id?: string;
          operator_id: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          target: string;
          tenant_id: string;
        };
        Update: {
          environment?: string;
          evidence_reference?: string;
          gate_id?: string;
          id?: string;
          operator_id?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          target?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_gate_evidence_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_global_gate_evidence: {
        Row: {
          environment: string;
          evidence_reference: string;
          gate_id: string;
          id: string;
          operator_id: string;
          recorded_at: string;
          target: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          evidence_reference: string;
          gate_id: string;
          id?: string;
          operator_id: string;
          recorded_at?: string;
          target: string;
        };
        Update: {
          environment?: string;
          evidence_reference?: string;
          gate_id?: string;
          id?: string;
          operator_id?: string;
          recorded_at?: string;
          target?: string;
        };
        Relationships: [];
      };
      imports_migration_global_reversal_changes: {
        Row: {
          changed_at: string;
          environment: string;
          is_on: boolean;
          operator_id: string;
          revision: number;
          was_on: boolean;
        };
        ComputedFields: never;
        Insert: {
          changed_at?: string;
          environment: string;
          is_on: boolean;
          operator_id: string;
          revision: number;
          was_on: boolean;
        };
        Update: {
          changed_at?: string;
          environment?: string;
          is_on?: boolean;
          operator_id?: string;
          revision?: number;
          was_on?: boolean;
        };
        Relationships: [];
      };
      imports_migration_held_reviews: {
        Row: {
          actor_id: string;
          decision: string;
          environment: string;
          import_id: string;
          import_revision: number;
          operation_id: string;
          outcome: string;
          plan_revision: number;
          reason_code: string | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          reviewed_at: string;
          row_number: number;
          saved_with_kept: boolean;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          decision: string;
          environment: string;
          import_id: string;
          import_revision: number;
          operation_id: string;
          outcome: string;
          plan_revision: number;
          reason_code?: string | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          reviewed_at?: string;
          row_number: number;
          saved_with_kept?: boolean;
          tenant_id: string;
        };
        Update: {
          actor_id?: string;
          decision?: string;
          environment?: string;
          import_id?: string;
          import_revision?: number;
          operation_id?: string;
          outcome?: string;
          plan_revision?: number;
          reason_code?: string | null;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          reviewed_at?: string;
          row_number?: number;
          saved_with_kept?: boolean;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_held_reviews_import_fkey";
            columns: ["tenant_id", "environment", "import_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_imports";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_held_reviews_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_held_rows: {
        Row: {
          environment: string;
          held_at: string;
          import_id: string;
          plan_revision: number;
          prepared_by: string;
          record_id: string;
          record_revision: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          state: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          held_at?: string;
          import_id: string;
          plan_revision: number;
          prepared_by: string;
          record_id: string;
          record_revision: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          state: string;
          tenant_id: string;
        };
        Update: {
          environment?: string;
          held_at?: string;
          import_id?: string;
          plan_revision?: number;
          prepared_by?: string;
          record_id?: string;
          record_revision?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number?: number;
          state?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_held_rows_row_fkey";
            columns: [
              "tenant_id",
              "environment",
              "import_id",
              "plan_revision",
              "row_number",
            ];
            isOneToOne: true;
            referencedRelation: "imports_migration_staged_rows";
            referencedColumns: [
              "tenant_id",
              "environment",
              "import_id",
              "plan_revision",
              "row_number",
            ];
          },
          {
            foreignKeyName: "imports_migration_held_rows_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_import_activity: {
        Row: {
          activity: string;
          actor_id: string;
          environment: string;
          import_id: string;
          operation_id: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          sequence: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          activity: string;
          actor_id: string;
          environment: string;
          import_id: string;
          operation_id: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          sequence: number;
          tenant_id: string;
        };
        Update: {
          activity?: string;
          actor_id?: string;
          environment?: string;
          import_id?: string;
          operation_id?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          sequence?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_import_activity_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_import_steps: {
        Row: {
          actor_id: string | null;
          check_asked_at: string | null;
          check_asked_by: string | null;
          column_mapping_version: number | null;
          column_mode_choice: Json | null;
          environment: string;
          history_kind: string | null;
          import_id: string;
          last_row: number | null;
          operation_id: string;
          prior_history_kinds: Json | null;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          step: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          check_asked_at?: string | null;
          check_asked_by?: string | null;
          column_mapping_version?: number | null;
          column_mode_choice?: Json | null;
          environment: string;
          history_kind?: string | null;
          import_id: string;
          last_row?: number | null;
          operation_id: string;
          prior_history_kinds?: Json | null;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          step: string;
          tenant_id: string;
        };
        Update: {
          actor_id?: string | null;
          check_asked_at?: string | null;
          check_asked_by?: string | null;
          column_mapping_version?: number | null;
          column_mode_choice?: Json | null;
          environment?: string;
          history_kind?: string | null;
          import_id?: string;
          last_row?: number | null;
          operation_id?: string;
          prior_history_kinds?: Json | null;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision?: number;
          step?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_import_steps_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_imports: {
        Row: {
          acting_assignment_id: string | null;
          acting_needs: Json | null;
          acting_profile_id: string | null;
          checking_actor_id: string | null;
          checking_assignment_id: string | null;
          checking_operation_id: string | null;
          checking_profile_id: string | null;
          checking_revision: number | null;
          checking_started_at: string | null;
          checking_stopped: string | null;
          column_modes: Json | null;
          confirmed_at: string | null;
          confirmed_by: string | null;
          created_at: string;
          created_by: string;
          discarded_at: string | null;
          edited_plan_revision: number | null;
          edits_set_aside_revision: number | null;
          environment: string;
          expired_count: number;
          failed_start_token: number | null;
          file_bytes: number | null;
          file_choice: Json | null;
          file_id: string | null;
          file_name: string | null;
          file_sha256: string | null;
          file_type: string | null;
          filing_given_up: boolean;
          filing_stopped: string | null;
          fill_in_count: number | null;
          filled_in_count: number;
          finished_at: string | null;
          first_finished_at: string | null;
          handed_out_to: number;
          held_count: number | null;
          id: string;
          importing_stopped: string | null;
          incomplete_count: number;
          kept_count: number | null;
          kept_outcome_count: number;
          kept_saved_count: number;
          kind: string;
          last_plan_revision: number;
          left_out_count: number | null;
          look_up_requested: boolean;
          mapped_fields: Json | null;
          mapping_version: number | null;
          moved_to_kept_count: number;
          name: string;
          needs_decision_count: number | null;
          needs_fixing_count: number | null;
          new_count: number | null;
          no_change_count: number | null;
          no_result_count: number;
          not_filled_in_count: number;
          not_written_count: number;
          part_saved: boolean;
          partly_saved_count: number;
          plan_revision: number | null;
          plan_sha256: string | null;
          plan_started_at: string | null;
          profile_id: string | null;
          profile_version: string | null;
          replaced_counts: Json | null;
          resume_chunk_shift: number | null;
          resume_first_chunk: number | null;
          resume_partly_saved_count: number;
          resumed_by: string | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          review_left_out_count: number;
          reviewed_count: number;
          reviewed_plan_revision: number | null;
          revision: number;
          row_count: number | null;
          saved_before_resume: boolean;
          schema_version: number | null;
          source_namespace_id: string | null;
          started_at: string | null;
          status: string;
          tenant_id: string;
          update_count: number | null;
          updated_at: string;
          writing_token: number | null;
          written_count: number;
        };
        ComputedFields: never;
        Insert: {
          acting_assignment_id?: string | null;
          acting_needs?: Json | null;
          acting_profile_id?: string | null;
          checking_actor_id?: string | null;
          checking_assignment_id?: string | null;
          checking_operation_id?: string | null;
          checking_profile_id?: string | null;
          checking_revision?: number | null;
          checking_started_at?: string | null;
          checking_stopped?: string | null;
          column_modes?: Json | null;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by: string;
          discarded_at?: string | null;
          edited_plan_revision?: number | null;
          edits_set_aside_revision?: number | null;
          environment: string;
          expired_count?: number;
          failed_start_token?: number | null;
          file_bytes?: number | null;
          file_choice?: Json | null;
          file_id?: string | null;
          file_name?: string | null;
          file_sha256?: string | null;
          file_type?: string | null;
          filing_given_up?: boolean;
          filing_stopped?: string | null;
          fill_in_count?: number | null;
          filled_in_count?: number;
          finished_at?: string | null;
          first_finished_at?: string | null;
          handed_out_to?: number;
          held_count?: number | null;
          id: string;
          importing_stopped?: string | null;
          incomplete_count?: number;
          kept_count?: number | null;
          kept_outcome_count?: number;
          kept_saved_count?: number;
          kind: string;
          last_plan_revision?: number;
          left_out_count?: number | null;
          look_up_requested?: boolean;
          mapped_fields?: Json | null;
          mapping_version?: number | null;
          moved_to_kept_count?: number;
          name: string;
          needs_decision_count?: number | null;
          needs_fixing_count?: number | null;
          new_count?: number | null;
          no_change_count?: number | null;
          no_result_count?: number;
          not_filled_in_count?: number;
          not_written_count?: number;
          part_saved?: boolean;
          partly_saved_count?: number;
          plan_revision?: number | null;
          plan_sha256?: string | null;
          plan_started_at?: string | null;
          profile_id?: string | null;
          profile_version?: string | null;
          replaced_counts?: Json | null;
          resume_chunk_shift?: number | null;
          resume_first_chunk?: number | null;
          resume_partly_saved_count?: number;
          resumed_by?: string | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          review_left_out_count?: number;
          reviewed_count?: number;
          reviewed_plan_revision?: number | null;
          revision?: number;
          row_count?: number | null;
          saved_before_resume?: boolean;
          schema_version?: number | null;
          source_namespace_id?: string | null;
          started_at?: string | null;
          status?: string;
          tenant_id: string;
          update_count?: number | null;
          updated_at?: string;
          writing_token?: number | null;
          written_count?: number;
        };
        Update: {
          acting_assignment_id?: string | null;
          acting_needs?: Json | null;
          acting_profile_id?: string | null;
          checking_actor_id?: string | null;
          checking_assignment_id?: string | null;
          checking_operation_id?: string | null;
          checking_profile_id?: string | null;
          checking_revision?: number | null;
          checking_started_at?: string | null;
          checking_stopped?: string | null;
          column_modes?: Json | null;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by?: string;
          discarded_at?: string | null;
          edited_plan_revision?: number | null;
          edits_set_aside_revision?: number | null;
          environment?: string;
          expired_count?: number;
          failed_start_token?: number | null;
          file_bytes?: number | null;
          file_choice?: Json | null;
          file_id?: string | null;
          file_name?: string | null;
          file_sha256?: string | null;
          file_type?: string | null;
          filing_given_up?: boolean;
          filing_stopped?: string | null;
          fill_in_count?: number | null;
          filled_in_count?: number;
          finished_at?: string | null;
          first_finished_at?: string | null;
          handed_out_to?: number;
          held_count?: number | null;
          id?: string;
          importing_stopped?: string | null;
          incomplete_count?: number;
          kept_count?: number | null;
          kept_outcome_count?: number;
          kept_saved_count?: number;
          kind?: string;
          last_plan_revision?: number;
          left_out_count?: number | null;
          look_up_requested?: boolean;
          mapped_fields?: Json | null;
          mapping_version?: number | null;
          moved_to_kept_count?: number;
          name?: string;
          needs_decision_count?: number | null;
          needs_fixing_count?: number | null;
          new_count?: number | null;
          no_change_count?: number | null;
          no_result_count?: number;
          not_filled_in_count?: number;
          not_written_count?: number;
          part_saved?: boolean;
          partly_saved_count?: number;
          plan_revision?: number | null;
          plan_sha256?: string | null;
          plan_started_at?: string | null;
          profile_id?: string | null;
          profile_version?: string | null;
          replaced_counts?: Json | null;
          resume_chunk_shift?: number | null;
          resume_first_chunk?: number | null;
          resume_partly_saved_count?: number;
          resumed_by?: string | null;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          review_left_out_count?: number;
          reviewed_count?: number;
          reviewed_plan_revision?: number | null;
          revision?: number;
          row_count?: number | null;
          saved_before_resume?: boolean;
          schema_version?: number | null;
          source_namespace_id?: string | null;
          started_at?: string | null;
          status?: string;
          tenant_id?: string;
          update_count?: number | null;
          updated_at?: string;
          writing_token?: number | null;
          written_count?: number;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_imports_source_fkey";
            columns: ["tenant_id", "environment", "source_namespace_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_source_namespaces";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_imports_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_left_out_fields: {
        Row: {
          environment: string;
          field_key: string;
          first_row: number | null;
          import_id: string;
          reason_code: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          run_revision: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          field_key: string;
          first_row?: number | null;
          import_id: string;
          reason_code: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          run_revision?: number;
          tenant_id: string;
        };
        Update: {
          environment?: string;
          field_key?: string;
          first_row?: number | null;
          import_id?: string;
          reason_code?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          run_revision?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_left_out_fields_import_fkey";
            columns: ["tenant_id", "environment", "import_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_imports";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_left_out_fields_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_legal_hold_releases: {
        Row: {
          environment: string;
          hold_id: string;
          operation_id: string;
          reason_code: string;
          released_as: string;
          released_assignment_id: string | null;
          released_at: string;
          released_by: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          hold_id: string;
          operation_id: string;
          reason_code: string;
          released_as: string;
          released_assignment_id?: string | null;
          released_at?: string;
          released_by: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          tenant_id: string;
        };
        Update: {
          environment?: string;
          hold_id?: string;
          operation_id?: string;
          reason_code?: string;
          released_as?: string;
          released_assignment_id?: string | null;
          released_at?: string;
          released_by?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_legal_hold_releases_hold_fkey";
            columns: ["tenant_id", "environment", "hold_id"];
            isOneToOne: true;
            referencedRelation: "imports_migration_legal_holds";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_legal_hold_releases_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_legal_holds: {
        Row: {
          environment: string;
          id: string;
          import_id: string | null;
          placed_as: string;
          placed_assignment_id: string | null;
          placed_at: string;
          placed_by: string;
          reason_code: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          review_on: string;
          scope: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          id: string;
          import_id?: string | null;
          placed_as: string;
          placed_assignment_id?: string | null;
          placed_at?: string;
          placed_by: string;
          reason_code: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          review_on: string;
          scope: string;
          tenant_id: string;
        };
        Update: {
          environment?: string;
          id?: string;
          import_id?: string | null;
          placed_as?: string;
          placed_assignment_id?: string | null;
          placed_at?: string;
          placed_by?: string;
          reason_code?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          review_on?: string;
          scope?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_legal_holds_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_mapping_versions: {
        Row: {
          columns: NonNullable<Json>;
          confirmed: boolean;
          environment: string;
          header_row: number;
          import_id: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          separator: string | null;
          sheet: number | null;
          sheet_name: string | null;
          tenant_id: string;
          text_encoding: string | null;
          value_choice: Json | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          columns: NonNullable<Json>;
          confirmed: boolean;
          environment: string;
          header_row: number;
          import_id: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          separator?: string | null;
          sheet?: number | null;
          sheet_name?: string | null;
          tenant_id: string;
          text_encoding?: string | null;
          value_choice?: Json | null;
          version: number;
        };
        Update: {
          columns?: NonNullable<Json>;
          confirmed?: boolean;
          environment?: string;
          header_row?: number;
          import_id?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          separator?: string | null;
          sheet?: number | null;
          sheet_name?: string | null;
          tenant_id?: string;
          text_encoding?: string | null;
          value_choice?: Json | null;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_mapping_versions_import_fkey";
            columns: ["tenant_id", "environment", "import_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_imports";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_mapping_versions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_plan_decisions: {
        Row: {
          actor_id: string;
          carried_from: number | null;
          choice: string;
          environment: string;
          import_id: string;
          operation_id: string;
          plan_revision: number;
          reason_code: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_number: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          carried_from?: number | null;
          choice: string;
          environment: string;
          import_id: string;
          operation_id: string;
          plan_revision: number;
          reason_code: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_number: number;
          tenant_id: string;
        };
        Update: {
          actor_id?: string;
          carried_from?: number | null;
          choice?: string;
          environment?: string;
          import_id?: string;
          operation_id?: string;
          plan_revision?: number;
          reason_code?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision?: number;
          row_number?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_plan_decisions_row_fkey";
            columns: [
              "tenant_id",
              "environment",
              "import_id",
              "plan_revision",
              "row_number",
            ];
            isOneToOne: false;
            referencedRelation: "imports_migration_staged_rows";
            referencedColumns: [
              "tenant_id",
              "environment",
              "import_id",
              "plan_revision",
              "row_number",
            ];
          },
          {
            foreignKeyName: "imports_migration_plan_decisions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_plan_edit_values: {
        Row: {
          cell_change_digest: string;
          column_number: number;
          environment: string;
          import_id: string;
          new_value: string;
          old_value: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_number: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          cell_change_digest: string;
          column_number: number;
          environment: string;
          import_id: string;
          new_value: string;
          old_value: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_number: number;
          tenant_id: string;
        };
        Update: {
          cell_change_digest?: string;
          column_number?: number;
          environment?: string;
          import_id?: string;
          new_value?: string;
          old_value?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision?: number;
          row_number?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_plan_edit_v_tenant_id_environment_import_fkey";
            columns: [
              "tenant_id",
              "environment",
              "import_id",
              "revision",
              "row_number",
              "column_number",
            ];
            isOneToOne: true;
            referencedRelation: "imports_migration_plan_edits";
            referencedColumns: [
              "tenant_id",
              "environment",
              "import_id",
              "revision",
              "row_number",
              "column_number",
            ];
          },
          {
            foreignKeyName: "imports_migration_plan_edit_values_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_plan_edits: {
        Row: {
          actor_id: string;
          column_number: number;
          edit_kind: string;
          environment: string;
          file_id: string;
          import_id: string;
          operation_id: string;
          plan_revision: number;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_choice_digest: string | null;
          row_number: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          column_number: number;
          edit_kind: string;
          environment: string;
          file_id: string;
          import_id: string;
          operation_id: string;
          plan_revision: number;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_choice_digest?: string | null;
          row_number: number;
          tenant_id: string;
        };
        Update: {
          actor_id?: string;
          column_number?: number;
          edit_kind?: string;
          environment?: string;
          file_id?: string;
          import_id?: string;
          operation_id?: string;
          plan_revision?: number;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision?: number;
          row_choice_digest?: string | null;
          row_number?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_plan_edits_tenant_id_environment_import__fkey";
            columns: ["tenant_id", "environment", "import_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_imports";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_plan_edits_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_plan_revisions: {
        Row: {
          content: string;
          content_sha256: string;
          environment: string;
          import_id: string;
          mapping_version: number;
          operation_id: string;
          profile_id: string;
          profile_version: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_count: number;
          schema_version: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          content: string;
          content_sha256: string;
          environment: string;
          import_id: string;
          mapping_version: number;
          operation_id: string;
          profile_id: string;
          profile_version: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          row_count: number;
          schema_version: number;
          tenant_id: string;
        };
        Update: {
          content?: string;
          content_sha256?: string;
          environment?: string;
          import_id?: string;
          mapping_version?: number;
          operation_id?: string;
          profile_id?: string;
          profile_version?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision?: number;
          row_count?: number;
          schema_version?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_plan_revisions_mapping_fkey";
            columns: [
              "tenant_id",
              "environment",
              "import_id",
              "mapping_version",
            ];
            isOneToOne: false;
            referencedRelation: "imports_migration_mapping_versions";
            referencedColumns: [
              "tenant_id",
              "environment",
              "import_id",
              "version",
            ];
          },
          {
            foreignKeyName: "imports_migration_plan_revisions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_remembered_activity: {
        Row: {
          activity: string;
          actor_id: string;
          environment: string;
          mapping_id: string;
          operation_id: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          sequence: number;
          tenant_id: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          activity: string;
          actor_id: string;
          environment: string;
          mapping_id: string;
          operation_id: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          sequence: number;
          tenant_id: string;
          version: number;
        };
        Update: {
          activity?: string;
          actor_id?: string;
          environment?: string;
          mapping_id?: string;
          operation_id?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          sequence?: number;
          tenant_id?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_remembered_activity_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "imports_migration_remembered_tenant_id_environment_mappin_fkey2";
            columns: ["tenant_id", "environment", "mapping_id", "version"];
            isOneToOne: false;
            referencedRelation: "imports_migration_remembered_versions";
            referencedColumns: [
              "tenant_id",
              "environment",
              "mapping_id",
              "version",
            ];
          },
        ];
      };
      imports_migration_remembered_mappings: {
        Row: {
          deleted_at: string | null;
          environment: string;
          header_digest: string;
          headers: NonNullable<Json>;
          id: string;
          kind: string;
          mapping_name: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          source_namespace_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          deleted_at?: string | null;
          environment: string;
          header_digest: string;
          headers: NonNullable<Json>;
          id?: string;
          kind: string;
          mapping_name: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          source_namespace_id: string;
          tenant_id: string;
        };
        Update: {
          deleted_at?: string | null;
          environment?: string;
          header_digest?: string;
          headers?: NonNullable<Json>;
          id?: string;
          kind?: string;
          mapping_name?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          source_namespace_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_remembered__tenant_id_environment_source_fkey";
            columns: ["tenant_id", "environment", "source_namespace_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_source_namespaces";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_remembered_mappings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_remembered_versions: {
        Row: {
          actor_id: string;
          environment: string;
          fields: NonNullable<Json>;
          import_id: string;
          mapping_id: string;
          mapping_version: number;
          parent_version: number | null;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          tenant_id: string;
          value_choice: Json | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          environment: string;
          fields: NonNullable<Json>;
          import_id: string;
          mapping_id: string;
          mapping_version: number;
          parent_version?: number | null;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          tenant_id: string;
          value_choice?: Json | null;
          version: number;
        };
        Update: {
          actor_id?: string;
          environment?: string;
          fields?: NonNullable<Json>;
          import_id?: string;
          mapping_id?: string;
          mapping_version?: number;
          parent_version?: number | null;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          tenant_id?: string;
          value_choice?: Json | null;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_remembered__tenant_id_environment_import_fkey";
            columns: ["tenant_id", "environment", "import_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_imports";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_remembered__tenant_id_environment_mappin_fkey";
            columns: ["tenant_id", "environment", "mapping_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_remembered_mappings";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_remembered_tenant_id_environment_mappin_fkey1";
            columns: [
              "tenant_id",
              "environment",
              "mapping_id",
              "parent_version",
            ];
            isOneToOne: false;
            referencedRelation: "imports_migration_remembered_versions";
            referencedColumns: [
              "tenant_id",
              "environment",
              "mapping_id",
              "version",
            ];
          },
          {
            foreignKeyName: "imports_migration_remembered_versions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_review_counts: {
        Row: {
          environment: string;
          groups: NonNullable<Json>;
          import_id: string;
          people: NonNullable<Json>;
          plan_revision: number;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          groups: NonNullable<Json>;
          import_id: string;
          people: NonNullable<Json>;
          plan_revision: number;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          tenant_id: string;
        };
        Update: {
          environment?: string;
          groups?: NonNullable<Json>;
          import_id?: string;
          people?: NonNullable<Json>;
          plan_revision?: number;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_review_coun_tenant_id_environment_import_fkey";
            columns: ["tenant_id", "environment", "import_id", "plan_revision"];
            isOneToOne: false;
            referencedRelation: "imports_migration_plan_revisions";
            referencedColumns: [
              "tenant_id",
              "environment",
              "import_id",
              "revision",
            ];
          },
          {
            foreignKeyName: "imports_migration_review_counts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_row_duplicates: {
        Row: {
          duplicate_id: string | null;
          duplicate_kind: string | null;
          environment: string;
          import_id: string;
          other_record_id: string | null;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          duplicate_id?: string | null;
          duplicate_kind?: string | null;
          environment: string;
          import_id: string;
          other_record_id?: string | null;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          tenant_id: string;
        };
        Update: {
          duplicate_id?: string | null;
          duplicate_kind?: string | null;
          environment?: string;
          import_id?: string;
          other_record_id?: string | null;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_row_duplicates_outcome_fkey";
            columns: ["tenant_id", "environment", "import_id", "row_number"];
            isOneToOne: true;
            referencedRelation: "imports_migration_row_outcomes";
            referencedColumns: [
              "tenant_id",
              "environment",
              "import_id",
              "row_number",
            ];
          },
          {
            foreignKeyName: "imports_migration_row_duplicates_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_row_outcomes: {
        Row: {
          added_record_id: string | null;
          chunk_key: number | null;
          environment: string;
          import_id: string;
          left_out_fields: Json | null;
          outcome: string;
          reason_code: string | null;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          saved_with_kept: boolean;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          added_record_id?: string | null;
          chunk_key?: number | null;
          environment: string;
          import_id: string;
          left_out_fields?: Json | null;
          outcome: string;
          reason_code?: string | null;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          saved_with_kept?: boolean;
          tenant_id: string;
        };
        Update: {
          added_record_id?: string | null;
          chunk_key?: number | null;
          environment?: string;
          import_id?: string;
          left_out_fields?: Json | null;
          outcome?: string;
          reason_code?: string | null;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number?: number;
          saved_with_kept?: boolean;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_row_outcomes_import_fkey";
            columns: ["tenant_id", "environment", "import_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_imports";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_row_outcomes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_source_namespaces: {
        Row: {
          environment: string;
          id: string;
          installation: string;
          mode: string;
          registered_at: string;
          registered_by: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          source_system: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          id?: string;
          installation: string;
          mode: string;
          registered_at?: string;
          registered_by: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          source_system: string;
          tenant_id: string;
        };
        Update: {
          environment?: string;
          id?: string;
          installation?: string;
          mode?: string;
          registered_at?: string;
          registered_by?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          source_system?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_source_namespaces_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_staged_rows: {
        Row: {
          changes: Json | null;
          content: NonNullable<Json>;
          content_key: string | null;
          decision: string | null;
          environment: string;
          file_source_id: string | null;
          fitted_record_ids: string[] | null;
          household_key: string | null;
          import_id: string;
          left_out_fields: Json | null;
          match_planned: string | null;
          matched_by: string | null;
          omitted_at_confirmation: boolean;
          plan_revision: number;
          planned: string;
          position: number;
          reason_code: string | null;
          record_id: string | null;
          record_revision: string | null;
          refused_choice: string | null;
          refused_fields: Json | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          changes?: Json | null;
          content: NonNullable<Json>;
          content_key?: string | null;
          decision?: string | null;
          environment: string;
          file_source_id?: string | null;
          fitted_record_ids?: string[] | null;
          household_key?: string | null;
          import_id: string;
          left_out_fields?: Json | null;
          match_planned?: string | null;
          matched_by?: string | null;
          omitted_at_confirmation?: boolean;
          plan_revision: number;
          planned: string;
          position: number;
          reason_code?: string | null;
          record_id?: string | null;
          record_revision?: string | null;
          refused_choice?: string | null;
          refused_fields?: Json | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number: number;
          tenant_id: string;
        };
        Update: {
          changes?: Json | null;
          content?: NonNullable<Json>;
          content_key?: string | null;
          decision?: string | null;
          environment?: string;
          file_source_id?: string | null;
          fitted_record_ids?: string[] | null;
          household_key?: string | null;
          import_id?: string;
          left_out_fields?: Json | null;
          match_planned?: string | null;
          matched_by?: string | null;
          omitted_at_confirmation?: boolean;
          plan_revision?: number;
          planned?: string;
          position?: number;
          reason_code?: string | null;
          record_id?: string | null;
          record_revision?: string | null;
          refused_choice?: string | null;
          refused_fields?: Json | null;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_number?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_staged_rows_plan_fkey";
            columns: ["tenant_id", "environment", "import_id", "plan_revision"];
            isOneToOne: false;
            referencedRelation: "imports_migration_plan_revisions";
            referencedColumns: [
              "tenant_id",
              "environment",
              "import_id",
              "revision",
            ];
          },
          {
            foreignKeyName: "imports_migration_staged_rows_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_storage_holds: {
        Row: {
          environment: string;
          file_id: string;
          id: string;
          import_id: string;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          step: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          environment: string;
          file_id: string;
          id: string;
          import_id: string;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          step: string;
          tenant_id: string;
        };
        Update: {
          environment?: string;
          file_id?: string;
          id?: string;
          import_id?: string;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          step?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_storage_holds_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_sweep_class_reports: {
        Row: {
          artifact_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          environment: string;
          reported_at: string;
          rule_version: number;
        };
        ComputedFields: never;
        Insert: {
          artifact_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          environment: string;
          reported_at?: string;
          rule_version: number;
        };
        Update: {
          artifact_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          environment?: string;
          reported_at?: string;
          rule_version?: number;
        };
        Relationships: [];
      };
      imports_migration_sweep_findings: {
        Row: {
          answer: string;
          artifact_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          artifact_id: string;
          due_at: string | null;
          environment: string;
          place: number;
          recorded_at: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version: number;
          run_id: string;
          size_bytes: number;
          source: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          answer: string;
          artifact_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          artifact_id: string;
          due_at?: string | null;
          environment: string;
          place?: never;
          recorded_at?: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version: number;
          run_id: string;
          size_bytes: number;
          source: string;
          tenant_id: string;
        };
        Update: {
          answer?: string;
          artifact_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          artifact_id?: string;
          due_at?: string | null;
          environment?: string;
          place?: never;
          recorded_at?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version?: number;
          run_id?: string;
          size_bytes?: number;
          source?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_sweep_findings_run_fkey";
            columns: ["tenant_id", "environment", "run_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_sweep_runs";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_sweep_findings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_sweep_runs: {
        Row: {
          chunk: number;
          deleted_count: number;
          due_artifact_ids: string[];
          due_count: number;
          ended_at: string | null;
          environment: string;
          failed_count: number;
          from_artifact_id: string | null;
          from_place: number;
          id: string;
          kept_count: number;
          period_start: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version: number;
          seen_classes: Database["public"]["Enums"]["imports_migration_retention_class"][];
          seen_count: number;
          started_at: string;
          state: string;
          sweep_cadence: string;
          tenant_id: string;
          to_artifact_id: string | null;
          to_place: number;
        };
        ComputedFields: never;
        Insert: {
          chunk?: number;
          deleted_count?: number;
          due_artifact_ids?: string[];
          due_count?: number;
          ended_at?: string | null;
          environment: string;
          failed_count?: number;
          from_artifact_id?: string | null;
          from_place: number;
          id?: string;
          kept_count?: number;
          period_start: string;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version: number;
          seen_classes?: Database["public"]["Enums"]["imports_migration_retention_class"][];
          seen_count?: number;
          started_at?: string;
          state?: string;
          sweep_cadence: string;
          tenant_id: string;
          to_artifact_id?: string | null;
          to_place: number;
        };
        Update: {
          chunk?: number;
          deleted_count?: number;
          due_artifact_ids?: string[];
          due_count?: number;
          ended_at?: string | null;
          environment?: string;
          failed_count?: number;
          from_artifact_id?: string | null;
          from_place?: number;
          id?: string;
          kept_count?: number;
          period_start?: string;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          rule_version?: number;
          seen_classes?: Database["public"]["Enums"]["imports_migration_retention_class"][];
          seen_count?: number;
          started_at?: string;
          state?: string;
          sweep_cadence?: string;
          tenant_id?: string;
          to_artifact_id?: string | null;
          to_place?: number;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_sweep_runs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_sweep_settings: {
        Row: {
          changed_at: string;
          environment: string;
          new_state: string;
          old_state: string;
          operator_id: string;
          reason_reference: string;
          revision: number;
          rule_version: number;
          target: string;
        };
        ComputedFields: never;
        Insert: {
          changed_at?: string;
          environment: string;
          new_state: string;
          old_state: string;
          operator_id: string;
          reason_reference: string;
          revision: number;
          rule_version: number;
          target: string;
        };
        Update: {
          changed_at?: string;
          environment?: string;
          new_state?: string;
          old_state?: string;
          operator_id?: string;
          reason_reference?: string;
          revision?: number;
          rule_version?: number;
          target?: string;
        };
        Relationships: [];
      };
      imports_migration_switch_changes: {
        Row: {
          changed_at: string;
          checked_gates: string[];
          environment: string;
          is_on: boolean;
          monitor_id: string | null;
          operator_id: string | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          target: string;
          tenant_id: string;
          was_on: boolean;
        };
        ComputedFields: never;
        Insert: {
          changed_at?: string;
          checked_gates: string[];
          environment: string;
          is_on: boolean;
          monitor_id?: string | null;
          operator_id?: string | null;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision: number;
          target: string;
          tenant_id: string;
          was_on: boolean;
        };
        Update: {
          changed_at?: string;
          checked_gates?: string[];
          environment?: string;
          is_on?: boolean;
          monitor_id?: string | null;
          operator_id?: string | null;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          revision?: number;
          target?: string;
          tenant_id?: string;
          was_on?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_switch_changes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      imports_migration_uploads: {
        Row: {
          column_ends: Json | null;
          encoding_confirmed: boolean;
          environment: string;
          file_bytes: number;
          file_name: string | null;
          file_sha256: string | null;
          file_type: string;
          finished_at: string | null;
          formula_cells: number | null;
          generation: string | null;
          header_counts: Json | null;
          header_reads: Json | null;
          id: string;
          import_id: string | null;
          import_revision: number;
          operation_id: string;
          origin_import_id: string;
          profile_id: string;
          profile_version: string;
          read_actor_id: string | null;
          read_assignment_id: string | null;
          read_for: string | null;
          read_operation_id: string | null;
          read_revision: number | null;
          read_stopped: string | null;
          received_bytes: number;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_count: number | null;
          samples: Json | null;
          separator: string | null;
          sheet: number | null;
          sheets: Json | null;
          started_at: string;
          started_by: string;
          state: string;
          tenant_id: string;
          text_encoding: string | null;
        };
        ComputedFields: never;
        Insert: {
          column_ends?: Json | null;
          encoding_confirmed?: boolean;
          environment: string;
          file_bytes: number;
          file_name?: string | null;
          file_sha256?: string | null;
          file_type: string;
          finished_at?: string | null;
          formula_cells?: number | null;
          generation?: string | null;
          header_counts?: Json | null;
          header_reads?: Json | null;
          id?: string;
          import_id?: string | null;
          import_revision: number;
          operation_id: string;
          origin_import_id: string;
          profile_id: string;
          profile_version: string;
          read_actor_id?: string | null;
          read_assignment_id?: string | null;
          read_for?: string | null;
          read_operation_id?: string | null;
          read_revision?: number | null;
          read_stopped?: string | null;
          received_bytes?: number;
          retention_class: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_count?: number | null;
          samples?: Json | null;
          separator?: string | null;
          sheet?: number | null;
          sheets?: Json | null;
          started_at?: string;
          started_by: string;
          state?: string;
          tenant_id: string;
          text_encoding?: string | null;
        };
        Update: {
          column_ends?: Json | null;
          encoding_confirmed?: boolean;
          environment?: string;
          file_bytes?: number;
          file_name?: string | null;
          file_sha256?: string | null;
          file_type?: string;
          finished_at?: string | null;
          formula_cells?: number | null;
          generation?: string | null;
          header_counts?: Json | null;
          header_reads?: Json | null;
          id?: string;
          import_id?: string | null;
          import_revision?: number;
          operation_id?: string;
          origin_import_id?: string;
          profile_id?: string;
          profile_version?: string;
          read_actor_id?: string | null;
          read_assignment_id?: string | null;
          read_for?: string | null;
          read_operation_id?: string | null;
          read_revision?: number | null;
          read_stopped?: string | null;
          received_bytes?: number;
          retention_class?: Database["public"]["Enums"]["imports_migration_retention_class"];
          row_count?: number | null;
          samples?: Json | null;
          separator?: string | null;
          sheet?: number | null;
          sheets?: Json | null;
          started_at?: string;
          started_by?: string;
          state?: string;
          tenant_id?: string;
          text_encoding?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "imports_migration_uploads_import_fkey";
            columns: ["tenant_id", "environment", "import_id"];
            isOneToOne: false;
            referencedRelation: "imports_migration_imports";
            referencedColumns: ["tenant_id", "environment", "id"];
          },
          {
            foreignKeyName: "imports_migration_uploads_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      legacy_account_invitations: {
        Row: {
          accepted_at: string | null;
          created_at: string;
          donor_id: string;
          email: string;
          email_normalized: string | null;
          expires_at: string;
          id: string;
          invited_by: string | null;
          link_token_expires_at: string | null;
          link_token_sha256: string | null;
          revoked_at: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string | null;
          created_at?: string;
          donor_id: string;
          email: string;
          email_normalized?: never;
          expires_at?: string;
          id?: string;
          invited_by?: string | null;
          link_token_expires_at?: string | null;
          link_token_sha256?: string | null;
          revoked_at?: string | null;
          status?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          accepted_at?: string | null;
          created_at?: string;
          donor_id?: string;
          email?: string;
          email_normalized?: never;
          expires_at?: string;
          id?: string;
          invited_by?: string | null;
          link_token_expires_at?: string | null;
          link_token_sha256?: string | null;
          revoked_at?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "legacy_account_invitations_donor_same_tenant_fk";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "legacy_account_invitations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      legal_entities: {
        Row: {
          country_code: string;
          created_at: string;
          currency: string;
          deductibility_policy: string | null;
          id: string;
          legal_name: string;
          name: string;
          tax_id: string | null;
          tax_time_zone: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          country_code: string;
          created_at?: string;
          currency: string;
          deductibility_policy?: string | null;
          id?: string;
          legal_name: string;
          name: string;
          tax_id?: string | null;
          tax_time_zone?: string | null;
          tenant_id: string;
        };
        Update: {
          country_code?: string;
          created_at?: string;
          currency?: string;
          deductibility_policy?: string | null;
          id?: string;
          legal_name?: string;
          name?: string;
          tax_id?: string | null;
          tax_time_zone?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "legal_entities_currency_iso_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "legal_entities_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      legal_entity_receipt_sequences: {
        Row: {
          legal_entity_id: string;
          next_number: number;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          legal_entity_id: string;
          next_number?: number;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          legal_entity_id?: string;
          next_number?: number;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "legal_entity_receipt_sequences_entity_fk";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: true;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "legal_entity_receipt_sequences_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      locations: {
        Row: {
          created_at: string | null;
          id: string;
          image_public_id: string | null;
          lat: number;
          linked_id: string | null;
          lng: number;
          sort_key: number | null;
          status: string | null;
          summary: string | null;
          tenant_id: string | null;
          title: string;
          type: string | null;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          id?: string;
          image_public_id?: string | null;
          lat: number;
          linked_id?: string | null;
          lng: number;
          sort_key?: number | null;
          status?: string | null;
          summary?: string | null;
          tenant_id?: string | null;
          title: string;
          type?: string | null;
          updated_at?: string | null;
        };
        Update: {
          created_at?: string | null;
          id?: string;
          image_public_id?: string | null;
          lat?: number;
          linked_id?: string | null;
          lng?: number;
          sort_key?: number | null;
          status?: string | null;
          summary?: string | null;
          tenant_id?: string | null;
          title?: string;
          type?: string | null;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "locations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      media_assets: {
        Row: {
          byte_size: number | null;
          care_purpose: string | null;
          content_hash: string | null;
          created_at: string;
          created_by: string | null;
          declared_byte_size: number;
          declared_mime_type: string;
          deleted_at: string | null;
          failed_at: string | null;
          generation: string | null;
          height: number | null;
          id: string;
          master_key: string | null;
          mime_type: string | null;
          purge_after: string | null;
          purge_failed_at: string | null;
          purge_failure_code: string | null;
          purged_at: string | null;
          staging_swept_at: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
          upload_token_expires_at: string | null;
          variants: NonNullable<Json>;
          width: number | null;
        };
        ComputedFields: never;
        Insert: {
          byte_size?: number | null;
          care_purpose?: string | null;
          content_hash?: string | null;
          created_at?: string;
          created_by?: string | null;
          declared_byte_size: number;
          declared_mime_type: string;
          deleted_at?: string | null;
          failed_at?: string | null;
          generation?: string | null;
          height?: number | null;
          id?: string;
          master_key?: string | null;
          mime_type?: string | null;
          purge_after?: string | null;
          purge_failed_at?: string | null;
          purge_failure_code?: string | null;
          purged_at?: string | null;
          staging_swept_at?: string | null;
          status: string;
          tenant_id: string;
          updated_at?: string;
          upload_token_expires_at?: string | null;
          variants?: NonNullable<Json>;
          width?: number | null;
        };
        Update: {
          byte_size?: number | null;
          care_purpose?: string | null;
          content_hash?: string | null;
          created_at?: string;
          created_by?: string | null;
          declared_byte_size?: number;
          declared_mime_type?: string;
          deleted_at?: string | null;
          failed_at?: string | null;
          generation?: string | null;
          height?: number | null;
          id?: string;
          master_key?: string | null;
          mime_type?: string | null;
          purge_after?: string | null;
          purge_failed_at?: string | null;
          purge_failure_code?: string | null;
          purged_at?: string | null;
          staging_swept_at?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
          upload_token_expires_at?: string | null;
          variants?: NonNullable<Json>;
          width?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "media_assets_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      media_purge_claims: {
        Row: {
          asset_id: string | null;
          claim_kind: string;
          claimed_at: string;
          completed_at: string | null;
          failure_code: string | null;
          generation_id: string | null;
          id: string;
          run_id: string;
          status: string;
          storage_keys: NonNullable<Json>;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          asset_id?: string | null;
          claim_kind: string;
          claimed_at?: string;
          completed_at?: string | null;
          failure_code?: string | null;
          generation_id?: string | null;
          id?: string;
          run_id: string;
          status?: string;
          storage_keys: NonNullable<Json>;
          tenant_id: string;
        };
        Update: {
          asset_id?: string | null;
          claim_kind?: string;
          claimed_at?: string;
          completed_at?: string | null;
          failure_code?: string | null;
          generation_id?: string | null;
          id?: string;
          run_id?: string;
          status?: string;
          storage_keys?: NonNullable<Json>;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "media_purge_claims_asset_id_fkey";
            columns: ["asset_id"];
            isOneToOne: false;
            referencedRelation: "media_assets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "media_purge_claims_generation_id_fkey";
            columns: ["generation_id"];
            isOneToOne: false;
            referencedRelation: "media_storage_generations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "media_purge_claims_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "media_purge_runs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "media_purge_claims_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      media_purge_runs: {
        Row: {
          abandoned_failed_count: number;
          declared_failed_purged_count: number;
          expires_at: string;
          failed_storage_calls: number;
          failure_code: string | null;
          fencing_token: string;
          finished_at: string | null;
          id: string;
          purged_count: number;
          scanned_count: number;
          skipped_live_use_count: number;
          skipped_shared_count: number;
          staging_swept_count: number;
          started_at: string;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          abandoned_failed_count?: number;
          declared_failed_purged_count?: number;
          expires_at: string;
          failed_storage_calls?: number;
          failure_code?: string | null;
          fencing_token?: string;
          finished_at?: string | null;
          id?: string;
          purged_count?: number;
          scanned_count?: number;
          skipped_live_use_count?: number;
          skipped_shared_count?: number;
          staging_swept_count?: number;
          started_at?: string;
          status?: string;
        };
        Update: {
          abandoned_failed_count?: number;
          declared_failed_purged_count?: number;
          expires_at?: string;
          failed_storage_calls?: number;
          failure_code?: string | null;
          fencing_token?: string;
          finished_at?: string | null;
          id?: string;
          purged_count?: number;
          scanned_count?: number;
          skipped_live_use_count?: number;
          skipped_shared_count?: number;
          staging_swept_count?: number;
          started_at?: string;
          status?: string;
        };
        Relationships: [];
      };
      media_storage_generations: {
        Row: {
          claimed_at: string | null;
          claimed_by_run_id: string | null;
          content_hash: string;
          created_at: string;
          generation: string;
          id: string;
          last_failed_at: string | null;
          last_failure_code: string | null;
          master_key: string;
          purged_at: string | null;
          state: string;
          tenant_id: string;
          variants: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          claimed_at?: string | null;
          claimed_by_run_id?: string | null;
          content_hash: string;
          created_at?: string;
          generation?: string;
          id?: string;
          last_failed_at?: string | null;
          last_failure_code?: string | null;
          master_key: string;
          purged_at?: string | null;
          state?: string;
          tenant_id: string;
          variants?: NonNullable<Json>;
        };
        Update: {
          claimed_at?: string | null;
          claimed_by_run_id?: string | null;
          content_hash?: string;
          created_at?: string;
          generation?: string;
          id?: string;
          last_failed_at?: string | null;
          last_failure_code?: string | null;
          master_key?: string;
          purged_at?: string | null;
          state?: string;
          tenant_id?: string;
          variants?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "media_storage_generations_claimed_by_run_id_fkey";
            columns: ["claimed_by_run_id"];
            isOneToOne: false;
            referencedRelation: "media_purge_runs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "media_storage_generations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      media_uses: {
        Row: {
          asset_id: string;
          care_activity_id: string | null;
          care_private_note_id: string | null;
          content_version: number | null;
          created_at: string;
          created_by: string;
          donor_avatar_donor_id: string | null;
          id: string;
          post_id: string | null;
          profile_revision_id: string | null;
          release_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          asset_id: string;
          care_activity_id?: string | null;
          care_private_note_id?: string | null;
          content_version?: number | null;
          created_at?: string;
          created_by: string;
          donor_avatar_donor_id?: string | null;
          id?: string;
          post_id?: string | null;
          profile_revision_id?: string | null;
          release_id?: string | null;
          tenant_id: string;
        };
        Update: {
          asset_id?: string;
          care_activity_id?: string | null;
          care_private_note_id?: string | null;
          content_version?: number | null;
          created_at?: string;
          created_by?: string;
          donor_avatar_donor_id?: string | null;
          id?: string;
          post_id?: string | null;
          profile_revision_id?: string | null;
          release_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "media_uses_asset_fkey";
            columns: ["tenant_id", "asset_id"];
            isOneToOne: false;
            referencedRelation: "media_assets";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "media_uses_donor_avatar_fkey";
            columns: ["tenant_id", "donor_avatar_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "media_uses_post_fkey";
            columns: ["tenant_id", "post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "media_uses_release_fkey";
            columns: ["tenant_id", "release_id"];
            isOneToOne: false;
            referencedRelation: "site_releases";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "media_uses_tenant_id_care_activity_id_fkey";
            columns: ["tenant_id", "care_activity_id"];
            isOneToOne: false;
            referencedRelation: "member_care_activities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "media_uses_tenant_id_care_private_note_id_fkey";
            columns: ["tenant_id", "care_private_note_id"];
            isOneToOne: false;
            referencedRelation: "member_care_private_notes";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "media_uses_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "media_uses_tenant_id_profile_revision_id_asset_id_fkey";
            columns: ["tenant_id", "profile_revision_id", "asset_id"];
            isOneToOne: false;
            referencedRelation: "ministry_profile_revisions";
            referencedColumns: ["tenant_id", "id", "photo_asset_id"];
          },
        ];
      };
      member_care_activities: {
        Row: {
          author_name_snapshot: string | null;
          author_user_id: string;
          created_at: string;
          description: string;
          id: string;
          missionary_id: string;
          occurred_at: string;
          tenant_id: string;
          title: string | null;
          type: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          author_name_snapshot?: string | null;
          author_user_id: string;
          created_at?: string;
          description: string;
          id?: string;
          missionary_id: string;
          occurred_at?: string;
          tenant_id: string;
          title?: string | null;
          type: string;
          updated_at?: string;
        };
        Update: {
          author_name_snapshot?: string | null;
          author_user_id?: string;
          created_at?: string;
          description?: string;
          id?: string;
          missionary_id?: string;
          occurred_at?: string;
          tenant_id?: string;
          title?: string | null;
          type?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "member_care_activities_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "member_care_activities_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      member_care_goals: {
        Row: {
          created_at: string;
          id: string;
          missionary_id: string;
          status: string;
          target_date: string | null;
          tenant_id: string;
          title: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          missionary_id: string;
          status?: string;
          target_date?: string | null;
          tenant_id: string;
          title: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          missionary_id?: string;
          status?: string;
          target_date?: string | null;
          tenant_id?: string;
          title?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "member_care_goals_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "member_care_goals_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      member_care_private_notes: {
        Row: {
          author_name_snapshot: string | null;
          author_user_id: string;
          content: string;
          created_at: string;
          id: string;
          missionary_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          author_name_snapshot?: string | null;
          author_user_id: string;
          content: string;
          created_at?: string;
          id?: string;
          missionary_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          author_name_snapshot?: string | null;
          author_user_id?: string;
          content?: string;
          created_at?: string;
          id?: string;
          missionary_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "member_care_private_notes_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "member_care_private_notes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      member_care_requirements: {
        Row: {
          activity_type: string;
          created_at: string;
          id: string;
          interval_days: number;
          missionary_id: string;
          notes: string | null;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          activity_type: string;
          created_at?: string;
          id?: string;
          interval_days: number;
          missionary_id: string;
          notes?: string | null;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          activity_type?: string;
          created_at?: string;
          id?: string;
          interval_days?: number;
          missionary_id?: string;
          notes?: string | null;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "member_care_requirements_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "member_care_requirements_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      membership_invitations: {
        Row: {
          accepted_at: string | null;
          accepted_by: string | null;
          created_at: string;
          delivery_mode: string;
          dispatch_id: string | null;
          email: string;
          email_normalized: string | null;
          expires_at: string;
          id: string;
          invited_by: string | null;
          is_tenant_admin: boolean;
          issuance_host: string | null;
          issuance_key: string | null;
          minted_at: string | null;
          party_id: string | null;
          purpose: string;
          reason: string;
          recipient_digest: string | null;
          revocation_reason: string | null;
          revoked_at: string | null;
          revoked_by: string | null;
          role: "donor" | "missionary" | "staff";
          selector: string;
          staff_role:
            | "finance"
            | "mobilizer"
            | "development"
            | "hr"
            | "member_care"
            | null;
          status: string;
          tenant_id: string;
          updated_at: string;
          verifier_digest: string | null;
          verifier_digest_version: number;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          created_at?: string;
          delivery_mode: string;
          dispatch_id?: string | null;
          email: string;
          email_normalized?: never;
          expires_at: string;
          id?: string;
          invited_by?: string | null;
          is_tenant_admin?: boolean;
          issuance_host?: string | null;
          issuance_key?: string | null;
          minted_at?: string | null;
          party_id?: string | null;
          purpose: string;
          reason: string;
          recipient_digest?: string | null;
          revocation_reason?: string | null;
          revoked_at?: string | null;
          revoked_by?: string | null;
          role: "donor" | "missionary" | "staff";
          selector: string;
          staff_role?:
            | "finance"
            | "mobilizer"
            | "development"
            | "hr"
            | "member_care"
            | null;
          status?: string;
          tenant_id: string;
          updated_at?: string;
          verifier_digest?: string | null;
          verifier_digest_version?: number;
        };
        Update: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          created_at?: string;
          delivery_mode?: string;
          dispatch_id?: string | null;
          email?: string;
          email_normalized?: never;
          expires_at?: string;
          id?: string;
          invited_by?: string | null;
          is_tenant_admin?: boolean;
          issuance_host?: string | null;
          issuance_key?: string | null;
          minted_at?: string | null;
          party_id?: string | null;
          purpose?: string;
          reason?: string;
          recipient_digest?: string | null;
          revocation_reason?: string | null;
          revoked_at?: string | null;
          revoked_by?: string | null;
          role?: "donor" | "missionary" | "staff";
          selector?: string;
          staff_role?:
            | "finance"
            | "mobilizer"
            | "development"
            | "hr"
            | "member_care"
            | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
          verifier_digest?: string | null;
          verifier_digest_version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "invitation_dispatch_fk";
            columns: ["tenant_id", "dispatch_id"];
            isOneToOne: false;
            referencedRelation: "workflow_dispatch_requests";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "membership_invitations_party_same_tenant_fk";
            columns: ["tenant_id", "party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "membership_invitations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      ministry_media_uploads: {
        Row: {
          asset_id: string;
          created_at: string;
          created_by: string;
          ministry_assignment_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          asset_id: string;
          created_at?: string;
          created_by: string;
          ministry_assignment_id: string;
          tenant_id: string;
        };
        Update: {
          asset_id?: string;
          created_at?: string;
          created_by?: string;
          ministry_assignment_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ministry_media_uploads_asset_fkey";
            columns: ["tenant_id", "asset_id"];
            isOneToOne: true;
            referencedRelation: "media_assets";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "ministry_media_uploads_assignment_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "ministry_media_uploads_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      ministry_profile_revisions: {
        Row: {
          author_user_id: string;
          display_name: string | null;
          id: string;
          ministry_assignment_id: string;
          photo_asset_id: string | null;
          review_state: string;
          safety_withdrawn: boolean;
          story: string | null;
          submitted_at: string;
          tagline: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          author_user_id: string;
          display_name?: string | null;
          id?: string;
          ministry_assignment_id: string;
          photo_asset_id?: string | null;
          review_state: string;
          safety_withdrawn?: boolean;
          story?: string | null;
          submitted_at?: string;
          tagline?: string | null;
          tenant_id: string;
        };
        Update: {
          author_user_id?: string;
          display_name?: string | null;
          id?: string;
          ministry_assignment_id?: string;
          photo_asset_id?: string | null;
          review_state?: string;
          safety_withdrawn?: boolean;
          story?: string | null;
          submitted_at?: string;
          tagline?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ministry_profile_revisions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ministry_profile_revisions_tenant_id_ministry_assignment_i_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "ministry_profile_revisions_tenant_id_photo_asset_id_fkey";
            columns: ["tenant_id", "photo_asset_id"];
            isOneToOne: false;
            referencedRelation: "media_assets";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      mission_control_attention_items: {
        Row: {
          created_at: string;
          dedupe_key: string;
          details: NonNullable<Json>;
          dismissed_at: string | null;
          first_seen_at: string;
          id: string;
          issue_type: string;
          last_seen_at: string;
          resolved_at: string | null;
          status: string;
          summary: string;
          suppressed_at: string | null;
          task_id: string | null;
          tenant_id: string;
          updated_at: string;
          urgency: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          dedupe_key: string;
          details?: NonNullable<Json>;
          dismissed_at?: string | null;
          first_seen_at?: string;
          id?: string;
          issue_type: string;
          last_seen_at?: string;
          resolved_at?: string | null;
          status?: string;
          summary: string;
          suppressed_at?: string | null;
          task_id?: string | null;
          tenant_id: string;
          updated_at?: string;
          urgency?: string;
        };
        Update: {
          created_at?: string;
          dedupe_key?: string;
          details?: NonNullable<Json>;
          dismissed_at?: string | null;
          first_seen_at?: string;
          id?: string;
          issue_type?: string;
          last_seen_at?: string;
          resolved_at?: string | null;
          status?: string;
          summary?: string;
          suppressed_at?: string | null;
          task_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
          urgency?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_attention_items_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_attention_items_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_automation_activity_logs: {
        Row: {
          actor_kind: string;
          actor_profile_id: string | null;
          attempted_actions: NonNullable<Json>;
          completed_actions: NonNullable<Json>;
          created_at: string;
          created_tasks: string[];
          failures: NonNullable<Json>;
          id: string;
          matched_records: NonNullable<Json>;
          notifications: NonNullable<Json>;
          rule_id: string | null;
          run_id: string | null;
          skipped_actions: NonNullable<Json>;
          tenant_id: string;
          trigger: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_kind?: string;
          actor_profile_id?: string | null;
          attempted_actions?: NonNullable<Json>;
          completed_actions?: NonNullable<Json>;
          created_at?: string;
          created_tasks?: string[];
          failures?: NonNullable<Json>;
          id?: string;
          matched_records?: NonNullable<Json>;
          notifications?: NonNullable<Json>;
          rule_id?: string | null;
          run_id?: string | null;
          skipped_actions?: NonNullable<Json>;
          tenant_id: string;
          trigger?: NonNullable<Json>;
        };
        Update: {
          actor_kind?: string;
          actor_profile_id?: string | null;
          attempted_actions?: NonNullable<Json>;
          completed_actions?: NonNullable<Json>;
          created_at?: string;
          created_tasks?: string[];
          failures?: NonNullable<Json>;
          id?: string;
          matched_records?: NonNullable<Json>;
          notifications?: NonNullable<Json>;
          rule_id?: string | null;
          run_id?: string | null;
          skipped_actions?: NonNullable<Json>;
          tenant_id?: string;
          trigger?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_automation_activity_logs_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_activity_logs_rule_id_fkey";
            columns: ["rule_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_automation_rules";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_activity_logs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_automation_previews: {
        Row: {
          generated_at: string;
          generated_by: string | null;
          id: string;
          matched_records: NonNullable<Json>;
          proposed_changes: NonNullable<Json>;
          rule_id: string | null;
          skipped_records: NonNullable<Json>;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          generated_at?: string;
          generated_by?: string | null;
          id?: string;
          matched_records?: NonNullable<Json>;
          proposed_changes?: NonNullable<Json>;
          rule_id?: string | null;
          skipped_records?: NonNullable<Json>;
          tenant_id: string;
        };
        Update: {
          generated_at?: string;
          generated_by?: string | null;
          id?: string;
          matched_records?: NonNullable<Json>;
          proposed_changes?: NonNullable<Json>;
          rule_id?: string | null;
          skipped_records?: NonNullable<Json>;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_automation_previews_generated_by_fkey";
            columns: ["generated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_previews_rule_id_fkey";
            columns: ["rule_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_automation_rules";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_previews_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_automation_rule_versions: {
        Row: {
          created_at: string;
          created_by: string | null;
          definition: NonNullable<Json>;
          id: string;
          rule_id: string;
          tenant_id: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          definition: NonNullable<Json>;
          id?: string;
          rule_id: string;
          tenant_id: string;
          version: number;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          definition?: NonNullable<Json>;
          id?: string;
          rule_id?: string;
          tenant_id?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_automation_rule_versions_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_rule_versions_rule_id_fkey";
            columns: ["rule_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_automation_rules";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_rule_versions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_automation_rules: {
        Row: {
          actions: NonNullable<Json>;
          activation_status: string;
          activity_log_policy: NonNullable<Json>;
          conditions: NonNullable<Json>;
          created_at: string;
          created_by: string | null;
          description: string | null;
          disabled_at: string | null;
          disabled_by: string | null;
          enabled: boolean;
          failure_policy: NonNullable<Json>;
          id: string;
          last_preview_id: string | null;
          last_test_run_id: string | null;
          mode: string;
          name: string;
          reviewer_policy: NonNullable<Json>;
          run_mode: string;
          tenant_id: string;
          trigger: NonNullable<Json>;
          updated_at: string;
          updated_by: string | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          actions?: NonNullable<Json>;
          activation_status?: string;
          activity_log_policy?: NonNullable<Json>;
          conditions?: NonNullable<Json>;
          created_at?: string;
          created_by?: string | null;
          description?: string | null;
          disabled_at?: string | null;
          disabled_by?: string | null;
          enabled?: boolean;
          failure_policy?: NonNullable<Json>;
          id?: string;
          last_preview_id?: string | null;
          last_test_run_id?: string | null;
          mode: string;
          name: string;
          reviewer_policy?: NonNullable<Json>;
          run_mode?: string;
          tenant_id: string;
          trigger?: NonNullable<Json>;
          updated_at?: string;
          updated_by?: string | null;
          version?: number;
        };
        Update: {
          actions?: NonNullable<Json>;
          activation_status?: string;
          activity_log_policy?: NonNullable<Json>;
          conditions?: NonNullable<Json>;
          created_at?: string;
          created_by?: string | null;
          description?: string | null;
          disabled_at?: string | null;
          disabled_by?: string | null;
          enabled?: boolean;
          failure_policy?: NonNullable<Json>;
          id?: string;
          last_preview_id?: string | null;
          last_test_run_id?: string | null;
          mode?: string;
          name?: string;
          reviewer_policy?: NonNullable<Json>;
          run_mode?: string;
          tenant_id?: string;
          trigger?: NonNullable<Json>;
          updated_at?: string;
          updated_by?: string | null;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_automation_rules_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_rules_disabled_by_fkey";
            columns: ["disabled_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_rules_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_rules_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_automation_test_runs: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          result: NonNullable<Json>;
          rule_id: string | null;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          result?: NonNullable<Json>;
          rule_id?: string | null;
          status?: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          result?: NonNullable<Json>;
          rule_id?: string | null;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_automation_test_runs_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_test_runs_rule_id_fkey";
            columns: ["rule_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_automation_rules";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_automation_test_runs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_queues: {
        Row: {
          created_at: string;
          description: string | null;
          id: string;
          key: string;
          name: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          description?: string | null;
          id?: string;
          key: string;
          name: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          description?: string | null;
          id?: string;
          key?: string;
          name?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_queues_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_task_comments: {
        Row: {
          author_profile_id: string | null;
          body: string;
          created_at: string;
          id: string;
          task_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          author_profile_id?: string | null;
          body: string;
          created_at?: string;
          id?: string;
          task_id: string;
          tenant_id: string;
        };
        Update: {
          author_profile_id?: string | null;
          body?: string;
          created_at?: string;
          id?: string;
          task_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_task_comments_author_profile_id_fkey";
            columns: ["author_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_task_comments_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_task_comments_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_task_events: {
        Row: {
          actor_profile_id: string | null;
          created_at: string;
          details: NonNullable<Json>;
          event_type: string;
          id: string;
          task_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_profile_id?: string | null;
          created_at?: string;
          details?: NonNullable<Json>;
          event_type: string;
          id?: string;
          task_id?: string | null;
          tenant_id: string;
        };
        Update: {
          actor_profile_id?: string | null;
          created_at?: string;
          details?: NonNullable<Json>;
          event_type?: string;
          id?: string;
          task_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_task_events_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_task_events_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_task_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_task_links: {
        Row: {
          created_at: string;
          id: string;
          metadata: NonNullable<Json>;
          record_id: string;
          record_type: string;
          relationship: string | null;
          task_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          metadata?: NonNullable<Json>;
          record_id: string;
          record_type: string;
          relationship?: string | null;
          task_id: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          metadata?: NonNullable<Json>;
          record_id?: string;
          record_type?: string;
          relationship?: string | null;
          task_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_task_links_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_task_links_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_task_reminders: {
        Row: {
          created_at: string;
          id: string;
          remind_at: string;
          status: string;
          task_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          remind_at: string;
          status?: string;
          task_id: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          remind_at?: string;
          status?: string;
          task_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_task_reminders_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_task_reminders_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      mission_control_tasks: {
        Row: {
          assignee_profile_id: string | null;
          completed_at: string | null;
          created_at: string;
          created_by_kind: string;
          created_by_profile_id: string | null;
          description: string | null;
          dismissed_at: string | null;
          dismissed_reason: string | null;
          due_at: string | null;
          id: string;
          issue_type: string;
          queue_id: string | null;
          source_module: string;
          status: string;
          suppressed_at: string | null;
          suppressed_reason: string | null;
          tenant_id: string;
          title: string;
          updated_at: string;
          urgency: string;
        };
        ComputedFields: never;
        Insert: {
          assignee_profile_id?: string | null;
          completed_at?: string | null;
          created_at?: string;
          created_by_kind?: string;
          created_by_profile_id?: string | null;
          description?: string | null;
          dismissed_at?: string | null;
          dismissed_reason?: string | null;
          due_at?: string | null;
          id?: string;
          issue_type: string;
          queue_id?: string | null;
          source_module: string;
          status?: string;
          suppressed_at?: string | null;
          suppressed_reason?: string | null;
          tenant_id: string;
          title: string;
          updated_at?: string;
          urgency?: string;
        };
        Update: {
          assignee_profile_id?: string | null;
          completed_at?: string | null;
          created_at?: string;
          created_by_kind?: string;
          created_by_profile_id?: string | null;
          description?: string | null;
          dismissed_at?: string | null;
          dismissed_reason?: string | null;
          due_at?: string | null;
          id?: string;
          issue_type?: string;
          queue_id?: string | null;
          source_module?: string;
          status?: string;
          suppressed_at?: string | null;
          suppressed_reason?: string | null;
          tenant_id?: string;
          title?: string;
          updated_at?: string;
          urgency?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mission_control_tasks_assignee_profile_id_fkey";
            columns: ["assignee_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_tasks_created_by_profile_id_fkey";
            columns: ["created_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_tasks_queue_id_fkey";
            columns: ["queue_id"];
            isOneToOne: false;
            referencedRelation: "mission_control_queues";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mission_control_tasks_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      missionaries: {
        Row: {
          bio: string | null;
          birth_date: string | null;
          cover_url: string | null;
          created_at: string | null;
          current_funding: number | null;
          funding_goal: number | null;
          health_signals: NonNullable<Json>;
          health_status: string;
          id: string;
          import_batch_id: string | null;
          last_check_in: string | null;
          legal_entity_id: string;
          location: string | null;
          manual_attention: boolean;
          mission_field: string | null;
          party_id: string;
          phone: string | null;
          profile_id: string | null;
          region: string;
          social_links: Json | null;
          tagline: string | null;
          tenant_id: string;
          timezone: string;
          updated_at: string | null;
          donor_worker_label: string | null;
          worker_is_publishable: boolean | null;
          worker_public_name: string | null;
          worker_public_profile: Json | null;
        };
        ComputedFields:
          | "donor_worker_label"
          | "worker_is_publishable"
          | "worker_public_name"
          | "worker_public_profile";
        Insert: {
          bio?: string | null;
          birth_date?: string | null;
          cover_url?: string | null;
          created_at?: string | null;
          current_funding?: number | null;
          funding_goal?: number | null;
          health_signals?: NonNullable<Json>;
          health_status?: string;
          id?: string;
          import_batch_id?: string | null;
          last_check_in?: string | null;
          legal_entity_id: string;
          location?: string | null;
          manual_attention?: boolean;
          mission_field?: string | null;
          party_id: string;
          phone?: string | null;
          profile_id?: string | null;
          region?: string;
          social_links?: Json | null;
          tagline?: string | null;
          tenant_id: string;
          timezone?: string;
          updated_at?: string | null;
        };
        Update: {
          bio?: string | null;
          birth_date?: string | null;
          cover_url?: string | null;
          created_at?: string | null;
          current_funding?: number | null;
          funding_goal?: number | null;
          health_signals?: NonNullable<Json>;
          health_status?: string;
          id?: string;
          import_batch_id?: string | null;
          last_check_in?: string | null;
          legal_entity_id?: string;
          location?: string | null;
          manual_attention?: boolean;
          mission_field?: string | null;
          party_id?: string;
          phone?: string | null;
          profile_id?: string | null;
          region?: string;
          social_links?: Json | null;
          tagline?: string | null;
          tenant_id?: string;
          timezone?: string;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "missionaries_party_same_tenant_fk";
            columns: ["tenant_id", "party_id"];
            isOneToOne: true;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "missionaries_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "missionaries_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "missionaries_tenant_id_legal_entity_id_fkey";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      missionary_tasks: {
        Row: {
          completed_at: string | null;
          created_at: string | null;
          deleted_at: string | null;
          description: string | null;
          donor_id: string | null;
          due_date: string | null;
          id: string;
          meaning_revision: number;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          priority: string | null;
          row_version: number;
          sort_key: number | null;
          status: string | null;
          task_type: string | null;
          tenant_id: string;
          title: string;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          created_at?: string | null;
          deleted_at?: string | null;
          description?: string | null;
          donor_id?: string | null;
          due_date?: string | null;
          id?: string;
          meaning_revision?: number;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          priority?: string | null;
          row_version?: number;
          sort_key?: number | null;
          status?: string | null;
          task_type?: string | null;
          tenant_id: string;
          title: string;
          updated_at?: string | null;
        };
        Update: {
          completed_at?: string | null;
          created_at?: string | null;
          deleted_at?: string | null;
          description?: string | null;
          donor_id?: string | null;
          due_date?: string | null;
          id?: string;
          meaning_revision?: number;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          priority?: string | null;
          row_version?: number;
          sort_key?: number | null;
          status?: string | null;
          task_type?: string | null;
          tenant_id?: string;
          title?: string;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "missionary_tasks_assignment_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "missionary_tasks_donor_id_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "missionary_tasks_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "missionary_tasks_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      notification_queue: {
        Row: {
          attempts: number;
          available_at: string;
          campaign_id: string | null;
          channel: string;
          created_at: string;
          dedupe_key: string | null;
          donor_id: string | null;
          id: string;
          last_error: string | null;
          notification_type: string;
          payload: NonNullable<Json>;
          processed_at: string | null;
          profile_id: string | null;
          recipient_donor_id: string;
          scheduled_for: string;
          status: string;
          template_key: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          available_at?: string;
          campaign_id?: string | null;
          channel?: string;
          created_at?: string;
          dedupe_key?: string | null;
          donor_id?: string | null;
          id?: string;
          last_error?: string | null;
          notification_type?: string;
          payload?: NonNullable<Json>;
          processed_at?: string | null;
          profile_id?: string | null;
          recipient_donor_id: string;
          scheduled_for?: string;
          status?: string;
          template_key?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          available_at?: string;
          campaign_id?: string | null;
          channel?: string;
          created_at?: string;
          dedupe_key?: string | null;
          donor_id?: string | null;
          id?: string;
          last_error?: string | null;
          notification_type?: string;
          payload?: NonNullable<Json>;
          processed_at?: string | null;
          profile_id?: string | null;
          recipient_donor_id?: string;
          scheduled_for?: string;
          status?: string;
          template_key?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notification_queue_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notification_queue_donor_id_fkey";
            columns: ["donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notification_queue_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notification_queue_recipient_donor_id_fkey";
            columns: ["recipient_donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notification_queue_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      org_contacts: {
        Row: {
          contact_party_id: string;
          contact_party_kind: string;
          created_at: string;
          ended_at: string | null;
          id: string;
          org_party_id: string;
          started_at: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          contact_party_id: string;
          contact_party_kind?: never;
          created_at?: string;
          ended_at?: string | null;
          id?: string;
          org_party_id: string;
          started_at?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          contact_party_id?: string;
          contact_party_kind?: never;
          created_at?: string;
          ended_at?: string | null;
          id?: string;
          org_party_id?: string;
          started_at?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "org_contacts_contact_fk";
            columns: ["tenant_id", "contact_party_id", "contact_party_kind"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id", "party_kind"];
          },
          {
            foreignKeyName: "org_contacts_org_fk";
            columns: ["tenant_id", "org_party_id"];
            isOneToOne: false;
            referencedRelation: "org_profiles";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "org_contacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      org_profiles: {
        Row: {
          created_at: string;
          ein: string | null;
          id: string;
          is_matching_gift_company: boolean;
          legal_name: string | null;
          org_type: string | null;
          party_kind: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          ein?: string | null;
          id: string;
          is_matching_gift_company?: boolean;
          legal_name?: string | null;
          org_type?: string | null;
          party_kind?: never;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          ein?: string | null;
          id?: string;
          is_matching_gift_company?: boolean;
          legal_name?: string | null;
          org_type?: string | null;
          party_kind?: never;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "org_profiles_party_fk";
            columns: ["tenant_id", "id", "party_kind"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id", "party_kind"];
          },
          {
            foreignKeyName: "org_profiles_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      parked_provider_resolutions: {
        Row: {
          actor_user_id: string;
          assignment_id: string;
          attempt_generation: number;
          donation_id: string | null;
          evidence_event_id: string | null;
          item_id: string;
          item_kind: string;
          livemode: boolean;
          outcome: string;
          payment_object_id: string | null;
          provider_account_ref: string;
          reason: string;
          resolved_at: string;
          source_donation_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_user_id: string;
          assignment_id: string;
          attempt_generation: number;
          donation_id?: string | null;
          evidence_event_id?: string | null;
          item_id: string;
          item_kind: string;
          livemode: boolean;
          outcome: string;
          payment_object_id?: string | null;
          provider_account_ref: string;
          reason: string;
          resolved_at?: string;
          source_donation_id?: string | null;
          tenant_id: string;
        };
        Update: {
          actor_user_id?: string;
          assignment_id?: string;
          attempt_generation?: number;
          donation_id?: string | null;
          evidence_event_id?: string | null;
          item_id?: string;
          item_kind?: string;
          livemode?: boolean;
          outcome?: string;
          payment_object_id?: string | null;
          provider_account_ref?: string;
          reason?: string;
          resolved_at?: string;
          source_donation_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "parked_provider_resolutions_tenant_id_donation_id_fkey";
            columns: ["tenant_id", "donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "parked_provider_resolutions_tenant_id_evidence_event_id_pr_fkey";
            columns: [
              "tenant_id",
              "evidence_event_id",
              "provider_account_ref",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "stripe_connect_events";
            referencedColumns: [
              "tenant_id",
              "id",
              "provider_account_id",
              "livemode",
            ];
          },
          {
            foreignKeyName: "parked_provider_resolutions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "parked_provider_resolutions_tenant_id_source_donation_id_fkey";
            columns: ["tenant_id", "source_donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      parties: {
        Row: {
          created_at: string;
          display_name: string;
          do_not_publish: boolean;
          id: string;
          import_archived_at: string | null;
          import_batch_id: string | null;
          lifecycle_status: string;
          merged_into_party_id: string | null;
          party_kind: string | null;
          party_kind_source: string | null;
          public_alias: string | null;
          security_level: string;
          security_level_source: string;
          tags: string[];
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          display_name: string;
          do_not_publish?: boolean;
          id?: string;
          import_archived_at?: string | null;
          import_batch_id?: string | null;
          lifecycle_status?: string;
          merged_into_party_id?: string | null;
          party_kind?: string | null;
          party_kind_source?: string | null;
          public_alias?: string | null;
          security_level?: string;
          security_level_source?: string;
          tags?: string[];
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          display_name?: string;
          do_not_publish?: boolean;
          id?: string;
          import_archived_at?: string | null;
          import_batch_id?: string | null;
          lifecycle_status?: string;
          merged_into_party_id?: string | null;
          party_kind?: string | null;
          party_kind_source?: string | null;
          public_alias?: string | null;
          security_level?: string;
          security_level_source?: string;
          tags?: string[];
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "parties_merged_into_fk";
            columns: ["tenant_id", "merged_into_party_id", "party_kind"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id", "party_kind"];
          },
          {
            foreignKeyName: "parties_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_account_bindings: {
        Row: {
          activated_at: string | null;
          created_at: string;
          created_by: string | null;
          disconnected_at: string | null;
          id: string;
          legal_entity_id: string;
          livemode: boolean;
          onboarding_intent_id: string | null;
          provider_account_ref: string;
          restricted_at: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          activated_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          disconnected_at?: string | null;
          id?: string;
          legal_entity_id: string;
          livemode: boolean;
          onboarding_intent_id?: string | null;
          provider_account_ref: string;
          restricted_at?: string | null;
          status: string;
          tenant_id: string;
          updated_at?: string;
          version: number;
        };
        Update: {
          activated_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          disconnected_at?: string | null;
          id?: string;
          legal_entity_id?: string;
          livemode?: boolean;
          onboarding_intent_id?: string | null;
          provider_account_ref?: string;
          restricted_at?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "payment_account_bindings_account_same_entity_fk";
            columns: [
              "tenant_id",
              "legal_entity_id",
              "provider_account_ref",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: [
              "tenant_id",
              "legal_entity_id",
              "provider_account_id",
              "livemode",
            ];
          },
          {
            foreignKeyName: "payment_account_bindings_intent_same_tenant_fk";
            columns: ["tenant_id", "onboarding_intent_id"];
            isOneToOne: false;
            referencedRelation: "payment_onboarding_intents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "payment_account_bindings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_account_bindings_tenant_id_legal_entity_id_fkey";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      payment_event_cases: {
        Row: {
          created_at: string;
          donation_id: string | null;
          event_id: string | null;
          id: string;
          kind: string;
          legal_entity_id: string | null;
          livemode: boolean | null;
          payment_object_id: string;
          provenance: string;
          provider_account_ref: string | null;
          provider_object: Json | null;
          resolution: string | null;
          resolution_details: Json | null;
          resolution_reason: string | null;
          resolved_assignment_id: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          donation_id?: string | null;
          event_id?: string | null;
          id?: string;
          kind: string;
          legal_entity_id?: string | null;
          livemode?: boolean | null;
          payment_object_id: string;
          provenance?: string;
          provider_account_ref?: string | null;
          provider_object?: Json | null;
          resolution?: string | null;
          resolution_details?: Json | null;
          resolution_reason?: string | null;
          resolved_assignment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          donation_id?: string | null;
          event_id?: string | null;
          id?: string;
          kind?: string;
          legal_entity_id?: string | null;
          livemode?: boolean | null;
          payment_object_id?: string;
          provenance?: string;
          provider_account_ref?: string | null;
          provider_object?: Json | null;
          resolution?: string | null;
          resolution_details?: Json | null;
          resolution_reason?: string | null;
          resolved_assignment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_event_cases_event_fk";
            columns: ["tenant_id", "event_id"];
            isOneToOne: false;
            referencedRelation: "stripe_connect_events";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "payment_event_cases_intake_fk";
            columns: ["tenant_id", "donation_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "payment_event_cases_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_observations: {
        Row: {
          amount: number;
          created_at: string;
          currency: string;
          donation_id: string;
          effect_kind: string;
          event_id: string;
          id: string;
          livemode: boolean;
          payment_object_id: string;
          provider_account_ref: string;
          provider_created_at: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          created_at?: string;
          currency: string;
          donation_id: string;
          effect_kind: string;
          event_id: string;
          id?: string;
          livemode: boolean;
          payment_object_id: string;
          provider_account_ref: string;
          provider_created_at: string;
          tenant_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          currency?: string;
          donation_id?: string;
          effect_kind?: string;
          event_id?: string;
          id?: string;
          livemode?: boolean;
          payment_object_id?: string;
          provider_account_ref?: string;
          provider_created_at?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_observations_currency_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "payment_observations_event_fk";
            columns: [
              "tenant_id",
              "event_id",
              "provider_account_ref",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "stripe_connect_events";
            referencedColumns: [
              "tenant_id",
              "id",
              "provider_account_id",
              "livemode",
            ];
          },
          {
            foreignKeyName: "payment_observations_intake_fk";
            columns: [
              "tenant_id",
              "donation_id",
              "provider_account_ref",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: [
              "tenant_id",
              "id",
              "provider_account_ref",
              "livemode",
            ];
          },
          {
            foreignKeyName: "payment_observations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_onboarding_intents: {
        Row: {
          assignment_id: string;
          confirmed_at: string | null;
          confirmed_by_event: string | null;
          created_at: string;
          created_by: string;
          id: string;
          legal_entity_id: string;
          livemode: boolean;
          provider_account_id: string | null;
          reason: string;
          status: string;
          tenant_id: string;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          assignment_id: string;
          confirmed_at?: string | null;
          confirmed_by_event?: string | null;
          created_at?: string;
          created_by: string;
          id?: string;
          legal_entity_id: string;
          livemode: boolean;
          provider_account_id?: string | null;
          reason: string;
          status?: string;
          tenant_id: string;
          updated_at?: string;
          version: number;
        };
        Update: {
          assignment_id?: string;
          confirmed_at?: string | null;
          confirmed_by_event?: string | null;
          created_at?: string;
          created_by?: string;
          id?: string;
          legal_entity_id?: string;
          livemode?: boolean;
          provider_account_id?: string | null;
          reason?: string;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "payment_onboarding_intents_legal_entity_same_tenant_fk";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "payment_onboarding_intents_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_provider_accounts: {
        Row: {
          confirmed_at: string;
          created_at: string;
          id: string;
          legal_entity_id: string;
          livemode: boolean;
          onboarding_intent_id: string;
          payments_compared_at: string | null;
          payments_cursor: string | null;
          payments_window_from: string | null;
          provider_account_id: string;
          reconciled_at: string | null;
          recurring_product_id: string | null;
          state_synced_at: string | null;
          sync_lease_event_id: string | null;
          sync_lease_expires_at: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          confirmed_at: string;
          created_at?: string;
          id?: string;
          legal_entity_id: string;
          livemode: boolean;
          onboarding_intent_id: string;
          payments_compared_at?: string | null;
          payments_cursor?: string | null;
          payments_window_from?: string | null;
          provider_account_id: string;
          reconciled_at?: string | null;
          recurring_product_id?: string | null;
          state_synced_at?: string | null;
          sync_lease_event_id?: string | null;
          sync_lease_expires_at?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          confirmed_at?: string;
          created_at?: string;
          id?: string;
          legal_entity_id?: string;
          livemode?: boolean;
          onboarding_intent_id?: string;
          payments_compared_at?: string | null;
          payments_cursor?: string | null;
          payments_window_from?: string | null;
          provider_account_id?: string;
          reconciled_at?: string | null;
          recurring_product_id?: string | null;
          state_synced_at?: string | null;
          sync_lease_event_id?: string | null;
          sync_lease_expires_at?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_provider_accounts_intent_same_tenant_fk";
            columns: ["tenant_id", "onboarding_intent_id"];
            isOneToOne: false;
            referencedRelation: "payment_onboarding_intents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "payment_provider_accounts_legal_entity_same_tenant_fk";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "payment_provider_accounts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_repair_cases: {
        Row: {
          created_at: string;
          donation_id: string;
          id: string;
          kind: string;
          operation_id: string;
          resolution: string | null;
          resolution_details: Json | null;
          resolution_reason: string | null;
          resolved_assignment_id: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          donation_id: string;
          id?: string;
          kind: string;
          operation_id: string;
          resolution?: string | null;
          resolution_details?: Json | null;
          resolution_reason?: string | null;
          resolved_assignment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          donation_id?: string;
          id?: string;
          kind?: string;
          operation_id?: string;
          resolution?: string | null;
          resolution_details?: Json | null;
          resolution_reason?: string | null;
          resolved_assignment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_repair_cases_operation_fk";
            columns: ["tenant_id", "operation_id", "donation_id"];
            isOneToOne: false;
            referencedRelation: "donation_saga_outbox";
            referencedColumns: ["tenant_id", "id", "donation_id"];
          },
          {
            foreignKeyName: "payment_repair_cases_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pdf_template_artifacts: {
        Row: {
          created_at: string;
          hash: string | null;
          id: string;
          kind: string;
          metadata: NonNullable<Json>;
          mime_type: string;
          render_id: string | null;
          size_bytes: number | null;
          storage_bucket: string | null;
          storage_path: string | null;
          template_id: string;
          template_version_id: string | null;
          tenant_id: string;
          url: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          hash?: string | null;
          id?: string;
          kind: string;
          metadata?: NonNullable<Json>;
          mime_type: string;
          render_id?: string | null;
          size_bytes?: number | null;
          storage_bucket?: string | null;
          storage_path?: string | null;
          template_id: string;
          template_version_id?: string | null;
          tenant_id: string;
          url?: string | null;
        };
        Update: {
          created_at?: string;
          hash?: string | null;
          id?: string;
          kind?: string;
          metadata?: NonNullable<Json>;
          mime_type?: string;
          render_id?: string | null;
          size_bytes?: number | null;
          storage_bucket?: string | null;
          storage_path?: string | null;
          template_id?: string;
          template_version_id?: string | null;
          tenant_id?: string;
          url?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "pdf_template_artifacts_render_id_fkey";
            columns: ["render_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_renders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_artifacts_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "pdf_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_artifacts_template_version_id_fkey";
            columns: ["template_version_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_artifacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pdf_template_audit_events: {
        Row: {
          action: string;
          actor_profile_id: string | null;
          created_at: string;
          event: NonNullable<Json>;
          id: string;
          render_id: string | null;
          template_id: string | null;
          template_version_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_profile_id?: string | null;
          created_at?: string;
          event?: NonNullable<Json>;
          id?: string;
          render_id?: string | null;
          template_id?: string | null;
          template_version_id?: string | null;
          tenant_id: string;
        };
        Update: {
          action?: string;
          actor_profile_id?: string | null;
          created_at?: string;
          event?: NonNullable<Json>;
          id?: string;
          render_id?: string | null;
          template_id?: string | null;
          template_version_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "pdf_template_audit_events_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_audit_events_render_id_fkey";
            columns: ["render_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_renders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_audit_events_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "pdf_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_audit_events_template_version_id_fkey";
            columns: ["template_version_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_audit_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pdf_template_batch_jobs: {
        Row: {
          batch_id: string;
          created_at: string;
          error: NonNullable<Json>;
          id: string;
          input_data: NonNullable<Json>;
          render_id: string | null;
          status: string;
          subject_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          batch_id: string;
          created_at?: string;
          error?: NonNullable<Json>;
          id?: string;
          input_data?: NonNullable<Json>;
          render_id?: string | null;
          status?: string;
          subject_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          batch_id?: string;
          created_at?: string;
          error?: NonNullable<Json>;
          id?: string;
          input_data?: NonNullable<Json>;
          render_id?: string | null;
          status?: string;
          subject_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "pdf_template_batch_jobs_batch_id_fkey";
            columns: ["batch_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_batches";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_batch_jobs_render_id_fkey";
            columns: ["render_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_renders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_batch_jobs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pdf_template_batches: {
        Row: {
          batch_key: string | null;
          completed_at: string | null;
          created_at: string;
          id: string;
          request: NonNullable<Json>;
          requested_by: string | null;
          started_at: string | null;
          status: string;
          template_id: string;
          template_version_id: string | null;
          tenant_id: string;
          totals: NonNullable<Json>;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          batch_key?: string | null;
          completed_at?: string | null;
          created_at?: string;
          id?: string;
          request?: NonNullable<Json>;
          requested_by?: string | null;
          started_at?: string | null;
          status?: string;
          template_id: string;
          template_version_id?: string | null;
          tenant_id: string;
          totals?: NonNullable<Json>;
          updated_at?: string;
        };
        Update: {
          batch_key?: string | null;
          completed_at?: string | null;
          created_at?: string;
          id?: string;
          request?: NonNullable<Json>;
          requested_by?: string | null;
          started_at?: string | null;
          status?: string;
          template_id?: string;
          template_version_id?: string | null;
          tenant_id?: string;
          totals?: NonNullable<Json>;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "pdf_template_batches_requested_by_fkey";
            columns: ["requested_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_batches_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "pdf_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_batches_template_version_id_fkey";
            columns: ["template_version_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_batches_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pdf_template_renders: {
        Row: {
          completed_at: string | null;
          created_at: string;
          created_by: string | null;
          diagnostics: NonNullable<Json>;
          duration_ms: number | null;
          id: string;
          metadata: NonNullable<Json>;
          mode: string;
          render_id: string;
          renderer: string;
          request: NonNullable<Json>;
          started_at: string | null;
          status: string;
          template_id: string;
          template_version_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          diagnostics?: NonNullable<Json>;
          duration_ms?: number | null;
          id?: string;
          metadata?: NonNullable<Json>;
          mode: string;
          render_id: string;
          renderer?: string;
          request?: NonNullable<Json>;
          started_at?: string | null;
          status?: string;
          template_id: string;
          template_version_id?: string | null;
          tenant_id: string;
        };
        Update: {
          completed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          diagnostics?: NonNullable<Json>;
          duration_ms?: number | null;
          id?: string;
          metadata?: NonNullable<Json>;
          mode?: string;
          render_id?: string;
          renderer?: string;
          request?: NonNullable<Json>;
          started_at?: string | null;
          status?: string;
          template_id?: string;
          template_version_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "pdf_template_renders_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_renders_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "pdf_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_renders_template_version_id_fkey";
            columns: ["template_version_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_renders_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pdf_template_versions: {
        Row: {
          content_hash: string;
          created_at: string;
          created_by: string | null;
          id: string;
          native_template: NonNullable<Json>;
          preflight_summary: NonNullable<Json>;
          sample_data: NonNullable<Json>;
          schema_name: string;
          schema_version: number;
          status: string;
          template_id: string;
          tenant_id: string;
          version_number: number;
        };
        ComputedFields: never;
        Insert: {
          content_hash: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          native_template: NonNullable<Json>;
          preflight_summary?: NonNullable<Json>;
          sample_data?: NonNullable<Json>;
          schema_name?: string;
          schema_version?: number;
          status?: string;
          template_id: string;
          tenant_id: string;
          version_number: number;
        };
        Update: {
          content_hash?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          native_template?: NonNullable<Json>;
          preflight_summary?: NonNullable<Json>;
          sample_data?: NonNullable<Json>;
          schema_name?: string;
          schema_version?: number;
          status?: string;
          template_id?: string;
          tenant_id?: string;
          version_number?: number;
        };
        Relationships: [
          {
            foreignKeyName: "pdf_template_versions_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_versions_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "pdf_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_template_versions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pdf_templates: {
        Row: {
          category: string | null;
          created_at: string | null;
          created_by: string | null;
          description: string | null;
          design: NonNullable<Json>;
          engine: string;
          html: string | null;
          id: string;
          is_default: boolean | null;
          legacy_unlayer_project_id: string | null;
          margins: Json | null;
          migration_report: NonNullable<Json>;
          migration_status: string;
          name: string;
          native_schema_version: number | null;
          native_template_current_draft_version_id: string | null;
          native_template_current_published_version_id: string | null;
          orientation: string | null;
          page_size: string | null;
          status: string | null;
          tags: string[] | null;
          tenant_id: string | null;
          thumbnail: string | null;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          category?: string | null;
          created_at?: string | null;
          created_by?: string | null;
          description?: string | null;
          design: NonNullable<Json>;
          engine?: string;
          html?: string | null;
          id?: string;
          is_default?: boolean | null;
          legacy_unlayer_project_id?: string | null;
          margins?: Json | null;
          migration_report?: NonNullable<Json>;
          migration_status?: string;
          name: string;
          native_schema_version?: number | null;
          native_template_current_draft_version_id?: string | null;
          native_template_current_published_version_id?: string | null;
          orientation?: string | null;
          page_size?: string | null;
          status?: string | null;
          tags?: string[] | null;
          tenant_id?: string | null;
          thumbnail?: string | null;
          updated_at?: string | null;
        };
        Update: {
          category?: string | null;
          created_at?: string | null;
          created_by?: string | null;
          description?: string | null;
          design?: NonNullable<Json>;
          engine?: string;
          html?: string | null;
          id?: string;
          is_default?: boolean | null;
          legacy_unlayer_project_id?: string | null;
          margins?: Json | null;
          migration_report?: NonNullable<Json>;
          migration_status?: string;
          name?: string;
          native_schema_version?: number | null;
          native_template_current_draft_version_id?: string | null;
          native_template_current_published_version_id?: string | null;
          orientation?: string | null;
          page_size?: string | null;
          status?: string | null;
          tags?: string[] | null;
          tenant_id?: string | null;
          thumbnail?: string | null;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "pdf_templates_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_templates_current_draft_version_fk";
            columns: ["native_template_current_draft_version_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_templates_current_published_version_fk";
            columns: ["native_template_current_published_version_id"];
            isOneToOne: false;
            referencedRelation: "pdf_template_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pdf_templates_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      pledge_charge_attempts: {
        Row: {
          amount: number;
          attempt_number: number;
          attempted_at: string;
          created_at: string;
          currency: string;
          donation_id: string | null;
          donor_id: string | null;
          error_code: string | null;
          error_message: string | null;
          gateway_response: NonNullable<Json>;
          id: string;
          pledge_id: string;
          scheduled_for_date: string;
          status: string;
          stripe_payment_intent_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount?: number;
          attempt_number?: number;
          attempted_at?: string;
          created_at?: string;
          currency?: string;
          donation_id?: string | null;
          donor_id?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          gateway_response?: NonNullable<Json>;
          id?: string;
          pledge_id: string;
          scheduled_for_date: string;
          status?: string;
          stripe_payment_intent_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          amount?: number;
          attempt_number?: number;
          attempted_at?: string;
          created_at?: string;
          currency?: string;
          donation_id?: string | null;
          donor_id?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          gateway_response?: NonNullable<Json>;
          id?: string;
          pledge_id?: string;
          scheduled_for_date?: string;
          status?: string;
          stripe_payment_intent_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "pledge_charge_attempts_currency_iso_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "pledge_charge_attempts_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pledge_charge_attempts_donor_id_fkey";
            columns: ["donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pledge_charge_attempts_pledge_id_fkey";
            columns: ["pledge_id"];
            isOneToOne: false;
            referencedRelation: "donor_pledges";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pledge_charge_attempts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      post_comments: {
        Row: {
          content: string;
          created_at: string | null;
          id: string;
          parent_id: string | null;
          post_id: string | null;
          tenant_id: string;
          updated_at: string | null;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          content: string;
          created_at?: string | null;
          id?: string;
          parent_id?: string | null;
          post_id?: string | null;
          tenant_id: string;
          updated_at?: string | null;
          user_id?: string | null;
        };
        Update: {
          content?: string;
          created_at?: string | null;
          id?: string;
          parent_id?: string | null;
          post_id?: string | null;
          tenant_id?: string;
          updated_at?: string | null;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "post_comments_parent_id_fkey";
            columns: ["parent_id"];
            isOneToOne: false;
            referencedRelation: "post_comments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "post_comments_post_id_fkey";
            columns: ["post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "post_comments_same_tenant_post_fkey";
            columns: ["tenant_id", "post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "post_comments_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      post_fires: {
        Row: {
          created_at: string | null;
          id: string;
          post_id: string | null;
          tenant_id: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          id?: string;
          post_id?: string | null;
          tenant_id: string;
          user_id?: string | null;
        };
        Update: {
          created_at?: string | null;
          id?: string;
          post_id?: string | null;
          tenant_id?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "post_fires_post_id_fkey";
            columns: ["post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "post_fires_same_tenant_post_fkey";
            columns: ["tenant_id", "post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "post_fires_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      post_likes: {
        Row: {
          created_at: string | null;
          id: string;
          post_id: string | null;
          tenant_id: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          id?: string;
          post_id?: string | null;
          tenant_id: string;
          user_id?: string | null;
        };
        Update: {
          created_at?: string | null;
          id?: string;
          post_id?: string | null;
          tenant_id?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "post_likes_post_id_fkey";
            columns: ["post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "post_likes_same_tenant_post_fkey";
            columns: ["tenant_id", "post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "post_likes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      post_prayers: {
        Row: {
          created_at: string | null;
          id: string;
          post_id: string | null;
          tenant_id: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          id?: string;
          post_id?: string | null;
          tenant_id: string;
          user_id?: string | null;
        };
        Update: {
          created_at?: string | null;
          id?: string;
          post_id?: string | null;
          tenant_id?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "post_prayers_post_id_fkey";
            columns: ["post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "post_prayers_same_tenant_post_fkey";
            columns: ["tenant_id", "post_id"];
            isOneToOne: false;
            referencedRelation: "posts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "post_prayers_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      posted_gift_entries: {
        Row: {
          actor_assignment_id: string | null;
          actor_user_id: string | null;
          amount_delta_cents: number;
          created_at: string;
          currency: string;
          effective_at: string;
          entry_kind: string;
          entry_number: number | null;
          entry_reason: string | null;
          id: string;
          legal_entity_id: string;
          posted_gift_id: string;
          posted_gift_line_id: string | null;
          source_key: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_assignment_id?: string | null;
          actor_user_id?: string | null;
          amount_delta_cents: number;
          created_at?: string;
          currency: string;
          effective_at?: string;
          entry_kind: string;
          entry_number?: number | null;
          entry_reason?: string | null;
          id?: string;
          legal_entity_id: string;
          posted_gift_id: string;
          posted_gift_line_id?: string | null;
          source_key: string;
          tenant_id: string;
        };
        Update: {
          actor_assignment_id?: string | null;
          actor_user_id?: string | null;
          amount_delta_cents?: number;
          created_at?: string;
          currency?: string;
          effective_at?: string;
          entry_kind?: string;
          entry_number?: number | null;
          entry_reason?: string | null;
          id?: string;
          legal_entity_id?: string;
          posted_gift_id?: string;
          posted_gift_line_id?: string | null;
          source_key?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "posted_gift_entries_gift_fk";
            columns: [
              "tenant_id",
              "posted_gift_id",
              "legal_entity_id",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "posted_gifts";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "currency",
            ];
          },
          {
            foreignKeyName: "posted_gift_entries_line_fk";
            columns: [
              "tenant_id",
              "posted_gift_line_id",
              "posted_gift_id",
              "legal_entity_id",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "posted_gift_lines";
            referencedColumns: [
              "tenant_id",
              "id",
              "posted_gift_id",
              "legal_entity_id",
              "currency",
            ];
          },
          {
            foreignKeyName: "posted_gift_entries_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      posted_gift_lines: {
        Row: {
          amount: number;
          created_at: string;
          currency: string;
          fund_id: string | null;
          id: string;
          is_fee_cover: boolean;
          legal_entity_id: string;
          line_number: number;
          missionary_id: string | null;
          posted_gift_id: string;
          posted_name: string | null;
          purpose_snapshot: Json | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          created_at?: string;
          currency: string;
          fund_id?: string | null;
          id?: string;
          is_fee_cover?: boolean;
          legal_entity_id: string;
          line_number: number;
          missionary_id?: string | null;
          posted_gift_id: string;
          posted_name?: string | null;
          purpose_snapshot?: Json | null;
          tenant_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          currency?: string;
          fund_id?: string | null;
          id?: string;
          is_fee_cover?: boolean;
          legal_entity_id?: string;
          line_number?: number;
          missionary_id?: string | null;
          posted_gift_id?: string;
          posted_name?: string | null;
          purpose_snapshot?: Json | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "posted_gift_lines_fund_fk";
            columns: [
              "tenant_id",
              "fund_id",
              "legal_entity_id",
              "is_fee_cover",
            ];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "is_reserved_fee_cover",
            ];
          },
          {
            foreignKeyName: "posted_gift_lines_gift_fk";
            columns: [
              "tenant_id",
              "posted_gift_id",
              "legal_entity_id",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "posted_gifts";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "currency",
            ];
          },
          {
            foreignKeyName: "posted_gift_lines_missionary_fk";
            columns: ["tenant_id", "missionary_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "posted_gift_lines_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      posted_gift_successors: {
        Row: {
          action: string;
          actor_assignment_id: string;
          actor_user_id: string;
          command_digest: string;
          command_id: string;
          created_at: string;
          designation: string | null;
          fund_id: string | null;
          id: string;
          is_anonymous: boolean | null;
          posted_gift_id: string;
          posted_gift_line_id: string | null;
          previous_fund_id: string | null;
          previous_id: string | null;
          purpose_snapshot: Json | null;
          reason: string;
          revision: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_assignment_id: string;
          actor_user_id: string;
          command_digest: string;
          command_id: string;
          created_at?: string;
          designation?: string | null;
          fund_id?: string | null;
          id?: string;
          is_anonymous?: boolean | null;
          posted_gift_id: string;
          posted_gift_line_id?: string | null;
          previous_fund_id?: string | null;
          previous_id?: string | null;
          purpose_snapshot?: Json | null;
          reason: string;
          revision: number;
          tenant_id: string;
        };
        Update: {
          action?: string;
          actor_assignment_id?: string;
          actor_user_id?: string;
          command_digest?: string;
          command_id?: string;
          created_at?: string;
          designation?: string | null;
          fund_id?: string | null;
          id?: string;
          is_anonymous?: boolean | null;
          posted_gift_id?: string;
          posted_gift_line_id?: string | null;
          previous_fund_id?: string | null;
          previous_id?: string | null;
          purpose_snapshot?: Json | null;
          reason?: string;
          revision?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "posted_gift_successors_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "posted_gift_successors_tenant_id_fund_id_fkey";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posted_gift_successors_tenant_id_posted_gift_id_fkey";
            columns: ["tenant_id", "posted_gift_id"];
            isOneToOne: false;
            referencedRelation: "posted_gifts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posted_gift_successors_tenant_id_posted_gift_id_previous_i_fkey";
            columns: ["tenant_id", "posted_gift_id", "previous_id"];
            isOneToOne: false;
            referencedRelation: "posted_gift_successors";
            referencedColumns: ["tenant_id", "posted_gift_id", "id"];
          },
          {
            foreignKeyName: "posted_gift_successors_tenant_id_posted_gift_line_id_fkey";
            columns: ["tenant_id", "posted_gift_line_id"];
            isOneToOne: false;
            referencedRelation: "posted_gift_lines";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posted_gift_successors_tenant_id_previous_fund_id_fkey";
            columns: ["tenant_id", "previous_fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      posted_gifts: {
        Row: {
          amount: number;
          auto_posting_policy_version: number | null;
          created_at: string;
          currency: string;
          donation_id: string | null;
          donor_id: string;
          entry_surface: string | null;
          fee_cover_amount_cents: number;
          gift_date: string;
          gift_date_time_zone: string | null;
          id: string;
          import_batch_id: string | null;
          is_anonymous: boolean;
          legal_entity_id: string;
          payment_account_binding_id: string | null;
          posted_at: string;
          posted_by_assignment_id: string | null;
          posted_by_mode: string;
          posted_by_user_id: string | null;
          posting_kind: string;
          receipt_eligibility: string;
          receipt_ineligibility_reason: string | null;
          recorded_outside_asym: boolean;
          site_id: string | null;
          source_code_id: string | null;
          source_occurrence_key: string;
          staged_gift_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          auto_posting_policy_version?: number | null;
          created_at?: string;
          currency: string;
          donation_id?: string | null;
          donor_id: string;
          entry_surface?: string | null;
          fee_cover_amount_cents?: number;
          gift_date: string;
          gift_date_time_zone?: string | null;
          id?: string;
          import_batch_id?: string | null;
          is_anonymous?: boolean;
          legal_entity_id: string;
          payment_account_binding_id?: string | null;
          posted_at?: string;
          posted_by_assignment_id?: string | null;
          posted_by_mode: string;
          posted_by_user_id?: string | null;
          posting_kind: string;
          receipt_eligibility: string;
          receipt_ineligibility_reason?: string | null;
          recorded_outside_asym?: boolean;
          site_id?: string | null;
          source_code_id?: string | null;
          source_occurrence_key: string;
          staged_gift_id?: string | null;
          tenant_id: string;
        };
        Update: {
          amount?: number;
          auto_posting_policy_version?: number | null;
          created_at?: string;
          currency?: string;
          donation_id?: string | null;
          donor_id?: string;
          entry_surface?: string | null;
          fee_cover_amount_cents?: number;
          gift_date?: string;
          gift_date_time_zone?: string | null;
          id?: string;
          import_batch_id?: string | null;
          is_anonymous?: boolean;
          legal_entity_id?: string;
          payment_account_binding_id?: string | null;
          posted_at?: string;
          posted_by_assignment_id?: string | null;
          posted_by_mode?: string;
          posted_by_user_id?: string | null;
          posting_kind?: string;
          receipt_eligibility?: string;
          receipt_ineligibility_reason?: string | null;
          recorded_outside_asym?: boolean;
          site_id?: string | null;
          source_code_id?: string | null;
          source_occurrence_key?: string;
          staged_gift_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "posted_gifts_binding_fk";
            columns: ["tenant_id", "payment_account_binding_id"];
            isOneToOne: false;
            referencedRelation: "payment_account_bindings";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posted_gifts_donation_fk";
            columns: [
              "tenant_id",
              "donation_id",
              "legal_entity_id",
              "amount",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "amount",
              "currency",
            ];
          },
          {
            foreignKeyName: "posted_gifts_donor_same_tenant_fk";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posted_gifts_legal_entity_currency_fk";
            columns: ["tenant_id", "legal_entity_id", "currency"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id", "currency"];
          },
          {
            foreignKeyName: "posted_gifts_site_fk";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posted_gifts_source_code_fk";
            columns: ["tenant_id", "source_code_id"];
            isOneToOne: false;
            referencedRelation: "giving_source_codes";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posted_gifts_staged_gift_fk";
            columns: ["tenant_id", "staged_gift_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "posted_gifts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      posts: {
        Row: {
          author_user_id: string | null;
          comment_count: number | null;
          content: string | null;
          content_version: number;
          created_at: string | null;
          fires_count: number | null;
          id: string;
          image_url: string | null;
          like_count: number | null;
          media: Json | null;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          post_type: string | null;
          prayer_count: number | null;
          review_reason: string | null;
          review_state: string;
          reviewed_at: string | null;
          reviewed_by: string | null;
          reviewed_by_assignment_id: string | null;
          status: string | null;
          tenant_id: string | null;
          title: string | null;
          type: string | null;
          updated_at: string;
          visibility: string | null;
          worker_withheld: boolean;
          post_author_photo: string | null;
          post_author_public_name: string | null;
        };
        ComputedFields: "post_author_photo" | "post_author_public_name";
        Insert: {
          author_user_id?: string | null;
          comment_count?: number | null;
          content?: string | null;
          content_version?: number;
          created_at?: string | null;
          fires_count?: number | null;
          id?: string;
          image_url?: string | null;
          like_count?: number | null;
          media?: Json | null;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          post_type?: string | null;
          prayer_count?: number | null;
          review_reason?: string | null;
          review_state?: string;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          reviewed_by_assignment_id?: string | null;
          status?: string | null;
          tenant_id?: string | null;
          title?: string | null;
          type?: string | null;
          updated_at?: string;
          visibility?: string | null;
          worker_withheld?: boolean;
        };
        Update: {
          author_user_id?: string | null;
          comment_count?: number | null;
          content?: string | null;
          content_version?: number;
          created_at?: string | null;
          fires_count?: number | null;
          id?: string;
          image_url?: string | null;
          like_count?: number | null;
          media?: Json | null;
          ministry_assignment_id?: string | null;
          missionary_id?: string | null;
          post_type?: string | null;
          prayer_count?: number | null;
          review_reason?: string | null;
          review_state?: string;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          reviewed_by_assignment_id?: string | null;
          status?: string | null;
          tenant_id?: string | null;
          title?: string | null;
          type?: string | null;
          updated_at?: string;
          visibility?: string | null;
          worker_withheld?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "posts_assignment_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "posts_missionary_id_fkey";
            columns: ["missionary_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "posts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      profiles: {
        Row: {
          avatar_url: string | null;
          created_at: string | null;
          display_name: string | null;
          email: string | null;
          first_name: string | null;
          full_name: string | null;
          id: string;
          last_name: string | null;
          phone: string | null;
          role: string;
          tenant_id: string | null;
          updated_at: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          avatar_url?: string | null;
          created_at?: string | null;
          display_name?: string | null;
          email?: string | null;
          first_name?: string | null;
          full_name?: string | null;
          id: string;
          last_name?: string | null;
          phone?: string | null;
          role?: string;
          tenant_id?: string | null;
          updated_at?: string | null;
          user_id: string;
        };
        Update: {
          avatar_url?: string | null;
          created_at?: string | null;
          display_name?: string | null;
          email?: string | null;
          first_name?: string | null;
          full_name?: string | null;
          id?: string;
          last_name?: string | null;
          phone?: string | null;
          role?: string;
          tenant_id?: string | null;
          updated_at?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "profiles_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      protected_action_links: {
        Row: {
          code_digest: string | null;
          code_tries: number;
          created_at: string;
          ended_at: string | null;
          expires_at: string;
          host: string;
          id: string;
          invitation_id: string | null;
          kind: string;
          landed_at: string | null;
          landing_digest: string | null;
          landing_expires_at: string | null;
          name_generation: number;
          names_giving_history: boolean;
          opened_at: string | null;
          recipient_email_normalized: string;
          recipient_epoch: number;
          recipient_user_id: string | null;
          redeemed_at: string | null;
          seal_version: number | null;
          sealed_credential: string | null;
          selector: string;
          status: string;
          surface: string;
          tenant_id: string;
          verifier_digest: string;
          verifier_digest_version: number;
        };
        ComputedFields: never;
        Insert: {
          code_digest?: string | null;
          code_tries?: number;
          created_at?: string;
          ended_at?: string | null;
          expires_at: string;
          host: string;
          id?: string;
          invitation_id?: string | null;
          kind: string;
          landed_at?: string | null;
          landing_digest?: string | null;
          landing_expires_at?: string | null;
          name_generation: number;
          names_giving_history?: boolean;
          opened_at?: string | null;
          recipient_email_normalized: string;
          recipient_epoch: number;
          recipient_user_id?: string | null;
          redeemed_at?: string | null;
          seal_version?: number | null;
          sealed_credential?: string | null;
          selector: string;
          status: string;
          surface: string;
          tenant_id: string;
          verifier_digest: string;
          verifier_digest_version: number;
        };
        Update: {
          code_digest?: string | null;
          code_tries?: number;
          created_at?: string;
          ended_at?: string | null;
          expires_at?: string;
          host?: string;
          id?: string;
          invitation_id?: string | null;
          kind?: string;
          landed_at?: string | null;
          landing_digest?: string | null;
          landing_expires_at?: string | null;
          name_generation?: number;
          names_giving_history?: boolean;
          opened_at?: string | null;
          recipient_email_normalized?: string;
          recipient_epoch?: number;
          recipient_user_id?: string | null;
          redeemed_at?: string | null;
          seal_version?: number | null;
          sealed_credential?: string | null;
          selector?: string;
          status?: string;
          surface?: string;
          tenant_id?: string;
          verifier_digest?: string;
          verifier_digest_version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "protected_action_links_invitation_fkey";
            columns: ["tenant_id", "invitation_id"];
            isOneToOne: false;
            referencedRelation: "membership_invitations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "protected_action_links_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      publication_policies: {
        Row: {
          id: string;
          ministry_assignment_id: string;
          mode: string;
          path: string;
          reason: string;
          set_at: string;
          set_by: string;
          set_by_assignment_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          ministry_assignment_id: string;
          mode: string;
          path: string;
          reason: string;
          set_at?: string;
          set_by: string;
          set_by_assignment_id: string;
          tenant_id: string;
        };
        Update: {
          id?: string;
          ministry_assignment_id?: string;
          mode?: string;
          path?: string;
          reason?: string;
          set_at?: string;
          set_by?: string;
          set_by_assignment_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "publication_policies_assignment_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "publication_policies_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      publication_reach_defaults: {
        Row: {
          default_reach: string;
          reason: string;
          set_at: string;
          set_by: string;
          set_by_assignment_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          default_reach: string;
          reason: string;
          set_at?: string;
          set_by: string;
          set_by_assignment_id: string;
          tenant_id: string;
        };
        Update: {
          default_reach?: string;
          reason?: string;
          set_at?: string;
          set_by?: string;
          set_by_assignment_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "publication_reach_defaults_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      publish_intents: {
        Row: {
          assignment_id: string;
          branch_digest: string | null;
          created_at: string;
          expected_nav_head_revision: number | null;
          expected_page_head_revision: number | null;
          expires_at: string;
          fulfil_digest: string | null;
          fulfilled_at: string | null;
          fund_id: string | null;
          id: string;
          locale: string;
          ministry_assignment_id: string | null;
          navigation_doc_id: string | null;
          navigation_referenced_fund_ids: string[];
          navigation_referenced_page_paths: string[];
          navigation_referenced_worker_ids: string[];
          navigation_updated_at: string | null;
          page_doc_id: string | null;
          page_path: string | null;
          page_version_id: string | null;
          page_version_updated_at: string | null;
          referenced_fund_ids: string[];
          referenced_page_paths: string[];
          referenced_worker_ids: string[];
          request_fingerprint: string | null;
          request_key: string | null;
          requested_by: string;
          requested_reach: string | null;
          resolved_reach: string;
          site_id: string;
          status: string;
          subject_kind: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          assignment_id: string;
          branch_digest?: string | null;
          created_at?: string;
          expected_nav_head_revision?: number | null;
          expected_page_head_revision?: number | null;
          expires_at: string;
          fulfil_digest?: string | null;
          fulfilled_at?: string | null;
          fund_id?: string | null;
          id?: string;
          locale?: string;
          ministry_assignment_id?: string | null;
          navigation_doc_id?: string | null;
          navigation_referenced_fund_ids?: string[];
          navigation_referenced_page_paths?: string[];
          navigation_referenced_worker_ids?: string[];
          navigation_updated_at?: string | null;
          page_doc_id?: string | null;
          page_path?: string | null;
          page_version_id?: string | null;
          page_version_updated_at?: string | null;
          referenced_fund_ids?: string[];
          referenced_page_paths?: string[];
          referenced_worker_ids?: string[];
          request_fingerprint?: string | null;
          request_key?: string | null;
          requested_by: string;
          requested_reach?: string | null;
          resolved_reach: string;
          site_id: string;
          status?: string;
          subject_kind?: string | null;
          tenant_id: string;
        };
        Update: {
          assignment_id?: string;
          branch_digest?: string | null;
          created_at?: string;
          expected_nav_head_revision?: number | null;
          expected_page_head_revision?: number | null;
          expires_at?: string;
          fulfil_digest?: string | null;
          fulfilled_at?: string | null;
          fund_id?: string | null;
          id?: string;
          locale?: string;
          ministry_assignment_id?: string | null;
          navigation_doc_id?: string | null;
          navigation_referenced_fund_ids?: string[];
          navigation_referenced_page_paths?: string[];
          navigation_referenced_worker_ids?: string[];
          navigation_updated_at?: string | null;
          page_doc_id?: string | null;
          page_path?: string | null;
          page_version_id?: string | null;
          page_version_updated_at?: string | null;
          referenced_fund_ids?: string[];
          referenced_page_paths?: string[];
          referenced_worker_ids?: string[];
          request_fingerprint?: string | null;
          request_key?: string | null;
          requested_by?: string;
          requested_reach?: string | null;
          resolved_reach?: string;
          site_id?: string;
          status?: string;
          subject_kind?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "publish_intents_fund_fkey";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "publish_intents_missionary_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "publish_intents_site_fkey";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "publish_intents_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      recurring_cohorts: {
        Row: {
          binding_id: string;
          cohort_rev: number;
          created_at: string;
          ctrl_state: string;
          customer_id: string | null;
          default_pm_id: string | null;
          group_id: string;
          id: string;
          livemode: boolean;
          pm_brand: string | null;
          pm_exp_month: number | null;
          pm_exp_year: number | null;
          pm_last4: string | null;
          provider_account_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          binding_id: string;
          cohort_rev: number;
          created_at?: string;
          ctrl_state: string;
          customer_id?: string | null;
          default_pm_id?: string | null;
          group_id: string;
          id?: string;
          livemode: boolean;
          pm_brand?: string | null;
          pm_exp_month?: number | null;
          pm_exp_year?: number | null;
          pm_last4?: string | null;
          provider_account_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          binding_id?: string;
          cohort_rev?: number;
          created_at?: string;
          ctrl_state?: string;
          customer_id?: string | null;
          default_pm_id?: string | null;
          group_id?: string;
          id?: string;
          livemode?: boolean;
          pm_brand?: string | null;
          pm_exp_month?: number | null;
          pm_exp_year?: number | null;
          pm_last4?: string | null;
          provider_account_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_cohorts_tenant_id_binding_id_fkey";
            columns: ["tenant_id", "binding_id"];
            isOneToOne: false;
            referencedRelation: "payment_account_bindings";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_cohorts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_cohorts_tenant_id_group_id_fkey";
            columns: ["tenant_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_groups";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_cohorts_tenant_id_provider_account_id_livemode_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
        ];
      };
      recurring_execution_legs: {
        Row: {
          binding_epoch: number;
          cohort_id: string;
          created_at: string;
          id: string;
          is_current: boolean;
          last_event_at: string | null;
          leg_index: number;
          livemode: boolean;
          p_status: string | null;
          pause_behavior: string | null;
          pause_resumes_at: string | null;
          pause_seen_at: string | null;
          period_end: string | null;
          period_start: string | null;
          provider_account_id: string;
          sub_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          binding_epoch: number;
          cohort_id: string;
          created_at?: string;
          id?: string;
          is_current: boolean;
          last_event_at?: string | null;
          leg_index: number;
          livemode: boolean;
          p_status?: string | null;
          pause_behavior?: string | null;
          pause_resumes_at?: string | null;
          pause_seen_at?: string | null;
          period_end?: string | null;
          period_start?: string | null;
          provider_account_id: string;
          sub_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          binding_epoch?: number;
          cohort_id?: string;
          created_at?: string;
          id?: string;
          is_current?: boolean;
          last_event_at?: string | null;
          leg_index?: number;
          livemode?: boolean;
          p_status?: string | null;
          pause_behavior?: string | null;
          pause_resumes_at?: string | null;
          pause_seen_at?: string | null;
          period_end?: string | null;
          period_start?: string | null;
          provider_account_id?: string;
          sub_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_execution_legs_tenant_id_cohort_id_fkey";
            columns: ["tenant_id", "cohort_id"];
            isOneToOne: false;
            referencedRelation: "recurring_cohorts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_execution_legs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_execution_legs_tenant_id_provider_account_id_liv_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
        ];
      };
      recurring_groups: {
        Row: {
          binding_id: string;
          cadence: string;
          cancel_at: string | null;
          cancel_kind: string | null;
          cancel_reason: string | null;
          cancel_user_id: string | null;
          commitment_revision: number;
          commitment_status: string;
          cover_fees: boolean;
          created_at: string;
          currency: string;
          donor_id: string | null;
          ended_at: string | null;
          ended_reason: string | null;
          id: string;
          is_anonymous: boolean;
          key_digest: string;
          legal_entity_id: string;
          livemode: boolean;
          needs_proof: boolean;
          party_id: string | null;
          pm_class: string;
          pred_group_id: string | null;
          provider_account_id: string;
          req_digest: string;
          site_id: string | null;
          source_code_id: string | null;
          surface: string;
          tenant_id: string;
          unlisted_code: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          binding_id: string;
          cadence: string;
          cancel_at?: string | null;
          cancel_kind?: string | null;
          cancel_reason?: string | null;
          cancel_user_id?: string | null;
          commitment_revision: number;
          commitment_status: string;
          cover_fees: boolean;
          created_at?: string;
          currency: string;
          donor_id?: string | null;
          ended_at?: string | null;
          ended_reason?: string | null;
          id?: string;
          is_anonymous: boolean;
          key_digest: string;
          legal_entity_id: string;
          livemode: boolean;
          needs_proof: boolean;
          party_id?: string | null;
          pm_class: string;
          pred_group_id?: string | null;
          provider_account_id: string;
          req_digest: string;
          site_id?: string | null;
          source_code_id?: string | null;
          surface: string;
          tenant_id: string;
          unlisted_code?: string | null;
          updated_at?: string;
        };
        Update: {
          binding_id?: string;
          cadence?: string;
          cancel_at?: string | null;
          cancel_kind?: string | null;
          cancel_reason?: string | null;
          cancel_user_id?: string | null;
          commitment_revision?: number;
          commitment_status?: string;
          cover_fees?: boolean;
          created_at?: string;
          currency?: string;
          donor_id?: string | null;
          ended_at?: string | null;
          ended_reason?: string | null;
          id?: string;
          is_anonymous?: boolean;
          key_digest?: string;
          legal_entity_id?: string;
          livemode?: boolean;
          needs_proof?: boolean;
          party_id?: string | null;
          pm_class?: string;
          pred_group_id?: string | null;
          provider_account_id?: string;
          req_digest?: string;
          site_id?: string | null;
          source_code_id?: string | null;
          surface?: string;
          tenant_id?: string;
          unlisted_code?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_groups_tenant_id_binding_id_legal_entity_id_prov_fkey";
            columns: [
              "tenant_id",
              "binding_id",
              "legal_entity_id",
              "provider_account_id",
              "livemode",
            ];
            isOneToOne: false;
            referencedRelation: "payment_account_bindings";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "provider_account_ref",
              "livemode",
            ];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_donor_id_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_legal_entity_id_fkey";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_party_id_fkey";
            columns: ["tenant_id", "party_id"];
            isOneToOne: false;
            referencedRelation: "parties";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_pred_group_id_fkey";
            columns: ["tenant_id", "pred_group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_groups";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_provider_account_id_livemode_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_site_id_fkey";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_groups_tenant_id_source_code_id_fkey";
            columns: ["tenant_id", "source_code_id"];
            isOneToOne: false;
            referencedRelation: "giving_source_codes";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      recurring_intake_contacts: {
        Row: {
          actor_email: string | null;
          actor_user_id: string | null;
          address: Json | null;
          created_at: string;
          email: string;
          email_confirmed: boolean;
          first_name: string | null;
          group_id: string;
          last_name: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_email?: string | null;
          actor_user_id?: string | null;
          address?: Json | null;
          created_at?: string;
          email: string;
          email_confirmed: boolean;
          first_name?: string | null;
          group_id: string;
          last_name?: string | null;
          tenant_id: string;
        };
        Update: {
          actor_email?: string | null;
          actor_user_id?: string | null;
          address?: Json | null;
          created_at?: string;
          email?: string;
          email_confirmed?: boolean;
          first_name?: string | null;
          group_id?: string;
          last_name?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_intake_contacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_intake_contacts_tenant_id_group_id_fkey";
            columns: ["tenant_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_groups";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      recurring_invoice_cases: {
        Row: {
          adopted_id: string | null;
          created_at: string;
          currency: string;
          event_id: string;
          expected_cents: number | null;
          id: string;
          inv_row_id: string;
          kind: string;
          paid_cents: number;
          res_assignment_id: string | null;
          res_outcome: string | null;
          res_reason: string | null;
          res_user_id: string | null;
          resolved_at: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          adopted_id?: string | null;
          created_at?: string;
          currency: string;
          event_id: string;
          expected_cents?: number | null;
          id?: string;
          inv_row_id: string;
          kind: string;
          paid_cents: number;
          res_assignment_id?: string | null;
          res_outcome?: string | null;
          res_reason?: string | null;
          res_user_id?: string | null;
          resolved_at?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          adopted_id?: string | null;
          created_at?: string;
          currency?: string;
          event_id?: string;
          expected_cents?: number | null;
          id?: string;
          inv_row_id?: string;
          kind?: string;
          paid_cents?: number;
          res_assignment_id?: string | null;
          res_outcome?: string | null;
          res_reason?: string | null;
          res_user_id?: string | null;
          resolved_at?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_invoice_cases_tenant_id_adopted_id_fkey";
            columns: ["tenant_id", "adopted_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoice_cases_tenant_id_event_id_fkey";
            columns: ["tenant_id", "event_id"];
            isOneToOne: false;
            referencedRelation: "stripe_connect_events";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoice_cases_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_invoice_cases_tenant_id_inv_row_id_fkey";
            columns: ["tenant_id", "inv_row_id"];
            isOneToOne: false;
            referencedRelation: "recurring_invoices";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      recurring_invoice_effects: {
        Row: {
          amount_cents: number;
          created_at: string;
          effect_kind: string;
          event_id: string;
          id: string;
          inv_row_id: string;
          invoice_id: string;
          livemode: boolean;
          provider_account_id: string;
          provider_at: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          created_at?: string;
          effect_kind: string;
          event_id: string;
          id?: string;
          inv_row_id: string;
          invoice_id: string;
          livemode: boolean;
          provider_account_id: string;
          provider_at: string;
          tenant_id: string;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          effect_kind?: string;
          event_id?: string;
          id?: string;
          inv_row_id?: string;
          invoice_id?: string;
          livemode?: boolean;
          provider_account_id?: string;
          provider_at?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_invoice_effects_tenant_id_event_id_fkey";
            columns: ["tenant_id", "event_id"];
            isOneToOne: false;
            referencedRelation: "stripe_connect_events";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoice_effects_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_invoice_effects_tenant_id_inv_row_id_fkey";
            columns: ["tenant_id", "inv_row_id"];
            isOneToOne: false;
            referencedRelation: "recurring_invoices";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoice_effects_tenant_id_provider_account_id_li_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
        ];
      };
      recurring_invoices: {
        Row: {
          created_at: string;
          currency: string;
          donation_id: string | null;
          due_cents: number;
          group_id: string;
          id: string;
          invoice_id: string;
          invoice_status: string;
          leg_id: string;
          livemode: boolean;
          occurrence_id: string | null;
          paid_cents: number;
          period_end: string | null;
          period_start: string | null;
          pi_id: string | null;
          provider_account_id: string;
          reason: string | null;
          tenant_id: string;
          term_rev: number | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          currency: string;
          donation_id?: string | null;
          due_cents: number;
          group_id: string;
          id?: string;
          invoice_id: string;
          invoice_status: string;
          leg_id: string;
          livemode: boolean;
          occurrence_id?: string | null;
          paid_cents: number;
          period_end?: string | null;
          period_start?: string | null;
          pi_id?: string | null;
          provider_account_id: string;
          reason?: string | null;
          tenant_id: string;
          term_rev?: number | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          currency?: string;
          donation_id?: string | null;
          due_cents?: number;
          group_id?: string;
          id?: string;
          invoice_id?: string;
          invoice_status?: string;
          leg_id?: string;
          livemode?: boolean;
          occurrence_id?: string | null;
          paid_cents?: number;
          period_end?: string | null;
          period_start?: string | null;
          pi_id?: string | null;
          provider_account_id?: string;
          reason?: string | null;
          tenant_id?: string;
          term_rev?: number | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_invoices_tenant_id_donation_id_fkey";
            columns: ["tenant_id", "donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoices_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_invoices_tenant_id_group_id_fkey";
            columns: ["tenant_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_groups";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoices_tenant_id_leg_id_fkey";
            columns: ["tenant_id", "leg_id"];
            isOneToOne: false;
            referencedRelation: "recurring_execution_legs";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoices_tenant_id_occurrence_id_fkey";
            columns: ["tenant_id", "occurrence_id"];
            isOneToOne: false;
            referencedRelation: "recurring_occurrences";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_invoices_tenant_id_provider_account_id_livemode_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
        ];
      };
      recurring_item_bindings: {
        Row: {
          active_cents: number;
          created_at: string;
          id: string;
          is_current: boolean;
          item_id: string;
          leg_id: string;
          line_id: string;
          price_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active_cents: number;
          created_at?: string;
          id?: string;
          is_current: boolean;
          item_id: string;
          leg_id: string;
          line_id: string;
          price_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          active_cents?: number;
          created_at?: string;
          id?: string;
          is_current?: boolean;
          item_id?: string;
          leg_id?: string;
          line_id?: string;
          price_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_item_bindings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_item_bindings_tenant_id_leg_id_fkey";
            columns: ["tenant_id", "leg_id"];
            isOneToOne: false;
            referencedRelation: "recurring_execution_legs";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_item_bindings_tenant_id_line_id_fkey";
            columns: ["tenant_id", "line_id"];
            isOneToOne: false;
            referencedRelation: "recurring_lines";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      recurring_line_terms: {
        Row: {
          amount_cents: number;
          by_kind: string;
          by_user_id: string | null;
          created_at: string;
          effective_date: string;
          fund_id: string | null;
          group_id: string;
          id: string;
          is_fee_cover: boolean;
          line_id: string;
          missionary_id: string | null;
          purpose_snapshot: Json | null;
          tenant_id: string;
          term_rev: number;
          version_num: number;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          by_kind: string;
          by_user_id?: string | null;
          created_at?: string;
          effective_date: string;
          fund_id?: string | null;
          group_id: string;
          id?: string;
          is_fee_cover: boolean;
          line_id: string;
          missionary_id?: string | null;
          purpose_snapshot?: Json | null;
          tenant_id: string;
          term_rev: number;
          version_num: number;
        };
        Update: {
          amount_cents?: number;
          by_kind?: string;
          by_user_id?: string | null;
          created_at?: string;
          effective_date?: string;
          fund_id?: string | null;
          group_id?: string;
          id?: string;
          is_fee_cover?: boolean;
          line_id?: string;
          missionary_id?: string | null;
          purpose_snapshot?: Json | null;
          tenant_id?: string;
          term_rev?: number;
          version_num?: number;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_line_terms_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_line_terms_tenant_id_fund_id_fkey";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_line_terms_tenant_id_group_id_fkey";
            columns: ["tenant_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_groups";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_line_terms_tenant_id_line_id_group_id_fkey";
            columns: ["tenant_id", "line_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_lines";
            referencedColumns: ["tenant_id", "id", "group_id"];
          },
          {
            foreignKeyName: "recurring_line_terms_tenant_id_missionary_id_fkey";
            columns: ["tenant_id", "missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      recurring_lines: {
        Row: {
          created_at: string;
          fund_id: string | null;
          group_id: string;
          id: string;
          is_fee_cover: boolean;
          legal_entity_id: string;
          line_num: number;
          missionary_id: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          fund_id?: string | null;
          group_id: string;
          id?: string;
          is_fee_cover: boolean;
          legal_entity_id: string;
          line_num: number;
          missionary_id?: string | null;
          status: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          fund_id?: string | null;
          group_id?: string;
          id?: string;
          is_fee_cover?: boolean;
          legal_entity_id?: string;
          line_num?: number;
          missionary_id?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_lines_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_lines_tenant_id_fund_id_legal_entity_id_fkey";
            columns: ["tenant_id", "fund_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "recurring_lines_tenant_id_group_id_fkey";
            columns: ["tenant_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_groups";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_lines_tenant_id_legal_entity_id_fkey";
            columns: ["tenant_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_lines_tenant_id_missionary_id_legal_entity_id_fkey";
            columns: ["tenant_id", "missionary_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
        ];
      };
      recurring_occurrences: {
        Row: {
          cohort_id: string;
          created_at: string;
          epoch_id: string;
          expected_cents: number;
          id: string;
          leg_id: string;
          occ_num: number;
          period_end: string | null;
          period_start: string | null;
          scheduled_date: string;
          status: string;
          tenant_id: string;
          term_rev: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cohort_id: string;
          created_at?: string;
          epoch_id: string;
          expected_cents: number;
          id?: string;
          leg_id: string;
          occ_num: number;
          period_end?: string | null;
          period_start?: string | null;
          scheduled_date: string;
          status: string;
          tenant_id: string;
          term_rev: number;
          updated_at?: string;
        };
        Update: {
          cohort_id?: string;
          created_at?: string;
          epoch_id?: string;
          expected_cents?: number;
          id?: string;
          leg_id?: string;
          occ_num?: number;
          period_end?: string | null;
          period_start?: string | null;
          scheduled_date?: string;
          status?: string;
          tenant_id?: string;
          term_rev?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_occurrences_tenant_id_cohort_id_fkey";
            columns: ["tenant_id", "cohort_id"];
            isOneToOne: false;
            referencedRelation: "recurring_cohorts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_occurrences_tenant_id_epoch_id_fkey";
            columns: ["tenant_id", "epoch_id"];
            isOneToOne: false;
            referencedRelation: "recurring_schedule_epochs";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_occurrences_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_occurrences_tenant_id_leg_id_fkey";
            columns: ["tenant_id", "leg_id"];
            isOneToOne: false;
            referencedRelation: "recurring_execution_legs";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      recurring_pause_events: {
        Row: {
          by_kind: string;
          by_user_id: string | null;
          cohort_id: string;
          command_rev: number | null;
          created_at: string;
          ended_on: string | null;
          event_num: number;
          group_id: string;
          id: string;
          key_digest: string | null;
          kind: string;
          op_id: string | null;
          pred_id: string | null;
          resumes_on: string | null;
          starts_on: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          by_kind: string;
          by_user_id?: string | null;
          cohort_id: string;
          command_rev?: number | null;
          created_at?: string;
          ended_on?: string | null;
          event_num: number;
          group_id: string;
          id?: string;
          key_digest?: string | null;
          kind: string;
          op_id?: string | null;
          pred_id?: string | null;
          resumes_on?: string | null;
          starts_on?: string | null;
          tenant_id: string;
        };
        Update: {
          by_kind?: string;
          by_user_id?: string | null;
          cohort_id?: string;
          command_rev?: number | null;
          created_at?: string;
          ended_on?: string | null;
          event_num?: number;
          group_id?: string;
          id?: string;
          key_digest?: string | null;
          kind?: string;
          op_id?: string | null;
          pred_id?: string | null;
          resumes_on?: string | null;
          starts_on?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_pause_events_tenant_id_cohort_id_group_id_fkey";
            columns: ["tenant_id", "cohort_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_cohorts";
            referencedColumns: ["tenant_id", "id", "group_id"];
          },
          {
            foreignKeyName: "recurring_pause_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_pause_events_tenant_id_op_id_fkey";
            columns: ["tenant_id", "op_id"];
            isOneToOne: false;
            referencedRelation: "recurring_provider_ops";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_pause_events_tenant_id_pred_id_fkey";
            columns: ["tenant_id", "pred_id"];
            isOneToOne: false;
            referencedRelation: "recurring_pause_events";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      recurring_pm_setups: {
        Row: {
          binding_id: string;
          cohort_id: string;
          created_at: string;
          customer_id: string;
          id: string;
          livemode: boolean;
          provider_account_id: string;
          req_user_id: string;
          setup_intent_id: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          binding_id: string;
          cohort_id: string;
          created_at?: string;
          customer_id: string;
          id?: string;
          livemode: boolean;
          provider_account_id: string;
          req_user_id: string;
          setup_intent_id?: string | null;
          status: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          binding_id?: string;
          cohort_id?: string;
          created_at?: string;
          customer_id?: string;
          id?: string;
          livemode?: boolean;
          provider_account_id?: string;
          req_user_id?: string;
          setup_intent_id?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_pm_setups_tenant_id_binding_id_fkey";
            columns: ["tenant_id", "binding_id"];
            isOneToOne: false;
            referencedRelation: "payment_account_bindings";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_pm_setups_tenant_id_cohort_id_fkey";
            columns: ["tenant_id", "cohort_id"];
            isOneToOne: false;
            referencedRelation: "recurring_cohorts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_pm_setups_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_pm_setups_tenant_id_provider_account_id_livemode_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
        ];
      };
      recurring_provider_ops: {
        Row: {
          attempts: number;
          binding_id: string;
          cohort_id: string;
          cohort_seq: number;
          created_at: string;
          group_id: string;
          id: string;
          idem_key: string;
          key_digest: string | null;
          last_error: string | null;
          lease_at: string | null;
          livemode: boolean;
          max_attempts: number;
          next_at: string;
          obj_id: string | null;
          park_reason: string | null;
          parked_at: string | null;
          provider_account_id: string;
          req_digest: string;
          req_params: NonNullable<Json>;
          request_kind: string;
          res_payload: Json | null;
          send_deadline: string | null;
          sent_at: string | null;
          status: string;
          tenant_id: string;
          unknown_out: boolean;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          attempts: number;
          binding_id: string;
          cohort_id: string;
          cohort_seq: number;
          created_at?: string;
          group_id: string;
          id?: string;
          idem_key: string;
          key_digest?: string | null;
          last_error?: string | null;
          lease_at?: string | null;
          livemode: boolean;
          max_attempts: number;
          next_at: string;
          obj_id?: string | null;
          park_reason?: string | null;
          parked_at?: string | null;
          provider_account_id: string;
          req_digest: string;
          req_params: NonNullable<Json>;
          request_kind: string;
          res_payload?: Json | null;
          send_deadline?: string | null;
          sent_at?: string | null;
          status: string;
          tenant_id: string;
          unknown_out: boolean;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          binding_id?: string;
          cohort_id?: string;
          cohort_seq?: number;
          created_at?: string;
          group_id?: string;
          id?: string;
          idem_key?: string;
          key_digest?: string | null;
          last_error?: string | null;
          lease_at?: string | null;
          livemode?: boolean;
          max_attempts?: number;
          next_at?: string;
          obj_id?: string | null;
          park_reason?: string | null;
          parked_at?: string | null;
          provider_account_id?: string;
          req_digest?: string;
          req_params?: NonNullable<Json>;
          request_kind?: string;
          res_payload?: Json | null;
          send_deadline?: string | null;
          sent_at?: string | null;
          status?: string;
          tenant_id?: string;
          unknown_out?: boolean;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_provider_ops_tenant_id_binding_id_fkey";
            columns: ["tenant_id", "binding_id"];
            isOneToOne: false;
            referencedRelation: "payment_account_bindings";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_provider_ops_tenant_id_cohort_id_group_id_fkey";
            columns: ["tenant_id", "cohort_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_cohorts";
            referencedColumns: ["tenant_id", "id", "group_id"];
          },
          {
            foreignKeyName: "recurring_provider_ops_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recurring_provider_ops_tenant_id_group_id_fkey";
            columns: ["tenant_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "recurring_groups";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_provider_ops_tenant_id_provider_account_id_livem_fkey";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
        ];
      };
      recurring_schedule_epochs: {
        Row: {
          anchor_date: string;
          anchor_day: number;
          cadence: string;
          cohort_id: string;
          created_at: string;
          effective_date: string;
          epoch_num: number;
          final_date: string | null;
          giving_tz: string;
          id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          anchor_date: string;
          anchor_day: number;
          cadence: string;
          cohort_id: string;
          created_at?: string;
          effective_date: string;
          epoch_num: number;
          final_date?: string | null;
          giving_tz: string;
          id?: string;
          tenant_id: string;
        };
        Update: {
          anchor_date?: string;
          anchor_day?: number;
          cadence?: string;
          cohort_id?: string;
          created_at?: string;
          effective_date?: string;
          epoch_num?: number;
          final_date?: string | null;
          giving_tz?: string;
          id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "recurring_schedule_epochs_tenant_id_cohort_id_fkey";
            columns: ["tenant_id", "cohort_id"];
            isOneToOne: false;
            referencedRelation: "recurring_cohorts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "recurring_schedule_epochs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      signed_in_repeat_checks: {
        Row: {
          actor_user_id: string;
          checked_at: string;
          expires_at: string;
          key_digest: string;
          outcome: string;
          prior_donation_id: string | null;
          tenant_id: string;
          terms_digest: string;
        };
        ComputedFields: never;
        Insert: {
          actor_user_id: string;
          checked_at: string;
          expires_at: string;
          key_digest: string;
          outcome: string;
          prior_donation_id?: string | null;
          tenant_id: string;
          terms_digest: string;
        };
        Update: {
          actor_user_id?: string;
          checked_at?: string;
          expires_at?: string;
          key_digest?: string;
          outcome?: string;
          prior_donation_id?: string | null;
          tenant_id?: string;
          terms_digest?: string;
        };
        Relationships: [
          {
            foreignKeyName: "signed_in_repeat_checks_prior_fk";
            columns: ["prior_donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "signed_in_repeat_checks_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      site_domain_proof_evidence: {
        Row: {
          created_at: string;
          evidence: NonNullable<Json>;
          generation: number;
          host: string;
          id: string;
          observed_at: string;
          observed_by: string | null;
          passed: boolean;
          proof_step: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          evidence?: NonNullable<Json>;
          generation: number;
          host: string;
          id?: string;
          observed_at: string;
          observed_by?: string | null;
          passed?: boolean;
          proof_step: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          evidence?: NonNullable<Json>;
          generation?: number;
          host?: string;
          id?: string;
          observed_at?: string;
          observed_by?: string | null;
          passed?: boolean;
          proof_step?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "site_domain_proof_evidence_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_domain_proof_evidence_tenant_id_host_generation_fkey";
            columns: ["tenant_id", "host", "generation"];
            isOneToOne: false;
            referencedRelation: "site_domains";
            referencedColumns: ["tenant_id", "host", "generation"];
          },
        ];
      };
      site_domain_verification_attempts: {
        Row: {
          attempt_status: string;
          cancelled_at: string | null;
          challenge_record_name: string;
          challenge_sha256: string;
          challenge_token: string | null;
          consumed_at: string | null;
          created_at: string;
          environment: string;
          expected_project: string;
          expires_at: string;
          host: string;
          id: string;
          last_checked_assignment_id: string | null;
          last_checked_at: string | null;
          last_checked_by: string | null;
          last_checked_by_kind: string | null;
          site_id: string | null;
          started_assignment_id: string | null;
          started_by: string | null;
          started_by_kind: string;
          surfaces: string[];
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          attempt_status?: string;
          cancelled_at?: string | null;
          challenge_record_name: string;
          challenge_sha256: string;
          challenge_token?: string | null;
          consumed_at?: string | null;
          created_at?: string;
          environment: string;
          expected_project?: string;
          expires_at: string;
          host: string;
          id?: string;
          last_checked_assignment_id?: string | null;
          last_checked_at?: string | null;
          last_checked_by?: string | null;
          last_checked_by_kind?: string | null;
          site_id?: string | null;
          started_assignment_id?: string | null;
          started_by?: string | null;
          started_by_kind: string;
          surfaces: string[];
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          attempt_status?: string;
          cancelled_at?: string | null;
          challenge_record_name?: string;
          challenge_sha256?: string;
          challenge_token?: string | null;
          consumed_at?: string | null;
          created_at?: string;
          environment?: string;
          expected_project?: string;
          expires_at?: string;
          host?: string;
          id?: string;
          last_checked_assignment_id?: string | null;
          last_checked_at?: string | null;
          last_checked_by?: string | null;
          last_checked_by_kind?: string | null;
          site_id?: string | null;
          started_assignment_id?: string | null;
          started_by?: string | null;
          started_by_kind?: string;
          surfaces?: string[];
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "site_domain_verification_attempts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_domain_verification_attempts_tenant_id_site_id_fkey";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      site_domains: {
        Row: {
          activation_proved_at: string | null;
          activation_proved_by: string | null;
          attached_at: string | null;
          attached_by: string | null;
          claim_attempt_id: string | null;
          control_proved_at: string;
          expected_project: string;
          generation: number;
          host: string;
          https_proved_at: string | null;
          routing_proved_at: string | null;
          sign_in_ready_at: string | null;
          site_id: string | null;
          state: string;
          surfaces: string[];
          tenant_id: string;
          website_recheck: Json | null;
        };
        ComputedFields: never;
        Insert: {
          activation_proved_at?: string | null;
          activation_proved_by?: string | null;
          attached_at?: string | null;
          attached_by?: string | null;
          claim_attempt_id?: string | null;
          control_proved_at: string;
          expected_project: string;
          generation?: never;
          host: string;
          https_proved_at?: string | null;
          routing_proved_at?: string | null;
          sign_in_ready_at?: string | null;
          site_id?: string | null;
          state?: never;
          surfaces: string[];
          tenant_id: string;
          website_recheck?: Json | null;
        };
        Update: {
          activation_proved_at?: string | null;
          activation_proved_by?: string | null;
          attached_at?: string | null;
          attached_by?: string | null;
          claim_attempt_id?: string | null;
          control_proved_at?: string;
          expected_project?: string;
          generation?: never;
          host?: string;
          https_proved_at?: string | null;
          routing_proved_at?: string | null;
          sign_in_ready_at?: string | null;
          site_id?: string | null;
          state?: never;
          surfaces?: string[];
          tenant_id?: string;
          website_recheck?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: "site_domains_claim_attempt_fk";
            columns: ["tenant_id", "claim_attempt_id"];
            isOneToOne: false;
            referencedRelation: "site_domain_verification_attempts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_domains_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "site_domains_tenant_id_site_id_fkey";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      site_release_heads: {
        Row: {
          doc_id: string;
          doc_kind: string;
          head_revision: number;
          id: string;
          locale: string;
          menu_purpose: string;
          path: string | null;
          release_id: string | null;
          site_id: string;
          status: string;
          tenant_id: string;
          updated_at: string;
          withdrawal_cause: string | null;
        };
        ComputedFields: never;
        Insert: {
          doc_id: string;
          doc_kind: string;
          head_revision?: number;
          id?: string;
          locale?: string;
          menu_purpose?: string;
          path?: string | null;
          release_id?: string | null;
          site_id: string;
          status: string;
          tenant_id: string;
          updated_at?: string;
          withdrawal_cause?: string | null;
        };
        Update: {
          doc_id?: string;
          doc_kind?: string;
          head_revision?: number;
          id?: string;
          locale?: string;
          menu_purpose?: string;
          path?: string | null;
          release_id?: string | null;
          site_id?: string;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
          withdrawal_cause?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "site_release_heads_release_fkey";
            columns: ["tenant_id", "release_id"];
            isOneToOne: false;
            referencedRelation: "site_releases";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_release_heads_site_fkey";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_release_heads_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      site_releases: {
        Row: {
          audience: string;
          body: NonNullable<Json>;
          content_digest: string;
          doc_id: string;
          doc_kind: string;
          doc_updated_at: string | null;
          doc_version_id: string | null;
          fund_id: string | null;
          id: string;
          intent_id: string;
          locale: string;
          ministry_assignment_id: string | null;
          moved_from_release_id: string | null;
          path: string | null;
          published_at: string;
          published_by: string;
          published_by_assignment_id: string;
          reach: string;
          referenced_fund_ids: string[];
          referenced_page_paths: string[];
          referenced_worker_ids: string[];
          screened_text: string;
          site_id: string;
          subject_kind: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          audience?: string;
          body: NonNullable<Json>;
          content_digest: string;
          doc_id: string;
          doc_kind: string;
          doc_updated_at?: string | null;
          doc_version_id?: string | null;
          fund_id?: string | null;
          id?: string;
          intent_id: string;
          locale?: string;
          ministry_assignment_id?: string | null;
          moved_from_release_id?: string | null;
          path?: string | null;
          published_at?: string;
          published_by: string;
          published_by_assignment_id: string;
          reach: string;
          referenced_fund_ids?: string[];
          referenced_page_paths?: string[];
          referenced_worker_ids?: string[];
          screened_text?: string;
          site_id: string;
          subject_kind?: string | null;
          tenant_id: string;
        };
        Update: {
          audience?: string;
          body?: NonNullable<Json>;
          content_digest?: string;
          doc_id?: string;
          doc_kind?: string;
          doc_updated_at?: string | null;
          doc_version_id?: string | null;
          fund_id?: string | null;
          id?: string;
          intent_id?: string;
          locale?: string;
          ministry_assignment_id?: string | null;
          moved_from_release_id?: string | null;
          path?: string | null;
          published_at?: string;
          published_by?: string;
          published_by_assignment_id?: string;
          reach?: string;
          referenced_fund_ids?: string[];
          referenced_page_paths?: string[];
          referenced_worker_ids?: string[];
          screened_text?: string;
          site_id?: string;
          subject_kind?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "site_releases_fund_fkey";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_releases_intent_fkey";
            columns: ["tenant_id", "intent_id"];
            isOneToOne: false;
            referencedRelation: "publish_intents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_releases_missionary_fkey";
            columns: ["tenant_id", "ministry_assignment_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_releases_move_source_fk";
            columns: ["tenant_id", "moved_from_release_id"];
            isOneToOne: false;
            referencedRelation: "site_releases";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_releases_site_fkey";
            columns: ["tenant_id", "site_id"];
            isOneToOne: false;
            referencedRelation: "sites";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "site_releases_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      sites: {
        Row: {
          footer_credit: boolean;
          id: string;
          is_default: boolean;
          name: string;
          primary_domain: string | null;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          footer_credit?: boolean;
          id?: string;
          is_default?: boolean;
          name: string;
          primary_domain?: string | null;
          status?: string;
          tenant_id: string;
        };
        Update: {
          footer_credit?: boolean;
          id?: string;
          is_default?: boolean;
          name?: string;
          primary_domain?: string | null;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "sites_primary_domain_fk";
            columns: ["tenant_id", "id", "primary_domain"];
            isOneToOne: false;
            referencedRelation: "site_domains";
            referencedColumns: ["tenant_id", "site_id", "host"];
          },
          {
            foreignKeyName: "sites_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      staged_gift_allocations: {
        Row: {
          amount: number;
          created_at: string;
          fund_id: string | null;
          id: string;
          intake_format: string;
          is_fee_cover: boolean | null;
          is_initial: boolean;
          legal_entity_id: string | null;
          line_number: number | null;
          memo: string | null;
          missionary_id: string | null;
          staged_gift_id: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          created_at?: string;
          fund_id?: string | null;
          id?: string;
          intake_format: string;
          is_fee_cover?: boolean | null;
          is_initial?: boolean;
          legal_entity_id?: string | null;
          line_number?: number | null;
          memo?: string | null;
          missionary_id?: string | null;
          staged_gift_id: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          fund_id?: string | null;
          id?: string;
          intake_format?: string;
          is_fee_cover?: boolean | null;
          is_initial?: boolean;
          legal_entity_id?: string | null;
          line_number?: number | null;
          memo?: string | null;
          missionary_id?: string | null;
          staged_gift_id?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staged_gift_allocations_fund_fee_fk";
            columns: [
              "tenant_id",
              "fund_id",
              "legal_entity_id",
              "is_fee_cover",
            ];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "is_reserved_fee_cover",
            ];
          },
          {
            foreignKeyName: "staged_gift_allocations_fund_same_tenant_fk";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "staged_gift_allocations_gift_entity_fk";
            columns: ["tenant_id", "staged_gift_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "staged_gift_allocations_missionary_entity_fk";
            columns: ["tenant_id", "missionary_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "staged_gift_allocations_missionary_same_tenant_fk";
            columns: ["tenant_id", "missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "staged_gift_allocations_staged_gift_id_fkey";
            columns: ["staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gift_allocations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      staged_gift_audit_events: {
        Row: {
          action: string;
          actor_profile_id: string | null;
          created_at: string;
          details: NonNullable<Json>;
          id: string;
          note: string | null;
          staged_gift_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_profile_id?: string | null;
          created_at?: string;
          details?: NonNullable<Json>;
          id?: string;
          note?: string | null;
          staged_gift_id: string;
          tenant_id: string;
        };
        Update: {
          action?: string;
          actor_profile_id?: string | null;
          created_at?: string;
          details?: NonNullable<Json>;
          id?: string;
          note?: string | null;
          staged_gift_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staged_gift_audit_events_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gift_audit_events_staged_gift_id_fkey";
            columns: ["staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gift_audit_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      staged_gift_holds: {
        Row: {
          created_at: string;
          details: NonNullable<Json>;
          donation_id: string;
          id: string;
          legal_entity_id: string;
          reason: string;
          resolution_details: Json | null;
          resolution_reason: string | null;
          resolved_assignment_id: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          staged_gift_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          details?: NonNullable<Json>;
          donation_id: string;
          id?: string;
          legal_entity_id: string;
          reason: string;
          resolution_details?: Json | null;
          resolution_reason?: string | null;
          resolved_assignment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          staged_gift_id: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          details?: NonNullable<Json>;
          donation_id?: string;
          id?: string;
          legal_entity_id?: string;
          reason?: string;
          resolution_details?: Json | null;
          resolution_reason?: string | null;
          resolved_assignment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          staged_gift_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staged_gift_holds_gift_fk";
            columns: ["tenant_id", "staged_gift_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "staged_gift_holds_intake_fk";
            columns: ["tenant_id", "donation_id", "legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["tenant_id", "id", "legal_entity_id"];
          },
          {
            foreignKeyName: "staged_gift_holds_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      staged_gifts: {
        Row: {
          allocation_status: string;
          amount: number;
          created_at: string;
          crm_outbound_job_id: string | null;
          crm_post_status: string;
          currency: string;
          donation_id: string;
          donor_id: string | null;
          donor_match_status: string;
          fund_id: string | null;
          gift_date: string | null;
          gift_date_time_zone: string | null;
          id: string;
          intake_format: string;
          last_error_code: string | null;
          last_error_message: string | null;
          legal_entity_id: string | null;
          metadata: NonNullable<Json>;
          missionary_id: string | null;
          paid_at: string | null;
          posted_at: string | null;
          posted_by_profile_id: string | null;
          receipt_send_log_id: string | null;
          receipt_status: string;
          review_reason: string | null;
          reviewed_at: string | null;
          reviewed_by_profile_id: string | null;
          status: string;
          stripe_charge_id: string | null;
          stripe_event_id: string | null;
          stripe_payment_intent_id: string | null;
          stripe_raw_event_id: string | null;
          tenant_id: string;
          twenty_record_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          allocation_status?: string;
          amount: number;
          created_at?: string;
          crm_outbound_job_id?: string | null;
          crm_post_status?: string;
          currency?: string;
          donation_id: string;
          donor_id?: string | null;
          donor_match_status?: string;
          fund_id?: string | null;
          gift_date?: string | null;
          gift_date_time_zone?: string | null;
          id?: string;
          intake_format: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          legal_entity_id?: string | null;
          metadata?: NonNullable<Json>;
          missionary_id?: string | null;
          paid_at?: string | null;
          posted_at?: string | null;
          posted_by_profile_id?: string | null;
          receipt_send_log_id?: string | null;
          receipt_status?: string;
          review_reason?: string | null;
          reviewed_at?: string | null;
          reviewed_by_profile_id?: string | null;
          status?: string;
          stripe_charge_id?: string | null;
          stripe_event_id?: string | null;
          stripe_payment_intent_id?: string | null;
          stripe_raw_event_id?: string | null;
          tenant_id: string;
          twenty_record_id?: string | null;
          updated_at?: string;
        };
        Update: {
          allocation_status?: string;
          amount?: number;
          created_at?: string;
          crm_outbound_job_id?: string | null;
          crm_post_status?: string;
          currency?: string;
          donation_id?: string;
          donor_id?: string | null;
          donor_match_status?: string;
          fund_id?: string | null;
          gift_date?: string | null;
          gift_date_time_zone?: string | null;
          id?: string;
          intake_format?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          legal_entity_id?: string | null;
          metadata?: NonNullable<Json>;
          missionary_id?: string | null;
          paid_at?: string | null;
          posted_at?: string | null;
          posted_by_profile_id?: string | null;
          receipt_send_log_id?: string | null;
          receipt_status?: string;
          review_reason?: string | null;
          reviewed_at?: string | null;
          reviewed_by_profile_id?: string | null;
          status?: string;
          stripe_charge_id?: string | null;
          stripe_event_id?: string | null;
          stripe_payment_intent_id?: string | null;
          stripe_raw_event_id?: string | null;
          tenant_id?: string;
          twenty_record_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staged_gifts_currency_iso_fkey";
            columns: ["currency"];
            isOneToOne: false;
            referencedRelation: "currency_metadata";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "staged_gifts_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: true;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gifts_donor_id_fkey";
            columns: ["tenant_id", "donor_id"];
            isOneToOne: false;
            referencedRelation: "donors";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "staged_gifts_fund_same_tenant_fk";
            columns: ["tenant_id", "fund_id"];
            isOneToOne: false;
            referencedRelation: "funds";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "staged_gifts_intake_fk";
            columns: [
              "tenant_id",
              "donation_id",
              "legal_entity_id",
              "amount",
              "currency",
            ];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: [
              "tenant_id",
              "id",
              "legal_entity_id",
              "amount",
              "currency",
            ];
          },
          {
            foreignKeyName: "staged_gifts_missionary_same_tenant_fk";
            columns: ["tenant_id", "missionary_id"];
            isOneToOne: false;
            referencedRelation: "missionaries";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "staged_gifts_posted_by_profile_id_fkey";
            columns: ["posted_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gifts_receipt_send_log_id_fkey";
            columns: ["receipt_send_log_id"];
            isOneToOne: false;
            referencedRelation: "email_send_logs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gifts_reviewed_by_profile_id_fkey";
            columns: ["reviewed_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gifts_stripe_raw_event_id_fkey";
            columns: ["stripe_raw_event_id"];
            isOneToOne: false;
            referencedRelation: "stripe_raw_events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "staged_gifts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      stripe_connect_events: {
        Row: {
          account_snapshot: Json | null;
          dead_letter_at: string | null;
          event_created_at: string;
          event_type: string;
          failed_at: string | null;
          id: string;
          last_error_code: string | null;
          last_error_message: string | null;
          lease_expires_at: string | null;
          livemode: boolean;
          max_attempts: number;
          next_attempt_at: string;
          payload_sha256: string;
          process_attempts: number;
          processed_at: string | null;
          processing_outcome: NonNullable<Json>;
          processing_status: string;
          provider_account_id: string | null;
          raw_payload: NonNullable<Json>;
          received_at: string;
          stripe_event_id: string;
          tenant_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          account_snapshot?: Json | null;
          dead_letter_at?: string | null;
          event_created_at: string;
          event_type: string;
          failed_at?: string | null;
          id?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          livemode: boolean;
          max_attempts?: number;
          next_attempt_at?: string;
          payload_sha256: string;
          process_attempts?: number;
          processed_at?: string | null;
          processing_outcome?: NonNullable<Json>;
          processing_status?: string;
          provider_account_id?: string | null;
          raw_payload: NonNullable<Json>;
          received_at?: string;
          stripe_event_id: string;
          tenant_id?: string | null;
          updated_at?: string;
        };
        Update: {
          account_snapshot?: Json | null;
          dead_letter_at?: string | null;
          event_created_at?: string;
          event_type?: string;
          failed_at?: string | null;
          id?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          livemode?: boolean;
          max_attempts?: number;
          next_attempt_at?: string;
          payload_sha256?: string;
          process_attempts?: number;
          processed_at?: string | null;
          processing_outcome?: NonNullable<Json>;
          processing_status?: string;
          provider_account_id?: string | null;
          raw_payload?: NonNullable<Json>;
          received_at?: string;
          stripe_event_id?: string;
          tenant_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "stripe_connect_events_account_same_tenant_fk";
            columns: ["tenant_id", "provider_account_id", "livemode"];
            isOneToOne: false;
            referencedRelation: "payment_provider_accounts";
            referencedColumns: ["tenant_id", "provider_account_id", "livemode"];
          },
          {
            foreignKeyName: "stripe_connect_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      stripe_raw_events: {
        Row: {
          api_version: string | null;
          charge_id: string | null;
          correlation_id: string;
          created_at: string;
          dead_letter_at: string | null;
          donation_id: string | null;
          event_type: string;
          failed_at: string | null;
          id: string;
          last_error_code: string | null;
          last_error_message: string | null;
          livemode: boolean;
          lock_id: string | null;
          locked_at: string | null;
          next_attempt_at: string;
          payload_sha256: string;
          payment_intent_id: string | null;
          process_attempts: number;
          processed_at: string | null;
          processing_outcome: NonNullable<Json>;
          processing_status: string;
          raw_payload: NonNullable<Json>;
          retryable: boolean | null;
          signature_header_present: boolean;
          signature_header_sha256: string | null;
          signature_received_at: string;
          staged_gift_id: string | null;
          stripe_account: string | null;
          stripe_event_id: string;
          tenant_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          api_version?: string | null;
          charge_id?: string | null;
          correlation_id?: string;
          created_at?: string;
          dead_letter_at?: string | null;
          donation_id?: string | null;
          event_type: string;
          failed_at?: string | null;
          id?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          livemode?: boolean;
          lock_id?: string | null;
          locked_at?: string | null;
          next_attempt_at?: string;
          payload_sha256: string;
          payment_intent_id?: string | null;
          process_attempts?: number;
          processed_at?: string | null;
          processing_outcome?: NonNullable<Json>;
          processing_status?: string;
          raw_payload?: NonNullable<Json>;
          retryable?: boolean | null;
          signature_header_present?: boolean;
          signature_header_sha256?: string | null;
          signature_received_at?: string;
          staged_gift_id?: string | null;
          stripe_account?: string | null;
          stripe_event_id: string;
          tenant_id?: string | null;
          updated_at?: string;
        };
        Update: {
          api_version?: string | null;
          charge_id?: string | null;
          correlation_id?: string;
          created_at?: string;
          dead_letter_at?: string | null;
          donation_id?: string | null;
          event_type?: string;
          failed_at?: string | null;
          id?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          livemode?: boolean;
          lock_id?: string | null;
          locked_at?: string | null;
          next_attempt_at?: string;
          payload_sha256?: string;
          payment_intent_id?: string | null;
          process_attempts?: number;
          processed_at?: string | null;
          processing_outcome?: NonNullable<Json>;
          processing_status?: string;
          raw_payload?: NonNullable<Json>;
          retryable?: boolean | null;
          signature_header_present?: boolean;
          signature_header_sha256?: string | null;
          signature_received_at?: string;
          staged_gift_id?: string | null;
          stripe_account?: string | null;
          stripe_event_id?: string;
          tenant_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "stripe_raw_events_donation_id_fkey";
            columns: ["donation_id"];
            isOneToOne: false;
            referencedRelation: "donations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stripe_raw_events_staged_gift_id_fkey";
            columns: ["staged_gift_id"];
            isOneToOne: false;
            referencedRelation: "staged_gifts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stripe_raw_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_agents: {
        Row: {
          avatar_url: string | null;
          created_at: string;
          email: string;
          id: string;
          is_active: boolean;
          name: string;
          profile_id: string | null;
          tenant_id: string;
          title: string | null;
          updated_at: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          avatar_url?: string | null;
          created_at?: string;
          email: string;
          id: string;
          is_active?: boolean;
          name: string;
          profile_id?: string | null;
          tenant_id: string;
          title?: string | null;
          updated_at?: string;
          user_id?: string | null;
        };
        Update: {
          avatar_url?: string | null;
          created_at?: string;
          email?: string;
          id?: string;
          is_active?: boolean;
          name?: string;
          profile_id?: string | null;
          tenant_id?: string;
          title?: string | null;
          updated_at?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "support_agents_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_agents_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_assignments: {
        Row: {
          assigned_by_profile_id: string | null;
          assignee_agent_id: string | null;
          conversation_id: string;
          created_at: string;
          id: string;
          reason: string;
          team_id: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          assigned_by_profile_id?: string | null;
          assignee_agent_id?: string | null;
          conversation_id: string;
          created_at?: string;
          id?: string;
          reason?: string;
          team_id?: string | null;
          tenant_id: string;
        };
        Update: {
          assigned_by_profile_id?: string | null;
          assignee_agent_id?: string | null;
          conversation_id?: string;
          created_at?: string;
          id?: string;
          reason?: string;
          team_id?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_assignments_assigned_by_profile_id_fkey";
            columns: ["assigned_by_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_assignments_assignee_fk";
            columns: ["tenant_id", "assignee_agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_assignments_conversation_fk";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "support_conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_assignments_team_fk";
            columns: ["tenant_id", "team_id"];
            isOneToOne: false;
            referencedRelation: "support_teams";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_assignments_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_audit_log: {
        Row: {
          actor_agent_id: string | null;
          actor_profile_id: string | null;
          body: string;
          conversation_id: string | null;
          created_at: string;
          id: string;
          metadata: NonNullable<Json>;
          tenant_id: string;
          verb: string;
        };
        ComputedFields: never;
        Insert: {
          actor_agent_id?: string | null;
          actor_profile_id?: string | null;
          body: string;
          conversation_id?: string | null;
          created_at?: string;
          id?: string;
          metadata?: NonNullable<Json>;
          tenant_id: string;
          verb: string;
        };
        Update: {
          actor_agent_id?: string | null;
          actor_profile_id?: string | null;
          body?: string;
          conversation_id?: string | null;
          created_at?: string;
          id?: string;
          metadata?: NonNullable<Json>;
          tenant_id?: string;
          verb?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_audit_log_actor_agent_fk";
            columns: ["tenant_id", "actor_agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_audit_log_actor_profile_id_fkey";
            columns: ["actor_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_audit_log_conversation_fk";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "support_conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_audit_log_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_automation_rules: {
        Row: {
          actions: NonNullable<Json>;
          conditions: NonNullable<Json>;
          created_at: string;
          description: string | null;
          enabled: boolean;
          id: string;
          name: string;
          tenant_id: string;
          trigger: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          actions?: NonNullable<Json>;
          conditions?: NonNullable<Json>;
          created_at?: string;
          description?: string | null;
          enabled?: boolean;
          id: string;
          name: string;
          tenant_id: string;
          trigger: string;
          updated_at?: string;
        };
        Update: {
          actions?: NonNullable<Json>;
          conditions?: NonNullable<Json>;
          created_at?: string;
          description?: string | null;
          enabled?: boolean;
          id?: string;
          name?: string;
          tenant_id?: string;
          trigger?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_automation_rules_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_bulk_move_operations: {
        Row: {
          created_at: string;
          created_by_profile_id: string | null;
          destination_inbox_id: string;
          id: string;
          items: NonNullable<Json>;
          reason: string;
          retry_of: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by_profile_id?: string | null;
          destination_inbox_id: string;
          id: string;
          items?: NonNullable<Json>;
          reason: string;
          retry_of?: string | null;
          status?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          created_by_profile_id?: string | null;
          destination_inbox_id?: string;
          id?: string;
          items?: NonNullable<Json>;
          reason?: string;
          retry_of?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_bulk_move_operations_destination_inbox_fk";
            columns: ["tenant_id", "destination_inbox_id"];
            isOneToOne: false;
            referencedRelation: "support_inboxes";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_bulk_move_operations_retry_of_fkey";
            columns: ["tenant_id", "retry_of"];
            isOneToOne: false;
            referencedRelation: "support_bulk_move_operations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_bulk_move_operations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_business_hours: {
        Row: {
          created_at: string;
          holidays: NonNullable<Json>;
          id: string;
          is_default: boolean;
          name: string;
          tenant_id: string;
          timezone: string;
          updated_at: string;
          weekly_schedule: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          holidays?: NonNullable<Json>;
          id: string;
          is_default?: boolean;
          name: string;
          tenant_id: string;
          timezone: string;
          updated_at?: string;
          weekly_schedule?: NonNullable<Json>;
        };
        Update: {
          created_at?: string;
          holidays?: NonNullable<Json>;
          id?: string;
          is_default?: boolean;
          name?: string;
          tenant_id?: string;
          timezone?: string;
          updated_at?: string;
          weekly_schedule?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "support_business_hours_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_canned_responses: {
        Row: {
          body_html: string | null;
          body_text: string;
          created_at: string;
          id: string;
          owner_agent_id: string | null;
          short_code: string;
          tenant_id: string;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          body_html?: string | null;
          body_text: string;
          created_at?: string;
          id: string;
          owner_agent_id?: string | null;
          short_code: string;
          tenant_id: string;
          title: string;
          updated_at?: string;
        };
        Update: {
          body_html?: string | null;
          body_text?: string;
          created_at?: string;
          id?: string;
          owner_agent_id?: string | null;
          short_code?: string;
          tenant_id?: string;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_canned_responses_owner_fk";
            columns: ["tenant_id", "owner_agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_canned_responses_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_contacts: {
        Row: {
          created_at: string;
          email: string;
          giving_summary: string | null;
          id: string;
          last_seen_at: string | null;
          name: string;
          organization: string | null;
          relationship: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email: string;
          giving_summary?: string | null;
          id?: string;
          last_seen_at?: string | null;
          name: string;
          organization?: string | null;
          relationship: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          email?: string;
          giving_summary?: string | null;
          id?: string;
          last_seen_at?: string | null;
          name?: string;
          organization?: string | null;
          relationship?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_contacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_conversation_labels: {
        Row: {
          conversation_id: string;
          created_at: string;
          label_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          conversation_id: string;
          created_at?: string;
          label_id: string;
          tenant_id: string;
        };
        Update: {
          conversation_id?: string;
          created_at?: string;
          label_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_conversation_labels_conversation_fk";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "support_conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_conversation_labels_label_fk";
            columns: ["tenant_id", "label_id"];
            isOneToOne: false;
            referencedRelation: "support_labels";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_conversation_labels_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_conversations: {
        Row: {
          assignee_agent_id: string | null;
          board_order: number;
          channel: string;
          contact_ref: Json | null;
          created_at: string;
          escalated_at: string | null;
          external_contact_email: string | null;
          external_contact_name: string | null;
          first_message_at: string | null;
          first_responded_at: string | null;
          first_response_due_at: string | null;
          id: string;
          inbox_id: string;
          last_customer_message_at: string | null;
          last_message_at: string | null;
          last_message_direction: string | null;
          message_count: number;
          next_response_due_at: string | null;
          priority: string;
          request_callback: string | null;
          request_received_at: string | null;
          request_received_on: string | null;
          resolved_at: string | null;
          sla_policy_id: string | null;
          snoozed_until: string | null;
          status: string;
          subject: string;
          team_id: string | null;
          tenant_id: string;
          unread_count: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          assignee_agent_id?: string | null;
          board_order?: number;
          channel?: string;
          contact_ref?: Json | null;
          created_at?: string;
          escalated_at?: string | null;
          external_contact_email?: string | null;
          external_contact_name?: string | null;
          first_message_at?: string | null;
          first_responded_at?: string | null;
          first_response_due_at?: string | null;
          id: string;
          inbox_id: string;
          last_customer_message_at?: string | null;
          last_message_at?: string | null;
          last_message_direction?: string | null;
          message_count?: number;
          next_response_due_at?: string | null;
          priority?: string;
          request_callback?: string | null;
          request_received_at?: string | null;
          request_received_on?: string | null;
          resolved_at?: string | null;
          sla_policy_id?: string | null;
          snoozed_until?: string | null;
          status?: string;
          subject: string;
          team_id?: string | null;
          tenant_id: string;
          unread_count?: number;
          updated_at?: string;
        };
        Update: {
          assignee_agent_id?: string | null;
          board_order?: number;
          channel?: string;
          contact_ref?: Json | null;
          created_at?: string;
          escalated_at?: string | null;
          external_contact_email?: string | null;
          external_contact_name?: string | null;
          first_message_at?: string | null;
          first_responded_at?: string | null;
          first_response_due_at?: string | null;
          id?: string;
          inbox_id?: string;
          last_customer_message_at?: string | null;
          last_message_at?: string | null;
          last_message_direction?: string | null;
          message_count?: number;
          next_response_due_at?: string | null;
          priority?: string;
          request_callback?: string | null;
          request_received_at?: string | null;
          request_received_on?: string | null;
          resolved_at?: string | null;
          sla_policy_id?: string | null;
          snoozed_until?: string | null;
          status?: string;
          subject?: string;
          team_id?: string | null;
          tenant_id?: string;
          unread_count?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_conversations_assignee_fk";
            columns: ["tenant_id", "assignee_agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_conversations_inbox_fk";
            columns: ["tenant_id", "inbox_id"];
            isOneToOne: false;
            referencedRelation: "support_inboxes";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_conversations_sla_fk";
            columns: ["tenant_id", "sla_policy_id"];
            isOneToOne: false;
            referencedRelation: "support_sla_policies";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_conversations_team_fk";
            columns: ["tenant_id", "team_id"];
            isOneToOne: false;
            referencedRelation: "support_teams";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_conversations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_inbound_routes: {
        Row: {
          created_at: string;
          created_by_profile_id: string | null;
          disabled_at: string | null;
          id: string;
          inbox_id: string;
          is_active: boolean;
          match_value: string;
          scope: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by_profile_id?: string | null;
          disabled_at?: string | null;
          id?: string;
          inbox_id: string;
          is_active?: boolean;
          match_value: string;
          scope: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          created_by_profile_id?: string | null;
          disabled_at?: string | null;
          id?: string;
          inbox_id?: string;
          is_active?: boolean;
          match_value?: string;
          scope?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_inbound_routes_inbox_fk";
            columns: ["tenant_id", "inbox_id"];
            isOneToOne: false;
            referencedRelation: "support_inboxes";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_inbound_routes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_inbound_routing_reviews: {
        Row: {
          candidate_inbox_ids: string[];
          created_at: string;
          delivery_tries: number;
          id: string;
          inbound_email_id: string;
          looked_at: string | null;
          reason: string;
          resolved_at: string | null;
          resolved_by_profile_id: string | null;
          resolved_route_id: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          candidate_inbox_ids?: string[];
          created_at?: string;
          delivery_tries?: number;
          id?: string;
          inbound_email_id: string;
          looked_at?: string | null;
          reason: string;
          resolved_at?: string | null;
          resolved_by_profile_id?: string | null;
          resolved_route_id?: string | null;
          status?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          candidate_inbox_ids?: string[];
          created_at?: string;
          delivery_tries?: number;
          id?: string;
          inbound_email_id?: string;
          looked_at?: string | null;
          reason?: string;
          resolved_at?: string | null;
          resolved_by_profile_id?: string | null;
          resolved_route_id?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_inbound_routing_reviews_inbound_email_id_fkey";
            columns: ["inbound_email_id"];
            isOneToOne: false;
            referencedRelation: "email_inbound_messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_inbound_routing_reviews_resolved_route_id_fkey";
            columns: ["resolved_route_id"];
            isOneToOne: false;
            referencedRelation: "support_inbound_routes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_inbound_routing_reviews_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_inbox_settings: {
        Row: {
          auto_resolve_after_days: number | null;
          created_at: string;
          default_business_hours_id: string | null;
          default_signature_id: string | null;
          default_sla_policy_id: string | null;
          id: string;
          inbox_id: string;
          round_robin_enabled: boolean;
          show_contact_sidecar: boolean;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          auto_resolve_after_days?: number | null;
          created_at?: string;
          default_business_hours_id?: string | null;
          default_signature_id?: string | null;
          default_sla_policy_id?: string | null;
          id: string;
          inbox_id: string;
          round_robin_enabled?: boolean;
          show_contact_sidecar?: boolean;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          auto_resolve_after_days?: number | null;
          created_at?: string;
          default_business_hours_id?: string | null;
          default_signature_id?: string | null;
          default_sla_policy_id?: string | null;
          id?: string;
          inbox_id?: string;
          round_robin_enabled?: boolean;
          show_contact_sidecar?: boolean;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_inbox_settings_business_hours_fk";
            columns: ["tenant_id", "default_business_hours_id"];
            isOneToOne: false;
            referencedRelation: "support_business_hours";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_inbox_settings_inbox_fk";
            columns: ["tenant_id", "inbox_id"];
            isOneToOne: false;
            referencedRelation: "support_inboxes";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_inbox_settings_signature_fk";
            columns: ["tenant_id", "default_signature_id"];
            isOneToOne: false;
            referencedRelation: "support_signatures";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_inbox_settings_sla_fk";
            columns: ["tenant_id", "default_sla_policy_id"];
            isOneToOne: false;
            referencedRelation: "support_sla_policies";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_inbox_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_inboxes: {
        Row: {
          channel: string;
          created_at: string;
          description: string | null;
          from_address: string | null;
          from_name: string | null;
          id: string;
          inbound_address: string | null;
          is_default: boolean;
          name: string;
          reply_to_address: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          channel?: string;
          created_at?: string;
          description?: string | null;
          from_address?: string | null;
          from_name?: string | null;
          id: string;
          inbound_address?: string | null;
          is_default?: boolean;
          name: string;
          reply_to_address?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          channel?: string;
          created_at?: string;
          description?: string | null;
          from_address?: string | null;
          from_name?: string | null;
          id?: string;
          inbound_address?: string | null;
          is_default?: boolean;
          name?: string;
          reply_to_address?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_inboxes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_labels: {
        Row: {
          created_at: string;
          description: string | null;
          id: string;
          name: string;
          slug: string;
          tenant_id: string;
          tone: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          description?: string | null;
          id: string;
          name: string;
          slug: string;
          tenant_id: string;
          tone?: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          description?: string | null;
          id?: string;
          name?: string;
          slug?: string;
          tenant_id?: string;
          tone?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_labels_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_macros: {
        Row: {
          actions: NonNullable<Json>;
          created_at: string;
          description: string | null;
          id: string;
          name: string;
          owner_agent_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          actions?: NonNullable<Json>;
          created_at?: string;
          description?: string | null;
          id: string;
          name: string;
          owner_agent_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          actions?: NonNullable<Json>;
          created_at?: string;
          description?: string | null;
          id?: string;
          name?: string;
          owner_agent_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_macros_owner_fk";
            columns: ["tenant_id", "owner_agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_macros_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_message_attachments: {
        Row: {
          content_type: string;
          created_at: string;
          filename: string;
          id: string;
          message_id: string;
          size_bytes: number;
          tenant_id: string;
          url: string | null;
        };
        ComputedFields: never;
        Insert: {
          content_type: string;
          created_at?: string;
          filename: string;
          id: string;
          message_id: string;
          size_bytes: number;
          tenant_id: string;
          url?: string | null;
        };
        Update: {
          content_type?: string;
          created_at?: string;
          filename?: string;
          id?: string;
          message_id?: string;
          size_bytes?: number;
          tenant_id?: string;
          url?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "support_message_attachments_message_fk";
            columns: ["tenant_id", "message_id"];
            isOneToOne: false;
            referencedRelation: "support_messages";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_message_attachments_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_messages: {
        Row: {
          author: NonNullable<Json>;
          body: NonNullable<Json>;
          conversation_id: string;
          created_at: string;
          delivery_state: string;
          direction: string;
          email_headers: Json | null;
          id: string;
          inbound_email_id: string | null;
          is_private: boolean;
          outbound_send_log_id: string | null;
          posted_at: string;
          tenant_id: string;
          type: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          author: NonNullable<Json>;
          body: NonNullable<Json>;
          conversation_id: string;
          created_at?: string;
          delivery_state?: string;
          direction: string;
          email_headers?: Json | null;
          id: string;
          inbound_email_id?: string | null;
          is_private?: boolean;
          outbound_send_log_id?: string | null;
          posted_at?: string;
          tenant_id: string;
          type: string;
          updated_at?: string;
        };
        Update: {
          author?: NonNullable<Json>;
          body?: NonNullable<Json>;
          conversation_id?: string;
          created_at?: string;
          delivery_state?: string;
          direction?: string;
          email_headers?: Json | null;
          id?: string;
          inbound_email_id?: string | null;
          is_private?: boolean;
          outbound_send_log_id?: string | null;
          posted_at?: string;
          tenant_id?: string;
          type?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_messages_conversation_fk";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "support_conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_messages_inbound_email_id_fkey";
            columns: ["inbound_email_id"];
            isOneToOne: false;
            referencedRelation: "email_inbound_messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_messages_outbound_send_log_id_fkey";
            columns: ["outbound_send_log_id"];
            isOneToOne: false;
            referencedRelation: "email_send_logs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_messages_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_notification_preferences: {
        Row: {
          agent_id: string;
          created_at: string;
          email_assignments: boolean;
          email_daily_digest: boolean;
          email_mentions: boolean;
          id: string;
          in_app_assignments: boolean;
          in_app_mentions: boolean;
          in_app_sla_warnings: boolean;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          agent_id: string;
          created_at?: string;
          email_assignments?: boolean;
          email_daily_digest?: boolean;
          email_mentions?: boolean;
          id: string;
          in_app_assignments?: boolean;
          in_app_mentions?: boolean;
          in_app_sla_warnings?: boolean;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          agent_id?: string;
          created_at?: string;
          email_assignments?: boolean;
          email_daily_digest?: boolean;
          email_mentions?: boolean;
          id?: string;
          in_app_assignments?: boolean;
          in_app_mentions?: boolean;
          in_app_sla_warnings?: boolean;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_notification_preferences_agent_fk";
            columns: ["tenant_id", "agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_notification_preferences_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_saved_views: {
        Row: {
          created_at: string;
          filter: NonNullable<Json>;
          id: string;
          name: string;
          owner_agent_id: string | null;
          scope: string;
          slug: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          filter: NonNullable<Json>;
          id: string;
          name: string;
          owner_agent_id?: string | null;
          scope: string;
          slug: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          filter?: NonNullable<Json>;
          id?: string;
          name?: string;
          owner_agent_id?: string | null;
          scope?: string;
          slug?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_saved_views_owner_fk";
            columns: ["tenant_id", "owner_agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_saved_views_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_signatures: {
        Row: {
          body_html: string | null;
          body_text: string;
          created_at: string;
          id: string;
          is_default: boolean;
          name: string;
          owner_agent_id: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          body_html?: string | null;
          body_text: string;
          created_at?: string;
          id: string;
          is_default?: boolean;
          name: string;
          owner_agent_id?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          body_html?: string | null;
          body_text?: string;
          created_at?: string;
          id?: string;
          is_default?: boolean;
          name?: string;
          owner_agent_id?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_signatures_owner_agent_fk";
            columns: ["tenant_id", "owner_agent_id"];
            isOneToOne: false;
            referencedRelation: "support_agents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_signatures_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_sla_policies: {
        Row: {
          business_hours_id: string | null;
          created_at: string;
          description: string | null;
          first_response_minutes: number;
          id: string;
          is_default: boolean;
          name: string;
          next_response_minutes: number;
          resolution_minutes: number;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          business_hours_id?: string | null;
          created_at?: string;
          description?: string | null;
          first_response_minutes: number;
          id: string;
          is_default?: boolean;
          name: string;
          next_response_minutes: number;
          resolution_minutes: number;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          business_hours_id?: string | null;
          created_at?: string;
          description?: string | null;
          first_response_minutes?: number;
          id?: string;
          is_default?: boolean;
          name?: string;
          next_response_minutes?: number;
          resolution_minutes?: number;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_sla_business_hours_fk";
            columns: ["tenant_id", "business_hours_id"];
            isOneToOne: false;
            referencedRelation: "support_business_hours";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "support_sla_policies_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_teams: {
        Row: {
          created_at: string;
          description: string | null;
          id: string;
          initials: string;
          name: string;
          slug: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          description?: string | null;
          id: string;
          initials: string;
          name: string;
          slug: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          description?: string | null;
          id?: string;
          initials?: string;
          name?: string;
          slug?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_teams_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_tickets: {
        Row: {
          assigned_to_profile_id: string | null;
          channel: string;
          contact_email_snapshot: string | null;
          contact_id: string | null;
          contact_name_snapshot: string | null;
          created_at: string;
          created_by: string;
          follow_up_at: string | null;
          id: string;
          priority: string;
          public_id: string;
          queue_id: string;
          status: string;
          subject: string;
          summary: string;
          tags: string[];
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          assigned_to_profile_id?: string | null;
          channel?: string;
          contact_email_snapshot?: string | null;
          contact_id?: string | null;
          contact_name_snapshot?: string | null;
          created_at?: string;
          created_by: string;
          follow_up_at?: string | null;
          id?: string;
          priority?: string;
          public_id: string;
          queue_id: string;
          status?: string;
          subject: string;
          summary: string;
          tags?: string[];
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          assigned_to_profile_id?: string | null;
          channel?: string;
          contact_email_snapshot?: string | null;
          contact_id?: string | null;
          contact_name_snapshot?: string | null;
          created_at?: string;
          created_by?: string;
          follow_up_at?: string | null;
          id?: string;
          priority?: string;
          public_id?: string;
          queue_id?: string;
          status?: string;
          subject?: string;
          summary?: string;
          tags?: string[];
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_tickets_assigned_to_profile_id_fkey";
            columns: ["assigned_to_profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_tickets_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "support_contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_tickets_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      tenant_email_settings: {
        Row: {
          connection_verified_at: string | null;
          created_at: string;
          created_by: string | null;
          daily_send_limit: number;
          default_from_email: string | null;
          default_from_name: string | null;
          deliverability_score: number | null;
          dkim_verified: boolean;
          dmarc_policy: string | null;
          domain_authenticated: boolean;
          id: string;
          inbound_domain_proven: string | null;
          inbound_domain_proven_at: string | null;
          is_connected: boolean;
          last_error: string | null;
          limit_reset_at: string | null;
          reply_to_email: string | null;
          resend_api_key_encrypted: string | null;
          resend_api_key_hint: string | null;
          sends_today: number;
          spf_verified: boolean;
          tenant_id: string;
          updated_at: string;
          validation_snapshot: Json | null;
          webhook_signing_secret_hint: string | null;
          webhook_url: string | null;
        };
        ComputedFields: never;
        Insert: {
          connection_verified_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          daily_send_limit?: number;
          default_from_email?: string | null;
          default_from_name?: string | null;
          deliverability_score?: number | null;
          dkim_verified?: boolean;
          dmarc_policy?: string | null;
          domain_authenticated?: boolean;
          id?: string;
          inbound_domain_proven?: string | null;
          inbound_domain_proven_at?: string | null;
          is_connected?: boolean;
          last_error?: string | null;
          limit_reset_at?: string | null;
          reply_to_email?: string | null;
          resend_api_key_encrypted?: string | null;
          resend_api_key_hint?: string | null;
          sends_today?: number;
          spf_verified?: boolean;
          tenant_id: string;
          updated_at?: string;
          validation_snapshot?: Json | null;
          webhook_signing_secret_hint?: string | null;
          webhook_url?: string | null;
        };
        Update: {
          connection_verified_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          daily_send_limit?: number;
          default_from_email?: string | null;
          default_from_name?: string | null;
          deliverability_score?: number | null;
          dkim_verified?: boolean;
          dmarc_policy?: string | null;
          domain_authenticated?: boolean;
          id?: string;
          inbound_domain_proven?: string | null;
          inbound_domain_proven_at?: string | null;
          is_connected?: boolean;
          last_error?: string | null;
          limit_reset_at?: string | null;
          reply_to_email?: string | null;
          resend_api_key_encrypted?: string | null;
          resend_api_key_hint?: string | null;
          sends_today?: number;
          spf_verified?: boolean;
          tenant_id?: string;
          updated_at?: string;
          validation_snapshot?: Json | null;
          webhook_signing_secret_hint?: string | null;
          webhook_url?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tenant_email_settings_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tenant_email_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      tenant_fee_cover_config: {
        Row: {
          created_at: string;
          created_by: string;
          enabled: boolean;
          id: string;
          method: string;
          mode: string;
          rate_bps: number;
          revision: number;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by: string;
          enabled: boolean;
          id?: string;
          method: string;
          mode: string;
          rate_bps: number;
          revision?: number;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          created_by?: string;
          enabled?: boolean;
          id?: string;
          method?: string;
          mode?: string;
          rate_bps?: number;
          revision?: number;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tenant_fee_cover_config_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      tenants: {
        Row: {
          billing_email: string | null;
          created_at: string | null;
          default_timezone: string;
          id: string;
          locale: string;
          name: string;
          org_post_visibility: string | null;
          org_settings: Json | null;
          slug: string;
          status: string;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          billing_email?: string | null;
          created_at?: string | null;
          default_timezone?: string;
          id?: string;
          locale?: string;
          name: string;
          org_post_visibility?: string | null;
          org_settings?: Json | null;
          slug: string;
          status?: string;
          updated_at?: string | null;
        };
        Update: {
          billing_email?: string | null;
          created_at?: string | null;
          default_timezone?: string;
          id?: string;
          locale?: string;
          name?: string;
          org_post_visibility?: string | null;
          org_settings?: Json | null;
          slug?: string;
          status?: string;
          updated_at?: string | null;
        };
        Relationships: [];
      };
      workflow_chunk_leases: {
        Row: {
          actor_id: string | null;
          chunk_key: number;
          chunk_size: number | null;
          completed_at: string | null;
          created_at: string;
          dispatch_request_id: string;
          fencing_token: number;
          idempotency_key: string;
          lease_expires_at: string | null;
          plan_revision: number;
          result: Json | null;
          status: string;
          subject_id: string;
          subject_type: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          chunk_key: number;
          chunk_size?: number | null;
          completed_at?: string | null;
          created_at?: string;
          dispatch_request_id: string;
          fencing_token: number;
          idempotency_key?: never;
          lease_expires_at?: string | null;
          plan_revision: number;
          result?: Json | null;
          status: string;
          subject_id: string;
          subject_type: string;
          tenant_id: string;
        };
        Update: {
          actor_id?: string | null;
          chunk_key?: number;
          chunk_size?: number | null;
          completed_at?: string | null;
          created_at?: string;
          dispatch_request_id?: string;
          fencing_token?: number;
          idempotency_key?: never;
          lease_expires_at?: string | null;
          plan_revision?: number;
          result?: Json | null;
          status?: string;
          subject_id?: string;
          subject_type?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_chunk_leases_dispatch_request_fkey";
            columns: ["tenant_id", "dispatch_request_id"];
            isOneToOne: false;
            referencedRelation: "workflow_dispatch_requests";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "workflow_chunk_leases_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_dispatch_requests: {
        Row: {
          context: NonNullable<Json>;
          created_at: string;
          dead_letter_at: string | null;
          dispatch_attempts: number;
          dispatched_at: string | null;
          event_ids: string[];
          id: string;
          idempotency_key: string;
          last_error_code: string | null;
          last_error_message: string | null;
          lease_expires_at: string | null;
          max_attempts: number;
          next_attempt_at: string;
          product_area: string;
          schema_version: number;
          status: string;
          subject_id: string;
          subject_type: string;
          tenant_id: string;
          updated_at: string;
          workflow_name: string;
        };
        ComputedFields: never;
        Insert: {
          context?: NonNullable<Json>;
          created_at?: string;
          dead_letter_at?: string | null;
          dispatch_attempts?: number;
          dispatched_at?: string | null;
          event_ids?: string[];
          id?: string;
          idempotency_key: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          max_attempts?: number;
          next_attempt_at?: string;
          product_area: string;
          schema_version?: number;
          status?: string;
          subject_id: string;
          subject_type: string;
          tenant_id: string;
          updated_at?: string;
          workflow_name: string;
        };
        Update: {
          context?: NonNullable<Json>;
          created_at?: string;
          dead_letter_at?: string | null;
          dispatch_attempts?: number;
          dispatched_at?: string | null;
          event_ids?: string[];
          id?: string;
          idempotency_key?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          max_attempts?: number;
          next_attempt_at?: string;
          product_area?: string;
          schema_version?: number;
          status?: string;
          subject_id?: string;
          subject_type?: string;
          tenant_id?: string;
          updated_at?: string;
          workflow_name?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_dispatch_requests_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_notification_policies: {
        Row: {
          created_at: string;
          overrides: NonNullable<Json>;
          tenant_id: string;
          updated_at: string;
          updated_by_profile_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          overrides?: NonNullable<Json>;
          tenant_id: string;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Update: {
          created_at?: string;
          overrides?: NonNullable<Json>;
          tenant_id?: string;
          updated_at?: string;
          updated_by_profile_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_notification_policies_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_work_claims: {
        Row: {
          claimed_by: string;
          created_at: string;
          expires_at: string;
          id: string;
          released_at: string | null;
          status: string;
          subject_id: string;
          subject_type: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          claimed_by: string;
          created_at?: string;
          expires_at: string;
          id?: string;
          released_at?: string | null;
          status?: string;
          subject_id: string;
          subject_type: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          claimed_by?: string;
          created_at?: string;
          expires_at?: string;
          id?: string;
          released_at?: string | null;
          status?: string;
          subject_id?: string;
          subject_type?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_work_claims_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workspace_guide_disables: {
        Row: {
          command_id: string;
          disabled_at: string;
          disabled_by: string;
          disabled_by_assignment_id: string;
          release_number: number;
          revision: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          command_id: string;
          disabled_at?: string;
          disabled_by: string;
          disabled_by_assignment_id: string;
          release_number: number;
          revision: number;
          tenant_id: string;
        };
        Update: {
          command_id?: string;
          disabled_at?: string;
          disabled_by?: string;
          disabled_by_assignment_id?: string;
          release_number?: number;
          revision?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_guide_disables_release_fk";
            columns: ["tenant_id", "release_number"];
            isOneToOne: true;
            referencedRelation: "workspace_guide_releases";
            referencedColumns: ["tenant_id", "release_number"];
          },
          {
            foreignKeyName: "workspace_guide_disables_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workspace_guide_releases: {
        Row: {
          command_id: string;
          guide_text: NonNullable<Json>;
          published_at: string;
          published_by: string;
          published_by_assignment_id: string;
          release_number: number;
          revision: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          command_id: string;
          guide_text: NonNullable<Json>;
          published_at?: string;
          published_by: string;
          published_by_assignment_id: string;
          release_number: number;
          revision: number;
          tenant_id: string;
        };
        Update: {
          command_id?: string;
          guide_text?: NonNullable<Json>;
          published_at?: string;
          published_by?: string;
          published_by_assignment_id?: string;
          release_number?: number;
          revision?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_guide_releases_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workspace_guides: {
        Row: {
          draft: NonNullable<Json>;
          draft_command_id: string;
          draft_revision: number;
          draft_saved_at: string;
          draft_saved_by: string;
          draft_saved_by_assignment_id: string;
          offer_state: string;
          offered_release: number | null;
          revision: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          draft: NonNullable<Json>;
          draft_command_id: string;
          draft_revision: number;
          draft_saved_at?: string;
          draft_saved_by: string;
          draft_saved_by_assignment_id: string;
          offer_state?: string;
          offered_release?: number | null;
          revision: number;
          tenant_id: string;
        };
        Update: {
          draft?: NonNullable<Json>;
          draft_command_id?: string;
          draft_revision?: number;
          draft_saved_at?: string;
          draft_saved_by?: string;
          draft_saved_by_assignment_id?: string;
          offer_state?: string;
          offered_release?: number | null;
          revision?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_guides_offered_release_fk";
            columns: ["tenant_id", "offered_release"];
            isOneToOne: false;
            referencedRelation: "workspace_guide_releases";
            referencedColumns: ["tenant_id", "release_number"];
          },
          {
            foreignKeyName: "workspace_guides_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workspace_resource_publications: {
        Row: {
          accessible_confirmed: boolean;
          command_id: string;
          publication_number: number;
          published_at: string;
          published_by: string;
          published_by_assignment_id: string;
          resource_id: string;
          resource_text: NonNullable<Json>;
          revision: number;
          sharing_confirmed: boolean;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          accessible_confirmed: boolean;
          command_id: string;
          publication_number: number;
          published_at?: string;
          published_by: string;
          published_by_assignment_id: string;
          resource_id: string;
          resource_text: NonNullable<Json>;
          revision: number;
          sharing_confirmed: boolean;
          tenant_id: string;
        };
        Update: {
          accessible_confirmed?: boolean;
          command_id?: string;
          publication_number?: number;
          published_at?: string;
          published_by?: string;
          published_by_assignment_id?: string;
          resource_id?: string;
          resource_text?: NonNullable<Json>;
          revision?: number;
          sharing_confirmed?: boolean;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_resource_publications_resource_fk";
            columns: ["tenant_id", "resource_id"];
            isOneToOne: false;
            referencedRelation: "workspace_resources";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "workspace_resource_publications_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workspace_resource_withdrawals: {
        Row: {
          command_id: string;
          publication_number: number;
          resource_id: string;
          revision: number;
          tenant_id: string;
          withdrawn_at: string;
          withdrawn_by: string;
          withdrawn_by_assignment_id: string;
        };
        ComputedFields: never;
        Insert: {
          command_id: string;
          publication_number: number;
          resource_id: string;
          revision: number;
          tenant_id: string;
          withdrawn_at?: string;
          withdrawn_by: string;
          withdrawn_by_assignment_id: string;
        };
        Update: {
          command_id?: string;
          publication_number?: number;
          resource_id?: string;
          revision?: number;
          tenant_id?: string;
          withdrawn_at?: string;
          withdrawn_by?: string;
          withdrawn_by_assignment_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_resource_withdrawals_publication_fk";
            columns: ["tenant_id", "resource_id", "publication_number"];
            isOneToOne: true;
            referencedRelation: "workspace_resource_publications";
            referencedColumns: [
              "tenant_id",
              "resource_id",
              "publication_number",
            ];
          },
          {
            foreignKeyName: "workspace_resource_withdrawals_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      workspace_resources: {
        Row: {
          current_publication: number | null;
          draft: NonNullable<Json>;
          draft_command_id: string;
          draft_revision: number;
          draft_saved_at: string;
          draft_saved_by: string;
          draft_saved_by_assignment_id: string;
          id: string;
          publication_state: string;
          revision: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          current_publication?: number | null;
          draft: NonNullable<Json>;
          draft_command_id: string;
          draft_revision: number;
          draft_saved_at?: string;
          draft_saved_by: string;
          draft_saved_by_assignment_id: string;
          id: string;
          publication_state?: string;
          revision: number;
          tenant_id: string;
        };
        Update: {
          current_publication?: number | null;
          draft?: NonNullable<Json>;
          draft_command_id?: string;
          draft_revision?: number;
          draft_saved_at?: string;
          draft_saved_by?: string;
          draft_saved_by_assignment_id?: string;
          id?: string;
          publication_state?: string;
          revision?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_resources_current_publication_fk";
            columns: ["tenant_id", "id", "current_publication"];
            isOneToOne: false;
            referencedRelation: "workspace_resource_publications";
            referencedColumns: [
              "tenant_id",
              "resource_id",
              "publication_number",
            ];
          },
          {
            foreignKeyName: "workspace_resources_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      crm_duplicate_scan_anchors: {
        Row: {
          id: string | null;
          tenant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          id?: string | null;
          tenant_id?: string | null;
        };
        Update: {
          id?: string | null;
          tenant_id?: string | null;
        };
        Relationships: [];
      };
      posted_gift_effective_lines: {
        Row: {
          currency: string | null;
          donor_id: string | null;
          effective_amount_cents: number | null;
          fund_id: string | null;
          gift_date: string | null;
          legal_entity_id: string | null;
          missionary_id: string | null;
          posted_gift_id: string | null;
          recorded_outside_asym: boolean | null;
          tenant_id: string | null;
        };
        ComputedFields: never;
        Relationships: [];
      };
    };
    Functions: {
      abandon_cms_media_upload: {
        Args: { p_operation_id: string | null; p_tenant_id: string };
        Returns: string;
      };
      abandon_eve_replay_artifact: {
        Args: { p_artifact_id: string | null };
        Returns: Json;
      };
      abandon_native_books: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_preparation: number | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      abandon_unpaid_intake: {
        Args: { p_donation_id: string | null };
        Returns: Json;
      };
      accept_bank_evidence_change: {
        Args: {
          p_changes_sha256: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_reconciliation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      accept_membership_invitation: {
        Args: { p_selector: string | null; p_verifier: string | null };
        Returns: Json;
      };
      accept_reply_route_check: {
        Args: {
          p_check_id: string | null;
          p_monitored_by: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      account_claim_status: {
        Args: { p_tenant_id: string };
        Returns: {
          created_at: string;
          resolved_at: string;
          status: string;
          updated_at: string;
        }[];
      };
      acquire_workflow_work_claim: {
        Args: {
          p_claimed_by: string | null;
          p_subject_id: string | null;
          p_subject_type: string | null;
          p_tenant_id: string;
          p_ttl_seconds?: number | null;
        };
        Returns: Json;
      };
      activate_accounting_fund_mapping: {
        Args: {
          p_changes: Json | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_version: number | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      activate_domain: {
        Args: { p_host: string | null; p_tenant_id: string };
        Returns: Json;
      };
      activate_eve_launch_manifest: {
        Args: {
          p_attestation_id: string | null;
          p_content_hash: string | null;
          p_expected_state_version: number | null;
          p_justification: string | null;
          p_manifest_id: string | null;
        };
        Returns: Json;
      };
      activate_eve_model_policy: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_expected_active_policy_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      activate_eve_model_policy_for_session: {
        Args: {
          p_audit_id: string | null;
          p_expected_active_policy_id: string | null;
          p_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      activate_support_address_setup: {
        Args: {
          p_expected_revision: number | null;
          p_request_id: string | null;
          p_setup_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      actor_gifts_without_donor: {
        Args: { p_tenant_id: string; p_user_id: string | null };
        Returns: string[];
      };
      add_bank_account: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_currency: string | null;
          p_label: string | null;
          p_last4: string | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      add_crm_household_member: {
        Args: {
          p_household_id: string | null;
          p_include_in_greeting?: boolean | null;
          p_include_in_name?: boolean | null;
          p_person_id: string | null;
          p_role?: string | null;
          p_started_at?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      add_crm_organization_contact: {
        Args: {
          p_organization_id: string | null;
          p_person_id: string | null;
          p_started_at?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      add_partner: {
        Args: {
          p_frequency: string | null;
          p_idempotency_key: string | null;
          p_location: string | null;
          p_name: string | null;
          p_phone: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
          p_type: string | null;
        };
        Returns: Json;
      };
      add_sealed_care_entry: {
        Args: {
          p_case_id: string | null;
          p_content: string | null;
          p_corrects_no: number | null;
          p_request_id: string | null;
        };
        Returns: Json;
      };
      add_sealed_care_file: {
        Args: {
          p_case_id: string | null;
          p_file_id: string | null;
          p_file_name: string | null;
        };
        Returns: Json;
      };
      admin_comment_authors: {
        Args: { p_user_ids: string[] | null };
        Returns: {
          avatar_url: string;
          first_name: string;
          full_name: string;
          last_name: string;
          profile_id: string;
          user_id: string;
        }[];
      };
      admin_contributions_summary: {
        Args: { p_tenant_id: string };
        Returns: {
          average_gift: number;
          pending_amount: number;
          pending_count: number;
          recurring_count: number;
          successful_count: number;
          total_received: number;
        }[];
      };
      admin_inbound_processing_issues: {
        Args: { p_after_id?: string | null; p_tenant_id: string };
        Returns: {
          failed_dispatch_id: string;
          inbound_email_id: string;
          retry_kind: string;
        }[];
      };
      admin_missionary_directory_rows: {
        Args: { p_limit?: number | null; p_offset?: number | null };
        Returns: {
          display_name: string;
          full_name: string;
          has_profile: boolean;
          id: string;
          location: string;
          mission_field: string;
          tenant_id: string;
        }[];
      };
      admin_unread_mail_reasons: {
        Args: { p_inbound_email_ids: string[] | null; p_tenant_id: string };
        Returns: {
          inbound_email_id: string;
          reason: string;
        }[];
      };
      admin_workflow_run_summaries: {
        Args: Record<PropertyKey, never>;
        Returns: {
          attempts: number;
          created_at: string;
          dispatch_request_id: string;
          dispatched_at: string;
          last_error_code: string;
          product_area: string;
          state: string;
          subject_id: string;
          subject_type: string;
          workflow_name: string;
        }[];
      };
      admit_care_media_finalize: {
        Args: { p_asset_id: string | null };
        Returns: boolean;
      };
      admit_donor_avatar_finalize: {
        Args: { p_asset_id: string | null; p_tenant_id: string };
        Returns: undefined;
      };
      admit_invitation_link_recipient: {
        Args: {
          p_email: string | null;
          p_invitation_selector: string | null;
          p_surface: string | null;
        };
        Returns: boolean;
      };
      admit_membership_link_recipient: {
        Args: {
          p_email: string | null;
          p_kind: string | null;
          p_membership_id: string | null;
          p_surface: string | null;
        };
        Returns: boolean;
      };
      admit_own_media_finalize: {
        Args: { p_asset_id: string | null; p_tenant_id: string };
        Returns: undefined;
      };
      admit_public_media: {
        Args: { p_asset_id: string | null; p_host: string | null };
        Returns: {
          tenant_id: string;
        }[];
      };
      admit_public_request: {
        Args: { p_host: string | null; p_path: string | null };
        Returns: {
          generation: number;
          listed: boolean;
          release_id: string;
          site_id: string;
          tenant_id: string;
        }[];
      };
      admit_public_request_v2: {
        Args: { p_host: string | null; p_path: string | null };
        Returns: {
          generation: number;
          listed: boolean;
          release_id: string;
          site_id: string;
          tenant_id: string;
        }[];
      };
      admit_site_link_recipient: {
        Args: {
          p_email: string | null;
          p_kind: string | null;
          p_site_id: string | null;
          p_surface: string | null;
        };
        Returns: boolean;
      };
      adopt_recurring_invoice_case: {
        Args: {
          p_case: string | null;
          p_lines: Json | null;
          p_reason: string | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      advance_contribution_refund_attempt: {
        Args: {
          p_attempt_id: string | null;
          p_charge_snapshot?: Json | null;
          p_expected_updated_at: string | null;
          p_parameters?: Json | null;
          p_tenant_id: string;
        };
        Returns: {
          claimed_at: string;
          correction_id: string | null;
          created_at: string;
          donation_id: string;
          finalized_at: string | null;
          id: string;
          idempotency_key: string;
          provider_outcome: Json | null;
          provider_reference_id: string | null;
          recovery_context: Json | null;
          requested_amount: number;
          state: string;
          tenant_id: string;
          updated_at: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "contribution_refund_attempts";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      advance_login_link_epoch: {
        Args: { p_user_id: string | null };
        Returns: number;
      };
      agent_can_view_accounting: {
        Args: { p_access_digest: string | null; p_address: string | null };
        Returns: Json;
      };
      agent_read_accounting_report: {
        Args: {
          p_access_digest: string | null;
          p_address: string | null;
          p_first_month: string | null;
          p_last_month: string | null;
        };
        Returns: Json;
      };
      agent_read_accounting_report_gaps: {
        Args: {
          p_access_digest: string | null;
          p_address: string | null;
          p_last_month: string | null;
        };
        Returns: Json;
      };
      allow_agent_connection: {
        Args: {
          p_agent_id: string | null;
          p_capabilities: string[] | null;
          p_code_digest: string | null;
          p_legal_entity_id: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      append_eve_admin_memory_audit: {
        Args: {
          p_action: string | null;
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_change: Json | null;
          p_evidence: Json | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_rationale: string | null;
          p_result: string | null;
          p_target: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      append_eve_approval_budget_audit: {
        Args: {
          p_action: string | null;
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_decision: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_reason: string | null;
          p_result: string | null;
          p_target: string | null;
          p_tenant_id: string;
          p_trust_zone: string | null;
          p_write_class: string | null;
        };
        Returns: undefined;
      };
      append_eve_audit_event_for_session: {
        Args: { p_event: Json | null; p_tenant_id: string };
        Returns: Json;
      };
      append_eve_model_policy_audit: {
        Args: {
          p_action: string | null;
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_change: Json | null;
          p_evidence: Json | null;
          p_governance_state_version: number | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_policy_status: string | null;
          p_rationale: string | null;
          p_result: string | null;
          p_target: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      append_eve_shared_context_claim: {
        Args: { p_claim: Json | null; p_conflict?: Json | null };
        Returns: undefined;
      };
      append_eve_shared_context_claim_for_session: {
        Args: {
          p_claim: Json | null;
          p_conflict: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      apply_account_event: {
        Args: {
          p_attempt: number | null;
          p_event_id: string | null;
          p_snapshot: Json | null;
        };
        Returns: Json;
      };
      apply_contribution_adjustment_locked:
        | {
            Args: {
              p_actor_profile_id: string | null;
              p_adjustment_type: string | null;
              p_base_revision: string | null;
              p_confirmed_receipt_delivery?: Json | null;
              p_correction_request_id?: string | null;
              p_decider_profile_id?: string | null;
              p_decision_reason?: string | null;
              p_donation_id: string | null;
              p_effective_values: Json | null;
              p_idempotency_key?: string | null;
              p_reason: string | null;
              p_source_surface: string | null;
              p_tenant_id: string;
            };
            Returns: {
              adjustment_id: string;
              decision_recorded: boolean;
              existing_adjustment_type: string;
              existing_donation_id: string;
              existing_effective_values: Json;
              reused: boolean;
            }[];
          }
        | {
            Args: {
              p_actor_profile_id: string | null;
              p_adjustment_type: string | null;
              p_base_revision: string | null;
              p_confirmed_receipt_delivery: Json | null;
              p_correction_request_id: string | null;
              p_decider_profile_id: string | null;
              p_decision_reason: string | null;
              p_donation_id: string | null;
              p_effective_values: Json | null;
              p_expected_receipt_decision: string | null;
              p_idempotency_key: string | null;
              p_reason: string | null;
              p_source_surface: string | null;
              p_tenant_id: string;
            };
            Returns: {
              adjustment_id: string;
              decision_recorded: boolean;
              existing_adjustment_type: string;
              existing_donation_id: string;
              existing_effective_values: Json;
              reused: boolean;
              stored_receipt_decision: string;
            }[];
          };
      apply_crm_view_settings_patch: {
        Args: { p_existing: Json | null; p_patch: Json | null };
        Returns: Json;
      };
      apply_eve_budget_emergency_override: {
        Args: {
          p_additional_input_tokens: number | null;
          p_additional_output_tokens: number | null;
          p_additional_requests: number | null;
          p_additional_usd_micros: number | null;
          p_expires_at: string | null;
          p_override_id: string | null;
          p_reason: string | null;
          p_scope_id: string | null;
          p_scope_type: string | null;
        };
        Returns: Json;
      };
      apply_eve_model_budget_override: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_additional_input_tokens: number | null;
          p_additional_output_tokens: number | null;
          p_additional_requests: number | null;
          p_additional_usd_micros: number | null;
          p_audit_id: string | null;
          p_expires_at: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_override_id: string | null;
          p_policy_id: string | null;
          p_reason: string | null;
          p_scope_id: string | null;
          p_scope_type: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      apply_eve_model_budget_override_for_session: {
        Args: {
          p_additional_input_tokens: number | null;
          p_additional_output_tokens: number | null;
          p_additional_requests: number | null;
          p_additional_usd_micros: number | null;
          p_audit_id: string | null;
          p_expires_at: string | null;
          p_override_id: string | null;
          p_policy_id: string | null;
          p_reason: string | null;
          p_scope_id: string | null;
          p_scope_type: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      apply_import_chunk: {
        Args: { p_attempt: number | null; p_batch_id: string | null };
        Returns: Json;
      };
      apply_invoice: {
        Args: {
          p_attempt: number | null;
          p_event: string | null;
          p_payments: Json | null;
        };
        Returns: Json;
      };
      apply_payment_outcome: {
        Args: { p_attempt: number | null; p_event_id: string | null };
        Returns: Json;
      };
      apply_posted_gift_item: {
        Args: {
          p_action: string | null;
          p_command: string | null;
          p_confirmed: boolean | null;
          p_gift_id: string | null;
          p_proposal: Json | null;
          p_reason: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      apply_reviewed_gift_item: {
        Args: {
          p_action: string | null;
          p_command: string | null;
          p_confirmed: boolean | null;
          p_gift_id: string | null;
          p_proposal: Json | null;
          p_reason: string | null;
          p_reviewed_version: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      apply_subscription_state: {
        Args: { p_attempt: number | null; p_event: string | null };
        Returns: Json;
      };
      approve_and_post_staged_gift: {
        Args: {
          p_expected_updated_at: string | null;
          p_idempotency_key: string | null;
          p_reason: string | null;
          p_staged_gift_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      approve_ministry_update: {
        Args: {
          p_post_id: string | null;
          p_tenant_id: string;
          p_version: number | null;
        };
        Returns: undefined;
      };
      approve_native_books: {
        Args: {
          p_accepted: boolean | null;
          p_command_id: string | null;
          p_content_sha256: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_preparation: number | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      archive_pdf_template: {
        Args: { p_template_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      assert_eve_admin_memory_owner: {
        Args: { p_owner_profile_id: string | null; p_tenant_id: string };
        Returns: undefined;
      };
      assert_eve_launch_profile: {
        Args: {
          p_profile_id: string | null;
          p_required_role?: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      assert_eve_model_policy_change_allowed: {
        Args: Record<PropertyKey, never>;
        Returns: {
          created_at: string;
          emergency_off: boolean;
          id: string;
          kill_switch_state: NonNullable<Json>;
          policy_status: string;
          policy_summary: string | null;
          release_enabled: boolean;
          state_version: number;
          updated_at: string;
          updated_by_profile_id: string | null;
        };
        SetofOptions: {
          from: "*";
          to: "eve_governance_state";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      assert_eve_policy_actor_tenant: {
        Args: { p_actor_profile_id: string | null; p_tenant_id: string };
        Returns: undefined;
      };
      assert_eve_session_ownership_for_session: {
        Args: { p_session_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      assign_support_conversation: {
        Args: {
          p_assignee_agent_id: string | null;
          p_conversation_id: string | null;
          p_expected_agent_id: string | null;
          p_reason: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      atomic_add_post_comment: {
        Args: {
          p_content: string | null;
          p_parent_id?: string | null;
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      atomic_create_post_with_audit: {
        Args: {
          p_actor_user_id?: string | null;
          p_content: string | null;
          p_ip_address?: string | null;
          p_media?: Json | null;
          p_missionary_id: string | null;
          p_post_type?: string | null;
          p_status?: string | null;
          p_tenant_id: string;
          p_title?: string | null;
          p_user_agent?: string | null;
          p_visibility?: string | null;
        };
        Returns: Json;
      };
      atomic_delete_comment_thread:
        | {
            Args: { p_comment_id: string | null; p_tenant_id: string };
            Returns: Json;
          }
        | {
            Args: {
              p_actor_user_id?: string | null;
              p_comment_id: string | null;
              p_ip_address?: string | null;
              p_tenant_id: string;
              p_user_agent?: string | null;
            };
            Returns: Json;
          };
      atomic_delete_post_with_audit: {
        Args: {
          p_actor_user_id: string | null;
          p_audit_action?: string | null;
          p_details?: Json | null;
          p_ip_address?: string | null;
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      atomic_fire_post: {
        Args: {
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      atomic_like_post: {
        Args: {
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      atomic_pray_for_post: {
        Args: {
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      atomic_unfire_post: {
        Args: {
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      atomic_unlike_post: {
        Args: {
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      atomic_unpray_for_post: {
        Args: {
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      atomic_update_missionary_with_audit: {
        Args: {
          p_actor_user_id: string | null;
          p_ip_address?: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
          p_updates: Json | null;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      atomic_update_post_with_audit: {
        Args: {
          p_actor_user_id: string | null;
          p_audit_action?: string | null;
          p_ip_address?: string | null;
          p_post_id: string | null;
          p_tenant_id: string;
          p_updates: Json | null;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      atomic_update_profile_with_audit: {
        Args: {
          p_actor_user_id: string | null;
          p_ip_address?: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
          p_updates: Json | null;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      attach_backfilled_donor_avatar: {
        Args: {
          p_asset_id: string | null;
          p_donor_id: string | null;
          p_expected_legacy_url: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      attach_recurring_setup: {
        Args: {
          p_setup: string | null;
          p_setup_intent_id: string | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      attest_eve_launch_runtime: {
        Args: {
          p_manifest_id: string | null;
          p_operator_id: string | null;
          p_target: Json | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      authorize_receipt_resend: {
        Args: {
          p_delivery_id: string | null;
          p_identifier: string | null;
          p_kind: string | null;
          p_reference: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      auto_post_due_work: {
        Args: { p_limit: number | null; p_tried: string[] | null };
        Returns: {
          due: number;
          id: string;
          oldest_due_seconds: number;
          tenant_id: string;
        }[];
      };
      auto_post_staged_gift: {
        Args: { p_staged_gift_id: string | null };
        Returns: Json;
      };
      begin_accounting_connection: {
        Args: {
          p_correlation_id: string | null;
          p_environment: string | null;
          p_legal_entity_id: string | null;
          p_provider: string | null;
          p_replaces_sequence?: number | null;
          p_scopes: string[] | null;
          p_state_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      begin_line_gift: {
        Args: {
          p_actor: Json | null;
          p_client_key: string | null;
          p_contact: Json | null;
          p_entry_surface: string | null;
          p_fee_cover: number | null;
          p_host: string | null;
          p_is_anonymous: boolean | null;
          p_lines: Json | null;
          p_payment_method: string | null;
          p_site_id: string | null;
          p_source_code: string | null;
        };
        Returns: Json;
      };
      begin_login_confirmation: {
        Args: {
          p_landing_digest: string | null;
          p_lease_token: string | null;
          p_name_generation: number | null;
          p_recipient_user_id: string | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: boolean;
      };
      begin_payment_account_onboarding: {
        Args: {
          p_legal_entity_id: string | null;
          p_livemode: boolean | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      begin_recurring_gift: {
        Args: {
          p_actor: Json | null;
          p_anon: boolean | null;
          p_cadence: string | null;
          p_contact: Json | null;
          p_fee: number | null;
          p_host: string | null;
          p_key: string | null;
          p_lines: Json | null;
          p_pm: string | null;
          p_site_id: string | null;
          p_source: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      bind_sign_in: {
        Args: {
          p_expected_tenant_id: string;
          p_landing_digest: string | null;
          p_selector: string | null;
          p_user_id: string | null;
        };
        Returns: boolean;
      };
      caller_has_donor_history: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      caller_has_donor_history_at: {
        Args: { p_tenant_id: string };
        Returns: boolean;
      };
      caller_is_platform_operator: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      cancel_data_import_upload: {
        Args: {
          p_import_id: string | null;
          p_tenant_id: string;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      cancel_domain_verification: {
        Args: { p_attempt_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      cancel_recurring: {
        Args: {
          p_group: string | null;
          p_key: string | null;
          p_rev: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      cancel_recurring_staff: {
        Args: {
          p_group: string | null;
          p_key: string | null;
          p_reason: string | null;
          p_rev: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      cancel_support_address_setup: {
        Args: {
          p_expected_revision: number | null;
          p_request_id: string | null;
          p_setup_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      change_accounting_account: {
        Args: {
          p_action: string | null;
          p_chart_entry_id: string | null;
          p_chart_role: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_name: string | null;
          p_number: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      change_accounting_period: {
        Args: {
          p_action: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_period_start: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      change_bank_matches: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_matches: Json | null;
          p_reconciliation_id: string | null;
          p_tenant_id: string;
          p_undo: string[] | null;
        };
        Returns: Json;
      };
      change_imports_sweep: {
        Args: {
          p_expected_revision: number | null;
          p_reason: string | null;
          p_state: string | null;
          p_target: string | null;
        };
        Returns: Json;
      };
      change_imports_switch: {
        Args: {
          p_expected_revision: number | null;
          p_gates: Json | null;
          p_needs_reversal: boolean | null;
          p_on: boolean | null;
          p_target: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      change_membership_role: {
        Args: {
          p_expected_updated_at?: string | null;
          p_is_tenant_admin: boolean | null;
          p_membership_id: string | null;
          p_reason: string | null;
          p_role: string | null;
          p_staff_role: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      change_recurring_amount: {
        Args: {
          p_cents: number | null;
          p_fee: number | null;
          p_group: string | null;
          p_key: string | null;
          p_line: string | null;
          p_rev: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      change_remembered_mapping: {
        Args: {
          p_activity: string | null;
          p_expected_sequence: number | null;
          p_expected_version: number | null;
          p_mapping_id: string | null;
          p_name: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      check_accounting_books: {
        Args: {
          p_after_entry_id: string | null;
          p_command_id: string | null;
          p_expected_sequence: number | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      check_agent_client: {
        Args: {
          p_client_name: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      check_bank_statement: {
        Args: {
          p_bank_account_id: string | null;
          p_file_id: string | null;
          p_file_sha256: string | null;
          p_left_out: number[] | null;
          p_legal_entity_id: string | null;
          p_replaces_statement_id: string | null;
          p_rows: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      check_cms_media_source: {
        Args: {
          p_actor_id: string | null;
          p_asset_id: string | null;
          p_assignment_id: string | null;
          p_byte_size: number | null;
          p_mime_type: string | null;
          p_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      check_correction_receipt_claim_current: {
        Args: {
          p_adjustment_id: string | null;
          p_donation_id: string | null;
          p_snapshot_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      check_crm_people: {
        Args: {
          p_expected_tenant_id: string;
          p_import_id: string | null;
          p_rows: Json | null;
        };
        Returns: Json;
      };
      check_ins_offered: { Args: { p_tenant_id: string }; Returns: boolean };
      check_posted_gifts_contract: {
        Args: { p_legal_entity_id: string | null };
        Returns: Json;
      };
      check_staff_session: {
        Args: { p_tenant_id: string | null; p_touch?: boolean | null };
        Returns: Json;
      };
      check_website_hand_off: {
        Args: { p_host: string | null; p_site_id: string | null };
        Returns: {
          host_admitted: boolean;
          tenant_id: string;
        }[];
      };
      checkout_card_fee: { Args: { p_host: string | null }; Returns: Json };
      checkout_giving_config: {
        Args: {
          p_host: string | null;
          p_source_site: string | null;
          p_surface: string | null;
          p_targets: Json | null;
        };
        Returns: {
          connected_account_id: string;
          recipient_name: string;
          way_back_host: string;
        }[];
      };
      checkout_payment_state: {
        Args: {
          p_account_organization: string | null;
          p_fund_id: string | null;
          p_host: string | null;
          p_intake_id: string | null;
          p_key: string | null;
          p_missionary_id: string | null;
          p_monthly: boolean | null;
          p_payment_intent: string | null;
          p_user_id: string | null;
        };
        Returns: string;
      };
      checkout_shown_terms: {
        Args: {
          p_host: string | null;
          p_source_site: string | null;
          p_targets: Json | null;
        };
        Returns: Json;
      };
      claim_contribution_refund_attempt_locked: {
        Args: {
          p_correction_request_id?: string | null;
          p_decider_profile_id?: string | null;
          p_decision_reason?: string | null;
          p_donation_id: string | null;
          p_idempotency_key: string | null;
          p_requested_amount: number | null;
          p_tenant_id: string;
        };
        Returns: {
          claimed_at: string;
          correction_id: string;
          created_at: string;
          decision_recorded: boolean;
          donation_id: string;
          finalized_at: string;
          id: string;
          idempotency_key: string;
          provider_outcome: Json;
          provider_reference_id: string;
          recovery_context: Json;
          requested_amount: number;
          reused: boolean;
          state: string;
          tenant_id: string;
          updated_at: string;
        }[];
      };
      claim_correction_receipt_snapshot: {
        Args: {
          p_adjustment_id: string | null;
          p_allow_resend?: boolean | null;
          p_content: Json | null;
          p_donation_id: string | null;
          p_in_flight_ms?: number | null;
          p_kind: string | null;
          p_tenant_id: string;
        };
        Returns: {
          is_superseded: boolean;
          last_send_status: string;
          outcome: string;
          snapshot_content: Json;
          snapshot_created_at: string;
          snapshot_id: string;
        }[];
      };
      claim_deferred_dispute: {
        Args: { p_event_id: string | null };
        Returns: Json;
      };
      claim_deferred_refund: {
        Args: { p_event_id: string | null };
        Returns: Json;
      };
      claim_due_eve_engineering_monitors: {
        Args: {
          p_lease_seconds: number | null;
          p_limit: number | null;
          p_now: string | null;
          p_tenant_id: string;
        };
        Returns: {
          checkpoint: string | null;
          created_at: string;
          dedupe_window_seconds: number;
          destination_policy: NonNullable<Json>;
          enabled: boolean;
          freshness_window_seconds: number;
          id: string;
          last_error_summary: string | null;
          last_run_at: string | null;
          lease_expires_at: string | null;
          lease_token: string | null;
          monitor_type: string;
          next_run_at: string;
          owner_key: string;
          paused: boolean;
          policy_version: number;
          repo_name: string;
          repo_owner: string;
          schedule: string;
          severity_rules: NonNullable<Json>;
          source_type: string;
          tenant_id: string;
          threshold: NonNullable<Json>;
          updated_at: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "eve_engineering_monitor_configs";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      claim_eve_engineering_monitor_for_worker: {
        Args: {
          p_expected_tenant_id: string;
          p_lease_seconds: number | null;
          p_monitor_id: string | null;
          p_now: string | null;
        };
        Returns: Json;
      };
      claim_eve_notification_record: {
        Args: {
          p_lease_seconds: number | null;
          p_notification_id: string | null;
        };
        Returns: Json;
      };
      claim_eve_replay_artifact_expiry: {
        Args: { p_artifact_id: string | null };
        Returns: Json;
      };
      claim_eve_session_ownership_for_session: {
        Args: {
          p_initiator_type: string | null;
          p_session_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      claim_file_removal: { Args: { p_file_id: string | null }; Returns: Json };
      claim_import_chunk: { Args: { p_phase: string | null }; Returns: Json };
      claim_import_purge: { Args: Record<PropertyKey, never>; Returns: Json };
      claim_media_generation_purges: {
        Args: {
          p_disposable_tenant_id?: string | null;
          p_fencing_token: string | null;
          p_limit?: number | null;
        };
        Returns: Json;
      };
      claim_media_staging_sweeps: {
        Args: {
          p_disposable_tenant_id?: string | null;
          p_fencing_token: string | null;
          p_limit?: number | null;
        };
        Returns: Json;
      };
      claim_provider_event: {
        Args: { p_event_id: string | null; p_lease_seconds?: number | null };
        Returns: Json;
      };
      claim_provider_operation: {
        Args: { p_lease_seconds: number | null; p_operation_id: string | null };
        Returns: Json;
      };
      claim_recurring_op: {
        Args: { p_lease: number | null; p_op: string | null };
        Returns: Json;
      };
      claim_verified_domain: {
        Args: {
          p_attempt_id: string | null;
          p_evidence: Json | null;
          p_observed_at: string | null;
        };
        Returns: Json;
      };
      claim_workflow_chunk: {
        Args: {
          p_chunk_size?: number | null;
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_held_token?: number | null;
          p_lease_seconds: number | null;
          p_recovery_limit?: number | null;
          p_stop?: boolean | null;
        };
        Returns: Json;
      };
      claim_workflow_dispatch_request: {
        Args: { p_lease_seconds?: number | null; p_request_id: string | null };
        Returns: Json;
      };
      clear_eve_retention_hold: {
        Args: { p_hold_id: string | null; p_reason: string | null };
        Returns: Json;
      };
      clear_sign_in_account: {
        Args: { p_account: string | null };
        Returns: undefined;
      };
      close_eve_launch_canary: {
        Args: {
          p_launch_id: string | null;
          p_reason: string | null;
          p_results: Json | null;
          p_status: string | null;
        };
        Returns: Json;
      };
      close_expense_draft: {
        Args: {
          p_claim_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_version: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      close_monthly_follow_up: {
        Args: {
          p_item: string | null;
          p_last_seen_at: string | null;
          p_outcome: string | null;
          p_reason: string | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      close_organization_fund: {
        Args: {
          p_fund_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      close_returned_staged_gift: {
        Args: { p_staged_gift_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      cms_media_preparation: {
        Args: {
          p_action: string | null;
          p_actor_id: string | null;
          p_asset_id: string | null;
          p_assignment_id: string | null;
          p_attempt: number | null;
          p_payload: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      cms_media_uploads: {
        Args: {
          p_asset_id: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      commit_import: {
        Args: {
          p_batch_id: string | null;
          p_digest: string | null;
          p_expected: Json | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      compare_provider_payments: {
        Args: { p_account_id: string | null; p_page: Json | null };
        Returns: Json;
      };
      compare_provider_reversals: {
        Args: { p_account_id: string | null; p_page: Json | null };
        Returns: Json;
      };
      complete_eve_notification_attempt: {
        Args: {
          p_error_code: string | null;
          p_lease_token: string | null;
          p_notification_id: string | null;
          p_provider_message_id: string | null;
          p_provider_response_class: string | null;
          p_retry_delay_seconds: number | null;
          p_status: string | null;
        };
        Returns: Json;
      };
      complete_eve_replay_artifact: {
        Args: {
          p_artifact_id: string | null;
          p_byte_size: number | null;
          p_content_type: string | null;
          p_sha256: string | null;
        };
        Returns: Json;
      };
      complete_media_purge_claim: {
        Args: {
          p_claim_id: string | null;
          p_failure_code?: string | null;
          p_fencing_token: string | null;
          p_outcome: string | null;
        };
        Returns: Json;
      };
      complete_workflow_chunk: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_fencing_token: number | null;
          p_has_next: boolean | null;
          p_result: Json | null;
        };
        Returns: Json;
      };
      complete_workflow_dispatch_request: {
        Args: {
          p_attempt: number | null;
          p_event_ids?: string[] | null;
          p_request_id: string | null;
        };
        Returns: Json;
      };
      confirm_accounting_book_check: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_sequence: number | null;
          p_legal_entity_id: string | null;
          p_looked_at_months: boolean | null;
          p_reason: string | null;
          p_result_sha256: string | null;
          p_settled: boolean | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      confirm_accounting_connection: {
        Args: {
          p_attempt_id: string | null;
          p_candidate_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_environment: string | null;
          p_first_day?: string | null;
          p_legal_entity_id: string | null;
          p_provider: string | null;
          p_reason?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      confirm_accounting_policy: {
        Args: {
          p_accepted: boolean | null;
          p_choices: Json | null;
          p_command_id: string | null;
          p_content_sha256: string | null;
          p_contract_version: number | null;
          p_correlation_id: string | null;
          p_expected_version: number | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_source_family: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      confirm_bank_evidence: {
        Args: {
          p_amount_minor: number | null;
          p_bank_account_id: string | null;
          p_bank_date: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_direction: string | null;
          p_explanation: string | null;
          p_legal_entity_id: string | null;
          p_replaces_observation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      confirm_cms_media_registration: {
        Args: {
          p_actor_id: string | null;
          p_asset_id: string | null;
          p_assignment_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      confirm_data_import: {
        Args: {
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_left_out_fields: Json | null;
          p_may_wait: boolean | null;
          p_omitted_rows?: Json | null;
          p_operation_id: string | null;
          p_plan_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      confirm_data_import_file_encoding: {
        Args: {
          p_import_id: string | null;
          p_tenant_id: string;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      confirm_import_addresses: {
        Args: {
          p_action: string | null;
          p_batch_id: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      confirm_payment_account_onboarding: {
        Args: {
          p_livemode: boolean | null;
          p_snapshot: Json | null;
          p_stripe_event_id: string | null;
        };
        Returns: Json;
      };
      confirm_protected_landing: {
        Args: {
          p_kind: string | null;
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_recipient_user_id: string | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      confirm_reply_mailbox_check: {
        Args: { p_check_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      confirm_worker_security_level: {
        Args: {
          p_expected_level: string | null;
          p_expected_source: string | null;
          p_party_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      consult_eve_approval_budget_policy: {
        Args: {
          p_action_id: string | null;
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_approval_id: string | null;
          p_audit_id: string | null;
          p_decision_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      consult_eve_approval_budget_policy_legacy: {
        Args: {
          p_action_id: string | null;
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_approval_id: string | null;
          p_audit_id: string | null;
          p_decision_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      consult_eve_policy_for_session: {
        Args: {
          p_action_id: string | null;
          p_approval_id: string | null;
          p_audit_id: string | null;
          p_decision_id: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      consult_eve_runtime_budget_for_session: {
        Args: {
          p_action_id: string | null;
          p_audit_id: string | null;
          p_decision_id: string | null;
          p_session_id: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      consult_eve_runtime_budget_policy: {
        Args: {
          p_action_id: string | null;
          p_actor_id: string | null;
          p_audit_id: string | null;
          p_decision_id: string | null;
          p_session_id: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      consume_accounting_connection: {
        Args: {
          p_correlation_id: string | null;
          p_environment: string | null;
          p_provider: string | null;
          p_state_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      consume_protected_landing: {
        Args: {
          p_kind: string | null;
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_recipient_user_id: string | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      contain_media_asset: {
        Args: {
          p_asset_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      contains_eve_admin_memory_exclusion: {
        Args: { p_value: string | null };
        Returns: boolean;
      };
      contribution_refund_replay_current: {
        Args: {
          p_attempt_id: string | null;
          p_expected_updated_at: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      converge_contribution_refund_attempt_locked: {
        Args: {
          p_attempt_id: string | null;
          p_correction_id?: string | null;
          p_provider_outcome: Json | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      correct_posted_gift: {
        Args: {
          p_action: string | null;
          p_command: string | null;
          p_confirmed: boolean | null;
          p_gift_id: string | null;
          p_proposal: Json | null;
          p_reason: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      correction_receipt_latest_attempt: {
        Args: { p_snapshot_id: string | null; p_tenant_id: string };
        Returns: {
          requested_at: string;
          status: string;
        }[];
      };
      count_data_import_people: {
        Args: {
          p_import_id: string | null;
          p_left_out_fields: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_accounting_release: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_costs?: Json | null;
          p_legal_entity_id: string | null;
          p_payouts?: Json | null;
          p_posted_gift_ids: string[] | null;
          p_reason: string | null;
          p_refunds?: Json | null;
          p_review_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_care_private_note: {
        Args: { p_content: string | null; p_personnel_id: string | null };
        Returns: {
          id: string;
        }[];
      };
      create_care_thread_post: {
        Args: { p_content: string | null; p_personnel_id: string | null };
        Returns: {
          id: string;
        }[];
      };
      create_crm_household: {
        Args: {
          p_household: Json | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_crm_note: {
        Args: {
          p_body: string | null;
          p_idempotency_key: string | null;
          p_linked_record_id: string | null;
          p_linked_record_label: string | null;
          p_linked_record_type: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
          p_title: string | null;
          p_visibility: string | null;
        };
        Returns: Json;
      };
      create_crm_organization: {
        Args: {
          p_operation_id: string | null;
          p_organization: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_crm_person: {
        Args: {
          p_operation_id: string | null;
          p_tenant_id: string;
          p_values: Json | null;
        };
        Returns: Json;
      };
      create_crm_table_named_view: {
        Args: {
          p_is_default: boolean | null;
          p_name: string | null;
          p_pinned_action_id: string | null;
          p_schema_version: number | null;
          p_settings: Json | null;
          p_table_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          created_at: string;
          id: string;
          is_default: boolean;
          is_system: boolean;
          name: string;
          pinned_action_id: string | null;
          position: number | null;
          profile_id: string | null;
          schema_version: number;
          settings: NonNullable<Json>;
          system_key: string | null;
          table_id: string;
          tenant_id: string;
          updated_at: string;
          view_type: string;
          visibility: string;
        };
        SetofOptions: {
          from: "*";
          to: "crm_table_named_views";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_email_template: {
        Args: {
          p_binding: Json | null;
          p_payload: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_eve_admin_memory: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_category: string | null;
          p_content: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_scope_type: string | null;
          p_source: string | null;
          p_tenant_id: string;
          p_title: string | null;
        };
        Returns: string;
      };
      create_eve_admin_memory_entry: {
        Args: {
          p_audit_id: string | null;
          p_category: string | null;
          p_content: string | null;
          p_scope_type: string | null;
          p_source: string | null;
          p_tenant_id: string;
          p_title: string | null;
        };
        Returns: string;
      };
      create_eve_launch_manifest: {
        Args: {
          p_content_hash: string | null;
          p_document: Json | null;
          p_manifest_id: string | null;
        };
        Returns: Json;
      };
      create_eve_model_budget_override: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_additional_input_tokens: number | null;
          p_additional_output_tokens: number | null;
          p_additional_requests: number | null;
          p_additional_usd_micros: number | null;
          p_audit_id: string | null;
          p_expires_at: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_policy_id: string | null;
          p_reason: string | null;
          p_scope_id: string | null;
          p_scope_type: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      create_eve_model_policy_draft: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_policy: Json | null;
          p_policy_hash: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      create_eve_model_policy_draft_for_session: {
        Args: {
          p_audit_id: string | null;
          p_policy: Json | null;
          p_policy_hash: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      create_field_support_assignment: {
        Args: {
          p_command_id: string | null;
          p_confirm_currency: boolean | null;
          p_correlation_id: string | null;
          p_currency: string | null;
          p_currency_version: number | null;
          p_label: string | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_giving_source_code: {
        Args: {
          p_code: string | null;
          p_label: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_imported_person: {
        Args: {
          p_acting_profile_id: string | null;
          p_expected_tenant_id: string;
          p_import_id: string | null;
          p_row_number: number | null;
          p_separate_from: string[] | null;
          p_values: Json | null;
        };
        Returns: Json;
      };
      create_member_invitation: {
        Args: {
          p_email: string | null;
          p_is_tenant_admin: boolean | null;
          p_issuance_key: string | null;
          p_reason: string | null;
          p_role: string | null;
          p_staff_role: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_ministry_update: {
        Args: {
          p_content: string | null;
          p_create_key: string | null;
          p_media: Json | null;
          p_post_type: string | null;
          p_publish: boolean | null;
          p_tenant_id: string;
          p_title: string | null;
          p_visibility: string | null;
        };
        Returns: Json;
      };
      create_organization_fund: {
        Args: {
          p_legal_entity_id?: string | null;
          p_name?: string | null;
          p_public_note?: string | null;
          p_public_visibility?: string | null;
          p_restriction_class?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      create_pdf_template: {
        Args: { p_payload: Json | null; p_tenant_id: string };
        Returns: Json;
      };
      create_site: {
        Args: { p_name: string | null; p_tenant_id: string };
        Returns: Json;
      };
      create_support_inbox: {
        Args: {
          p_name: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
          p_user_ids: string[] | null;
        };
        Returns: Json;
      };
      create_worker:
        | {
            Args: {
              p_display_name: string | null;
              p_legal_entity_id: string | null;
              p_legal_name: string | null;
              p_precise_location: string | null;
              p_public_alias: string | null;
              p_real_country: string | null;
              p_reason: string | null;
              p_security_level: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          }
        | {
            Args: {
              p_alias_is_pseudonym: boolean | null;
              p_display_name: string | null;
              p_legal_entity_id: string | null;
              p_legal_name: string | null;
              p_precise_location: string | null;
              p_public_alias: string | null;
              p_real_country: string | null;
              p_reason: string | null;
              p_security_level: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          };
      crm_derived_roles: {
        Args: { p_party_id: string | null; p_tenant_id: string };
        Returns: {
          party_id: string;
          provenance: string;
          role_key: string;
          since: string;
          tenant_id: string;
          until: string;
        }[];
      };
      crm_donor_giving_keys: {
        Args: {
          p_after_id?: string | null;
          p_after_value?: string | null;
          p_descending: boolean | null;
          p_limit: number | null;
          p_sort: string | null;
          p_tenant_id: string;
        };
        Returns: {
          donor_id: string;
          given_cents: number;
          last_gift_at: string;
          ready: boolean;
        }[];
      };
      crm_donor_posted_summaries: {
        Args: { p_donor_ids: string[] | null; p_tenant_id: string };
        Returns: {
          donor_id: string;
          last_posted_at: string;
          posted_cents: number;
        }[];
      };
      crm_donor_rows: {
        Args: { p_tenant_id: string; p_term?: string | null };
        Returns: {
          avatar_url: string;
          created_at: string;
          email: string;
          id: string;
          last_gift_date: string;
          location: string;
          ministry_assignment_id: string;
          name: string;
          notes: string;
          organization: string;
          phone: string;
          profile_id: string;
          status: string;
          tags: string[];
          tenant_id: string;
          title: string;
          total_given: number;
          type: string;
          updated_at: string;
        }[];
      };
      crm_donor_text_page: {
        Args: {
          p_column: string | null;
          p_descending: boolean | null;
          p_limit: number | null;
          p_tenant_id: string;
        };
        Returns: {
          address: Json | null;
          anniversary: string | null;
          avatar_url: string | null;
          birthday: string | null;
          created_at: string | null;
          default_update_frequency: string | null;
          do_not_contact: boolean;
          do_not_email: boolean;
          email: string | null;
          email_normalized: string | null;
          email_verified_at: string | null;
          first_gift_date: string | null;
          frequency: string | null;
          gift_count: number;
          giving_preferences: Json | null;
          has_active_pledge: boolean | null;
          id: string;
          import_batch_id: string | null;
          joined_date: string | null;
          last_gift_amount: number | null;
          last_gift_date: string | null;
          location: string | null;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          mobile: string | null;
          name: string | null;
          notes: string | null;
          organization: string | null;
          party_id: string;
          phone: string | null;
          preferred_contact: string | null;
          preferred_language: string;
          profile_id: string | null;
          receipt_email_frequency: string;
          score: number | null;
          spouse: string | null;
          status: string | null;
          stripe_customer_id: string | null;
          tags: string[] | null;
          tenant_id: string | null;
          title: string | null;
          total_given: number | null;
          type: string | null;
          updated_at: string | null;
          website: string | null;
          work_address: Json | null;
          work_phone: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "donors";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      crm_donors_by_giving: {
        Args: {
          p_after_id?: string | null;
          p_after_value?: string | null;
          p_descending: boolean | null;
          p_has_portal?: boolean | null;
          p_limit: number | null;
          p_sort: string | null;
          p_statuses?: string[] | null;
          p_tags?: string[] | null;
          p_tenant_id: string;
          p_term?: string | null;
          p_types?: string[] | null;
        };
        Returns: {
          avatar_url: string;
          created_at: string;
          email: string;
          id: string;
          last_gift_date: string;
          location: string;
          ministry_assignment_id: string;
          name: string;
          notes: string;
          organization: string;
          phone: string;
          profile_id: string;
          ready: boolean;
          status: string;
          tags: string[];
          tenant_id: string;
          title: string;
          total_given: number;
          type: string;
          updated_at: string;
        }[];
      };
      crm_donors_list: {
        Args: { p_tenant_id: string };
        Returns: {
          avatar_url: string;
          created_at: string;
          email: string;
          id: string;
          last_gift_date: string;
          location: string;
          ministry_assignment_id: string;
          missionary_id: string;
          name: string;
          notes: string;
          organization: string;
          phone: string;
          profile_id: string;
          status: string;
          tags: string[];
          tenant_id: string;
          title: string;
          total_given: number;
          type: string;
          updated_at: string;
        }[];
      };
      crm_duplicate_pair: {
        Args: { p_pair_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      crm_duplicate_pair_visible: {
        Args: { p_pair_id: string | null };
        Returns: boolean;
      };
      crm_duplicate_pairs: {
        Args: {
          p_after_created_at?: string | null;
          p_after_id?: string | null;
          p_after_rank?: number | null;
          p_confidence?: string[] | null;
          p_donor_id?: string | null;
          p_kinds?: string[] | null;
          p_limit?: number | null;
          p_tenant_id: string;
        };
        Returns: {
          confidence: string;
          confidence_rank: number;
          found_at: string;
          left_display_name: string;
          left_donor_id: string;
          left_org_type: string;
          left_party_id: string;
          left_party_kind: string;
          pair_id: string;
          right_display_name: string;
          right_donor_id: string;
          right_org_type: string;
          right_party_id: string;
          right_party_kind: string;
          signals: Json;
        }[];
      };
      crm_duplicate_scans_due: {
        Args: { p_limit: number | null };
        Returns: {
          scan_id: string;
        }[];
      };
      crm_notes_page: {
        Args: {
          p_descending: boolean | null;
          p_limit: number | null;
          p_offset: number | null;
          p_search: string | null;
          p_sort: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      crm_party_facets: {
        Args: {
          p_kind: string | null;
          p_org_type: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      crm_party_rows: {
        Args: {
          p_join_touch?: boolean | null;
          p_tenant_id: string;
          p_term?: string | null;
        };
        Returns: {
          contact_count: number;
          created_at: string;
          display_name: string;
          donor_id: string;
          email: string;
          has_login: boolean;
          household_name: string;
          household_party_id: string;
          is_worker: boolean;
          last_touch_at: string;
          lifecycle_status: string;
          location: string;
          member_count: number;
          org_type: string;
          party_id: string;
          party_kind: string;
          phone: string;
          tags: string[];
          tenant_id: string;
          worker_id: string;
        }[];
      };
      crm_relationship_list: {
        Args: {
          p_after_key?: string | null;
          p_after_value?: string | null;
          p_descending?: boolean | null;
          p_limit?: number | null;
          p_party_id?: string | null;
          p_sort?: string | null;
          p_state?: string | null;
          p_tenant_id: string;
          p_term?: string | null;
          p_type_keys?: string[] | null;
        };
        Returns: {
          edge_key: string;
          ended_at: string;
          from_kind: string;
          from_name: string;
          from_org_type: string;
          from_party_id: string;
          inverse_label: string;
          is_primary: boolean;
          policy_id: string;
          provenance: string;
          relationship_role: string;
          started_at: string;
          tenant_id: string;
          to_kind: string;
          to_name: string;
          to_org_type: string;
          to_party_id: string;
          type_key: string;
          type_label: string;
        }[];
      };
      crm_relationships_page: {
        Args: {
          p_descending: boolean | null;
          p_domains: string[] | null;
          p_limit: number | null;
          p_now: string | null;
          p_offset: number | null;
          p_search: string | null;
          p_sort: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      crm_task_rows: {
        Args: { p_tenant_id: string; p_term?: string | null };
        Returns: {
          assigned_to_me: boolean;
          created_at: string;
          due_at: string;
          first_seen_at: string;
          is_assigned: boolean;
          issue_type: string;
          last_seen_at: string;
          status: string;
          summary: string;
          summary_sort: string;
          task_id: string;
          tenant_id: string;
          updated_at: string;
          urgency: string;
          urgency_rank: number;
        }[];
      };
      current_assignment_legal_entities: {
        Args: Record<PropertyKey, never>;
        Returns: string[];
      };
      current_tenant_shell: {
        Args: Record<PropertyKey, never>;
        Returns: {
          id: string;
          name: string;
          slug: string;
        }[];
      };
      current_user_assignments: {
        Args: Record<PropertyKey, never>;
        Returns: {
          id: string;
          is_tenant_admin: boolean;
          role: string;
          staff_role: string;
          tenant_id: string;
          updated_at: string;
          user_id: string;
        }[];
      };
      current_user_in_suspended_organization: {
        Args: { p_role: string | null };
        Returns: boolean;
      };
      current_user_memberships: {
        Args: { target_tenant: string };
        Returns: {
          is_active: boolean;
          is_tenant_admin: boolean;
          role: string;
          staff_role: string;
          tenant_id: string;
        }[];
      };
      current_user_never_staff: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      current_user_organizations: {
        Args: Record<PropertyKey, never>;
        Returns: {
          name: string;
          tenant_id: string;
        }[];
      };
      current_user_suspended_donor_assignments: {
        Args: Record<PropertyKey, never>;
        Returns: {
          id: string;
          is_tenant_admin: boolean;
          role: string;
          staff_role: string;
          tenant_id: string;
          updated_at: string;
          user_id: string;
        }[];
      };
      decide_accounting_donor_terms: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_donor_restriction: string | null;
          p_ends_by?: string | null;
          p_ends_on?: string | null;
          p_expected_version: number | null;
          p_fund_id: string | null;
          p_held_as: string | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_support_condition: string | null;
          p_tenant_id: string;
          p_terms_key: string | null;
        };
        Returns: Json;
      };
      decide_accounting_placed_gifts: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_donor_restriction: string | null;
          p_ends_by?: string | null;
          p_ends_on?: string | null;
          p_fund_id: string | null;
          p_held_as: string | null;
          p_legal_entity_id: string | null;
          p_lines: Json | null;
          p_reason: string | null;
          p_support_condition: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      decide_contribution_change_request: {
        Args: {
          p_confirmed: boolean | null;
          p_decision: string | null;
          p_reason: string | null;
          p_request_id: string | null;
        };
        Returns: Json;
      };
      decide_eve_policy_approval: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_approval_id: string | null;
          p_approved: boolean | null;
          p_audit_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      decide_eve_policy_approval_for_session: {
        Args: {
          p_approval_id: string | null;
          p_approved: boolean | null;
          p_audit_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      decide_expense_claim: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_disposition: string | null;
          p_note: string | null;
          p_submission_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      decide_follower_request: {
        Args: {
          p_access_level?: string | null;
          p_operation: string | null;
          p_request_id: string | null;
          p_status?: string | null;
          p_tenant_id: string;
        };
        Returns: {
          access_level: string;
          created_at: string;
          donor_avatar_url: string;
          donor_giving_preferences: Json;
          donor_id: string;
          donor_is_restricted_party: boolean;
          donor_name: string;
          donor_named_to_worker: boolean;
          id: string;
          status: string;
          updated_at: string;
        }[];
      };
      decide_import_review_rows: {
        Args: {
          p_actor_user_id: string | null;
          p_choice: string | null;
          p_import_id: string | null;
          p_membership_id: string | null;
          p_operation_id: string | null;
          p_plan_revision: number | null;
          p_reason_code: string | null;
          p_rows: Json | null;
          p_seen_decision: number | null;
          p_skip_changed: boolean | null;
        };
        Returns: Json;
      };
      decide_reviewed_gift_change: {
        Args: {
          p_confirmed: boolean | null;
          p_decision: string | null;
          p_reason: string | null;
          p_request_id: string | null;
          p_reviewed_version: string | null;
        };
        Returns: Json;
      };
      declare_media_finalize: {
        Args: {
          p_asset_id: string | null;
          p_byte_size: number | null;
          p_content_hash: string | null;
          p_height: number | null;
          p_master_key: string | null;
          p_mime_type: string | null;
          p_now?: string | null;
          p_tenant_id: string;
          p_variants: Json | null;
          p_width: number | null;
        };
        Returns: Json;
      };
      decrement_post_comment_count: {
        Args: { post_id: string | null };
        Returns: undefined;
      };
      deductibility_defaults: { Args: { p_tenant_id: string }; Returns: Json };
      defer_eve_notification_attempt: {
        Args: {
          p_delay_seconds: number | null;
          p_lease_token: string | null;
          p_notification_id: string | null;
          p_provider_response_class: string | null;
        };
        Returns: Json;
      };
      defer_payment_event: {
        Args: { p_attempt: number | null; p_event_id: string | null };
        Returns: Json;
      };
      delete_admin_location: {
        Args: { p_location_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      delete_admin_post_comment_thread: {
        Args: {
          p_comment_id: string | null;
          p_ip_address: string | null;
          p_tenant_id: string;
          p_user_agent: string | null;
        };
        Returns: Json;
      };
      delete_crm_table_named_view: {
        Args: {
          p_next_default_view_id: string | null;
          p_table_id: string | null;
          p_tenant_id: string;
          p_view_id: string | null;
        };
        Returns: Json;
      };
      delete_email_template: {
        Args: { p_template_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      delete_eve_admin_memory: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_entry_id: string | null;
          p_expected_version: number | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_tenant_id: string;
        };
        Returns: number;
      };
      delete_eve_admin_memory_entry: {
        Args: {
          p_audit_id: string | null;
          p_entry_id: string | null;
          p_expected_version: number | null;
          p_tenant_id: string;
        };
        Returns: number;
      };
      delete_expired_check_in_drafts: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      delete_import_sweep_artifact: {
        Args: {
          p_artifact_id: string | null;
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_piece: number | null;
          p_source: string | null;
        };
        Returns: Json;
      };
      delete_media_asset: {
        Args: { p_asset_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      delete_own_ministry_update: {
        Args: {
          p_ip_address?: string | null;
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_agent?: string | null;
        };
        Returns: string;
      };
      designate_first_home: {
        Args: {
          p_host: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      designate_home: {
        Args: { p_host: string | null; p_tenant_id: string };
        Returns: Json;
      };
      disable_workspace_guide: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_release_number: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      discard_backfilled_donor_avatar: {
        Args: {
          p_asset_id: string | null;
          p_donor_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      discard_data_import: {
        Args: {
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      discard_file: {
        Args: { p_file_id: string | null; p_reason: string | null };
        Returns: Json;
      };
      disconnect_tenant_email_after_review: {
        Args: { p_impact: Json | null; p_tenant_id: string };
        Returns: Json;
      };
      disconnect_tenant_email_settings: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      donor_account_addresses: {
        Args: { p_email: string | null };
        Returns: {
          email: string;
          host: string;
          membership_id: string;
          tenant_id: string;
          user_id: string;
        }[];
      };
      donor_account_label: { Args: { p_tenant_id: string }; Returns: string };
      donor_annual_activity: {
        Args: { p_year: number | null };
        Returns: {
          donor_email: string;
          donor_name: string;
          gift_count: number;
          gifts: Json;
          page_number: number;
        }[];
      };
      donor_fund_label: {
        Args: {
          f: Omit<
            Database["public"]["Tables"]["funds"]["Row"],
            Database["public"]["Tables"]["funds"]["ComputedFields"]
          > | null;
        };
        Returns: string;
      };
      donor_is_restricted_party: {
        Args: {
          p_donor: Omit<
            Database["public"]["Tables"]["donors"]["Row"],
            Database["public"]["Tables"]["donors"]["ComputedFields"]
          > | null;
        };
        Returns: boolean;
      };
      donor_live_recurring_commitments: {
        Args: { p_limit?: number | null; p_tenant: string };
        Returns: Json;
      };
      donor_own_avatar_state: {
        Args: Record<PropertyKey, never>;
        Returns: {
          asset_id: string;
          state: string;
        }[];
      };
      donor_own_donations: {
        Args: { p_limit?: number | null; p_offset?: number | null };
        Returns: Json;
      };
      donor_own_feed_context: {
        Args: Record<PropertyKey, never>;
        Returns: {
          donor_id: string;
        }[];
      };
      donor_own_gift_page: {
        Args: { p_after?: string | null; p_limit?: number | null };
        Returns: {
          donation: Json;
          gift_key: string;
          intakes_complete: boolean;
          posted_lines: Json;
        }[];
      };
      donor_own_giving_years: {
        Args: Record<PropertyKey, never>;
        Returns: {
          giving_year: number;
        }[];
      };
      donor_own_lifetime: {
        Args: Record<PropertyKey, never>;
        Returns: {
          gift_count: number;
          given_cents: number;
        }[];
      };
      donor_own_news_opt_out: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      donor_own_pledges: { Args: { p_limit?: number | null }; Returns: Json };
      donor_own_receipt_file_download: {
        Args: { p_posted_gift_id: string | null };
        Returns: {
          byte_size: number;
          expected_projection_digests: string[];
          facts_id: string;
          facts_version: number;
          file_state: string;
          pending_reason: string;
          receipt_number: number;
          requires_projection_check: boolean;
          sha256: string;
          storage_key: string;
        }[];
      };
      donor_own_receipt_file_projections: {
        Args: { p_posted_gift_ids: string[] | null };
        Returns: {
          claimed_at: string;
          facts_id: string;
          facts_version: number;
          file_state: string;
          file_status: string;
          pending_reason: string;
          posted_gift_id: string;
          receipt_file_reissue_pending: boolean;
          template_version: number;
        }[];
      };
      donor_own_receipt_file_states: {
        Args: { p_posted_gift_ids: string[] | null };
        Returns: {
          claimed_at: string;
          facts_id: string;
          facts_version: number;
          posted_gift_id: string;
          receipt_file_reissue_pending: boolean;
          status: string;
          template_version: number;
        }[];
      };
      donor_own_record: {
        Args: Record<PropertyKey, never>;
        Returns: {
          address: Json;
          avatar_url: string;
          default_update_frequency: string;
          do_not_contact: boolean;
          do_not_email: boolean;
          email: string;
          first_gift_date: string;
          frequency: string;
          gift_count: number;
          giving_preferences: Json;
          has_active_pledge: boolean;
          id: string;
          joined_date: string;
          last_gift_amount: number;
          last_gift_date: string;
          location: string;
          mobile: string;
          name: string;
          phone: string;
          preferred_contact: string;
          preferred_language: string;
          receipt_email_frequency: string;
          status: string;
          stripe_customer_configured: boolean;
          tenant_id: string;
          total_given: number;
        }[];
      };
      donor_own_refund_entry_count: {
        Args: { p_posted_gift_ids: string[] | null };
        Returns: number;
      };
      donor_party_for_insert: {
        Args: {
          p_email: string | null;
          p_name: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      donor_portal_gift_page: {
        Args: {
          p_after: string | null;
          p_donor_id: string | null;
          p_limit: number | null;
          p_login_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          donation: Json;
          gift_key: string;
          intakes_complete: boolean;
          posted_lines: Json;
        }[];
      };
      donor_portal_login_lifetime: {
        Args: {
          p_donor_id: string | null;
          p_login_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          gift_count: number;
          given_cents: number;
        }[];
      };
      donor_recurring_commitments: {
        Args: { p_limit?: number | null; p_tenant: string };
        Returns: Json;
      };
      donor_worker_label: {
        Args: {
          m: Omit<
            Database["public"]["Tables"]["missionaries"]["Row"],
            Database["public"]["Tables"]["missionaries"]["ComputedFields"]
          > | null;
        };
        Returns: string;
      };
      due_eve_launch_canaries: {
        Args: { p_limit: number | null };
        Returns: {
          id: string;
          tenant_id: string;
        }[];
      };
      due_eve_notification_records: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      due_field_account_gifts: {
        Args: { p_limit: number | null };
        Returns: {
          gift_id: string;
        }[];
      };
      due_file_cleanup: {
        Args: { p_limit: number | null };
        Returns: {
          file_id: string;
          task: string;
        }[];
      };
      duplicate_email_template: {
        Args: {
          p_binding: Json | null;
          p_expected_version: number | null;
          p_template_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      edit_import_problem_rows: {
        Args: {
          p_action: string | null;
          p_actor_user_id: string | null;
          p_changes: Json | null;
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_membership_id: string | null;
          p_operation_id: string | null;
          p_plan_revision: number | null;
        };
        Returns: Json;
      };
      end_agent_connection: {
        Args: { p_connection_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      end_agent_connection_by_token: {
        Args: { p_client_id: string | null; p_digest: string | null };
        Returns: Json;
      };
      end_crm_household_member: {
        Args: {
          p_ended_at?: string | null;
          p_membership_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      end_crm_organization_contact: {
        Args: {
          p_contact_id: string | null;
          p_ended_at?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      end_data_import: {
        Args: {
          p_import_id: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
          p_wish: string | null;
        };
        Returns: Json;
      };
      end_program_connections: {
        Args: { p_client_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      end_sealed_care_emergency: {
        Args: { p_emergency_id: string | null };
        Returns: Json;
      };
      end_unsent_protected_link: {
        Args: { p_selector: string | null; p_verifier_digest: string | null };
        Returns: Json;
      };
      ended_payment_comparison: {
        Args: { p_binding_id: string | null; p_reply?: Json | null };
        Returns: Json;
      };
      engage_eve_emergency_off: {
        Args: {
          p_expected_state_version: number | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      enqueue_eve_notification_record: {
        Args: {
          p_channel: string | null;
          p_dedupe_key: string | null;
          p_delivery_seconds: number | null;
          p_destination_class: string | null;
          p_envelope: Json | null;
          p_finding_id: string | null;
          p_idempotency_key: string | null;
          p_recipient_profile_id: string | null;
        };
        Returns: Json;
      };
      ensure_contribution_approval_sla_notifications: {
        Args: {
          p_correction_request_id: string | null;
          p_notifications: Json | null;
          p_payload?: Json | null;
          p_sla_field: string | null;
          p_sla_timestamp: string | null;
          p_tenant_id: string;
        };
        Returns: {
          notifications_created: number;
          stamped: boolean;
        }[];
      };
      ensure_eve_notification_channels: {
        Args: { p_finding_id: string | null };
        Returns: Json;
      };
      evaluate_eve_model_policy_draft: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_eval_status: string | null;
          p_eval_summary: Json | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_policy_hash: string | null;
          p_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      evaluate_eve_model_policy_draft_for_session: {
        Args: {
          p_audit_id: string | null;
          p_eval_status: string | null;
          p_eval_summary: Json | null;
          p_policy_hash: string | null;
          p_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      exchange_agent_code: {
        Args: {
          p_access_digest: string | null;
          p_address: string | null;
          p_challenge: string | null;
          p_client_id: string | null;
          p_code_digest: string | null;
          p_redirect_uri: string | null;
          p_refresh_digest: string | null;
        };
        Returns: Json;
      };
      exchange_agent_refresh: {
        Args: {
          p_access_digest: string | null;
          p_address: string | null;
          p_client_id: string | null;
          p_new_refresh_digest: string | null;
          p_refresh_digest: string | null;
        };
        Returns: Json;
      };
      expire_eve_audit_event: {
        Args: { p_audit_event_id: string | null };
        Returns: Json;
      };
      expire_eve_launch_canaries: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      expire_eve_launch_canary: {
        Args: { p_launch_id: string | null };
        Returns: Json;
      };
      expire_eve_launch_manifest: {
        Args: { p_manifest_id: string | null };
        Returns: Json;
      };
      expire_eve_notification_record: {
        Args: { p_notification_id: string | null };
        Returns: Json;
      };
      expire_eve_run_summary: {
        Args: { p_run_summary_id: string | null };
        Returns: Json;
      };
      expire_eve_unowned_retention_records: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      expire_held_import_rows: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_limit: number | null;
        };
        Returns: Json;
      };
      expire_support_mail: {
        Args: { p_limit: number | null };
        Returns: number;
      };
      expired_eve_launch_manifests: {
        Args: { p_limit: number | null };
        Returns: {
          id: string;
          tenant_id: string;
        }[];
      };
      expired_eve_notification_records: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      expired_eve_replay_artifacts: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      expired_eve_retention_records: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      extend_link_issuance_lease: {
        Args: {
          p_account: string | null;
          p_seconds: number | null;
          p_token: string | null;
        };
        Returns: boolean;
      };
      fail_abandoned_media_uploads: {
        Args: {
          p_disposable_tenant_id?: string | null;
          p_fencing_token: string | null;
          p_limit?: number | null;
        };
        Returns: Json;
      };
      feed_post_authors: {
        Args: { p_post_ids: string[] | null };
        Returns: {
          author_id: string;
          post_author_photo: string;
          post_author_public_name: string;
          post_id: string;
        }[];
      };
      file_crm_duplicates: {
        Args: {
          p_acting_profile_id: string | null;
          p_expected_tenant_id: string;
          p_import_id: string | null;
          p_rows: Json | null;
        };
        Returns: Json;
      };
      finalize_contribution_refund_attempt_locked: {
        Args: {
          p_expected_updated_at: string | null;
          p_holder_context?: Json | null;
          p_idempotency_key: string | null;
          p_provider_outcome: Json | null;
          p_provider_reference_id?: string | null;
          p_recovered?: boolean | null;
          p_tenant_id: string;
        };
        Returns: {
          applied: boolean;
          claimed_at: string;
          correction_id: string;
          created_at: string;
          donation_id: string;
          finalized_at: string;
          id: string;
          idempotency_key: string;
          provider_outcome: Json;
          provider_reference_id: string;
          reason: string;
          recovery_context: Json;
          requested_amount: number;
          state: string;
          tenant_id: string;
          updated_at: string;
        }[];
      };
      finalize_eve_replay_artifact_expiry: {
        Args: { p_artifact_id: string | null };
        Returns: Json;
      };
      find_crm_people: {
        Args: {
          p_expected_tenant_id: string;
          p_import_id: string | null;
          p_rows: Json | null;
        };
        Returns: Json;
      };
      finish_address_change: {
        Args: {
          p_applied: boolean | null;
          p_kind: string | null;
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_recipient_user_id: string | null;
          p_request_id: string | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      finish_data_import_plan: {
        Args: {
          p_import_id: string | null;
          p_operation_id: string | null;
          p_plan_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      finish_data_import_upload: {
        Args: {
          p_file_sha256: string | null;
          p_generation: string | null;
          p_import_id: string | null;
          p_tenant_id: string;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      finish_eve_engineering_monitor_run_for_worker: {
        Args: {
          p_completed_at: string | null;
          p_finding_count: number | null;
          p_reason: string | null;
          p_run_id: string | null;
          p_status: string | null;
        };
        Returns: boolean;
      };
      finish_file_removal: {
        Args: {
          p_attempt: number | null;
          p_file_id: string | null;
          p_problem: string | null;
        };
        Returns: Json;
      };
      finish_import_file_read: {
        Args: {
          p_column_ends: Json | null;
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_formula_cells?: number | null;
          p_header_reads: Json | null;
          p_row_count: number | null;
          p_samples: Json | null;
          p_separator: string | null;
          p_sheet?: number | null;
          p_sheets?: Json | null;
          p_text_encoding: string | null;
        };
        Returns: Json;
      };
      finish_import_plan: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      finish_import_sweep: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      finish_media_purge_run: {
        Args: {
          p_counts?: Json | null;
          p_failure_code?: string | null;
          p_fencing_token: string | null;
          p_status: string | null;
        };
        Returns: Json;
      };
      fulfil_site_publish: {
        Args: {
          p_content_digest: string | null;
          p_intent_id: string | null;
          p_navigation_body: Json | null;
          p_navigation_doc_id: string | null;
          p_navigation_referenced_fund_ids?: string[] | null;
          p_navigation_referenced_page_paths?: string[] | null;
          p_navigation_referenced_worker_ids?: string[] | null;
          p_navigation_updated_at: string | null;
          p_page_body: Json | null;
          p_page_doc_id: string | null;
          p_page_media_asset_ids: string[] | null;
          p_page_referenced_fund_ids: string[] | null;
          p_page_referenced_page_paths?: string[] | null;
          p_page_referenced_worker_ids: string[] | null;
          p_page_slug: string | null;
          p_page_version_id: string | null;
          p_page_version_updated_at?: string | null;
        };
        Returns: Json;
      };
      fund_names_to_review: {
        Args: Record<PropertyKey, never>;
        Returns: {
          assignment_ids: string[];
          fund_code: string;
          fund_id: string;
          fund_name: string;
          in_name: boolean;
          in_public_note: boolean;
          is_active: boolean;
          public_visibility: string;
        }[];
      };
      get_user_post_interactions: {
        Args: { p_post_ids: string[] | null; p_user_id: string | null };
        Returns: {
          post_id: string;
          user_fired: boolean;
          user_liked: boolean;
          user_prayed: boolean;
        }[];
      };
      gift_deductibility_inputs: {
        Args: { p_donation_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      gift_receipt_file_claim:
        | { Args: { p_limit: number | null }; Returns: Json }
        | {
            Args: { p_limit: number | null; p_max_template: number | null };
            Returns: Json;
          }
        | {
            Args: {
              p_claimed: string[] | null;
              p_limit: number | null;
              p_max_template: number | null;
            };
            Returns: Json;
          };
      gift_receipt_file_fail: {
        Args: {
          p_claim_token: string | null;
          p_file_id: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      gift_receipt_file_finish: {
        Args: {
          p_byte_size: number | null;
          p_claim_token: string | null;
          p_file_id: string | null;
          p_sha256: string | null;
        };
        Returns: Json;
      };
      gift_receipt_file_hold: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      give_up_import: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_held_token: number | null;
        };
        Returns: Json;
      };
      grant_eve_launch_permission: {
        Args: {
          p_enabled: boolean | null;
          p_permission: string | null;
          p_profile_id: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      halt_imports_kind: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_revision: number | null;
          p_monitor_id: string | null;
          p_target: string | null;
        };
        Returns: Json;
      };
      hard_close_accounting_period: {
        Args: {
          p_attestation: Json | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_period_start: string | null;
          p_reason: string | null;
          p_tenant_id: string;
          p_view_sha256: string | null;
        };
        Returns: Json;
      };
      has_eve_policy_permission: {
        Args: {
          p_actor_role: string | null;
          p_permission: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      import_accounting_journals: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_request: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      import_bank_statement: {
        Args: {
          p_accepts_changes: boolean | null;
          p_bank_account_id: string | null;
          p_command_id: string | null;
          p_comparison_sha256: string | null;
          p_correlation_id: string | null;
          p_file_byte_size: number | null;
          p_file_id: string | null;
          p_file_sha256: string | null;
          p_left_out: number[] | null;
          p_legal_entity_id: string | null;
          p_reading: Json | null;
          p_replaces_statement_id: string | null;
          p_rows: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      import_sweep_cadences: {
        Args: Record<PropertyKey, never>;
        Returns: {
          cadence: string;
          lasts: string;
        }[];
      };
      imports_sweep_settings: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      imports_switches: { Args: { p_tenant_id: string }; Returns: Json };
      inbound_email_answered_inbox: {
        Args: {
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
        };
        Returns: string;
      };
      inbound_email_dispatch_state: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
        };
        Returns: Json;
      };
      inbound_email_ensure_routing_review: {
        Args: {
          p_candidate_inbox_ids: string[] | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      inbound_email_link_support_message: {
        Args: {
          p_conversation_id: string | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
          p_support_message_id: string | null;
        };
        Returns: Json;
      };
      inbound_email_record_attachments: {
        Args: {
          p_attempts: number | null;
          p_count: number | null;
          p_error: string | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
          p_status: string | null;
        };
        Returns: Json;
      };
      inbound_email_record_body: {
        Args: {
          p_attempts: number | null;
          p_error: string | null;
          p_expected_tenant_id: string;
          p_in_reply_to_header: string | null;
          p_inbound_email_id: string | null;
          p_message_id_header: string | null;
          p_parsed_html: string | null;
          p_parsed_text: string | null;
          p_references_headers: string[] | null;
          p_status: string | null;
        };
        Returns: Json;
      };
      inbound_email_record_dispatch_body: {
        Args: {
          p_attempts: number | null;
          p_dispatch_request_id: string | null;
          p_error: string | null;
          p_expected_tenant_id: string;
          p_in_reply_to_header: string | null;
          p_inbound_email_id: string | null;
          p_message_id_header: string | null;
          p_parsed_html: string | null;
          p_parsed_text: string | null;
          p_references_headers: string[] | null;
          p_status: string | null;
        };
        Returns: Json;
      };
      inbound_email_record_dispatch_reply_body: {
        Args: {
          p_attempts: number | null;
          p_dispatch_request_id: string | null;
          p_error: string | null;
          p_expected_tenant_id: string;
          p_in_reply_to_header: string | null;
          p_inbound_email_id: string | null;
          p_message_id_header: string | null;
          p_parsed_html: string | null;
          p_parsed_text: string | null;
          p_references_headers: string[] | null;
          p_reply_to: string[] | null;
          p_status: string | null;
        };
        Returns: Json;
      };
      inbound_email_record_reply_to: {
        Args: {
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
          p_reply_to: string[] | null;
        };
        Returns: Json;
      };
      inbound_email_record_routing_failure: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
        };
        Returns: Json;
      };
      inbound_email_release_dispatch: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
        };
        Returns: Json;
      };
      inbound_email_review_dispatch: {
        Args: {
          p_candidate_inbox_ids: string[] | null;
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      inbound_email_route_dispatch: {
        Args: {
          p_bcc_addresses: string[] | null;
          p_body_html: string | null;
          p_body_text: string | null;
          p_cc_addresses: string[] | null;
          p_check_saved_route?: boolean | null;
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_from_address: string | null;
          p_from_name: string | null;
          p_in_reply_to_header: string | null;
          p_inbound_email_id: string | null;
          p_inbox_id: string | null;
          p_message_id_header: string | null;
          p_received_at: string | null;
          p_references_headers: string[] | null;
          p_subject: string | null;
          p_to_addresses: string[] | null;
        };
        Returns: Json;
      };
      inbound_email_route_to_support_hub: {
        Args: {
          p_bcc_addresses: string[] | null;
          p_body_html: string | null;
          p_body_text: string | null;
          p_cc_addresses: string[] | null;
          p_expected_tenant_id: string;
          p_from_address: string | null;
          p_from_name: string | null;
          p_in_reply_to_header: string | null;
          p_inbound_email_id: string | null;
          p_inbox_id: string | null;
          p_message_id_header: string | null;
          p_received_at: string | null;
          p_references_headers: string[] | null;
          p_subject: string | null;
          p_to_addresses: string[] | null;
        };
        Returns: Json;
      };
      invite_member: {
        Args: {
          p_email: string | null;
          p_is_tenant_admin: boolean | null;
          p_reason: string | null;
          p_role: string | null;
          p_staff_role: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      invite_worker: {
        Args: {
          p_display_name: string | null;
          p_email: string | null;
          p_legal_entity_id: string | null;
          p_legal_name: string | null;
          p_party_id: string | null;
          p_precise_location: string | null;
          p_real_country: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      is_eve_launch_safe_text: {
        Args: { p_value: string | null };
        Returns: boolean;
      };
      issue_account_claim_after_link: {
        Args: {
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_recipient_user_id: string | null;
          p_selector: string | null;
          p_token_sha256: string | null;
        };
        Returns: Json;
      };
      issue_account_claim_link: {
        Args: {
          p_sealed_credential: string | null;
          p_selector: string | null;
          p_site_id: string | null;
          p_token_sha256: string | null;
          p_user_id: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      issue_account_claim_token: {
        Args: { p_claim_id: string | null; p_token_sha256: string | null };
        Returns: Json;
      };
      issue_address_change: {
        Args: {
          p_current_email: string | null;
          p_current_sealed: string | null;
          p_current_selector: string | null;
          p_current_verifier_digest: string | null;
          p_deliver_new: boolean | null;
          p_expected_epoch: number | null;
          p_lifetime_seconds: number | null;
          p_membership_id: string | null;
          p_new_email: string | null;
          p_new_sealed: string | null;
          p_new_selector: string | null;
          p_new_verifier_digest: string | null;
          p_surface: string | null;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      issue_admin_invitation: {
        Args: {
          p_email: string | null;
          p_reason: string | null;
          p_staff_role: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      issue_domain_check_start: {
        Args: Record<PropertyKey, never>;
        Returns: string;
      };
      issue_import_upload: {
        Args: { p_request_id: string | null; p_source: string | null };
        Returns: Json;
      };
      issue_invitation_link: {
        Args: {
          p_invitation_selector: string | null;
          p_lifetime_seconds: number | null;
          p_recipient_email: string | null;
          p_recipient_user_id: string | null;
          p_sealed_credential: string | null;
          p_selector: string | null;
          p_surface: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      issue_membership_protected_link: {
        Args: {
          p_kind: string | null;
          p_lifetime_seconds: number | null;
          p_membership_id: string | null;
          p_recipient_email: string | null;
          p_recipient_user_id: string | null;
          p_sealed_credential: string | null;
          p_selector: string | null;
          p_surface: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      issue_operator_handoff: {
        Args: {
          p_digest: string | null;
          p_email: string | null;
          p_invite_digest: string | null;
          p_kind: string | null;
          p_sealed: string | null;
          p_selector: string | null;
          p_target_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      issue_recurring_proof_link: {
        Args: {
          p_expected_tenant_id: string;
          p_group_id: string | null;
          p_sealed_credential: string | null;
          p_selector: string | null;
          p_token_sha256: string | null;
          p_user_id: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      issue_registration_link: {
        Args: {
          p_lifetime_seconds: number | null;
          p_recipient_email: string | null;
          p_recipient_user_id: string | null;
          p_sealed_credential: string | null;
          p_selector: string | null;
          p_site_id: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      issue_reply_mailbox_check: {
        Args: {
          p_check_id: string | null;
          p_code_digest: string | null;
          p_expected_tenant_id: string;
          p_frozen: Json | null;
          p_key_id: string | null;
        };
        Returns: Json;
      };
      issue_reply_route_check: {
        Args: {
          p_check_id: string | null;
          p_expected_tenant_id: string;
          p_frozen: Json | null;
        };
        Returns: Json;
      };
      issue_sign_in: {
        Args: {
          p_code_digest: string | null;
          p_email: string | null;
          p_expected_tenant_id: string;
          p_lifetime_seconds: number | null;
          p_selector: string | null;
          p_sender_id: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      issue_site_protected_link: {
        Args: {
          p_kind: string | null;
          p_lifetime_seconds: number | null;
          p_recipient_email: string | null;
          p_recipient_user_id: string | null;
          p_sealed_credential: string | null;
          p_selector: string | null;
          p_site_id: string | null;
          p_surface: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      keep_opening_file: {
        Args: {
          p_correlation_id: string | null;
          p_file_id: string | null;
          p_label: string | null;
          p_legal_entity_id: string | null;
          p_shows: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      leave_out_held_import_row: {
        Args: {
          p_actor_user_id: string | null;
          p_import_id: string | null;
          p_membership_id: string | null;
          p_operation_id: string | null;
          p_plan_revision: number | null;
          p_record_id: string | null;
          p_row_number: number | null;
        };
        Returns: Json;
      };
      let_in_older_support_mail: {
        Args: {
          p_count: number | null;
          p_expected_revision: number | null;
          p_request_id: string | null;
          p_setup_id: string | null;
          p_tenant_id: string;
          p_until: string | null;
        };
        Returns: Json;
      };
      lift_worker_restriction: {
        Args: {
          p_clear_do_not_publish: boolean | null;
          p_party_id: string | null;
          p_reason: string | null;
          p_security_level: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      line_based_gift_lines: {
        Args: { p_donation_ids: string[] | null; p_tenant_id: string };
        Returns: {
          amount: number;
          donation_id: string;
          fund_id: string;
          fund_name: string;
          is_fee_cover: boolean;
          line_number: number;
          missionary_id: string;
          worker_public_name: string;
        }[];
      };
      link_bank_ledger: {
        Args: {
          p_bank_account_id: string | null;
          p_chart_entry_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      link_names_giving_history: {
        Args: { p_selector: string | null };
        Returns: boolean;
      };
      link_payout_destination: {
        Args: {
          p_bank_account_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_destination_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_settlement_account_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      list_agent_connections: {
        Args: { p_agent_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      list_agents: {
        Args: {
          p_after_agent_id?: string | null;
          p_after_is_active?: boolean | null;
          p_after_made_at?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      list_due_eve_engineering_monitors: {
        Args: { p_limit: number | null; p_now: string | null };
        Returns: Json;
      };
      list_given_up_import_starts: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      list_import_legal_holds: { Args: { p_tenant_id: string }; Returns: Json };
      list_imports_source_namespaces: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      list_payment_legal_entities: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      list_public_organization_funds: {
        Args: { p_host: string | null };
        Returns: {
          id: string;
          name: string;
          public_note: string;
        }[];
      };
      log_care_activity: {
        Args: {
          p_content: string | null;
          p_personnel_id: string | null;
          p_type: string | null;
        };
        Returns: {
          id: string;
        }[];
      };
      login_address_at: {
        Args: { p_mailbox: string | null; p_tenant_id: string };
        Returns: string;
      };
      login_ids_at_address: {
        Args: { p_email: string | null };
        Returns: string[];
      };
      login_link_epoch: { Args: { p_user_id: string | null }; Returns: number };
      login_recovery_unused: {
        Args: { p_started_at: string | null; p_user_id: string | null };
        Returns: boolean;
      };
      mail_delivery_apply_event: {
        Args: { p_event: Json | null };
        Returns: Json;
      };
      mail_delivery_claim: {
        Args: {
          p_consent?: Json | null;
          p_id: string | null;
          p_refusal_message?: string | null;
          p_request_digest: string | null;
          p_take_up?: boolean | null;
          p_tenant_id: string;
          p_withhold?: string | null;
        };
        Returns: Json;
      };
      mail_delivery_claim_anchored: {
        Args: {
          p_consent: Json | null;
          p_expected_tenant_id: string;
          p_id: string | null;
          p_refusal_message: string | null;
          p_request_digest: string | null;
          p_source_id: string | null;
          p_take_up: boolean | null;
          p_withhold: string | null;
        };
        Returns: Json;
      };
      mail_delivery_defer_target_anchored: {
        Args: {
          p_expected_tenant_id: string;
          p_facts_id: string | null;
          p_reason: string | null;
          p_source_id: string | null;
        };
        Returns: Json;
      };
      mail_delivery_open: {
        Args: { p_request: Json | null; p_tenant_id: string };
        Returns: Json;
      };
      mail_delivery_open_anchored: {
        Args: {
          p_expected_tenant_id: string;
          p_request: Json | null;
          p_source_id: string | null;
        };
        Returns: Json;
      };
      mail_delivery_receipt_request_anchored: {
        Args: {
          p_dispatch_id: string | null;
          p_expected_tenant_id: string;
          p_failure_code: string | null;
          p_source_id: string | null;
        };
        Returns: Json;
      };
      mail_delivery_repair: {
        Args: {
          p_purpose: string | null;
          p_source_id: string | null;
          p_source_kind: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      mail_delivery_repair_anchored: {
        Args: {
          p_expected_tenant_id: string;
          p_gift_id: string | null;
          p_purpose: string | null;
          p_source_id: string | null;
        };
        Returns: Json;
      };
      mail_delivery_settle: {
        Args: {
          p_claimed_at?: string | null;
          p_error_code: string | null;
          p_error_message: string | null;
          p_id: string | null;
          p_message_id: string | null;
          p_outcome: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      mail_delivery_settle_anchored: {
        Args: {
          p_claimed_at: string | null;
          p_error_code: string | null;
          p_error_message: string | null;
          p_expected_tenant_id: string;
          p_id: string | null;
          p_message_id: string | null;
          p_outcome: string | null;
          p_source_id: string | null;
        };
        Returns: Json;
      };
      mail_delivery_sweep: {
        Args: {
          p_limit: number | null;
          p_purpose: string | null;
          p_source_kind: string | null;
        };
        Returns: Json;
      };
      mail_frozen_claim: {
        Args: {
          p_credential_sha256: string | null;
          p_environment: string | null;
          p_expected_tenant_id: string;
          p_id: string | null;
          p_key_ids: string[] | null;
        };
        Returns: Json;
      };
      mail_frozen_due: {
        Args: {
          p_environment: string | null;
          p_key_ids: string[] | null;
          p_limit: number | null;
          p_purpose: string | null;
          p_source_kind: string | null;
        };
        Returns: Json;
      };
      mail_frozen_settle: {
        Args: {
          p_answer: string | null;
          p_call: number | null;
          p_code: string | null;
          p_expected_tenant_id: string;
          p_id: string | null;
          p_message: string | null;
          p_message_id: string | null;
        };
        Returns: Json;
      };
      mail_frozen_settle_after: {
        Args: {
          p_answer: string | null;
          p_call: number | null;
          p_code: string | null;
          p_expected_tenant_id: string;
          p_id: string | null;
          p_message: string | null;
          p_message_id: string | null;
          p_retry_after_seconds: number | null;
        };
        Returns: Json;
      };
      mail_inbound_store: { Args: { p_message: Json | null }; Returns: Json };
      mail_link_source_id: {
        Args: { p_kind: string | null; p_selector: string | null };
        Returns: string;
      };
      mail_prepare_test_request: {
        Args: {
          p_expected_tenant_id: string;
          p_membership_id: string | null;
          p_request_id: string | null;
          p_settings_id: string | null;
        };
        Returns: Json;
      };
      mail_read_tenant_sender: { Args: { p_tenant_id: string }; Returns: Json };
      mail_read_test_sender: {
        Args: {
          p_actor_user_id: string | null;
          p_membership_id: string | null;
        };
        Returns: Json;
      };
      mail_receipt_clock: { Args: Record<PropertyKey, never>; Returns: string };
      mail_receipt_donation_refunded: {
        Args: { p_record_id: string | null };
        Returns: boolean;
      };
      mail_receiving_apply_event: {
        Args: {
          p_environment: string | null;
          p_event: Json | null;
          p_expected_tenant_id: string;
          p_secret_id: string | null;
        };
        Returns: Json;
      };
      mail_receiving_change: {
        Args: {
          p_actor_user_id: string | null;
          p_change: string | null;
          p_domain?: string | null;
          p_environment: string | null;
          p_impact?: Json | null;
          p_membership_id: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      mail_receiving_check_context: {
        Args: {
          p_actor_user_id: string | null;
          p_environment: string | null;
          p_membership_id: string | null;
        };
        Returns: Json;
      };
      mail_receiving_domain_context: {
        Args: {
          p_actor_user_id: string | null;
          p_environment: string | null;
          p_membership_id: string | null;
        };
        Returns: Json;
      };
      mail_receiving_door: {
        Args: { p_environment: string | null; p_route_id: string | null };
        Returns: Json;
      };
      mail_receiving_due: {
        Args: { p_environment: string | null; p_limit: number | null };
        Returns: Json;
      };
      mail_receiving_key_known: {
        Args: {
          p_actor_user_id: string | null;
          p_environment: string | null;
          p_fingerprint: string | null;
          p_membership_id: string | null;
        };
        Returns: string;
      };
      mail_receiving_key_refused: {
        Args: {
          p_asked_at: string | null;
          p_environment: string | null;
          p_expected_tenant_id: string;
          p_key_id: string | null;
          p_outcome: string | null;
        };
        Returns: boolean;
      };
      mail_receiving_note_lookup: {
        Args: {
          p_changed_at: string | null;
          p_expected_tenant_id: string;
          p_finished: boolean | null;
          p_generation: number | null;
          p_next_message: string | null;
        };
        Returns: Json;
      };
      mail_receiving_read_key: {
        Args: {
          p_environment: string | null;
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
        };
        Returns: Json;
      };
      mail_receiving_record_check: {
        Args: {
          p_actor_user_id: string | null;
          p_check: Json | null;
          p_environment: string | null;
          p_membership_id: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      mail_receiving_record_domain: {
        Args: {
          p_actor_user_id: string | null;
          p_check: Json | null;
          p_environment: string | null;
          p_membership_id: string | null;
        };
        Returns: Json;
      };
      mail_receiving_record_origin: {
        Args: {
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
          p_key_id: string | null;
          p_origin: Json | null;
        };
        Returns: Json;
      };
      mail_receiving_refused: {
        Args: { p_environment: string | null; p_route_id: string | null };
        Returns: undefined;
      };
      mail_receiving_reseal: {
        Args: {
          p_expected: string | null;
          p_id: string | null;
          p_key_id: string | null;
          p_sealed: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      mail_receiving_save_key: {
        Args: {
          p_actor_user_id: string | null;
          p_environment: string | null;
          p_key: Json | null;
          p_membership_id: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      mail_receiving_sealed: {
        Args: { p_after: string | null; p_limit: number | null };
        Returns: Json;
      };
      mail_receiving_status: {
        Args: {
          p_actor_user_id: string | null;
          p_environment: string | null;
          p_membership_id: string | null;
        };
        Returns: Json;
      };
      mail_receiving_store: {
        Args: {
          p_environment: string | null;
          p_expected_tenant_id: string;
          p_message: Json | null;
          p_secret_id: string | null;
        };
        Returns: Json;
      };
      mail_suppression_key: { Args: { raw: string | null }; Returns: string };
      make_agent: {
        Args: {
          p_agent_id: string | null;
          p_capabilities: string[] | null;
          p_expires_at: string | null;
          p_name: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      mark_tenant_email_settings_inbound_proven: {
        Args: {
          p_connection_verified_at: string | null;
          p_outcome: string | null;
          p_settings_id: string | null;
        };
        Returns: boolean;
      };
      member_care_directory_rows: {
        Args: {
          p_limit?: number | null;
          p_personnel_id?: string | null;
          p_tenant_id: string;
        };
        Returns: {
          avatar_url: string;
          birth_date: string;
          display_name: string;
          first_name: string;
          full_name: string;
          health_signals: Json;
          health_status: string;
          id: string;
          last_check_in: string;
          last_name: string;
          location: string;
          manual_attention: boolean;
          mission_field: string;
          region: string;
          timezone: string;
          total_count: number;
        }[];
      };
      mint_member_invitation: {
        Args: { p_attempt: number | null; p_dispatch_id: string | null };
        Returns: Json;
      };
      missionary_activities: {
        Args: {
          p_assignment_id: string | null;
          p_donor_ids: string[] | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          amount: number | null;
          created_at: string | null;
          date: string | null;
          description: string | null;
          donor_id: string | null;
          gift_type: string | null;
          id: string;
          note: string | null;
          status: string | null;
          tenant_id: string;
          title: string;
          type: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "donor_activities";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_activity_create: {
        Args: {
          p_assignment_id: string | null;
          p_date: string | null;
          p_donor_id: string | null;
          p_note: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
          p_title: string | null;
          p_type: string | null;
        };
        Returns: {
          amount: number | null;
          created_at: string | null;
          date: string | null;
          description: string | null;
          donor_id: string | null;
          gift_type: string | null;
          id: string;
          note: string | null;
          status: string | null;
          tenant_id: string;
          title: string;
          type: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "donor_activities";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_directory: {
        Args: {
          p_assignment_id: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          bio: string | null;
          birth_date: string | null;
          cover_url: string | null;
          created_at: string | null;
          current_funding: number | null;
          funding_goal: number | null;
          health_signals: NonNullable<Json>;
          health_status: string;
          id: string;
          import_batch_id: string | null;
          last_check_in: string | null;
          legal_entity_id: string;
          location: string | null;
          manual_attention: boolean;
          mission_field: string | null;
          party_id: string;
          phone: string | null;
          profile_id: string | null;
          region: string;
          social_links: Json | null;
          tagline: string | null;
          tenant_id: string;
          timezone: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionaries";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_follower_request_write: {
        Args: {
          p_access_level: string | null;
          p_assignment_id: string | null;
          p_id: string | null;
          p_operation: string | null;
          p_profile_id: string | null;
          p_status: string | null;
          p_tenant_id: string;
        };
        Returns: {
          access_level: string | null;
          created_at: string | null;
          donor_id: string | null;
          id: string;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          resolved_at: string | null;
          status: string | null;
          tenant_id: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "follower_requests";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_follower_requests: {
        Args: {
          p_assignment_id: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          access_level: string | null;
          created_at: string | null;
          donor_id: string | null;
          id: string;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          resolved_at: string | null;
          status: string | null;
          tenant_id: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "follower_requests";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_giving_summary: {
        Args: { p_month: string | null; p_since: string | null };
        Returns: Json;
      };
      missionary_monthly_support: {
        Args: { p_donor_ids?: string[] | null };
        Returns: Json;
      };
      missionary_named_partners: {
        Args: { p_donor_ids: string[] | null };
        Returns: {
          avatar_url: string;
          email: string;
          id: string;
          name: string;
        }[];
      };
      missionary_own_donor_activities: {
        Args: { p_donor_ids: string[] | null };
        Returns: {
          amount: number | null;
          created_at: string | null;
          date: string | null;
          description: string | null;
          donor_id: string | null;
          gift_type: string | null;
          id: string;
          note: string | null;
          status: string | null;
          tenant_id: string;
          title: string;
          type: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "donor_activities";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_own_follower_requests: {
        Args: Record<PropertyKey, never>;
        Returns: {
          access_level: string;
          created_at: string;
          donor_avatar_url: string;
          donor_giving_preferences: Json;
          donor_id: string;
          donor_is_restricted_party: boolean;
          donor_name: string;
          donor_named_to_worker: boolean;
          donor_total_given: number;
          id: string;
          status: string;
          updated_at: string;
        }[];
      };
      missionary_own_legacy_adjustments: {
        Args: { p_donation_ids: string[] | null };
        Returns: {
          created_at: string;
          donation_id: string;
          effective_values: Json;
          id: string;
          status: string;
        }[];
      };
      missionary_own_legacy_gifts: {
        Args: Record<PropertyKey, never>;
        Returns: {
          amount: number;
          created_at: string;
          currency: string;
          donation_type: string;
          donor_id: string;
          fund_id: string;
          gift_date: string;
          id: string;
          is_recurring: boolean;
          missionary_id: string;
          refund_amount: number;
          status: string;
          tenant_id: string;
        }[];
      };
      missionary_own_partners: {
        Args: {
          p_donor_ids?: string[] | null;
          p_limit?: number | null;
          p_offset?: number | null;
        };
        Returns: {
          address: Json;
          anniversary: string;
          avatar_url: string;
          birthday: string;
          created_at: string;
          donor_is_restricted_party: boolean;
          email: string;
          first_gift_date: string;
          frequency: string;
          gift_count: number;
          giving_preferences: Json;
          has_active_pledge: boolean;
          id: string;
          joined_date: string;
          last_gift_amount: number;
          last_gift_date: string;
          location: string;
          mobile: string;
          name: string;
          named_to_worker: boolean;
          notes: string;
          organization: string;
          phone: string;
          preferred_contact: string;
          score: number;
          spouse: string;
          status: string;
          tags: string[];
          tenant_id: string;
          title: string;
          total_given: number;
          type: string;
          updated_at: string;
          website: string;
          work_phone: string;
        }[];
      };
      missionary_own_pledge_rows: {
        Args: {
          p_active_only?: boolean | null;
          p_after_id?: string | null;
          p_donor_ids?: string[] | null;
          p_limit?: number | null;
        };
        Returns: {
          amount: number;
          created_at: string;
          currency: string;
          donor_id: string;
          end_date: string;
          frequency: string;
          id: string;
          is_current_commitment: boolean;
          missionary_id: string;
          next_payment_date: string;
          payments_completed: number;
          payments_remaining: number;
          start_date: string;
          status: string;
          total_expected: number;
          total_paid: number;
        }[];
      };
      missionary_own_record: {
        Args: {
          p_assignment_id: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          bio: string | null;
          birth_date: string | null;
          cover_url: string | null;
          created_at: string | null;
          current_funding: number | null;
          funding_goal: number | null;
          health_signals: NonNullable<Json>;
          health_status: string;
          id: string;
          import_batch_id: string | null;
          last_check_in: string | null;
          legal_entity_id: string;
          location: string | null;
          manual_attention: boolean;
          mission_field: string | null;
          party_id: string;
          phone: string | null;
          profile_id: string | null;
          region: string;
          social_links: Json | null;
          tagline: string | null;
          tenant_id: string;
          timezone: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionaries";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_own_record_write: {
        Args: {
          p_assignment_id: string | null;
          p_patch: Json | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          bio: string | null;
          birth_date: string | null;
          cover_url: string | null;
          created_at: string | null;
          current_funding: number | null;
          funding_goal: number | null;
          health_signals: NonNullable<Json>;
          health_status: string;
          id: string;
          import_batch_id: string | null;
          last_check_in: string | null;
          legal_entity_id: string;
          location: string | null;
          manual_attention: boolean;
          mission_field: string | null;
          party_id: string;
          phone: string | null;
          profile_id: string | null;
          region: string;
          social_links: Json | null;
          tagline: string | null;
          tenant_id: string;
          timezone: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionaries";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_own_tasks: {
        Args: Record<PropertyKey, never>;
        Returns: {
          completed_at: string;
          created_at: string;
          description: string;
          donor_avatar_url: string;
          donor_email: string;
          donor_giving_preferences: Json;
          donor_id: string;
          donor_is_restricted_party: boolean;
          donor_name: string;
          donor_named_to_worker: boolean;
          due_date: string;
          id: string;
          priority: string;
          sort_key: number;
          status: string;
          task_type: string;
          tenant_id: string;
          title: string;
          updated_at: string;
        }[];
      };
      missionary_own_workspace_record: {
        Args: Record<PropertyKey, never>;
        Returns: {
          bio: string;
          cover_url: string;
          created_at: string;
          current_funding: number;
          funding_goal: number;
          id: string;
          location: string;
          mission_field: string;
          phone: string;
          region: string;
          social_links: Json;
          tagline: string;
          tenant_id: string;
          timezone: string;
          updated_at: string;
          worker_public_name: string;
          worker_public_profile: Json;
        }[];
      };
      missionary_owned_tasks: {
        Args: {
          p_assignment_id: string | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          completed_at: string | null;
          created_at: string | null;
          deleted_at: string | null;
          description: string | null;
          donor_id: string | null;
          due_date: string | null;
          id: string;
          meaning_revision: number;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          priority: string | null;
          row_version: number;
          sort_key: number | null;
          status: string | null;
          task_type: string | null;
          tenant_id: string;
          title: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionary_tasks";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_partner_gifts: {
        Args: { p_donor_id: string | null };
        Returns: {
          amount_cents: number;
          currency: string;
          gift_date: string;
          gift_id: string;
          is_recurring: boolean;
        }[];
      };
      missionary_partner_kinds: {
        Args: { p_donor_ids: string[] | null };
        Returns: {
          donor_id: string;
          legal_name: string;
          org_type: string;
          party_kind: string;
        }[];
      };
      missionary_partners_with_gifts: {
        Args: { p_donor_ids: string[] | null };
        Returns: {
          donor_id: string;
        }[];
      };
      missionary_posted_effective_lines: {
        Args: { p_date_from?: string | null };
        Returns: {
          currency: string;
          donation_id: string;
          donor_id: string;
          effective_amount_cents: number;
          fee_cover_amount_cents: number;
          fund_id: string;
          gift_date: string;
          is_anonymous: boolean;
          legal_entity_id: string;
          missionary_id: string;
          posted_at: string;
          posted_gift_id: string;
          recorded_outside_asym: boolean;
          tenant_id: string;
        }[];
      };
      missionary_posted_gift_history: {
        Args: { p_date_from?: string | null };
        Returns: {
          currency: string;
          donor_id: string;
          effective_amount_cents: number;
          gift_date: string;
          is_anonymous: boolean;
          is_recurring: boolean;
          posted_at: string;
          posted_gift_id: string;
        }[];
      };
      missionary_posted_lines_page: {
        Args: {
          p_after_date?: string | null;
          p_after_gift_id?: string | null;
          p_after_line?: number | null;
          p_from?: string | null;
          p_take?: number | null;
        };
        Returns: {
          currency: string;
          designation: string;
          donor_id: string;
          effective_amount_cents: number;
          fund_id: string;
          gift_date: string;
          is_anonymous: boolean;
          is_void: boolean;
          legal_entity_id: string;
          line_number: number;
          missionary_id: string;
          posted_gift_id: string;
          posted_gift_line_id: string;
          recorded_outside_asym: boolean;
          tenant_id: string;
        }[];
      };
      missionary_recent_gifts: {
        Args: Record<PropertyKey, never>;
        Returns: {
          amount_cents: number;
          currency: string;
          donor_id: string;
          gift_date: string;
          is_recurring: boolean;
          posted_gift_id: string;
        }[];
      };
      missionary_recurring_support: {
        Args: {
          p_donor_ids?: string[] | null;
          p_limit?: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      missionary_removed_update_readers: {
        Args: { p_donor_ids: string[] | null };
        Returns: {
          donor_id: string;
        }[];
      };
      missionary_supporter_gifts: {
        Args: { p_donor_id: string | null };
        Returns: {
          amount_cents: number;
          currency: string;
          gift_date: string;
          gift_id: string;
          is_recurring: boolean;
        }[];
      };
      missionary_supporter_monthly: {
        Args: { p_donor_ids?: string[] | null };
        Returns: Json;
      };
      missionary_supporter_names: {
        Args: { p_donor_ids: string[] | null };
        Returns: {
          avatar_url: string;
          email: string;
          id: string;
          name: string;
        }[];
      };
      missionary_supporter_recent_gifts: {
        Args: Record<PropertyKey, never>;
        Returns: {
          amount_cents: number;
          currency: string;
          donor_id: string;
          gift_date: string;
          is_recurring: boolean;
          posted_gift_id: string;
        }[];
      };
      missionary_supporter_recurring: {
        Args: {
          p_donor_ids?: string[] | null;
          p_limit?: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      missionary_supporter_requests: {
        Args: Record<PropertyKey, never>;
        Returns: {
          access_level: string;
          created_at: string;
          donor_avatar_url: string;
          donor_has_given: boolean;
          donor_id: string;
          donor_name: string;
          donor_named_to_worker: boolean;
          id: string;
          status: string;
          updated_at: string;
        }[];
      };
      missionary_supporter_summary: {
        Args: { p_month: string | null; p_since: string | null };
        Returns: Json;
      };
      missionary_supporters: {
        Args: { p_limit?: number | null; p_offset?: number | null };
        Returns: {
          anniversary: string;
          avatar_url: string;
          birthday: string;
          can_edit: boolean;
          contact_wish: string;
          created_at: string;
          donor_is_restricted_party: boolean;
          email: string;
          first_gift_date: string;
          frequency: string;
          has_active_pledge: boolean;
          id: string;
          last_gift_date: string;
          list_mark: string;
          location: string;
          mobile: string;
          name: string;
          named_to_worker: boolean;
          organization: string;
          own_partner: boolean;
          phone: string;
          place: number;
          preferred_contact: string;
          spouse: string;
          website: string;
          work_phone: string;
        }[];
      };
      missionary_task_command: {
        Args: {
          p_command_id: string | null;
          p_expected_version?: number | null;
          p_operation: string | null;
          p_patch?: Json | null;
          p_place?: Json | null;
          p_request_id?: string | null;
          p_task_id?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      missionary_task_counts: {
        Args: {
          p_day_end: string | null;
          p_day_start: string | null;
          p_donor_id?: string | null;
        };
        Returns: Json;
      };
      missionary_task_page: {
        Args: {
          p_after?: Json | null;
          p_day_end?: string | null;
          p_day_start?: string | null;
          p_donor_id?: string | null;
          p_limit?: number | null;
          p_priority?: string | null;
          p_search?: string | null;
          p_status?: string | null;
          p_type?: string | null;
          p_view?: string | null;
        };
        Returns: Json;
      };
      missionary_task_receipt: {
        Args: { p_command_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      missionary_task_sort_key: {
        Args: {
          p_after_id?: string | null;
          p_before_id?: string | null;
          p_status: string | null;
          p_task_id?: string | null;
        };
        Returns: number;
      };
      missionary_task_write: {
        Args: {
          p_assignment_id: string | null;
          p_id: string | null;
          p_operation: string | null;
          p_patch: Json | null;
          p_profile_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          completed_at: string | null;
          created_at: string | null;
          deleted_at: string | null;
          description: string | null;
          donor_id: string | null;
          due_date: string | null;
          id: string;
          meaning_revision: number;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          priority: string | null;
          row_version: number;
          sort_key: number | null;
          status: string | null;
          task_type: string | null;
          tenant_id: string;
          title: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionary_tasks";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_tenant_directory: {
        Args: { p_limit?: number | null; p_offset?: number | null };
        Returns: {
          display_name: string;
          id: string;
          linked_user_id: string;
        }[];
      };
      missionary_workspace_activities: {
        Args: {
          p_assignment_id: string | null;
          p_donor_ids: string[] | null;
          p_tenant_id: string;
        };
        Returns: {
          amount: number | null;
          created_at: string | null;
          date: string | null;
          description: string | null;
          donor_id: string | null;
          gift_type: string | null;
          id: string;
          note: string | null;
          status: string | null;
          tenant_id: string;
          title: string;
          type: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "donor_activities";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_workspace_activity_create: {
        Args: {
          p_assignment_id: string | null;
          p_date: string | null;
          p_donor_id: string | null;
          p_note: string | null;
          p_tenant_id: string;
          p_title: string | null;
          p_type: string | null;
        };
        Returns: {
          amount: number | null;
          created_at: string | null;
          date: string | null;
          description: string | null;
          donor_id: string | null;
          gift_type: string | null;
          id: string;
          note: string | null;
          status: string | null;
          tenant_id: string;
          title: string;
          type: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "donor_activities";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_workspace_donor_write: {
        Args: {
          p_assignment_id: string | null;
          p_donor_id: string | null;
          p_patch: Json | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      missionary_workspace_follower_request_write: {
        Args: {
          p_access_level: string | null;
          p_assignment_id: string | null;
          p_id: string | null;
          p_operation: string | null;
          p_status: string | null;
          p_tenant_id: string;
        };
        Returns: {
          access_level: string;
          created_at: string;
          donor_avatar_url: string;
          donor_giving_preferences: Json;
          donor_id: string;
          donor_is_restricted_party: boolean;
          donor_name: string;
          donor_total_given: number;
          id: string;
          status: string;
          updated_at: string;
        }[];
      };
      missionary_workspace_follower_requests: {
        Args: { p_assignment_id: string | null; p_tenant_id: string };
        Returns: {
          access_level: string;
          created_at: string;
          donor_avatar_url: string;
          donor_giving_preferences: Json;
          donor_id: string;
          donor_is_restricted_party: boolean;
          donor_name: string;
          donor_total_given: number;
          id: string;
          status: string;
          updated_at: string;
        }[];
      };
      missionary_workspace_post_delete: {
        Args: {
          p_assignment_id: string | null;
          p_ip_address: string | null;
          p_post_id: string | null;
          p_tenant_id: string;
          p_user_agent: string | null;
        };
        Returns: string;
      };
      missionary_workspace_record: {
        Args: { p_assignment_id: string | null; p_tenant_id: string };
        Returns: {
          bio: string | null;
          birth_date: string | null;
          cover_url: string | null;
          created_at: string | null;
          current_funding: number | null;
          funding_goal: number | null;
          health_signals: NonNullable<Json>;
          health_status: string;
          id: string;
          import_batch_id: string | null;
          last_check_in: string | null;
          legal_entity_id: string;
          location: string | null;
          manual_attention: boolean;
          mission_field: string | null;
          party_id: string;
          phone: string | null;
          profile_id: string | null;
          region: string;
          social_links: Json | null;
          tagline: string | null;
          tenant_id: string;
          timezone: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionaries";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_workspace_record_write: {
        Args: {
          p_assignment_id: string | null;
          p_patch: Json | null;
          p_tenant_id: string;
        };
        Returns: {
          bio: string | null;
          birth_date: string | null;
          cover_url: string | null;
          created_at: string | null;
          current_funding: number | null;
          funding_goal: number | null;
          health_signals: NonNullable<Json>;
          health_status: string;
          id: string;
          import_batch_id: string | null;
          last_check_in: string | null;
          legal_entity_id: string;
          location: string | null;
          manual_attention: boolean;
          mission_field: string | null;
          party_id: string;
          phone: string | null;
          profile_id: string | null;
          region: string;
          social_links: Json | null;
          tagline: string | null;
          tenant_id: string;
          timezone: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionaries";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_workspace_task_write: {
        Args: {
          p_assignment_id: string | null;
          p_id: string | null;
          p_operation: string | null;
          p_patch: Json | null;
          p_tenant_id: string;
        };
        Returns: {
          completed_at: string | null;
          created_at: string | null;
          deleted_at: string | null;
          description: string | null;
          donor_id: string | null;
          due_date: string | null;
          id: string;
          meaning_revision: number;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          priority: string | null;
          row_version: number;
          sort_key: number | null;
          status: string | null;
          task_type: string | null;
          tenant_id: string;
          title: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionary_tasks";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      missionary_workspace_tasks: {
        Args: { p_assignment_id: string | null; p_tenant_id: string };
        Returns: {
          completed_at: string | null;
          created_at: string | null;
          deleted_at: string | null;
          description: string | null;
          donor_id: string | null;
          due_date: string | null;
          id: string;
          meaning_revision: number;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          priority: string | null;
          row_version: number;
          sort_key: number | null;
          status: string | null;
          task_type: string | null;
          tenant_id: string;
          title: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionary_tasks";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      money_due_work: {
        Args: { p_limit: number | null };
        Returns: {
          detail: string;
          id: string;
          kind: string;
          tenant_id: string;
        }[];
      };
      normalize_currency_code: {
        Args: { value: string | null };
        Returns: string;
      };
      normalize_email: { Args: { raw: string | null }; Returns: string };
      note_contribution_refund_recovery: {
        Args: {
          p_attempt_id: string | null;
          p_expected_updated_at: string | null;
          p_needs_person: boolean | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      open_bank_statement_file: {
        Args: { p_file_id: string | null };
        Returns: Json;
      };
      open_data_import_plan: {
        Args: {
          p_content: string | null;
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      open_import_plan: {
        Args: {
          p_content: string | null;
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      open_login_confirmation: {
        Args: {
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      open_media_purge_run: {
        Args: { p_ttl_seconds?: number | null };
        Returns: Json;
      };
      open_opening_file: { Args: { p_file_id: string | null }; Returns: Json };
      open_protected_landing: {
        Args: {
          p_kind: string | null;
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      open_sealed_care_file: {
        Args: { p_file_id: string | null };
        Returns: Json;
      };
      operator_handoff_target: {
        Args: {
          p_email: string | null;
          p_kind: string | null;
          p_target_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      organization_account_membership: {
        Args: { p_email: string | null; p_tenant_id: string };
        Returns: string;
      };
      organization_account_site: {
        Args: { p_tenant_id: string };
        Returns: string;
      };
      organization_fund_fixed_codes: {
        Args: { p_tenant_id: string };
        Returns: string[];
      };
      organization_website_host: {
        Args: Record<PropertyKey, never>;
        Returns: {
          host: string;
        }[];
      };
      own_login_mailbox: { Args: Record<PropertyKey, never>; Returns: string };
      parked_allocation_destinations: {
        Args: {
          p_candidates: string[] | null;
          p_event: string | null;
          p_generation: number | null;
          p_id: string | null;
          p_kind: string | null;
          p_target: string | null;
        };
        Returns: string[];
      };
      parked_provider_work: {
        Args: {
          p_before?: string | null;
          p_id?: string | null;
          p_limit?: number | null;
        };
        Returns: Json;
      };
      pause_recurring_gift: {
        Args: {
          p_group: string | null;
          p_key: string | null;
          p_resumes_on: string | null;
          p_rev: number | null;
          p_starts_on: string | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      pause_workflow_chunk: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_held_token: number | null;
          p_pause_seconds: number | null;
        };
        Returns: Json;
      };
      pending_bank_statement_file: {
        Args: { p_file_id: string | null };
        Returns: Json;
      };
      pending_opening_file: {
        Args: { p_file_id: string | null };
        Returns: Json;
      };
      pending_sealed_care_file: {
        Args: { p_file_id: string | null };
        Returns: Json;
      };
      pin_organization_fund: {
        Args: { p_fund_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      place_accounting_login: {
        Args: {
          p_attempt_id: string | null;
          p_correlation_id: string | null;
          p_login_issued_at: string | null;
          p_login_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      place_import_legal_hold: {
        Args: {
          p_import_id: string | null;
          p_operation_id: string | null;
          p_reason: string | null;
          p_review_on: string | null;
          p_scope: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      plan_import_storage_holds: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_limit: number | null;
          p_offset: number | null;
        };
        Returns: Json;
      };
      platform_activate_eve_model_policy: {
        Args: {
          p_audit_id: string | null;
          p_expected_active_policy_id: string | null;
          p_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      platform_apply_eve_model_budget_override: {
        Args: {
          p_additional_input_tokens: number | null;
          p_additional_output_tokens: number | null;
          p_additional_requests: number | null;
          p_additional_usd_micros: number | null;
          p_audit_id: string | null;
          p_expires_at: string | null;
          p_override_id: string | null;
          p_policy_id: string | null;
          p_reason: string | null;
          p_scope_id: string | null;
          p_scope_type: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      platform_create_eve_model_policy_draft: {
        Args: {
          p_audit_id: string | null;
          p_policy: Json | null;
          p_policy_hash: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      platform_evaluate_eve_model_policy_draft: {
        Args: {
          p_audit_id: string | null;
          p_eval_status: string | null;
          p_eval_summary: Json | null;
          p_policy_hash: string | null;
          p_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      platform_eve_history: { Args: { p_limit: number | null }; Returns: Json };
      platform_eve_retention_claim_artifact: {
        Args: { p_artifact_id: string | null };
        Returns: Json;
      };
      platform_eve_retention_expire_audit_event: {
        Args: { p_audit_event_id: string | null };
        Returns: Json;
      };
      platform_eve_retention_expire_manifest: {
        Args: { p_manifest_id: string | null };
        Returns: Json;
      };
      platform_eve_retention_expire_notification: {
        Args: { p_notification_id: string | null };
        Returns: Json;
      };
      platform_eve_retention_expire_run_summary: {
        Args: { p_run_summary_id: string | null };
        Returns: Json;
      };
      platform_eve_retention_expire_unowned: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      platform_eve_retention_finalize_artifact: {
        Args: { p_artifact_id: string | null };
        Returns: Json;
      };
      platform_eve_retention_list_expired_artifacts: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      platform_eve_retention_list_expired_manifests: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      platform_eve_retention_list_expired_notifications: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      platform_eve_retention_list_expired_records: {
        Args: { p_limit: number | null };
        Returns: Json;
      };
      platform_eve_retention_release_artifact: {
        Args: {
          p_artifact_id: string | null;
          p_deletion_started_at: string | null;
        };
        Returns: Json;
      };
      platform_health: { Args: Record<PropertyKey, never>; Returns: Json };
      platform_operator_session: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      platform_rollback_eve_model_policy: {
        Args: {
          p_audit_id: string | null;
          p_expected_active_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      post_accounting_entry: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_entry: Json | null;
          p_legal_entity_id: string | null;
          p_preview_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      post_author_photo: {
        Args: {
          p_post: Omit<
            Database["public"]["Tables"]["posts"]["Row"],
            Database["public"]["Tables"]["posts"]["ComputedFields"]
          > | null;
        };
        Returns: string;
      };
      post_author_public_name: {
        Args: {
          p_post: Omit<
            Database["public"]["Tables"]["posts"]["Row"],
            Database["public"]["Tables"]["posts"]["ComputedFields"]
          > | null;
        };
        Returns: string;
      };
      post_comment_authors: {
        Args: { p_post_id: string | null };
        Returns: {
          avatar_url: string;
          display_name: string;
          user_id: string;
        }[];
      };
      post_comments_for_reader: {
        Args: { p_post_id: string | null };
        Returns: {
          author_avatar_url: string;
          author_name: string;
          content: string;
          created_at: string;
          id: string;
          parent_id: string;
          post_id: string;
          updated_at: string;
        }[];
      };
      post_fund_transfer: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_preview_sha256: string | null;
          p_tenant_id: string;
          p_transfer: Json | null;
        };
        Returns: Json;
      };
      post_named_entry: {
        Args: {
          p_act: Json | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_preview_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      post_restriction_release: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_preview_sha256: string | null;
          p_release: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      posted_gift_anonymity_for_staff: {
        Args: { p_posted_gift_ids: string[] | null };
        Returns: {
          is_anonymous: boolean;
          posted_gift_id: string;
        }[];
      };
      posted_gift_effective_lines_for_staff: {
        Args: {
          p_date_from?: string | null;
          p_date_to?: string | null;
          p_donor_id?: string | null;
          p_fund_id?: string | null;
          p_missionary_id?: string | null;
        };
        Returns: {
          currency: string;
          donor_id: string;
          effective_amount_cents: number;
          fund_id: string;
          gift_date: string;
          legal_entity_id: string;
          missionary_id: string;
          posted_gift_id: string;
          recorded_outside_asym: boolean;
          tenant_id: string;
        }[];
      };
      posted_gift_effective_lines_for_tenant:
        | {
            Args: {
              p_date_from?: string | null;
              p_date_to?: string | null;
              p_donor_id?: string | null;
              p_fund_id?: string | null;
              p_missionary_id?: string | null;
              p_tenant_id: string;
            };
            Returns: {
              currency: string;
              donation_id: string;
              donor_id: string;
              effective_amount_cents: number;
              fee_cover_amount_cents: number;
              fund_id: string;
              gift_date: string;
              is_anonymous: boolean;
              legal_entity_id: string;
              missionary_id: string;
              posted_at: string;
              posted_gift_id: string;
              recorded_outside_asym: boolean;
              tenant_id: string;
            }[];
          }
        | {
            Args: {
              p_donor_id: string | null;
              p_donor_reversals: boolean | null;
              p_tenant_id: string;
            };
            Returns: {
              currency: string;
              donation_id: string;
              donor_id: string;
              effective_amount_cents: number;
              fee_cover_amount_cents: number;
              fund_id: string;
              gift_date: string;
              is_anonymous: boolean;
              legal_entity_id: string;
              missionary_id: string;
              posted_at: string;
              posted_gift_id: string;
              recorded_outside_asym: boolean;
              reversed_amount_cents: number;
              tenant_id: string;
            }[];
          };
      posted_gifts_contract_due: {
        Args: { p_limit: number | null };
        Returns: {
          legal_entity_id: string;
        }[];
      };
      prepare_eve_replay_artifact: {
        Args: {
          p_artifact_kind: string | null;
          p_redacted_summary: string | null;
          p_run_id: string | null;
        };
        Returns: Json;
      };
      prepare_media_upload_token: {
        Args: { p_asset_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      prepare_native_books: {
        Args: {
          p_answers: Json | null;
          p_attestation_sha256: string | null;
          p_attested: boolean | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_preparation: number | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      prepare_recurring_pm_setup: {
        Args: {
          p_group: string | null;
          p_rev: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      prepare_reimbursement_package: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_obligation_ids: string[] | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      press_protected_link: {
        Args: {
          p_existing_landing_digest: string | null;
          p_landing_sealed: string | null;
          p_name_generation: number | null;
          p_new_landing_digest: string | null;
          p_selector: string | null;
          p_surface: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      preview_accounting_entry: {
        Args: {
          p_entry: Json | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      preview_fund_transfer: {
        Args: {
          p_legal_entity_id: string | null;
          p_tenant_id: string;
          p_transfer: Json | null;
        };
        Returns: Json;
      };
      preview_named_entry: {
        Args: {
          p_act: Json | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      preview_posted_gift_change: {
        Args: {
          p_action: string | null;
          p_gift_id: string | null;
          p_proposal: Json | null;
          p_request_id: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      preview_posted_gift_split: {
        Args: {
          p_action: string | null;
          p_amount_cents: number | null;
          p_gift_id: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      preview_recurring_pause: {
        Args: {
          p_action: string | null;
          p_group: string | null;
          p_resumes_on: string | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      preview_restriction_release: {
        Args: {
          p_legal_entity_id: string | null;
          p_release: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      preview_settled_money: {
        Args: {
          p_legal_entity_id: string | null;
          p_money: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      preview_settled_payout: {
        Args: {
          p_legal_entity_id: string | null;
          p_payout: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      preview_worker_restriction: {
        Args: {
          p_do_not_publish: boolean | null;
          p_party_id: string | null;
          p_public_alias: string | null;
          p_security_level: string | null;
        };
        Returns: {
          basis: string;
          doc_id: string;
          doc_kind: string;
          locale: string;
          path: string;
          site_id: string;
          title: string;
        }[];
      };
      protected_link_origin: {
        Args: { p_selector: string | null };
        Returns: {
          host: string;
          surface: string;
          tenant_id: string;
        }[];
      };
      provision_tenant:
        | {
            Args: {
              p_admin_email: string | null;
              p_name: string | null;
              p_provisioning_key: string | null;
              p_reason: string | null;
              p_slug: string | null;
              p_staff_role: string | null;
            };
            Returns: Json;
          }
        | {
            Args: {
              p_admin_email: string | null;
              p_name: string | null;
              p_provisioning_key: string | null;
              p_reason: string | null;
              p_slug: string | null;
              p_staff_role: string | null;
              p_tax_time_zone: string | null;
            };
            Returns: Json;
          };
      publish_media_finalize: {
        Args: {
          p_asset_id: string | null;
          p_content_hash: string | null;
          p_expected_master_key?: string | null;
          p_now?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      publish_workspace_guide: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      publish_workspace_resource: {
        Args: {
          p_accessible_confirmed: boolean | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_resource_id: string | null;
          p_sharing_confirmed: boolean | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      purge_import_chunk: {
        Args: {
          p_attempt: number | null;
          p_batch_id: string | null;
          p_problem: string | null;
        };
        Returns: Json;
      };
      purge_intake_attempts: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      react_to_ministry_update: {
        Args: {
          p_kind: string | null;
          p_post_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_book_changes: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_book_check: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_books: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_chart: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_close: {
        Args: {
          p_legal_entity_id: string | null;
          p_period_start: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_connection: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_cost_review: {
        Args: {
          p_after_cost_id: string | null;
          p_legal_entity_id: string | null;
          p_month_start: string | null;
          p_tenant_id: string;
          p_treatment: string | null;
        };
        Returns: Json;
      };
      read_accounting_donor_terms: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_doorway: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_entries: {
        Args: {
          p_after_entry_id: string | null;
          p_chart_entry_id: string | null;
          p_fund_id: string | null;
          p_legal_entity_id: string | null;
          p_origin?: string | null;
          p_period_start: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_entry: {
        Args: {
          p_entry_id: string | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_fund_mapping: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_payout_review: {
        Args: {
          p_after_fact_id: string | null;
          p_legal_entity_id: string | null;
          p_month_start: string | null;
          p_tenant_id: string;
          p_treatment: string | null;
        };
        Returns: Json;
      };
      read_accounting_periods: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_accounting_placed_gifts: {
        Args: {
          p_fund_id: string | null;
          p_legal_entity_id: string | null;
          p_skip: number | null;
          p_tenant_id: string;
          p_toward_missionaries: boolean | null;
        };
        Returns: Json;
      };
      read_accounting_policy: {
        Args: {
          p_choices: Json | null;
          p_contract_version: number | null;
          p_legal_entity_id: string | null;
          p_source_family: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_refund_review: {
        Args: {
          p_after_refund_id: string | null;
          p_legal_entity_id: string | null;
          p_period_start: string | null;
          p_refunds: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_release: {
        Args: {
          p_legal_entity_id: string | null;
          p_release_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_release_review: {
        Args: {
          p_after_posted_gift_id: string | null;
          p_legal_entity_id: string | null;
          p_period_start: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_releases: {
        Args: {
          p_before_sequence: number | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_report: {
        Args: {
          p_first_month: string | null;
          p_last_month: string | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_report_gaps: {
        Args: {
          p_last_month: string | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_report_lines: {
        Args: {
          p_after_entry_id: string | null;
          p_after_ordinal: number | null;
          p_chart_entry_id: string | null;
          p_chart_roles: string[] | null;
          p_donor_restriction: string | null;
          p_expense_function: string | null;
          p_first_day: string | null;
          p_fund_id: string | null;
          p_last_day: string | null;
          p_last_month: string | null;
          p_legal_entity_id: string | null;
          p_mark_entries: number | null;
          p_mark_entry_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_restrictions: {
        Args: {
          p_fund_id: string | null;
          p_legal_entity_id: string | null;
          p_set_aside_skip: number | null;
          p_skip: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_accounting_year_export: {
        Args: {
          p_after_id: string | null;
          p_after_ordinal: number | null;
          p_close_sequence: number | null;
          p_legal_entity_id: string | null;
          p_part: string | null;
          p_tenant_id: string;
          p_year_start: string | null;
        };
        Returns: Json;
      };
      read_active_import: { Args: Record<PropertyKey, never>; Returns: Json };
      read_bank_evidence: {
        Args: {
          p_bank_account_id: string | null;
          p_before_date: string | null;
          p_before_observation_id: string | null;
          p_legal_entity_id: string | null;
          p_limit: number | null;
          p_statement_id: string | null;
          p_tenant_id: string;
          p_with_earlier: boolean | null;
        };
        Returns: Json;
      };
      read_bank_evidence_changes: {
        Args: {
          p_legal_entity_id: string | null;
          p_reconciliation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_bank_reconciliation: {
        Args: {
          p_legal_entity_id: string | null;
          p_reconciliation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_bank_reconciliation_list: {
        Args: {
          p_amount: number | null;
          p_from: string | null;
          p_legal_entity_id: string | null;
          p_limit: number | null;
          p_list: string | null;
          p_offset: number | null;
          p_only_open: boolean | null;
          p_reconciliation_id: string | null;
          p_tenant_id: string;
          p_to: string | null;
        };
        Returns: Json;
      };
      read_bank_reconciliations: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_card_fee_setting: { Args: { p_tenant_id: string }; Returns: Json };
      read_check_in_draft: { Args: { p_tenant_id: string }; Returns: Json };
      read_cms_picture_uses: {
        Args: {
          p_asset_ids: string[] | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_contribution_approval_policy: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      read_contribution_change_approvals: {
        Args: { p_by_donation: boolean | null; p_gift_id: string | null };
        Returns: Json;
      };
      read_crm_duplicate_donors: {
        Args: {
          p_duplicate_ids: string[] | null;
          p_expected_tenant_id: string;
          p_viewer_profile_id: string | null;
        };
        Returns: Json;
      };
      read_crm_person_revisions: {
        Args: { p_expected_tenant_id: string; p_record_ids: string[] | null };
        Returns: Json;
      };
      read_data_import: {
        Args: { p_import_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_data_import_file: {
        Args: { p_import_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_data_import_first_rows: {
        Args: {
          p_import_id: string | null;
          p_read_revision: number | null;
          p_tenant_id: string;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      read_data_import_header: {
        Args: {
          p_header_row: number | null;
          p_import_id: string | null;
          p_read_revision: number | null;
          p_tenant_id: string;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      read_data_import_outcomes: {
        Args: {
          p_after_row: number | null;
          p_import_id: string | null;
          p_limit: number | null;
          p_outcome: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_data_import_plan: {
        Args: {
          p_import_id: string | null;
          p_plan_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_data_import_problems: {
        Args: {
          p_after_row: number | null;
          p_import_id: string | null;
          p_limit: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_data_imports: {
        Args: {
          p_from: string | null;
          p_kind: string | null;
          p_needs_attention: boolean | null;
          p_page: number | null;
          p_page_size: number | null;
          p_started_by: string | null;
          p_status: string | null;
          p_tenant_id: string;
          p_to: string | null;
        };
        Returns: Json;
      };
      read_eve_approval_policy_catalog_for_session: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_eve_governance_for_worker: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      read_eve_governance_snapshot_for_session: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_eve_governance_view_for_operator: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_eve_model_policy_by_id: {
        Args: { p_policy_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_eve_model_policy_catalog: {
        Args: { p_limit: number | null; p_tenant_id: string };
        Returns: Json;
      };
      read_eve_model_policy_versions: {
        Args: {
          p_before_version: number | null;
          p_limit: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_eve_notification_worker_context: {
        Args: { p_notification_id: string | null };
        Returns: Json;
      };
      read_eve_retention_categories_for_session: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_expense_program: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_field_account_publication: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_field_accounts_doorway: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_field_support_assignments: {
        Args: { p_before: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_field_support_people: {
        Args: {
          p_before: string | null;
          p_support_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_field_support_sources: {
        Args: {
          p_after_id: string | null;
          p_after_kind: string | null;
          p_legal_entity_id: string | null;
          p_list: string | null;
          p_search: string | null;
          p_support_assignment_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_field_support_updates: {
        Args: { p_support_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_finished_bank_reconciliation: {
        Args: {
          p_legal_entity_id: string | null;
          p_limit: number | null;
          p_offset: number | null;
          p_reconciliation_id: string | null;
          p_sequence: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_fund_loans: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_held_import_rows: {
        Args: {
          p_actor_user_id: string | null;
          p_after_row: number | null;
          p_import_id: string | null;
          p_limit: number | null;
          p_membership_id: string | null;
          p_plan_revision: number | null;
          p_row_number: number | null;
        };
        Returns: Json;
      };
      read_import_batch: {
        Args: { p_after: number | null; p_batch_id: string | null };
        Returns: Json;
      };
      read_import_cell_edits: {
        Args: {
          p_after_column: number | null;
          p_after_row: number | null;
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      read_import_chunk: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      read_import_chunk_sources: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      read_import_duplicates: {
        Args: {
          p_actor_user_id: string | null;
          p_import_id: string | null;
          p_membership_id: string | null;
          p_rows: Json | null;
        };
        Returns: Json;
      };
      read_import_file_job: {
        Args: { p_dispatch_request_id: string | null };
        Returns: Json;
      };
      read_import_file_values: {
        Args: {
          p_actor_user_id: string | null;
          p_header_row: number | null;
          p_import_id: string | null;
          p_membership_id: string | null;
          p_part: string | null;
          p_read_revision: number | null;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      read_import_job: {
        Args: { p_dispatch_request_id: string | null };
        Returns: Json;
      };
      read_import_option_values: {
        Args: {
          p_actor_user_id: string | null;
          p_after_row: number | null;
          p_column: number | null;
          p_import_id: string | null;
          p_limit: number | null;
          p_membership_id: string | null;
          p_search: string | null;
          p_spelling_after?: number | null;
        };
        Returns: Json;
      };
      read_import_plan_chunk: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      read_import_plan_job: {
        Args: { p_dispatch_request_id: string | null };
        Returns: Json;
      };
      read_import_review_records: {
        Args: {
          p_actor_user_id: string | null;
          p_group: string | null;
          p_import_id: string | null;
          p_membership_id: string | null;
          p_outcome: string | null;
          p_plan_revision: number | null;
        };
        Returns: Json;
      };
      read_import_review_rows: {
        Args: {
          p_actor_user_id: string | null;
          p_after_row: number | null;
          p_group: string | null;
          p_import_id: string | null;
          p_limit: number | null;
          p_membership_id: string | null;
          p_outcome: string | null;
          p_plan_revision: number | null;
          p_problem_code: string | null;
          p_reason_code: string | null;
          p_search: string | null;
        };
        Returns: Json;
      };
      read_import_unfiled_duplicates: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      read_imports_source_namespace: {
        Args: { p_namespace_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_imports_switches: { Args: { p_tenant_id: string }; Returns: Json };
      read_job_imports_switches: {
        Args: { p_dispatch_request_id: string | null };
        Returns: Json;
      };
      read_member_invitation_dispatch: {
        Args: {
          p_dispatch_id: string | null;
          p_expected_tenant_id: string;
          p_invitation_id: string | null;
        };
        Returns: Json;
      };
      read_money_to_settle: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_named_entry_choices: {
        Args: {
          p_after_gift_id: string | null;
          p_entry_id: string | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_offered_resource: {
        Args: { p_resource_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_offered_resources: {
        Args: {
          p_after_id: string | null;
          p_after_title: string | null;
          p_category: string | null;
          p_limit: number | null;
          p_search: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_offered_starting_guide: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_opening_package: {
        Args: {
          p_legal_entity_id: string | null;
          p_preparation: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_operator_domain_onboarding: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_own_expenses: {
        Args: {
          p_before: string | null;
          p_entry_only: boolean | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_own_support_accounts: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_party_restricted: {
        Args: { p_party_id: string | null };
        Returns: {
          legal_name: string;
          party_id: string;
          precise_location: string;
          real_country: string;
          real_photo_ref: string;
          tenant_id: string;
        }[];
      };
      read_payout: {
        Args: {
          p_after: string | null;
          p_legal_entity_id: string | null;
          p_limit: number | null;
          p_payout_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_payout_destinations: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_payouts: {
        Args: {
          p_before_created_at: string | null;
          p_before_payout_id: string | null;
          p_legal_entity_id: string | null;
          p_limit: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_processor_money: {
        Args: { p_legal_entity_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_protected_landing: {
        Args: {
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      read_public_old_address: {
        Args: { p_host: string | null; p_path: string | null };
        Returns: {
          generation: number;
          path: string;
          site_id: string;
        }[];
      };
      read_public_page_trail: {
        Args: { p_host: string | null; p_path: string | null };
        Returns: {
          path: string;
          title: string;
        }[];
      };
      read_public_project_frame: {
        Args: {
          p_host: string | null;
          p_path: string | null;
          p_release_id: string | null;
        };
        Returns: {
          fund_id: string;
          name: string;
          public_note: string;
        }[];
      };
      read_public_release: {
        Args: {
          p_host: string | null;
          p_path: string | null;
          p_release_id: string | null;
        };
        Returns: {
          body: Json;
        }[];
      };
      read_public_site: {
        Args: { p_host: string | null };
        Returns: {
          footer_credit: boolean;
          generation: number;
          name: string;
          navigation: Json;
          site_id: string;
        }[];
      };
      read_public_worker_frame: {
        Args: {
          p_host: string | null;
          p_path: string | null;
          p_release_id: string | null;
        };
        Returns: {
          name: string;
          photo_asset_id: string;
          story: string;
          tagline: string;
          updates: Json;
          worker_id: string;
        }[];
      };
      read_reimbursement_packages: {
        Args: {
          p_before: string | null;
          p_package_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_reimbursements: {
        Args: {
          p_before: string | null;
          p_section: string | null;
          p_tenant_id: string;
          p_with_amount_id: string | null;
        };
        Returns: Json;
      };
      read_remembered_mappings: {
        Args: {
          p_page: number | null;
          p_page_size: number | null;
          p_search: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_reply_mailboxes: { Args: { p_tenant_id: string }; Returns: Json };
      read_reply_route_check: {
        Args: { p_setup_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_restriction_evidence: {
        Args: {
          p_after_entry_id: string | null;
          p_after_ordinal: number | null;
          p_fund_id: string | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      read_site_publish_result: {
        Args: {
          p_request_fingerprint?: string | null;
          p_request_key: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
          p_withdrawal?: boolean | null;
        };
        Returns: Json;
      };
      read_submitted_expenses: {
        Args: { p_before: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_support_address_review: {
        Args: { p_setup_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_support_address_setup: {
        Args: { p_setup_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_support_address_setups: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_support_cover: { Args: { p_tenant_id: string }; Returns: Json };
      read_support_forwarding_confirmation: {
        Args: { p_setup_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_support_held_mail: { Args: { p_tenant_id: string }; Returns: Json };
      read_support_mail_status: {
        Args: { p_inbound_email_ids: string[] | null; p_tenant_id: string };
        Returns: Json;
      };
      read_tenant_domain_onboarding: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      read_waiting_import: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
        };
        Returns: Json;
      };
      read_workspace_guide: { Args: { p_tenant_id: string }; Returns: Json };
      read_workspace_resource: {
        Args: { p_resource_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      read_workspace_resources: {
        Args: {
          p_after_id: string | null;
          p_after_title: string | null;
          p_limit: number | null;
          p_search: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      receipt_attempt_can_project: {
        Args: { p_candidate: string | null; p_current: string | null };
        Returns: boolean;
      };
      receipt_donor_has_accepted: {
        Args: {
          p_donor_id: string | null;
          p_gift_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      receipt_file_frozen_projection: {
        Args: {
          file: Omit<
            Database["public"]["Tables"]["gift_receipt_files"]["Row"],
            Database["public"]["Tables"]["gift_receipt_files"]["ComputedFields"]
          > | null;
        };
        Returns: string;
      };
      receipt_file_reissue_pending: {
        Args: {
          file: Omit<
            Database["public"]["Tables"]["gift_receipt_files"]["Row"],
            Database["public"]["Tables"]["gift_receipt_files"]["ComputedFields"]
          > | null;
        };
        Returns: boolean;
      };
      receipt_resend_authorized: {
        Args: {
          p_delivery_id: string | null;
          p_gift_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      reconcile_payment_account: {
        Args: { p_account_id: string | null; p_snapshot: Json | null };
        Returns: Json;
      };
      record_address_change: {
        Args: {
          p_kind: string | null;
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_recipient_user_id: string | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      record_board_designation: {
        Args: {
          p_amount_cents: number | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_decided_by: string | null;
          p_decided_on: string | null;
          p_designation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_name: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_checked_file: {
        Args: {
          p_byte_size: number | null;
          p_content_type: string | null;
          p_file_id: string | null;
          p_object_generation: string | null;
          p_sha256: string | null;
        };
        Returns: Json;
      };
      record_cms_picture_use: {
        Args: {
          p_action: string | null;
          p_asset_id: string | null;
          p_expected_revision: number | null;
          p_last_day: string | null;
          p_reason: string | null;
          p_safety: string | null;
          p_site_id: string | null;
          p_source: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_data_import_columns: {
        Args: {
          p_columns: Json | null;
          p_confirmed: boolean | null;
          p_expected_revision: number | null;
          p_header_row: number | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_separator: string | null;
          p_source_namespace_id?: string | null;
          p_tenant_id: string;
          p_text_encoding: string | null;
        };
        Returns: Json;
      };
      record_data_import_file: {
        Args: {
          p_expected_revision: number | null;
          p_file_bytes: number | null;
          p_file_id: string | null;
          p_file_name: string | null;
          p_file_type: string | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_data_import_upload_part: {
        Args: {
          p_from_byte: number | null;
          p_import_id: string | null;
          p_received_bytes: number | null;
          p_tenant_id: string;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      record_data_import_value: {
        Args: {
          p_column: number | null;
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_option_id: string | null;
          p_row: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_domain_attachment: {
        Args: {
          p_host: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_domain_check: {
        Args: {
          p_generation: number | null;
          p_observations: Json | null;
          p_observed_assignment_id: string | null;
          p_observed_at: string | null;
          p_observed_by: string | null;
          p_observed_by_kind: string | null;
        };
        Returns: Json;
      };
      record_eve_engineering_finding_outcome_for_worker: {
        Args: { p_finding_id: string | null; p_outcome: Json | null };
        Returns: boolean;
      };
      record_eve_governance_decision_for_session: {
        Args: { p_record: Json | null; p_tenant_id: string };
        Returns: boolean;
      };
      record_eve_governance_decision_for_worker: {
        Args: { p_record: Json | null };
        Returns: boolean;
      };
      record_eve_policy_decision: {
        Args: {
          p_action_id: string | null;
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_approval_id: string | null;
          p_audit_id: string | null;
          p_budget_id: string | null;
          p_decision: string | null;
          p_decision_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_reason: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
          p_trust_zone: string | null;
          p_write_class: string | null;
        };
        Returns: undefined;
      };
      record_expense_card_payment: {
        Args: {
          p_amount_minor: number | null;
          p_claim_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_currency: string | null;
          p_submission_id: string | null;
          p_tenant_id: string;
          p_version: number | null;
        };
        Returns: Json;
      };
      record_export_audit: {
        Args: {
          p_action: string | null;
          p_actor_user_id: string | null;
          p_details: Json | null;
          p_ip_address: string | null;
          p_membership_id: string | null;
          p_resource_id: string | null;
          p_resource_type: string | null;
          p_user_agent: string | null;
        };
        Returns: string;
      };
      record_global_imports_gate_evidence: {
        Args: {
          p_evidence_reference: string | null;
          p_gate_id: string | null;
          p_target: string | null;
        };
        Returns: Json;
      };
      record_import_duplicates: {
        Args: {
          p_dispatch_request_id: string | null;
          p_duplicates: Json | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      record_import_file_verdict: {
        Args: {
          p_dispatch_request_id: string | null;
          p_verdict: string | null;
        };
        Returns: Json;
      };
      record_import_lost_fields: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_fields: Json | null;
          p_outcomes: Json | null;
        };
        Returns: Json;
      };
      record_import_outcomes: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_outcomes: Json | null;
        };
        Returns: Json;
      };
      record_import_plan_rows: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_rows: Json | null;
        };
        Returns: Json;
      };
      record_import_storage_hold: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_step: string | null;
          p_storage_hold_id: string | null;
        };
        Returns: Json;
      };
      record_imports_gate_evidence: {
        Args: {
          p_evidence_reference: string | null;
          p_gate_id: string | null;
          p_target: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_mail_suppression_audit: {
        Args: { p_details: Json | null; p_email_send_log_id: string | null };
        Returns: string;
      };
      record_missionary_partner_activity:
        | {
            Args: {
              p_date: string | null;
              p_donor_id: string | null;
              p_note: string | null;
              p_tenant_id: string;
              p_title: string | null;
              p_type: string | null;
            };
            Returns: {
              amount: number | null;
              created_at: string | null;
              date: string | null;
              description: string | null;
              donor_id: string | null;
              gift_type: string | null;
              id: string;
              note: string | null;
              status: string | null;
              tenant_id: string;
              title: string;
              type: string;
              updated_at: string | null;
            }[];
            SetofOptions: {
              from: "*";
              to: "donor_activities";
              isOneToOne: false;
              isSetofReturn: true;
            };
          }
        | {
            Args: {
              p_date: string | null;
              p_donor_id: string | null;
              p_idempotency_key: string | null;
              p_note: string | null;
              p_tenant_id: string;
              p_title: string | null;
              p_type: string | null;
            };
            Returns: {
              amount: number | null;
              created_at: string | null;
              date: string | null;
              description: string | null;
              donor_id: string | null;
              gift_type: string | null;
              id: string;
              note: string | null;
              status: string | null;
              tenant_id: string;
              title: string;
              type: string;
              updated_at: string | null;
            }[];
            SetofOptions: {
              from: "*";
              to: "donor_activities";
              isOneToOne: false;
              isSetofReturn: true;
            };
          };
      record_opening_fund_loan: {
        Args: {
          p_amount: number | null;
          p_borrower_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_lender_id: string | null;
          p_opening_entry_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_provider_event_failure: {
        Args: {
          p_attempt: number | null;
          p_error_code: string | null;
          p_error_message: string | null;
          p_event_id: string | null;
          p_retry_delay_seconds?: number | null;
          p_retryable?: boolean | null;
        };
        Returns: Json;
      };
      record_provider_operation_result: {
        Args: {
          p_attempt: number | null;
          p_operation_id: string | null;
          p_result: Json | null;
        };
        Returns: Json;
      };
      record_recurring_op_result: {
        Args: {
          p_attempt: number | null;
          p_op: string | null;
          p_res: Json | null;
        };
        Returns: Json;
      };
      record_reimbursement_payment: {
        Args: {
          p_amounts: Json | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_happened_on: string | null;
          p_kind: string | null;
          p_overpaid_minor: number | null;
          p_record_id: string | null;
          p_reference: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      record_settlement_failure: {
        Args: {
          p_account_id: string | null;
          p_class: string | null;
          p_object_id: string | null;
          p_ticket: string | null;
        };
        Returns: Json;
      };
      record_settlement_page: {
        Args: {
          p_account_id: string | null;
          p_page: Json | null;
          p_ticket: string | null;
        };
        Returns: Json;
      };
      record_staff_proof: {
        Args: {
          p_method: string | null;
          p_session_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: boolean;
      };
      record_support_request: {
        Args: {
          p_callback?: string | null;
          p_channel: string | null;
          p_details: string | null;
          p_inbox_id: string | null;
          p_person_name?: string | null;
          p_received_at?: string | null;
          p_received_on?: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
          p_title: string | null;
        };
        Returns: Json;
      };
      record_tenant_email_provider_facts: {
        Args: {
          p_actor_user_id: string | null;
          p_connection_verified_at: string | null;
          p_facts: Json | null;
          p_membership_id: string | null;
        };
        Returns: Json;
      };
      record_website_recheck: {
        Args: {
          p_control: boolean | null;
          p_expires_at: string | null;
          p_generation: number | string | null;
          p_https: boolean | null;
          p_observed_at: string | null;
          p_refusals: boolean | null;
          p_registration: string | null;
        };
        Returns: boolean;
      };
      record_workflow_dispatch_failure: {
        Args: {
          p_attempt: number | null;
          p_error_code: string | null;
          p_error_message: string | null;
          p_request_id: string | null;
          p_retry_delay_seconds?: number | null;
          p_retryable?: boolean | null;
        };
        Returns: Json;
      };
      record_workflow_dispatch_outcome: {
        Args: {
          p_attempt_already_counted?: boolean | null;
          p_dispatched: boolean | null;
          p_error_code: string | null;
          p_error_message: string | null;
          p_event_ids: string[] | null;
          p_request_id: string | null;
          p_retry_backoff_seconds: number | null;
        };
        Returns: Json;
      };
      recurring_due_work: {
        Args: { p_limit: number | null };
        Returns: {
          detail: Json;
          id: string;
          kind: string;
          tenant_id: string;
        }[];
      };
      recurring_event_types: {
        Args: Record<PropertyKey, never>;
        Returns: string[];
      };
      recurring_restart_terms: {
        Args: { p_actor: Json | null; p_group: string | null };
        Returns: Json;
      };
      redeem_account_claim: {
        Args: { p_tenant_id: string; p_token: string | null };
        Returns: Json;
      };
      redeem_protected_link: {
        Args: {
          p_existing_landing_digest: string | null;
          p_name_generation: number | null;
          p_new_landing_digest: string | null;
          p_selector: string | null;
          p_surface: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      redeem_recurring_proof: {
        Args: {
          p_landing_digest: string | null;
          p_selector: string | null;
          p_tenant_id: string;
          p_token: string | null;
        };
        Returns: Json;
      };
      redeem_sign_in: {
        Args: {
          p_code_digest: string | null;
          p_expected_tenant_id: string;
          p_landing_digest: string | null;
          p_selector: string | null;
          p_verifier_digest: string | null;
        };
        Returns: Json;
      };
      reduce_deferred_dispute: {
        Args: { p_attempt: number | null; p_event_id: string | null };
        Returns: Json;
      };
      reduce_deferred_refund: {
        Args: { p_attempt: number | null; p_event_id: string | null };
        Returns: Json;
      };
      refuse_agent_connection: {
        Args: { p_request_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      register_imports_source_namespace: {
        Args: {
          p_installation: string | null;
          p_mode: string | null;
          p_source_system: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      register_support_address_setup: {
        Args: {
          p_expected_revision: number | null;
          p_request_id: string | null;
          p_setup_id: string | null;
          p_takes_from_inbox_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      reject_accounting_connection: {
        Args: {
          p_attempt_id: string | null;
          p_correlation_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      reject_ministry_update: {
        Args: {
          p_post_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
          p_version: number | null;
        };
        Returns: undefined;
      };
      release_contribution_refund_claim_locked: {
        Args: {
          p_correction_request_id?: string | null;
          p_expected_updated_at: string | null;
          p_idempotency_key: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      release_eve_engineering_monitor_lease: {
        Args: {
          p_checkpoint: string | null;
          p_error_summary: string | null;
          p_lease_token: string | null;
          p_monitor_id: string | null;
          p_next_run_at: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      release_eve_engineering_monitor_lease_for_worker: {
        Args: {
          p_checkpoint: string | null;
          p_error_summary: string | null;
          p_expected_tenant_id: string;
          p_lease_token: string | null;
          p_monitor_id: string | null;
          p_next_run_at: string | null;
        };
        Returns: boolean;
      };
      release_eve_replay_artifact_deletion: {
        Args: {
          p_artifact_id: string | null;
          p_deletion_started_at?: string | null;
        };
        Returns: Json;
      };
      release_import_legal_hold: {
        Args: {
          p_hold_id: string | null;
          p_operation_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      release_link_issuance_lease: {
        Args: { p_account: string | null; p_token: string | null };
        Returns: undefined;
      };
      release_reimbursement_package: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_handed_on: string | null;
          p_handed_to: string | null;
          p_method: string | null;
          p_package_id: string | null;
          p_reference: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      release_sign_in: {
        Args: {
          p_expected_tenant_id: string;
          p_landing_digest: string | null;
          p_selector: string | null;
        };
        Returns: boolean;
      };
      release_sign_in_attempt: {
        Args: {
          p_account: string | null;
          p_address: string | null;
          p_cleared: boolean | null;
          p_window: string | null;
        };
        Returns: undefined;
      };
      release_workflow_work_claim: {
        Args: {
          p_claim_id: string | null;
          p_status?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      relink_staged_gift_donor:
        | {
            Args: {
              p_donor_id: string | null;
              p_expected_updated_at: string | null;
              p_reason: string | null;
              p_source_surface: string | null;
              p_staged_gift_id: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          }
        | {
            Args: {
              p_confirmed: boolean | null;
              p_donor_id: string | null;
              p_expected_updated_at: string | null;
              p_reason: string | null;
              p_source_surface: string | null;
              p_staged_gift_id: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          };
      rename_data_import: {
        Args: {
          p_expected_name_version: number | null;
          p_import_id: string | null;
          p_name: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      renew_workflow_chunk: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_fencing_token: number | null;
          p_lease_seconds: number | null;
        };
        Returns: Json;
      };
      repair_site_address: {
        Args: {
          p_path: string | null;
          p_request_key: string | null;
          p_revision: string | null;
          p_site_id: string | null;
          p_target_release_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      replace_staged_gift_allocations: {
        Args: {
          p_allocations: Json | null;
          p_expected_status: string | null;
          p_staged_gift_id: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      report_import_purge: { Args: Record<PropertyKey, never>; Returns: Json };
      report_import_sweep_page: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      request_contribution_change: {
        Args: {
          p_action: string | null;
          p_confirmed: boolean | null;
          p_direct: boolean | null;
          p_gift_id: string | null;
          p_key: string | null;
          p_proposal: Json | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      request_data_import_file_read: {
        Args: {
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_read_revision: number | null;
          p_separator: string | null;
          p_sheet?: number | null;
          p_tenant_id: string;
          p_upload_id: string | null;
        };
        Returns: Json;
      };
      request_data_import_plan: {
        Args: {
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      request_eve_policy_approval: {
        Args: {
          p_action_id: string | null;
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      request_eve_policy_approval_for_session: {
        Args: {
          p_action_id: string | null;
          p_audit_id: string | null;
          p_target_key: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      request_gift_refund: {
        Args: {
          p_amount: number | null;
          p_command: string | null;
          p_confirmed: boolean | null;
          p_gift_id: string | null;
          p_lines: Json | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      request_import_sweeps: {
        Args: { p_limit: number | null };
        Returns: {
          context: NonNullable<Json>;
          created_at: string;
          dead_letter_at: string | null;
          dispatch_attempts: number;
          dispatched_at: string | null;
          event_ids: string[];
          id: string;
          idempotency_key: string;
          last_error_code: string | null;
          last_error_message: string | null;
          lease_expires_at: string | null;
          max_attempts: number;
          next_attempt_at: string;
          product_area: string;
          schema_version: number;
          status: string;
          subject_id: string;
          subject_type: string;
          tenant_id: string;
          updated_at: string;
          workflow_name: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "workflow_dispatch_requests";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      request_receipt_resend: {
        Args: {
          p_donation_id: string | null;
          p_evidence?: Json | null;
          p_request_key: string | null;
          p_resend_of: string | null;
          p_source_surface: string | null;
          p_staged_gift_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      request_receipt_resends: {
        Args: {
          p_batch_key: string | null;
          p_confirmation: Json | null;
          p_items: Json | null;
          p_preview: Json | null;
          p_reason: string | null;
          p_selection: Json | null;
          p_source_surface: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      request_recurring_proof: {
        Args: { p_group: string | null; p_tenant: string };
        Returns: Json;
      };
      request_reply_mailbox_check: {
        Args: {
          p_address: string | null;
          p_label: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      request_reply_route_check: {
        Args: {
          p_generation: number | null;
          p_request_id: string | null;
          p_setup_id: string | null;
          p_tenant_id: string;
          p_test_mailbox_id: string | null;
        };
        Returns: Json;
      };
      request_reviewed_gift_change: {
        Args: {
          p_action: string | null;
          p_command: string | null;
          p_confirmed: boolean | null;
          p_gift_id: string | null;
          p_proposal: Json | null;
          p_reason: string | null;
          p_reviewed_version: string | null;
          p_revision: number | null;
        };
        Returns: Json;
      };
      request_site_publish: {
        Args: {
          p_expected_navigation_release_id?: string | null;
          p_expected_page_release_id?: string | null;
          p_fund_id: string | null;
          p_locale: string | null;
          p_ministry_assignment_id: string | null;
          p_navigation_body?: Json | null;
          p_navigation_doc_id: string | null;
          p_navigation_referenced_fund_ids?: string[] | null;
          p_navigation_referenced_page_paths?: string[] | null;
          p_navigation_referenced_worker_ids?: string[] | null;
          p_navigation_updated_at: string | null;
          p_page_body?: Json | null;
          p_page_doc_id: string | null;
          p_page_referenced_page_paths?: string[] | null;
          p_page_slug: string | null;
          p_page_version_id: string | null;
          p_page_version_updated_at?: string | null;
          p_reach: string | null;
          p_referenced_fund_ids: string[] | null;
          p_referenced_worker_ids: string[] | null;
          p_request_fingerprint?: string | null;
          p_request_key?: string | null;
          p_site_id: string | null;
          p_subject_kind: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      request_waiting_import: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
        };
        Returns: Json;
      };
      reserve_donor_login: {
        Args: {
          p_link_selector: string | null;
          p_mailbox: string | null;
          p_site_id: string | null;
        };
        Returns: {
          login_address: string;
          user_id: string;
        }[];
      };
      reserve_login_finish: {
        Args: { p_user_id: string | null };
        Returns: Json;
      };
      reserve_sign_in_attempt: {
        Args: { p_account: string | null; p_address: string | null };
        Returns: string;
      };
      reset_unconfirmed_login: {
        Args: { p_user_id: string | null };
        Returns: Json;
      };
      resolve_command_assignment: {
        Args: { p_tenant_id: string };
        Returns: Json;
      };
      resolve_donor_account_name: {
        Args: { p_label: string | null };
        Returns: {
          current_label: string;
          display_name: string;
          tenant_id: string;
        }[];
      };
      resolve_eve_shared_context_conflict: {
        Args: { p_resolution: Json | null };
        Returns: undefined;
      };
      resolve_eve_shared_context_conflict_for_session: {
        Args: { p_resolution: Json | null; p_tenant_id: string };
        Returns: Json;
      };
      resolve_external_identifier: {
        Args: { p_external_id: string | null; p_source: string | null };
        Returns: {
          target_id: string;
          target_type: string;
        }[];
      };
      resolve_gift_hold: {
        Args: {
          p_hold_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      resolve_home_host: {
        Args: { p_host: string | null };
        Returns: {
          primary_domain: string;
        }[];
      };
      resolve_media_finalize_generation: {
        Args: {
          p_asset_id: string | null;
          p_content_hash: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      resolve_parked_provider_work: {
        Args: {
          p_action: string | null;
          p_confirmed: boolean | null;
          p_event?: string | null;
          p_generation: number | null;
          p_id: string | null;
          p_kind: string | null;
          p_lines?: Json | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      resolve_signed_in_media_access: {
        Args: { p_asset_id: string | null };
        Returns: boolean;
      };
      resolve_signed_in_media_tenant: {
        Args: { p_asset_id: string | null };
        Returns: {
          reviewer_assignment_id: string;
          tenant_id: string;
        }[];
      };
      resolve_staff_media_access: {
        Args: { p_asset_id: string | null };
        Returns: {
          assignment_id: string;
          tenant_id: string;
        }[];
      };
      resolve_verified_host: {
        Args: { p_host: string | null };
        Returns: {
          generation: number;
          is_home: boolean;
          site_id: string;
          state: string;
          surfaces: string[];
          tenant_id: string;
        }[];
      };
      restore_email_template_version: {
        Args: {
          p_binding: Json | null;
          p_expected_version: number | null;
          p_sync_bindings: boolean | null;
          p_template_id: string | null;
          p_tenant_id: string;
          p_version: number | null;
        };
        Returns: Json;
      };
      restrict_worker_publication:
        | {
            Args: {
              p_do_not_publish: boolean | null;
              p_party_id: string | null;
              p_public_alias: string | null;
              p_reason: string | null;
              p_security_level: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          }
        | {
            Args: {
              p_alias_is_pseudonym: boolean | null;
              p_do_not_publish: boolean | null;
              p_party_id: string | null;
              p_public_alias: string | null;
              p_reason: string | null;
              p_security_level: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          };
      resume_data_import: {
        Args: {
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_left_out_fields: Json | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      resume_import: {
        Args: {
          p_batch_id: string | null;
          p_phase: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      resume_recurring_gift: {
        Args: {
          p_ends_on: string | null;
          p_group: string | null;
          p_key: string | null;
          p_rev: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      reveal_site_release: {
        Args: {
          p_reason: string | null;
          p_release_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      reveal_worker_identity: {
        Args: {
          p_party_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      reverse_import: {
        Args: {
          p_action: string | null;
          p_batch_id: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      reverse_import_chunk: {
        Args: { p_attempt: number | null; p_batch_id: string | null };
        Returns: Json;
      };
      review_eve_launch_manifest: {
        Args: {
          p_decision: string | null;
          p_manifest_id: string | null;
          p_reviewer_role: string | null;
          p_summary: string | null;
        };
        Returns: Json;
      };
      review_profile_revision: {
        Args: {
          p_decision: string | null;
          p_reason: string | null;
          p_revision_id: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      review_restriction_evidence: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_evidence_entry_id: string | null;
          p_evidence_ordinal: number | null;
          p_finding: string | null;
          p_fund_id: string | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_restriction_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      review_sealed_care_emergency: {
        Args: {
          p_note: string | null;
          p_review_id: string | null;
          p_saw_take_over: boolean | null;
        };
        Returns: Json;
      };
      review_site_page_branch: {
        Args: {
          p_offset?: number | null;
          p_page_doc_id: string | null;
          p_path: string | null;
          p_search?: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      review_staged_gift_allocations: {
        Args: {
          p_allocations: Json | null;
          p_expected_updated_at: string | null;
          p_reason: string | null;
          p_staged_gift_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      revoke_membership: {
        Args: {
          p_membership_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      revoke_membership_invitation: {
        Args: {
          p_invitation_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      rollback_eve_model_policy: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_expected_active_policy_id: string | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      rollback_eve_model_policy_for_session: {
        Args: {
          p_audit_id: string | null;
          p_expected_active_policy_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      run_local_giving_reconciliation: {
        Args: { p_after?: string | null };
        Returns: Json;
      };
      save_bank_reconciliation: {
        Args: {
          p_bank_account_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_reconciliation_id: string | null;
          p_statement: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_check_in_draft: {
        Args: {
          p_body: string | null;
          p_expected_revision: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_crm_tenant_table_default: {
        Args: {
          p_pinned_action_id: string | null;
          p_pinned_action_id_is_set: boolean | null;
          p_schema_version: number | null;
          p_settings_patch: Json | null;
          p_table_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          created_at: string;
          id: string;
          pinned_action_id: string | null;
          schema_version: number;
          settings: NonNullable<Json>;
          table_id: string;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        SetofOptions: {
          from: "*";
          to: "crm_table_tenant_defaults";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      save_crm_user_table_preference: {
        Args: {
          p_pinned_action_id: string | null;
          p_pinned_action_id_is_set: boolean | null;
          p_schema_version: number | null;
          p_settings_patch: Json | null;
          p_table_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          created_at: string;
          id: string;
          pinned_action_id: string | null;
          profile_id: string;
          schema_version: number;
          settings: NonNullable<Json>;
          table_id: string;
          tenant_id: string;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "crm_table_user_preferences";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      save_expense_claim: {
        Args: {
          p_amount_minor: number | null;
          p_business_purpose: string | null;
          p_claim_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_currency: string | null;
          p_expected_version: number | null;
          p_incurred_on: string | null;
          p_merchant: string | null;
          p_paid_by_claimant: boolean | null;
          p_support_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_expense_program: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_currency: string | null;
          p_expected_time_zone: string | null;
          p_expected_version: number | null;
          p_legal_entity_id: string | null;
          p_reviewer_id: string | null;
          p_starts_on: string | null;
          p_state: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_field_account_publication: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_version: number | null;
          p_legal_entity_id: string | null;
          p_profile: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_field_support_person: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_request: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_field_support_updates: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_version: number | null;
          p_gift_email: boolean | null;
          p_gift_in_app: boolean | null;
          p_gift_reversal_email: boolean | null;
          p_gift_reversal_in_app: boolean | null;
          p_membership_id: string | null;
          p_support_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_ministry_update: {
        Args: {
          p_content: string | null;
          p_expected_draft: boolean | null;
          p_expected_updated_at: string | null;
          p_media: Json | null;
          p_post_id: string | null;
          p_post_type: string | null;
          p_publish: boolean | null;
          p_tenant_id: string;
          p_title: string | null;
          p_visibility: string | null;
        };
        Returns: Json;
      };
      save_mission_control_automation_rule: {
        Args: {
          p_actions: Json | null;
          p_activation_status: string | null;
          p_conditions: Json | null;
          p_enabled: boolean | null;
          p_mode: string | null;
          p_name: string | null;
          p_rule_id: string | null;
          p_run_mode: string | null;
          p_tenant_id: string;
          p_trigger: Json | null;
        };
        Returns: Json;
      };
      save_support_address_setup: {
        Args: {
          p_address_policy: string | null;
          p_expected_revision: number | null;
          p_inbox_id: string | null;
          p_mail_service: string | null;
          p_path: string | null;
          p_public_address: string | null;
          p_request_id: string | null;
          p_setup_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_workspace_guide_draft: {
        Args: {
          p_command_id: string | null;
          p_draft: Json | null;
          p_expected_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      save_workspace_resource_draft: {
        Args: {
          p_command_id: string | null;
          p_draft: Json | null;
          p_expected_revision: number | null;
          p_resource_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      scan_crm_duplicates: {
        Args: { p_limit: number | null; p_scan_id: string | null };
        Returns: Json;
      };
      scan_crm_duplicates_now: {
        Args: { p_limit: number | null; p_tenant_id: string };
        Returns: Json;
      };
      seal_protected_landing: {
        Args: {
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_sealed_credential: string | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      sealed_care_case: {
        Args: { p_before_no: number | null; p_case_id: string | null };
        Returns: Json;
      };
      sealed_care_case_files: {
        Args: {
          p_before: string | null;
          p_before_id: string | null;
          p_case_id: string | null;
        };
        Returns: Json;
      };
      sealed_care_case_intakes: {
        Args: { p_case_id: string | null };
        Returns: Json;
      };
      sealed_care_case_log: {
        Args: {
          p_before: string | null;
          p_before_id: string | null;
          p_case_id: string | null;
        };
        Returns: Json;
      };
      sealed_care_cases: {
        Args: { p_personnel_id: string | null };
        Returns: Json;
      };
      sealed_care_intake: {
        Args: { p_before_no: number | null; p_intake_id: string | null };
        Returns: Json;
      };
      sealed_care_intakes: {
        Args: {
          p_before: string | null;
          p_before_id: string | null;
          p_closed: boolean | null;
        };
        Returns: Json;
      };
      sealed_care_people: { Args: { p_case_id: string | null }; Returns: Json };
      sealed_care_receiving: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      sealed_care_reviews: { Args: Record<PropertyKey, never>; Returns: Json };
      search_crm_donors: {
        Args: { p_tenant_id: string; p_term: string | null };
        Returns: {
          avatar_url: string;
          created_at: string;
          email: string;
          id: string;
          last_gift_date: string;
          location: string;
          ministry_assignment_id: string;
          missionary_id: string;
          name: string;
          notes: string;
          organization: string;
          phone: string;
          profile_id: string;
          status: string;
          tags: string[];
          tenant_id: string;
          title: string;
          total_given: number;
          type: string;
          updated_at: string;
        }[];
      };
      search_crm_records: {
        Args: {
          p_limit: number | null;
          p_recent_ids?: string[] | null;
          p_tenant_id: string;
          p_term: string | null;
        };
        Returns: {
          can_open_list: boolean;
          display_name: string;
          donor_id: string;
          is_recent: boolean;
          lifecycle_status: string;
          matched_by: string;
          org_type: string;
          party_id: string;
          party_kind: string;
          worker_id: string;
        }[];
      };
      search_donor_ids: {
        Args: {
          p_limit: number | null;
          p_tenant_id: string;
          p_term: string | null;
        };
        Returns: {
          id: string;
        }[];
      };
      search_support_tickets: {
        Args: {
          p_after_id: string | null;
          p_limit: number | null;
          p_queue_id: string | null;
          p_status: string | null;
          p_tags: string[] | null;
          p_tenant_id: string;
          p_term: string | null;
        };
        Returns: {
          assigned_to_profile_id: string | null;
          channel: string;
          contact_email_snapshot: string | null;
          contact_id: string | null;
          contact_name_snapshot: string | null;
          created_at: string;
          created_by: string;
          follow_up_at: string | null;
          id: string;
          priority: string;
          public_id: string;
          queue_id: string;
          status: string;
          subject: string;
          summary: string;
          tags: string[];
          tenant_id: string;
          updated_at: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "support_tickets";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      set_account_brand: {
        Args: { p_display_name: string | null; p_tenant_id: string };
        Returns: Json;
      };
      set_agent_rights: {
        Args: {
          p_agent_id: string | null;
          p_capabilities: string[] | null;
          p_expected_updated_at: string | null;
          p_expires_at: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_assignment_legal_entity: {
        Args: {
          p_is_granted: boolean | null;
          p_legal_entity_id: string | null;
          p_membership_id: string | null;
          p_reason: string | null;
          p_scope: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_auto_posting_enabled: {
        Args: {
          p_enabled: boolean | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_card_fee_setting: {
        Args: {
          p_choice: string | null;
          p_expected_revision: number | null;
          p_rate_bps: number | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_contribution_approval_policy:
        | {
            Args: {
              p_confirmed: boolean | null;
              p_mode: string | null;
              p_reason: string | null;
              p_stronger: string[] | null;
              p_suppressed: string[] | null;
            };
            Returns: Json;
          }
        | {
            Args: {
              p_confirmed: boolean | null;
              p_mode: string | null;
              p_reason: string | null;
              p_revision: string | null;
              p_second_approver_amount_cents: number | null;
              p_stronger: string[] | null;
              p_suppressed: string[] | null;
            };
            Returns: Json;
          };
      set_crm_party_kind: {
        Args: {
          p_kind: string | null;
          p_org_type?: string | null;
          p_party_ids: string[] | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_data_import_column_mode: {
        Args: {
          p_column: number | null;
          p_expected_revision: number | null;
          p_import_id: string | null;
          p_mode: string | null;
          p_operation_id: string | null;
          p_plan_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_deductibility_default: {
        Args: {
          p_legal_entity_id: string | null;
          p_policy: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_donor_avatar: {
        Args: { p_asset_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      set_eve_admin_memory_auto_save: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_category: string | null;
          p_enabled: boolean | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      set_eve_admin_memory_auto_save_setting: {
        Args: {
          p_audit_id: string | null;
          p_category: string | null;
          p_enabled: boolean | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      set_eve_kill_switch: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_enabled: boolean | null;
          p_expected_state_version: number | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_reason: string | null;
          p_switch_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_eve_kill_switch_for_operator: {
        Args: {
          p_audit_id: string | null;
          p_enabled: boolean | null;
          p_expected_state_version: number | null;
          p_reason: string | null;
          p_switch_key: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_eve_notification_channel: {
        Args: {
          p_channel: string | null;
          p_enabled: boolean | null;
          p_minimum_severity: string | null;
          p_paused: boolean | null;
          p_request_id: string | null;
          p_rich_detail_enabled: boolean | null;
        };
        Returns: Json;
      };
      set_eve_notification_recipient: {
        Args: {
          p_enabled: boolean | null;
          p_opted_out: boolean | null;
          p_profile_id: string | null;
          p_request_id: string | null;
        };
        Returns: Json;
      };
      set_eve_release_control: {
        Args: {
          p_expected_state_version: number | null;
          p_mode: string | null;
          p_reason: string | null;
        };
        Returns: Json;
      };
      set_eve_release_safety_control: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_expected_state_version: number | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_mode: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_eve_retention_hold: {
        Args: {
          p_hold_type: string | null;
          p_reason: string | null;
          p_scope_type: string | null;
          p_target_id: string | null;
        };
        Returns: Json;
      };
      set_field_support_source: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_sources: Json | null;
          p_support_assignment_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_fund_deductibility: {
        Args: {
          p_answer: Json | null;
          p_fund_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_gift_line_deductibility: {
        Args: {
          p_answer: Json | null;
          p_line_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_import_reversal_everywhere: {
        Args: { p_expected_revision: number | null; p_on: boolean | null };
        Returns: Json;
      };
      set_large_gift_threshold: {
        Args: {
          p_reason: string | null;
          p_tenant_id: string;
          p_threshold_cents: number | null;
        };
        Returns: Json;
      };
      set_legal_entity_tax_id: {
        Args: {
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_tax_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_legal_entity_tax_time_zone: {
        Args: {
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
          p_time_zone: string | null;
        };
        Returns: Json;
      };
      set_manual_attention_flag: {
        Args: {
          p_manual_attention: boolean | null;
          p_personnel_id: string | null;
        };
        Returns: {
          id: string;
        }[];
      };
      set_missionary_gift_statement: {
        Args: {
          p_expected_version: number | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_statement: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_organization_fund_code: {
        Args: {
          p_fund_code: string | null;
          p_fund_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_organization_fund_shortcuts: {
        Args: { p_fund_ids: string[] | null; p_tenant_id: string };
        Returns: Json;
      };
      set_organization_fund_visibility: {
        Args: {
          p_fund_id: string | null;
          p_public_visibility: string | null;
          p_reason?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_own_member_care: {
        Args: {
          p_enabled: boolean | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_partner_update_access: {
        Args: {
          p_donor_id: string | null;
          p_removed: boolean | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      set_publication_policy: {
        Args: {
          p_ministry_assignment_id: string | null;
          p_mode: string | null;
          p_path: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      set_publication_reach_default: {
        Args: {
          p_default_reach: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_recurring_pm: {
        Args: {
          p_card: Json | null;
          p_group: string | null;
          p_key: string | null;
          p_pm_id: string | null;
          p_rev: number | null;
          p_setup: string | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      set_sealed_care_case_closed: {
        Args: { p_case_id: string | null; p_closed: boolean | null };
        Returns: Json;
      };
      set_sealed_care_intake_closed: {
        Args: { p_closed: boolean | null; p_intake_id: string | null };
        Returns: Json;
      };
      set_sealed_care_participant: {
        Args: {
          p_care_role: string | null;
          p_case_id: string | null;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      set_sealed_care_receiver: {
        Args: { p_receives: boolean | null; p_user_id: string | null };
        Returns: Json;
      };
      set_site_identity: {
        Args: {
          p_footer_credit?: boolean | null;
          p_name?: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_site_status: {
        Args: {
          p_site_id: string | null;
          p_status: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_starting_guide_invitation_hidden: {
        Args: { p_hidden: boolean | null; p_tenant_id: string };
        Returns: boolean;
      };
      set_support_agent: {
        Args: {
          p_active: boolean | null;
          p_request_id: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      set_support_inbox_cover: {
        Args: {
          p_expected_user_ids: string[] | null;
          p_inbox_id: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
          p_user_ids: string[] | null;
        };
        Returns: Json;
      };
      set_tenant_status: {
        Args: {
          p_reason: string | null;
          p_status: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      set_worker_identity: {
        Args: {
          p_display_name: string | null;
          p_legal_name: string | null;
          p_party_id: string | null;
          p_precise_location: string | null;
          p_public_alias: string | null;
          p_real_country: string | null;
          p_reason: string | null;
          p_security_level: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      settle_bank_reconciliation: {
        Args: {
          p_action: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_reconciliation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      settle_due_field_account_gift: {
        Args: { p_gift_id: string | null };
        Returns: Json;
      };
      settle_import_stop: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_fencing_token: number | null;
          p_is_sure: boolean | null;
          p_part_rows: number | null;
          p_unsure_rows: number | null;
        };
        Returns: Json;
      };
      settle_payout: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_payout: Json | null;
          p_reason: string | null;
          p_review_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      settle_processor_money: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_money: Json | null;
          p_reason: string | null;
          p_review_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      settle_sign_in_attempt: {
        Args: {
          p_account: string | null;
          p_address: string | null;
          p_outcome: string | null;
          p_window: string | null;
        };
        Returns: undefined;
      };
      settlement_due_work: {
        Args: { p_limit: number | null };
        Returns: {
          id: string;
          tenant_id: string;
        }[];
      };
      signed_in_gift_for_fund: {
        Args: {
          p_fund_id: string | null;
          p_request: Json | null;
          p_step: string | null;
        };
        Returns: Json;
      };
      signed_in_gift_for_worker: {
        Args: {
          p_missionary_id: string | null;
          p_request: Json | null;
          p_step: string | null;
        };
        Returns: Json;
      };
      signed_in_giver_starts_unnamed: {
        Args: {
          p_fund_id: string | null;
          p_missionary_id: string | null;
          p_user_id: string | null;
        };
        Returns: boolean;
      };
      signed_in_recurring_gift_for_fund: {
        Args: { p_fund_id: string | null; p_req: Json | null };
        Returns: Json;
      };
      signed_in_recurring_gift_for_worker: {
        Args: { p_missionary_id: string | null; p_req: Json | null };
        Returns: Json;
      };
      site_pages_withdrawn_for_safety: {
        Args: Record<PropertyKey, never>;
        Returns: {
          doc_id: string;
          doc_kind: string;
          locale: string;
          safety_hold_lifted: boolean;
          site_id: string;
          withdrawn_at: string;
        }[];
      };
      skip_recurring_gift: {
        Args: {
          p_date: string | null;
          p_group: string | null;
          p_key: string | null;
          p_rev: number | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      sole_recovery_membership: {
        Args: { p_email: string | null };
        Returns: {
          membership_id: string;
          tenant_id: string;
        }[];
      };
      staff_contribution_agreement: {
        Args: { p_pledge_id: string | null };
        Returns: {
          amount: number;
          currency: string;
          frequency: string;
          fund_id: string;
          id: string;
          last_linked_gift_date: string;
          linked_gift_count: number;
          missionary_id: string;
          next_charge_at: string;
          next_payment_date: string;
          status: string;
          stripe_subscription_id: string;
        }[];
      };
      staff_contribution_list: {
        Args: {
          p_after_id?: string | null;
          p_after_value?: string | null;
          p_amount_max?: number | null;
          p_amount_min?: number | null;
          p_anonymous_only?: boolean | null;
          p_descending?: boolean | null;
          p_donation_ids?: string[] | null;
          p_donation_types?: string[] | null;
          p_fund_ids?: string[] | null;
          p_gift_date_from?: string | null;
          p_gift_date_to?: string | null;
          p_limit?: number | null;
          p_missionary_ids?: string[] | null;
          p_payment_methods?: string[] | null;
          p_receipt_statuses?: string[] | null;
          p_search_donor_ids?: string[] | null;
          p_search_pattern?: string | null;
          p_sort?: string | null;
          p_sources?: string[] | null;
          p_statuses?: string[] | null;
        };
        Returns: {
          amount: number;
          campaign_id: string;
          completed_at: string;
          created_at: string;
          currency: string;
          donation_type: string;
          donor_id: string;
          error_code: string;
          error_message: string;
          failed_at: string;
          fund_id: string;
          gift_date: string;
          giver_withheld: boolean;
          has_provider_charge: boolean;
          id: string;
          intake_email: string;
          intake_first_name: string;
          intake_format: string;
          intake_last_name: string;
          is_anonymous: boolean;
          is_recurring: boolean;
          livemode: boolean;
          missionary_id: string;
          notes: string;
          payment_method: string;
          pledge_id: string;
          pledge_linked: boolean;
          processed_at: string;
          provider_account_ref: string;
          recurring_interval: string;
          refund_amount: number;
          refunded_at: string;
          source: string;
          status: string;
          stripe_charge_id: string;
          stripe_payment_intent_id: string;
          stripe_refund_ids: string[];
          tenant_id: string;
          updated_at: string;
        }[];
      };
      staff_contributions_summary: {
        Args: Record<PropertyKey, never>;
        Returns: {
          average_gift: number;
          pending_amount: number;
          pending_count: number;
          recurring_count: number;
          successful_count: number;
          total_received: number;
        }[];
      };
      staff_crm_person_record: {
        Args: { p_donor_id: string | null; p_limit?: number | null };
        Returns: Json;
      };
      staff_donor_activities: {
        Args: { p_donor_id: string | null; p_limit?: number | null };
        Returns: {
          amount: number;
          created_at: string;
          date: string;
          description: string;
          id: string;
          title: string;
          type: string;
        }[];
      };
      staff_donor_intake_gifts: {
        Args: {
          p_donation_ids?: string[] | null;
          p_donor_id?: string | null;
          p_limit?: number | null;
        };
        Returns: {
          amount: number;
          created_at: string;
          currency: string;
          donation_type: string;
          donor_id: string;
          fund_id: string;
          gift_date: string;
          has_provider_charge: boolean;
          id: string;
          intake_format: string;
          is_recurring: boolean;
          missionary_id: string;
          pledge_id: string;
          recurring_interval: string;
          refund_amount: number;
          refunded_at: string;
          status: string;
          updated_at: string;
        }[];
      };
      staff_donor_legacy_gifts: {
        Args: {
          p_after_id?: string | null;
          p_donor_id: string | null;
          p_limit?: number | null;
        };
        Returns: {
          amount: number;
          currency: string;
          fund_id: string;
          id: string;
          missionary_id: string;
          refund_amount: number;
          status: string;
        }[];
      };
      staff_donor_recipient_anonymity: {
        Args: { p_donor_ids: string[] | null };
        Returns: {
          id: string;
          is_anonymous_to_recipient: boolean;
        }[];
      };
      staff_filtered_contributions: {
        Args: {
          p_fund_ids?: string[] | null;
          p_missionary_ids?: string[] | null;
          p_receipt_statuses?: string[] | null;
        };
        Returns: {
          amount: number;
          campaign_id: string;
          completed_at: string;
          created_at: string;
          currency: string;
          donation_type: string;
          donor_id: string;
          error_code: string;
          error_message: string;
          failed_at: string;
          fund_id: string;
          gift_date: string;
          id: string;
          intake_format: string;
          is_recurring: boolean;
          missionary_id: string;
          notes: string;
          payment_method: string;
          pledge_id: string;
          processed_at: string;
          recurring_interval: string;
          refund_amount: number;
          refunded_at: string;
          source: string;
          status: string;
          stripe_charge_id: string;
          stripe_payment_intent_id: string;
          tenant_id: string;
          updated_at: string;
        }[];
      };
      staff_gift_command_history: {
        Args: {
          p_actions: string[] | null;
          p_donation_id: string | null;
          p_limit?: number | null;
        };
        Returns: {
          action: string;
          created_at: string;
          id: string;
          source_surface: string;
        }[];
      };
      staff_gift_commitment: {
        Args: { p_donation_id: string | null };
        Returns: Json;
      };
      staff_gift_list: {
        Args: {
          p_after_id?: string | null;
          p_after_value?: string | null;
          p_amount_max?: number | null;
          p_amount_min?: number | null;
          p_anonymous_only?: boolean | null;
          p_descending?: boolean | null;
          p_donation_ids?: string[] | null;
          p_donation_types?: string[] | null;
          p_fund_ids?: string[] | null;
          p_gift_date_from?: string | null;
          p_gift_date_to?: string | null;
          p_limit?: number | null;
          p_missionary_ids?: string[] | null;
          p_payment_methods?: string[] | null;
          p_receipt_statuses?: string[] | null;
          p_search_donor_ids?: string[] | null;
          p_search_pattern?: string | null;
          p_sort?: string | null;
          p_sources?: string[] | null;
          p_statuses?: string[] | null;
        };
        Returns: {
          amount: number;
          campaign_id: string;
          completed_at: string;
          created_at: string;
          currency: string;
          donation_type: string;
          donor_id: string;
          error_code: string;
          error_message: string;
          failed_at: string;
          fund_id: string;
          gift_date: string;
          giver_withheld: boolean;
          has_provider_charge: boolean;
          id: string;
          intake_email: string;
          intake_first_name: string;
          intake_format: string;
          intake_last_name: string;
          is_anonymous: boolean;
          is_recurring: boolean;
          livemode: boolean;
          missionary_id: string;
          notes: string;
          payment_method: string;
          pledge_id: string;
          pledge_linked: boolean;
          posted_only: boolean;
          processed_at: string;
          provider_account_ref: string;
          recorded_outside_asym: boolean;
          recurring_interval: string;
          refund_amount: number;
          refunded_at: string;
          source: string;
          status: string;
          stripe_charge_id: string;
          stripe_payment_intent_id: string;
          stripe_refund_ids: string[];
          tenant_id: string;
          updated_at: string;
        }[];
      };
      staff_gift_receipt_attempt: {
        Args: {
          p_attempt_id?: string | null;
          p_parent_id?: string | null;
          p_staged_gift_id: string | null;
        };
        Returns: {
          error_code: string;
          id: string;
          purpose: string;
          recipient_id: string;
          resend_of: string;
          status: string;
        }[];
      };
      staff_giving_months: {
        Args: { p_from_month?: string | null; p_to_month?: string | null };
        Returns: {
          currency: string;
          designated_cents: number;
          designated_gift_count: number;
          fee_cover_cents: number;
          month_start: string;
          ready: boolean;
        }[];
      };
      staff_giving_report_snapshot: {
        Args: {
          p_filters?: Json | null;
          p_from?: string | null;
          p_gift_limit?: number | null;
          p_slice: string | null;
          p_to_exclusive?: string | null;
        };
        Returns: Json;
      };
      staff_home_counts: {
        Args: { p_tenant_id: string };
        Returns: {
          active_fund_count: number;
          crm_record_count: number;
          missionary_count: number;
        }[];
      };
      staff_monthly_gifts: {
        Args: Record<PropertyKey, never>;
        Returns: {
          commitment_status: string;
          created_at: string;
          currency: string;
          donor_id: string;
          group_id: string;
          monthly_cents: number;
          needs_proof: boolean;
        }[];
      };
      staff_organization_funds_awaiting_review: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      staff_person_communications: {
        Args: { p_donor_id: string | null; p_limit?: number | null };
        Returns: {
          channel: string;
          complained: boolean;
          kind: string;
          occurred_at: string;
          outcome: string;
          stop_reason: string;
        }[];
      };
      staff_pledge_givers: {
        Args: { p_donor_id?: string | null };
        Returns: {
          donor_id: string;
          giver_withheld: boolean;
          pledge_id: string;
          updated_at: string;
        }[];
      };
      staff_post_authors: {
        Args: { p_post_ids: string[] | null };
        Returns: {
          author_photo: string;
          author_public_name: string;
          post_id: string;
        }[];
      };
      staff_posted_contribution_rows: {
        Args: { p_donation_ids: string[] | null; p_tenant_id: string };
        Returns: {
          correction_state: string;
          donation_id: string;
          line_count: number;
          lines: Json;
        }[];
      };
      staff_posted_lines_page: {
        Args: {
          p_after_date?: string | null;
          p_after_gift_id?: string | null;
          p_after_line?: number | null;
          p_donor_id?: string | null;
          p_from?: string | null;
          p_fund_id?: string | null;
          p_take?: number | null;
          p_to?: string | null;
          p_worker_id?: string | null;
        };
        Returns: {
          currency: string;
          designation: string;
          donor_id: string;
          effective_amount_cents: number;
          fund_id: string;
          gift_date: string;
          is_anonymous: boolean;
          is_void: boolean;
          legal_entity_id: string;
          line_number: number;
          missionary_id: string;
          posted_gift_id: string;
          posted_gift_line_id: string;
          recorded_outside_asym: boolean;
          tenant_id: string;
        }[];
      };
      staff_receipt_delivery_states:
        | {
            Args: { p_contribution_ids: string[] | null };
            Returns: {
              attempted_at: string;
              contribution_id: string;
              facts_version: number;
              next_attempt_at: string;
              reason: string;
              receipt_number: number;
              receipt_status: string;
              state: string;
            }[];
          }
        | {
            Args: {
              p_contribution_ids: string[] | null;
              p_include_attempts: boolean | null;
            };
            Returns: {
              attempt_id: string;
              attempted_at: string;
              can_retry_suppressed: boolean;
              contribution_id: string;
              facts_version: number;
              next_attempt_at: string;
              reason: string;
              receipt_number: number;
              receipt_status: string;
              state: string;
            }[];
          };
      staff_receipt_file_projection: {
        Args: { p_contribution_id: string | null };
        Returns: {
          byte_size: number;
          expected_projection_digests: string[];
          facts_id: string;
          facts_version: number;
          file_state: string;
          file_status: string;
          pending_reason: string;
          receipt_number: number;
          requires_projection_check: boolean;
          sha256: string;
          storage_key: string;
        }[];
      };
      staff_recurring_commitments: {
        Args: {
          p_donor?: string | null;
          p_limit?: number | null;
          p_status?: string | null;
          p_tenant: string;
        };
        Returns: Json;
      };
      staff_resolve_metrics_worker: {
        Args: { p_identifier: string | null };
        Returns: {
          id: string;
          tenant_id: string;
        }[];
      };
      staff_set_update_reader: {
        Args: {
          p_donor_id: string | null;
          p_removed: boolean | null;
          p_tenant_id: string;
          p_worker_id: string | null;
        };
        Returns: boolean;
      };
      staff_staged_gift_holds: {
        Args: { p_staged_gift_id: string | null };
        Returns: {
          created_at: string;
          id: string;
          reason: string;
          resolution_reason: string;
          resolved_at: string;
        }[];
      };
      staff_update_readers: {
        Args: {
          p_after_id?: string | null;
          p_after_name?: string | null;
          p_limit?: number | null;
          p_search?: string | null;
          p_worker_id: string | null;
        };
        Returns: {
          donor_id: string;
          has_sign_in: boolean;
          name: string;
          state: string;
        }[];
      };
      staff_worker_legacy_gifts: {
        Args: {
          p_after_created_at?: string | null;
          p_after_id?: string | null;
          p_donation_ids?: string[] | null;
          p_limit?: number | null;
          p_since: string | null;
          p_worker_id: string | null;
        };
        Returns: {
          amount: number;
          created_at: string;
          currency: string;
          donation_type: string;
          donor_id: string;
          fund_id: string;
          gift_date: string;
          id: string;
          missionary_id: string;
          refund_amount: number;
          status: string;
        }[];
      };
      stage_accounting_connection: {
        Args: {
          p_access_expires_at: string | null;
          p_attempt_id: string | null;
          p_companies: Json | null;
          p_correlation_id: string | null;
          p_credential_key_id: string | null;
          p_reachable_ids: string[] | null;
          p_refresh_expires_at: string | null;
          p_refresh_hard_expires_at: string | null;
          p_sealed_credentials: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      stage_data_import_rows: {
        Args: {
          p_first_position: number | null;
          p_import_id: string | null;
          p_plan_revision: number | null;
          p_rows: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      stage_import_chunk: {
        Args: {
          p_attempt: number | null;
          p_batch_id: string | null;
          p_eof: boolean | null;
          p_next: number | null;
          p_offset: number | null;
          p_rows: Json | null;
        };
        Returns: Json;
      };
      stage_import_plan_rows: {
        Args: {
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_first_position: number | null;
          p_rows: Json | null;
        };
        Returns: Json;
      };
      start_account_claim: { Args: { p_tenant_id: string }; Returns: Json };
      start_accounting_setup: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_revision: number | null;
          p_legal_entity_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_agent_connection: {
        Args: {
          p_address: string | null;
          p_capabilities: string[] | null;
          p_challenge: string | null;
          p_client_id: string | null;
          p_redirect_uri: string | null;
          p_request_id: string | null;
          p_state: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_backfill_donor_avatar: {
        Args: {
          p_byte_size: number | null;
          p_donor_id: string | null;
          p_mime_type: string | null;
          p_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      start_bank_statement_file: {
        Args: {
          p_byte_size: number | null;
          p_content_type: string | null;
          p_file_name: string | null;
        };
        Returns: Json;
      };
      start_care_media_upload: {
        Args: {
          p_byte_size: number | null;
          p_mime_type: string | null;
          p_purpose: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      start_cms_media_upload: {
        Args: {
          p_byte_size: number | null;
          p_details: Json | null;
          p_mime_type: string | null;
          p_operation_id: string | null;
          p_sha256: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_data_import: {
        Args: {
          p_kind: string | null;
          p_operation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_data_import_upload: {
        Args: {
          p_expected_revision: number | null;
          p_file_bytes: number | null;
          p_file_name: string | null;
          p_file_type: string | null;
          p_import_id: string | null;
          p_operation_id: string | null;
          p_profile_id: string | null;
          p_profile_version: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_domain_verification: {
        Args: {
          p_environment: string | null;
          p_host: string | null;
          p_site_id: string | null;
          p_surfaces: string[] | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_donor_avatar_upload: {
        Args: {
          p_byte_size: number | null;
          p_mime_type: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_eve_engineering_monitor_run_for_worker: {
        Args: {
          p_expected_tenant_id: string;
          p_monitor_id: string | null;
          p_policy_version: number | null;
          p_run_id: string | null;
          p_session_id: string | null;
          p_started_at: string | null;
        };
        Returns: boolean;
      };
      start_first_domain_verification: {
        Args: {
          p_environment: string | null;
          p_host: string | null;
          p_reason: string | null;
          p_site_id: string | null;
          p_surfaces: string[] | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_import_dry_run: {
        Args: { p_batch_id: string | null };
        Returns: Json;
      };
      start_media_upload: {
        Args: {
          p_byte_size: number | null;
          p_mime_type: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_opening_file: {
        Args: {
          p_byte_size: number | null;
          p_content_type: string | null;
          p_file_name: string | null;
        };
        Returns: Json;
      };
      start_own_media_upload: {
        Args: {
          p_byte_size: number | null;
          p_mime_type: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      start_sealed_care_case: {
        Args: {
          p_personnel_id: string | null;
          p_purpose: string | null;
          p_request_id: string | null;
        };
        Returns: Json;
      };
      start_sealed_care_case_from_intake: {
        Args: {
          p_intake_id: string | null;
          p_personnel_id: string | null;
          p_purpose: string | null;
          p_request_id: string | null;
        };
        Returns: Json;
      };
      start_sealed_care_emergency: {
        Args: {
          p_personnel_id: string | null;
          p_reason: string | null;
          p_request_id: string | null;
        };
        Returns: Json;
      };
      start_sealed_care_file: {
        Args: {
          p_byte_size: number | null;
          p_content_type: string | null;
          p_file_name: string | null;
        };
        Returns: Json;
      };
      start_settlement_read: {
        Args: { p_account_id: string | null };
        Returns: Json;
      };
      start_waiting_import: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
        };
        Returns: Json;
      };
      starting_guide_invitation_hidden: {
        Args: { p_tenant_id: string };
        Returns: boolean;
      };
      stash_protected_landing_session: {
        Args: {
          p_kind: string | null;
          p_landing_digest: string | null;
          p_name_generation: number | null;
          p_recipient_user_id: string | null;
          p_sealed_session: string | null;
          p_selector: string | null;
          p_surface: string | null;
        };
        Returns: Json;
      };
      stop_agent: {
        Args: {
          p_agent_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      stop_all_agents: {
        Args: { p_reason: string | null; p_tenant_id: string };
        Returns: Json;
      };
      stop_claimed_import: {
        Args: {
          p_code: string | null;
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_fencing_token: number | null;
        };
        Returns: Json;
      };
      stop_import_file_read: {
        Args: {
          p_code: string | null;
          p_dispatch_request_id: string | null;
          p_fencing_token?: number | null;
          p_sheets?: Json | null;
        };
        Returns: Json;
      };
      stop_import_job: {
        Args: {
          p_code: string | null;
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_only_waiting: boolean | null;
        };
        Returns: Json;
      };
      stop_import_plan: {
        Args: { p_code: string | null; p_dispatch_request_id: string | null };
        Returns: Json;
      };
      submit_expense_claim: {
        Args: {
          p_claim_id: string | null;
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_expected_version: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      submit_ministry_update: {
        Args: {
          p_content: string | null;
          p_expected_draft: boolean | null;
          p_expected_updated_at: string | null;
          p_media: Json | null;
          p_post_id: string | null;
          p_post_type: string | null;
          p_publish: boolean | null;
          p_tenant_id: string;
          p_title: string | null;
          p_visibility: string | null;
        };
        Returns: string;
      };
      submit_profile_revision: {
        Args: {
          p_display_name: string | null;
          p_photo_asset_id: string | null;
          p_story: string | null;
          p_tagline: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      support_add_private_note: {
        Args: {
          p_body_html?: string | null;
          p_body_text: string | null;
          p_conversation_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_admit_reply: {
        Args: {
          p_conversation_id: string | null;
          p_draft_id: string | null;
          p_frozen: Json | null;
          p_message: Json | null;
          p_reviewed_sha256: string | null;
          p_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_bulk_move_conversations: {
        Args: {
          p_confirm_resolved?: boolean | null;
          p_conversation_ids: string[] | null;
          p_destination_inbox_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_conversation_was_transferred: {
        Args: { p_conversation_id: string | null };
        Returns: boolean;
      };
      support_create_ticket: {
        Args: {
          p_contact_email: string | null;
          p_contact_id: string | null;
          p_contact_name: string | null;
          p_priority: string | null;
          p_public_id: string | null;
          p_queue_id: string | null;
          p_subject: string | null;
          p_summary: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_delete_inbound_route: {
        Args: { p_route_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      support_finish_inbound_dispatch: {
        Args: {
          p_claim_id: string | null;
          p_error_code: string | null;
          p_error_message: string | null;
          p_inbound_email_id: string | null;
          p_kind: string | null;
          p_request_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_mail_due: {
        Args: { p_asked: string[] | null; p_limit: number | null };
        Returns: Json;
      };
      support_mail_page: {
        Args: {
          p_asked: string[] | null;
          p_limit: number | null;
          p_since?: string | null;
        };
        Returns: Json;
      };
      support_member_names: {
        Args: { p_profile_ids: string[] | null; p_tenant_id: string };
        Returns: {
          first_name: string;
          last_name: string;
          profile_id: string;
        }[];
      };
      support_move_conversation:
        | {
            Args: {
              p_confirm_resolved?: boolean | null;
              p_conversation_id: string | null;
              p_destination_inbox_id: string | null;
              p_reason: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          }
        | {
            Args: {
              p_confirm_resolved: boolean | null;
              p_conversation_id: string | null;
              p_destination_inbox_id: string | null;
              p_reason: string | null;
              p_source_inbox_id: string | null;
              p_tenant_id: string;
            };
            Returns: Json;
          };
      support_prepare_reply: {
        Args: {
          p_conversation_id: string | null;
          p_draft_id: string | null;
          p_reviewed_sha256: string | null;
          p_revision: number | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_reply_desk: {
        Args: { p_conversation_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      support_request_inbound_retry: {
        Args: {
          p_inbound_email_id: string | null;
          p_kind: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_resume_route_reviews: {
        Args: {
          p_dispatch_request_id: string | null;
          p_expected_tenant_id: string;
          p_fencing_token: number | null;
          p_limit: number | null;
        };
        Returns: Json;
      };
      support_retry_bulk_move: {
        Args: {
          p_batch_operation_id: string | null;
          p_confirm_resolved?: boolean | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_retry_inbound_body: {
        Args: {
          p_expected_dispatch_id: string | null;
          p_inbound_email_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_retry_inbound_routing: {
        Args: {
          p_expected_dispatch_id: string | null;
          p_inbound_email_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_run_macro: {
        Args: {
          p_conversation_id: string | null;
          p_macro_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_save_inbound_route_and_resume: {
        Args: {
          p_domain_default_confirmed?: boolean | null;
          p_inbound_email_id: string | null;
          p_inbox_id: string | null;
          p_match_value: string | null;
          p_scope: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_save_reply_draft: {
        Args: {
          p_answers_message_id: string | null;
          p_body: Json | null;
          p_conversation_id: string | null;
          p_draft_id: string | null;
          p_messages_seen: number | null;
          p_revision: number | null;
          p_tenant_id: string;
          p_to_address: string | null;
          p_with_signature: boolean | null;
        };
        Returns: Json;
      };
      support_send_reply: {
        Args: {
          p_attachments?: Json | null;
          p_body_html: string | null;
          p_body_json: Json | null;
          p_body_text: string | null;
          p_conversation_id: string | null;
          p_mode: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      support_take_inbound_mail: {
        Args: {
          p_expected_tenant_id: string;
          p_inbound_email_id: string | null;
        };
        Returns: Json;
      };
      support_update_inbound_route: {
        Args: {
          p_inbox_id?: string | null;
          p_is_active?: boolean | null;
          p_route_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      take_agent_request: {
        Args: { p_access_digest: string | null; p_address: string | null };
        Returns: Json;
      };
      take_intake_attempt: {
        Args: {
          p_address: string | null;
          p_client_key: string | null;
          p_host: string | null;
          p_surface: string | null;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      take_link_issuance: {
        Args: { p_account: string | null; p_address: string | null };
        Returns: boolean;
      };
      take_link_issuance_lease: {
        Args: { p_account: string | null };
        Returns: string;
      };
      take_over_sealed_care_case: {
        Args: { p_case_id: string | null };
        Returns: Json;
      };
      take_sign_in_attempt: {
        Args: { p_account: string | null; p_address: string | null };
        Returns: string;
      };
      take_sign_in_mail: {
        Args: { p_account: string | null; p_address: string | null };
        Returns: boolean;
      };
      tenant_login_emails: {
        Args: { p_tenant_id: string; p_user_ids: string[] | null };
        Returns: {
          email: string;
          user_id: string;
        }[];
      };
      tenant_member_directory:
        | {
            Args: { p_tenant_id: string };
            Returns: {
              display_name: string;
              email: string;
              is_tenant_admin: boolean;
              membership_id: string;
              profile_id: string;
              role: string;
              staff_role: string;
              updated_at: string;
              user_id: string;
            }[];
          }
        | {
            Args: { p_profile_ids: string[] | null; p_tenant_id: string };
            Returns: {
              display_name: string;
              email: string;
              profile_id: string;
            }[];
          };
      tenant_member_profiles: {
        Args: {
          p_after_membership_id?: string | null;
          p_include_revoked?: boolean | null;
          p_limit?: number | null;
          p_profile_ids?: string[] | null;
          p_role?: string | null;
          p_tenant_admin?: boolean | null;
          p_tenant_id: string;
          p_user_ids?: string[] | null;
        };
        Returns: {
          is_live: boolean;
          is_tenant_admin: boolean;
          membership_id: string;
          profile_id: string;
          role: string;
          staff_role: string;
          user_id: string;
        }[];
      };
      tenant_membership_invitations: {
        Args: { p_tenant_id: string };
        Returns: {
          created_at: string;
          delivery_mode: string;
          email: string;
          expires_at: string;
          id: string;
          is_tenant_admin: boolean;
          mail_delivery: string;
          purpose: string;
          role: string;
          staff_role: string;
          status: string;
          tenant_id: string;
        }[];
      };
      tenant_membership_invitations_list: {
        Args: { p_tenant_id: string };
        Returns: {
          created_at: string;
          delivery_mode: string;
          email: string;
          expires_at: string;
          id: string;
          is_tenant_admin: boolean;
          mail_delivery: string;
          purpose: string;
          revocation_reason: string;
          revoked_at: string;
          role: string;
          staff_role: string;
          status: string;
          tenant_id: string;
        }[];
      };
      tenant_operators: { Args: { p_tenant_id: string }; Returns: Json };
      tenant_site_settings: { Args: { p_tenant_id: string }; Returns: Json };
      tenant_site_settings_v2: { Args: { p_tenant_id: string }; Returns: Json };
      touch_domain_verification_check: {
        Args: { p_attempt_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      touch_operator_domain_verification_check: {
        Args: { p_attempt_id: string | null; p_tenant_id: string };
        Returns: Json;
      };
      transfer_support_conversation: {
        Args: { p_conversation_id: string | null };
        Returns: Json;
      };
      trim_agent_credentials: {
        Args: { p_limit: number | null };
        Returns: number;
      };
      trim_sign_in_windows: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      try_reply_mailbox_code: {
        Args: {
          p_check_id: string | null;
          p_digests: Json | null;
          p_expected_tenant_id: string;
          p_user_id: string | null;
        };
        Returns: Json;
      };
      unassigned_support_conversations: {
        Args: {
          p_after_id: string | null;
          p_after_updated_at: string | null;
          p_inbox_id: string | null;
          p_label_slugs: string[] | null;
          p_limit: number | null;
          p_status: string | null;
          p_tenant_id: string;
          p_term: string | null;
        };
        Returns: {
          conversation_labels: Database["public"]["Tables"]["support_conversation_labels"]["Row"][];
          conversations: Database["public"]["Tables"]["support_conversations"]["Row"][];
          labels: Database["public"]["Tables"]["support_labels"]["Row"][];
          open_total: number;
          pending_total: number;
          snoozed_total: number;
          teams: Database["public"]["Tables"]["support_teams"]["Row"][];
          total: number;
        }[];
      };
      unreviewed_worker_security_levels: {
        Args: Record<PropertyKey, never>;
        Returns: {
          created_at: string;
          display_name: string;
          missionary_id: string;
          party_id: string;
          security_level: string;
        }[];
      };
      update_admin_post_comment: {
        Args: {
          p_comment_id: string | null;
          p_content: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      update_crm_household: {
        Args: {
          p_household_id: string | null;
          p_tenant_id: string;
          p_values: Json | null;
        };
        Returns: Json;
      };
      update_crm_organization: {
        Args: {
          p_organization_id: string | null;
          p_tenant_id: string;
          p_values: Json | null;
        };
        Returns: Json;
      };
      update_crm_table_named_view: {
        Args: {
          p_is_default: boolean | null;
          p_is_default_is_set: boolean | null;
          p_name: string | null;
          p_name_is_set: boolean | null;
          p_pinned_action_id: string | null;
          p_pinned_action_id_is_set: boolean | null;
          p_schema_version: number | null;
          p_settings: Json | null;
          p_settings_is_set: boolean | null;
          p_table_id: string | null;
          p_tenant_id: string;
          p_view_id: string | null;
        };
        Returns: {
          created_at: string;
          id: string;
          is_default: boolean;
          is_system: boolean;
          name: string;
          pinned_action_id: string | null;
          position: number | null;
          profile_id: string | null;
          schema_version: number;
          settings: NonNullable<Json>;
          system_key: string | null;
          table_id: string;
          tenant_id: string;
          updated_at: string;
          view_type: string;
          visibility: string;
        };
        SetofOptions: {
          from: "*";
          to: "crm_table_named_views";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      update_donor_portal_profile: {
        Args: {
          p_donor_patch?: Json | null;
          p_profile_patch?: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      update_email_template: {
        Args: {
          p_binding: Json | null;
          p_expected_version: number | null;
          p_patch: Json | null;
          p_sync_bindings: boolean | null;
          p_template_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      update_eve_admin_memory: {
        Args: {
          p_actor_id: string | null;
          p_actor_profile_id: string | null;
          p_actor_role: string | null;
          p_audit_id: string | null;
          p_category: string | null;
          p_content: string | null;
          p_entry_id: string | null;
          p_expected_version: number | null;
          p_initiator_id: string | null;
          p_initiator_type: string | null;
          p_tenant_id: string;
          p_title: string | null;
        };
        Returns: number;
      };
      update_eve_admin_memory_entry: {
        Args: {
          p_audit_id: string | null;
          p_category: string | null;
          p_content: string | null;
          p_entry_id: string | null;
          p_expected_version: number | null;
          p_tenant_id: string;
          p_title: string | null;
        };
        Returns: number;
      };
      update_giving_source_code: {
        Args: {
          p_is_active: boolean | null;
          p_label: string | null;
          p_reason: string | null;
          p_source_code_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      update_missionary_partner: {
        Args: {
          p_donor_id: string | null;
          p_patch: Json | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      update_organization_fund: {
        Args: {
          p_clear_public_note?: boolean | null;
          p_fund_id: string | null;
          p_name?: string | null;
          p_public_note?: string | null;
          p_restriction_class?: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      update_own_profile: {
        Args: {
          p_missionary_patch?: Json | null;
          p_profile_patch?: Json | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      update_pdf_template: {
        Args: {
          p_patch: Json | null;
          p_template_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      upsert_admin_location: {
        Args: {
          p_lat: number | null;
          p_linked_id: string | null;
          p_lng: number | null;
          p_location_id: string | null;
          p_status: string | null;
          p_summary: string | null;
          p_tenant_id: string;
          p_title: string | null;
          p_type: string | null;
        };
        Returns: Json;
      };
      upsert_care_goal: {
        Args: {
          p_goal_id?: string | null;
          p_personnel_id: string | null;
          p_status?: string | null;
          p_target_date?: string | null;
          p_title: string | null;
        };
        Returns: {
          id: string;
        }[];
      };
      upsert_care_requirement: {
        Args: {
          p_activity_type: string | null;
          p_interval_days: number | null;
          p_notes?: string | null;
          p_personnel_id: string | null;
          p_requirement_id?: string | null;
        };
        Returns: {
          id: string;
        }[];
      };
      upsert_eve_engineering_finding: {
        Args: {
          p_decision_summary: string | null;
          p_dedupe_key: string | null;
          p_id: string | null;
          p_monitor_id: string | null;
          p_observed_at: string | null;
          p_policy_version: number | null;
          p_run_id: string | null;
          p_safe_evidence: Json | null;
          p_severity: string | null;
          p_signal_type: string | null;
          p_status: string | null;
          p_target_id: string | null;
          p_target_revision: string | null;
          p_tenant_id: string;
        };
        Returns: {
          created_at: string;
          decision_summary: string;
          dedupe_key: string;
          downstream_outcome: NonNullable<Json>;
          first_observed_at: string;
          id: string;
          last_observed_at: string;
          monitor_id: string;
          observation_count: number;
          policy_version: number;
          run_id: string;
          safe_evidence: NonNullable<Json>;
          severity: string;
          signal_type: string;
          status: string;
          target_id: string;
          target_revision: string;
          tenant_id: string;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "eve_engineering_findings";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      upsert_tenant_email_settings: {
        Args: { p_settings: Json | null; p_tenant_id: string };
        Returns: Json;
      };
      upsert_workflow_notification_policy: {
        Args: { p_overrides: Json | null; p_tenant_id: string };
        Returns: Json;
      };
      user_membership_tenants: {
        Args: { p_user_id: string | null };
        Returns: string[];
      };
      web_studio_active_sites: { Args: { p_tenant_id: string }; Returns: Json };
      web_studio_address_source: {
        Args: {
          p_release_id: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: boolean;
      };
      web_studio_address_targets: {
        Args: {
          p_offset: number | null;
          p_page_doc_id: string | null;
          p_search: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      web_studio_fund_subject: {
        Args: { p_fund_id: string | null; p_tenant_id: string };
        Returns: {
          id: string;
          is_active: boolean;
          missionary_id: string;
          public_description: string;
          public_name: string;
          worker_security_level: string;
          worker_security_level_source: string;
        }[];
      };
      web_studio_live_site_pages: {
        Args: {
          p_locale?: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: {
          doc_id: string;
          path: string;
        }[];
      };
      web_studio_menu_placements: {
        Args: {
          p_page_doc_id: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      web_studio_missionary_subject: {
        Args: { p_missionary_id: string | null; p_tenant_id: string };
        Returns: {
          id: string;
          public_name: string;
          security_level: string;
          security_level_source: string;
        }[];
      };
      web_studio_old_addresses: {
        Args: {
          p_offset: number | null;
          p_page_doc_id: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      web_studio_organization_giving_fund: {
        Args: { p_tenant_id: string };
        Returns: {
          fund_id: string;
        }[];
      };
      web_studio_page_links: {
        Args: {
          p_page_doc_id?: string | null;
          p_parent_page_id?: string | null;
          p_paths: string[] | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      web_studio_publish_hold: {
        Args: {
          p_doc_id: string | null;
          p_doc_kind: string | null;
          p_tenant_id: string;
        };
        Returns: string;
      };
      web_studio_publish_hosts: {
        Args: { p_tenant_id: string };
        Returns: {
          host: string;
        }[];
      };
      web_studio_release_fund_unavailable: {
        Args: { p_release_id: string | null; p_tenant_id: string };
        Returns: boolean;
      };
      web_studio_release_standing: {
        Args: { p_release_ids: string[] | null; p_tenant_id: string };
        Returns: {
          fund_unavailable: boolean;
          giving_list_empty: boolean;
          release_id: string;
          served: boolean;
          subject_giving_off: boolean;
        }[];
      };
      web_studio_site_live_host: {
        Args: { p_site_id: string | null; p_tenant_id: string };
        Returns: {
          host: string;
        }[];
      };
      website_recheck_page: {
        Args: { p_after: number | string | null };
        Returns: {
          digest: string;
          generation: string;
          host: string;
          observed_at: string;
          record_name: string;
        }[];
      };
      withdraw_bank_evidence: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_observation_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      withdraw_bank_statement: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_legal_entity_id: string | null;
          p_reason: string | null;
          p_statement_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      withdraw_ministry_update: {
        Args: {
          p_post_id: string | null;
          p_reason: string | null;
          p_tenant_id: string;
        };
        Returns: undefined;
      };
      withdraw_own_ministry_update: {
        Args: { p_post_id: string | null; p_tenant_id: string };
        Returns: undefined;
      };
      withdraw_own_profile_revision: {
        Args: { p_revision_id: string | null; p_tenant_id: string };
        Returns: undefined;
      };
      withdraw_site_page_to: {
        Args: {
          p_doc_id: string | null;
          p_expected_release_id: string | null;
          p_reason: string | null;
          p_site_id: string | null;
          p_target_release_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      withdraw_site_release: {
        Args: {
          p_doc_id: string | null;
          p_doc_kind: string | null;
          p_expected_release_id: string | null;
          p_locale: string | null;
          p_reason: string | null;
          p_site_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      withdraw_workspace_resource: {
        Args: {
          p_command_id: string | null;
          p_correlation_id: string | null;
          p_resource_id: string | null;
          p_tenant_id: string;
        };
        Returns: Json;
      };
      worker_alias_warnings: {
        Args: Record<PropertyKey, never>;
        Returns: {
          assignment_id: string;
          sources: string[];
        }[];
      };
      worker_is_publishable: {
        Args: {
          p_worker: Omit<
            Database["public"]["Tables"]["missionaries"]["Row"],
            Database["public"]["Tables"]["missionaries"]["ComputedFields"]
          > | null;
        };
        Returns: boolean;
      };
      worker_public_display_name: {
        Args: {
          p_approved_profile_display_name: string | null;
          p_party_display_name: string | null;
          p_public_alias: string | null;
        };
        Returns: string;
      };
      worker_public_name: {
        Args: {
          p_worker: Omit<
            Database["public"]["Tables"]["missionaries"]["Row"],
            Database["public"]["Tables"]["missionaries"]["ComputedFields"]
          > | null;
        };
        Returns: string;
      };
      worker_public_profile: {
        Args: {
          p_worker: Omit<
            Database["public"]["Tables"]["missionaries"]["Row"],
            Database["public"]["Tables"]["missionaries"]["ComputedFields"]
          > | null;
        };
        Returns: Json;
      };
      worker_records: {
        Args: { p_assignment_id?: string | null };
        Returns: {
          assignment_id: string;
          created_at: string;
          display_name: string;
          do_not_publish: boolean;
          has_legal_identity: boolean;
          has_login: boolean;
          party_id: string;
          public_alias: string;
          security_level: string;
          security_level_source: string;
        }[];
      };
      worker_withdrawn_pages: {
        Args: { p_party_id: string | null };
        Returns: {
          basis: string;
          doc_id: string;
          doc_kind: string;
          locale: string;
          path: string;
          site_id: string;
          title: string;
          withdrawn_at: string;
        }[];
      };
      write_imported_person: {
        Args: {
          p_acting_profile_id: string | null;
          p_dispatch_request_id: string | null;
          p_fencing_token: number | null;
          p_import_id: string | null;
          p_plan_revision: number | null;
          p_row_number: number | null;
          p_separate_from: string[] | null;
          p_values: Json | null;
        };
        Returns: Json;
      };
      write_missionary_task: {
        Args: {
          p_operation: string | null;
          p_patch?: Json | null;
          p_task_id?: string | null;
          p_tenant_id: string;
        };
        Returns: {
          completed_at: string | null;
          created_at: string | null;
          deleted_at: string | null;
          description: string | null;
          donor_id: string | null;
          due_date: string | null;
          id: string;
          meaning_revision: number;
          ministry_assignment_id: string | null;
          missionary_id: string | null;
          priority: string | null;
          row_version: number;
          sort_key: number | null;
          status: string | null;
          task_type: string | null;
          tenant_id: string;
          title: string;
          updated_at: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "missionary_tasks";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
    };
    Enums: {
      crm_link_entity_type:
        | "supabase_auth_user"
        | "asym_profile"
        | "tenant_membership"
        | "crm_person"
        | "donor_profile"
        | "missionary_profile"
        | "cms_public_entity"
        | "stripe_customer"
        | "fund_or_project"
        | "pledge_or_relationship_commitment"
        | "payment_record"
        | "receipt_record"
        | "refund_record"
        | "statement_record"
        | "reconciliation_record"
        | "household"
        | "organization";
      crm_link_status:
        | "active"
        | "suspected_duplicate"
        | "merged"
        | "archived"
        | "rejected";
      field_sensitivity_category:
        | "public"
        | "contact"
        | "internal"
        | "financial"
        | "care"
        | "security";
      imports_migration_retention_class:
        | "final_export"
        | "superseded_export"
        | "run_staging"
        | "unfinished_upload"
        | "import_draft"
        | "import_file"
        | "reversal_prior_values"
        | "plan_edit_cell_values"
        | "run_evidence";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<
  keyof Database,
  "public"
>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      crm_link_entity_type: [
        "supabase_auth_user",
        "asym_profile",
        "tenant_membership",
        "crm_person",
        "donor_profile",
        "missionary_profile",
        "cms_public_entity",
        "stripe_customer",
        "fund_or_project",
        "pledge_or_relationship_commitment",
        "payment_record",
        "receipt_record",
        "refund_record",
        "statement_record",
        "reconciliation_record",
        "household",
        "organization",
      ],
      crm_link_status: [
        "active",
        "suspected_duplicate",
        "merged",
        "archived",
        "rejected",
      ],
      field_sensitivity_category: [
        "public",
        "contact",
        "internal",
        "financial",
        "care",
        "security",
      ],
      imports_migration_retention_class: [
        "final_export",
        "superseded_export",
        "run_staging",
        "unfinished_upload",
        "import_draft",
        "import_file",
        "reversal_prior_values",
        "plan_edit_cell_values",
        "run_evidence",
      ],
    },
  },
} as const;
