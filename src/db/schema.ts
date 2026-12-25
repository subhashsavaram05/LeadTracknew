import {
  boolean,
  index,
  integer,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    firebaseUid: text('firebase_uid').unique(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    mobile: text('mobile').notNull().default(''),
    passwordHash: text('password_hash'),
    role: text('role').notNull(), // 'master_admin' | 'do' | 'agent'
    doId: integer('do_id'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('users_role_idx').on(table.role),
    index('users_do_id_idx').on(table.doId),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
  ],
);

export const leadStages = pgTable(
  'lead_stages',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull().unique(),
    category: text('category').notNull(), // 'open' | 'won' | 'lost'
    sortOrder: integer('sort_order').notNull(),
    colorHex: text('color_hex').notNull().default('#1D4ED8'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('lead_stages_sort_order_idx').on(table.sortOrder),
  ],
);

export const products = pgTable('products', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  code: text('code').notNull().default(''),
  description: text('description').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const leadSources = pgTable('lead_sources', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const leads = pgTable(
  'leads',
  {
    id: serial('id').primaryKey(),
    clientMutationId: text('client_mutation_id').unique(),
    agentId: integer('agent_id')
      .notNull()
      .references(() => users.id),
    doId: integer('do_id')
      .notNull()
      .references(() => users.id),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    mobile: text('mobile').notNull(),
    mobileNormalized: text('mobile_normalized').notNull(),
    area: text('area').notNull(),
    occupation: text('occupation').notNull().default(''),
    sourceId: integer('source_id')
      .notNull()
      .references(() => leadSources.id),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id),
    expectedAnnualPremium: numeric('expected_annual_premium', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    actualAnnualPremium: numeric('actual_annual_premium', { precision: 12, scale: 2 }),
    stageId: integer('stage_id')
      .notNull()
      .references(() => leadStages.id),
    notes: text('notes').notNull().default(''),
    nextFollowUpDate: text('next_follow_up_date'), // YYYY-MM-DD (IST)
    policyIssuedAt: timestamp('policy_issued_at', { withTimezone: true }),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('leads_do_mobile_unique').on(table.doId, table.mobileNormalized),
    index('leads_agent_id_idx').on(table.agentId),
    index('leads_do_id_idx').on(table.doId),
    index('leads_stage_id_idx').on(table.stageId),
    index('leads_last_activity_idx').on(table.lastActivityAt),
    index('leads_created_at_idx').on(table.createdAt),
    index('leads_policy_issued_idx').on(table.policyIssuedAt),
  ],
);

export const leadStageHistory = pgTable(
  'lead_stage_history',
  {
    id: serial('id').primaryKey(),
    leadId: integer('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    fromStageId: integer('from_stage_id').references(() => leadStages.id),
    toStageId: integer('to_stage_id')
      .notNull()
      .references(() => leadStages.id),
    changedById: integer('changed_by_id')
      .notNull()
      .references(() => users.id),
    note: text('note').notNull().default(''),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('lead_stage_history_lead_idx').on(table.leadId),
  ],
);

export const leadActivities = pgTable(
  'lead_activities',
  {
    id: serial('id').primaryKey(),
    leadId: integer('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    activityType: text('activity_type').notNull(), // 'note' | 'visit' | 'follow_up' | 'reassigned' | 'stage_change' | 'meeting' | 'created'
    summary: text('summary').notNull(),
    followUpDate: text('follow_up_date'),
    visitedAt: timestamp('visited_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('lead_activities_lead_idx').on(table.leadId),
    index('lead_activities_type_idx').on(table.activityType),
    index('lead_activities_visited_idx').on(table.visitedAt),
  ],
);

export const meetings = pgTable(
  'meetings',
  {
    id: serial('id').primaryKey(),
    leadId: integer('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    requestedById: integer('requested_by_id')
      .notNull()
      .references(() => users.id),
    requestedToId: integer('requested_to_id')
      .notNull()
      .references(() => users.id),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'accepted' | 'rescheduled' | 'declined' | 'completed'
    requestNote: text('request_note').notNull().default(''),
    responseReason: text('response_reason').notNull().default(''),
    outcome: text('outcome').notNull().default(''),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    respondedById: integer('responded_by_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('meetings_requested_by_idx').on(table.requestedById),
    index('meetings_requested_to_idx').on(table.requestedToId),
    index('meetings_lead_idx').on(table.leadId),
    index('meetings_status_idx').on(table.status),
  ],
);

export const monthlyTargets = pgTable(
  'monthly_targets',
  {
    id: serial('id').primaryKey(),
    agentId: integer('agent_id')
      .notNull()
      .references(() => users.id),
    doId: integer('do_id')
      .notNull()
      .references(() => users.id),
    monthIst: text('month_ist').notNull(), // YYYY-MM in Asia/Kolkata
    leadsTarget: integer('leads_target').notNull().default(0),
    meetingsTarget: integer('meetings_target').notNull().default(0),
    policiesTarget: integer('policies_target').notNull().default(0),
    premiumTarget: numeric('premium_target', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    setById: integer('set_by_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('targets_agent_month_unique').on(table.agentId, table.monthIst),
    index('targets_do_month_idx').on(table.doId, table.monthIst),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type LeadStageRow = typeof leadStages.$inferSelect;
export type ProductRow = typeof products.$inferSelect;
export type LeadSourceRow = typeof leadSources.$inferSelect;
export type LeadRow = typeof leads.$inferSelect;
export type MeetingRow = typeof meetings.$inferSelect;
export type MonthlyTargetRow = typeof monthlyTargets.$inferSelect;
