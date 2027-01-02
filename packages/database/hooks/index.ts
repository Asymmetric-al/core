"use client";

export {
  useDonorRecurring,
  useMonthlyChange,
  useMonthlyGiftProof,
  useMonthlyPauseReview,
  useMonthlyLineReview,
  useMonthlyDestinations,
  useMonthlyRestart,
  type MonthlyCardSetup,
  type MonthlyChange,
  type MonthlyGiftSource,
  type MonthlyPauseChoice,
  type MonthlyDestination,
  type MonthlyLineChoice,
  type MonthlyRestart,
} from "./donor-recurring";

export { useAdminContributionsInfiniteGrid } from "./admin-contributions-infinite";

export { useAdminCrmSearch, rememberCrmRecord } from "./admin-crm-search";

export { useCrmRelationshipEdges } from "./admin-crm-relationship-edges";

export {
  useCrmParties,
  useCrmPartyFacets,
  useSetCrmPartyKind,
  type PartyListQuery,
} from "./admin-crm-parties";

export {
  ADMIN_CRM_TASKS_QUERY_KEY,
  useCrmTasks,
  type CrmTaskListQuery,
} from "./admin-crm-tasks";

export {
  useCrmPartyViews,
  PartyViewError,
  type PartyViewEdit,
} from "./admin-crm-party-views";

export {
  ADMIN_CRM_DUPLICATES_QUERY_KEY,
  ADMIN_CRM_DUPLICATE_PAIR_QUERY_KEY,
  useCrmDuplicatePair,
  useCrmDuplicatePairs,
  useRunCrmDuplicateScan,
  type DuplicatePairsListQuery,
  type DuplicateScanOutcome,
} from "./admin-crm-duplicates";

export {
  ImportRequestError,
  importApi,
  importBatchIsActive,
  importBatchQueryKey,
  putImportFile,
  useActiveImport,
  useImportBatch,
} from "./use-import-batch";

export {
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY,
  ADMIN_CRM_RECORDS_QUERY_KEY,
  useAdminCrmRecordDetail,
  useCreateLinkedCrmNote,
} from "./admin-crm-detail";

export { useAdminCrmNotesGrid } from "./admin-crm-notes";

export {
  CRM_NOTE_OUTCOME_UNKNOWN,
  CrmNoteOutcomeUnknownError,
  isCrmNoteOutcomeUnknown,
} from "./crm-note-submission";

export {
  ADMIN_CRM_NAMED_VIEWS_QUERY_KEY,
  useCreateCrmNamedView,
  useCrmNamedViews,
  useDeleteCrmNamedView,
  useUpdateCrmNamedView,
} from "./admin-crm-named-views";

export {
  ADMIN_CRM_TABLE_PREFERENCES_QUERY_KEY,
  useCrmTablePreferences,
  useSaveCrmRowActionPin,
  useSaveCrmTenantDefault,
  useSaveCrmViewSettings,
} from "./admin-crm-table-preferences";

export {
  CRM_RELATIONSHIP_DOMAIN_OPTIONS,
  useAdminCrmRelationshipsGrid,
} from "./admin-crm-relationships";

export {
  crmReportExportHref,
  crmReportPeriodRange,
  useAdminCrmReport,
  type CrmReportGroup,
  type CrmReportPeriod,
  type CrmReportPeriodKey,
  type CrmReportSelection,
} from "./admin-crm-report";

export {
  useOrganizationFundGifts,
  useOrganizationFundsSummary,
  type OrganizationFundGiftsSelection,
} from "./organization-funds";

export { useDonorHistoryTransactions } from "./donor-history";

export {
  DONOR_FEED_POSTS_QUERY_KEY,
  fetchDonorFeedPosts,
  formatPostRelativeTime,
  mapToRecentUpdate,
  postAuthorName,
  postImages,
  postCategory,
  postInitials,
  postPlainText,
  postReadTime,
  postTitle,
  useDonorFeedPostPages,
  useDonorFeedPosts,
  type DonorFeedPost,
  type DonorFeedPostsOptions,
} from "./donor-feed-posts";

export {
  useCareDashboard,
  useMemberCareDashboardQuery,
  useMemberCareDetailQuery,
  useMemberCareHistory,
  useCarePersonnel,
  useCreateCareThreadPost,
  useCreateCarePrivateNote,
  useCreateOrUpdateCareGoal,
  useLogCareActivity,
  useUpsertCareRequirement,
  useSetManualAttentionFlag,
} from "./member-care";

export {
  isSealedCareRefused,
  sealedCareFileAddress,
  sealedCareFileProblem,
  useAddSealedCareEntry,
  useAddSealedCareFile,
  useEmergencyReviews,
  useEndEmergencyAccess,
  useHasEmergencyReviews,
  useSealedCareAccessOver,
  useReviewEmergencyAccess,
  useSealedCareCase,
  useSealedCareCases,
  useSealedCareLog,
  useSealedCarePeople,
  useSetSealedCarePerson,
  useSetSealedCaseClosed,
  useStartEmergencyAccess,
  useStartSealedCase,
  useSealedCareCaseFiles,
  useSealedCareCaseIntakes,
  useSealedCareIntake,
  useSealedCareIntakes,
  useSealedCareReceiving,
  useSetSealedCareIntakeClosed,
  useSetSealedCareReceiver,
  useStartCaseFromIntake,
  useTakeOverSealedCase,
} from "./sealed-care";

