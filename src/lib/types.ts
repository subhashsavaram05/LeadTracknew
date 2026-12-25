export type UserId = string | number;
export type UserRole = 'master_admin' | 'do' | 'agent';
export type StageCategory = 'open' | 'won' | 'lost';
export type MeetingStatus = 'pending' | 'accepted' | 'rescheduled' | 'declined' | 'completed';

export interface AuthUser {
  id: UserId;
  email: string;
  name: string;
  mobile: string;
  role: UserRole;
  doId: UserId | null;
  doName: string | null;
  isActive: boolean;
  hasGoogleLinked: boolean;
}

export interface Stage {
  id: number;
  name: string;
  category: StageCategory;
  sortOrder: number;
  colorHex: string;
  isActive: boolean;
  leadCount?: number;
  historyCount?: number;
  inUse?: boolean;
}

export interface Product {
  id: number;
  name: string;
  code: string;
  description: string;
  isActive: boolean;
}

export interface LeadSource {
  id: number;
  name: string;
  isActive: boolean;
}

export interface TeamUser {
  id: UserId;
  email: string;
  name: string;
  mobile: string;
  role: UserRole;
  doId: UserId | null;
  doName: string | null;
  isActive: boolean;
  activeAgentCount?: number;
  leadCount?: number;
  openLeadCount?: number;
  issuedPolicyCount?: number;
  createdAt: string;
}

export interface LeadItem {
  id: number;
  clientMutationId: string | null;
  agentId: UserId;
  agentName: string;
  doId: UserId;
  doName: string;
  name: string;
  mobile: string;
  area: string;
  occupation: string;
  sourceId: number;
  sourceName: string;
  productId: number;
  productName: string;
  expectedAnnualPremium: number;
  actualAnnualPremium: number | null;
  stageId: number;
  stageName: string;
  stageCategory: StageCategory;
  stageColor: string;
  notes: string;
  nextFollowUpDate: string | null;
  policyIssuedAt: string | null;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
  isStale: boolean;
  daysSinceActivity: number;
}

export interface StageHistoryEntry {
  id: number;
  leadId: number;
  fromStageId: number | null;
  fromStageName: string | null;
  toStageId: number;
  toStageName: string;
  changedById: UserId;
  changedByName: string;
  changedByRole: UserRole;
  note: string;
  changedAt: string;
}

export interface LeadActivityEntry {
  id: number;
  leadId: number;
  userId: UserId;
  userName: string;
  userRole: UserRole;
  activityType: string;
  summary: string;
  followUpDate: string | null;
  visitedAt: string | null;
  createdAt: string;
}

export interface MeetingItem {
  id: number;
  leadId: number;
  leadName: string;
  leadArea: string;
  requestedById: UserId;
  requestedByName: string;
  requestedToId: UserId;
  requestedToName: string;
  requestedToRole: UserRole;
  scheduledAt: string;
  status: MeetingStatus;
  requestNote: string;
  responseReason: string;
  outcome: string;
  completedAt: string | null;
  respondedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeadDetail {
  lead: LeadItem;
  stageHistory: StageHistoryEntry[];
  activities: LeadActivityEntry[];
  meetings: MeetingItem[];
}

export interface TargetMetric {
  target: number;
  actual: number;
  percent: number;
}

export interface AgentTargetRow {
  agentId: UserId;
  agentName: string;
  agentEmail: string;
  agentActive: boolean;
  doId: UserId;
  doName: string;
  monthIst: string;
  leads: TargetMetric;
  meetings: TargetMetric;
  policies: TargetMetric;
  premium: TargetMetric;
  overallPercent: number;
}

export interface DashboardSummary {
  monthIst: string;
  totalLeads: number;
  openLeads: number;
  policiesIssued: number;
  lostLeads: number;
  staleLeads: number;
  upcomingFollowUps: number;
  expectedPipeline: number;
  actualPremiumTotal: number;
  meetingsPending: number;
  meetingsCompletedThisMonth: number;
  visitsThisMonth: number;
  targets: {
    leads: TargetMetric;
    meetings: TargetMetric;
    policies: TargetMetric;
    premium: TargetMetric;
  };
  stageDistribution: Array<{
    stageId: number;
    name: string;
    category: StageCategory;
    colorHex: string;
    count: number;
    expectedValue: number;
    sortOrder: number;
  }>;
  sourceBreakdown: Array<{
    sourceId: number;
    name: string;
    count: number;
  }>;
  productBreakdown: Array<{
    productId: number;
    name: string;
    count: number;
    issuedCount: number;
    actualPremium: number;
  }>;
  monthlyTrend: Array<{
    monthIst: string;
    label: string;
    leadsAdded: number;
    policiesIssued: number;
    actualPremium: number;
    meetingsHeld: number;
  }>;
  agentRanking: AgentTargetRow[];
  recentActivities: Array<{
    id: number;
    leadId: number;
    leadName: string;
    userName: string;
    activityType: string;
    summary: string;
    createdAt: string;
  }>;
}

export interface MetadataBundle {
  stages: Stage[];
  products: Product[];
  sources: LeadSource[];
  dos: Array<{ id: UserId; name: string; email: string; isActive: boolean }>;
  agents: Array<{ id: UserId; name: string; email: string; doId: UserId | null; doName: string | null; isActive: boolean }>;
  areas: string[];
  meetingRecipients: Array<{ id: UserId; name: string; role: UserRole; email: string }>;
}

export interface LeadFilters {
  search?: string;
  monthIst?: string;
  dateFrom?: string;
  dateTo?: string;
  doId?: UserId | null;
  agentId?: UserId | null;
  stageId?: number | null;
  category?: StageCategory | '';
  productId?: number | null;
  sourceId?: number | null;
  area?: string;
  staleOnly?: boolean;
  followUpDue?: boolean;
  issuedMonthIst?: string;
}

export interface OfflineQueuedLead {
  clientMutationId: string;
  userId: UserId;
  createdAtClient: string;
  payload: {
    name: string;
    mobile: string;
    area: string;
    occupation: string;
    sourceId: number;
    productId: number;
    expectedAnnualPremium: number;
    notes: string;
    nextFollowUpDate: string | null;
  };
  sourceName: string;
  productName: string;
  syncStatus: 'pending' | 'syncing' | 'duplicate' | 'error';
  errorMessage?: string;
}