export {
  UNREVIEWED_WORKERS_COUNT_QUERY_KEY,
  useUnreviewedWorkersCount,
} from "./workers-review";

export {
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
  useMissionControlNeedsAttention,
  type MissionControlNeedsAttentionGroup,
  type MissionControlAttentionDestination,
  type MissionControlFollowUpAnswer,
  type MissionControlNeedsAttentionItem,
} from "./mission-control-tasks";

export {
  MISSION_CONTROL_AUTOMATIONS_QUERY_KEY,
  useMissionControlAutomations,
  type MissionControlAutomationActivationStatus,
  type MissionControlAutomationRuleDto,
  type MissionControlAutomationSummary,
} from "./mission-control-automations";

export {
  useLocations,
  useLinkedEntities,
  useUpsertLocation,
  useDeleteLocation,
} from "./admin-locations";

export { useMissionaryDonorRows } from "./missionary-donors";

export { usePartnerGifts } from "./partner-gifts";

export {
  useCreateDonorBillingPortalSession,
  useDonorPortalSnapshot,
  useDonorWallet,
  useUpdateDonorPortal,
} from "./donor-portal";

export type { DonorWallet, DonorWalletPaymentMethod } from "./donor-portal";

export {
  useMissionaryTaskCache,
  useMissionaryTaskCounts,
  useMissionaryTaskView,
} from "./missionary-tasks";

export type { MissionaryTaskCache } from "./missionary-tasks";

export {
  PENDING_FOLLOW_REQUESTS_QUERY_KEY,
  refreshPendingFollowRequestCount,
  useMissionaryPortalSnapshot,
  usePendingFollowRequestCount,
} from "./missionary-portal";

export {
  SUPPORT_AUTOMATION_ACTION_KINDS,
  SUPPORT_AUTOMATION_CONDITION_KINDS,
  SUPPORT_AUTOMATION_TRIGGERS,
  SUPPORT_CONVERSATION_STATUSES,
  SUPPORT_INBOX_LAYOUTS,
  SUPPORT_INBOX_SECTIONS,
  SUPPORT_INBOX_VIEWS,
  SUPPORT_LABEL_TONES,
  SUPPORT_PRIORITIES,
  supportAgentsCollection,
  supportAutomationRulesCollection,
  supportBusinessHoursCollection,
  supportCannedResponsesCollection,
  supportConversationsCollection,
  supportInboxSettingsCollection,
  supportInboxesCollection,
  supportLabelsCollection,
  supportMacrosCollection,
  supportNotificationPreferencesCollection,
  supportSavedViewsCollection,
  supportSignaturesCollection,
  supportSlaPoliciesCollection,
  supportTeamsCollection,
} from "../collections/support-hub";

export { useSupportInboxMoves } from "./support-hub";

export type {
  SupportAssignee,
  SupportAutomationAction,
  SupportAutomationActionKind,
  SupportAutomationCondition,
  SupportAutomationConditionKind,
  SupportAutomationRule,
  SupportAutomationTrigger,
  SupportBusinessHours,
  SupportCannedResponse,
  SupportContactRef,
  SupportConversation,
  SupportConversationStatus,
  SupportInbox,
  SupportInboxLayout,
  SupportInboxSection,
  SupportInboxSettings,
  SupportInboxView,
  SupportLabel,
  SupportLabelTone,
  SupportMacro,
  SupportMacroAction,
  SupportMessage,
  SupportMessageDeliveryState,
  SupportNotificationPreferences,
  SupportParticipant,
  SupportPriority,
  SupportReportSlice,
  SupportSavedView,
  SupportSavedViewFilter,
  SupportSignature,
  SupportSlaPolicy,
  SupportTeam,
} from "../collections/support-hub";

export type { DonorHistoryTransaction } from "./donor-history";

export type {
  DonorPortalDonation,
  DonorPortalGiftFund,
  DonorPortalGiftMissionary,
  DonorPortalPatch,
  DonorPortalRecurringGift,
  DonorPortalSnapshot,
} from "./donor-portal";

export type {
  MissionaryPortalSnapshot,
  MissionaryPortalTask,
} from "./missionary-portal";

export type {
  MemberCarePriority,
  MemberCareActivityType,
  MemberCarePersonnel,
  MemberCareActivity,
  MemberCarePrivateNote,
  MemberCareGoal,
  MemberCareRequirement,
  MemberCareDashboardResponse,
  MemberCareDetailResponse,
} from "./member-care";

export type { Location, LocationStatus, LocationType } from "./admin-locations";

export type { CrmGridRow } from "@asym/database/types";

export type { CrmNoteRow } from "@asym/database/types";

export type { CrmRelationshipRow } from "@asym/database/types";

export type {
  MissionaryDonorActivity,
  MissionaryDonorAddress,
  MissionaryDonorRow,
  MissionaryNamedDonorRow,
  MissionaryRecurringDonation,
  UpdateRemovalMessage,
} from "./missionary-donors";

export { useDebouncedValue } from "./use-debounced-value";
