import { eq, sql } from 'drizzle-orm';
import { hashPassword } from '../lib/auth-crypto.ts';
import { getISTMonthKey, normalizeIndianMobile, shiftISTMonth } from '../lib/ist.ts';
import { db } from './index.ts';
import {
  leadActivities,
  leadSources,
  leadStageHistory,
  leadStages,
  leads,
  meetings,
  monthlyTargets,
  products,
  users,
} from './schema.ts';

export const DEFAULT_STAGES = [
  { name: 'New', category: 'open', sortOrder: 1, colorHex: '#2563EB' },
  { name: 'Contacted', category: 'open', sortOrder: 2, colorHex: '#0284C7' },
  { name: 'Met', category: 'open', sortOrder: 3, colorHex: '#0D9488' },
  { name: 'Canvassing', category: 'open', sortOrder: 4, colorHex: '#7C3AED' },
  { name: 'DO Meeting', category: 'open', sortOrder: 5, colorHex: '#D97706' },
  { name: 'Proposal Submitted', category: 'open', sortOrder: 6, colorHex: '#EA580C' },
  { name: 'Policy Issued', category: 'won', sortOrder: 7, colorHex: '#16A34A' },
  { name: 'Lost', category: 'lost', sortOrder: 8, colorHex: '#DC2626' },
] as const;

export const DEFAULT_PRODUCTS = [
  { name: 'Term Shield Plan', code: 'TSP-101', description: 'Pure term life protection cover with flexible riders.' },
  { name: 'Endowment Plus', code: 'ENP-204', description: 'Savings and life cover plan for medium-to-long-term goals.' },
  { name: 'Child Future Plan', code: 'CFP-305', description: 'Milestone-based education and career protection policy.' },
  { name: 'Retirement Annuity', code: 'RTA-408', description: 'Guaranteed post-retirement pension income plan.' },
  { name: 'Whole Life Care', code: 'WLC-510', description: 'Lifelong coverage with annual survival benefits.' },
] as const;

export const DEFAULT_SOURCES = [
  'Referral',
  'Warm Circle',
  'Cold Call',
  'Seminar / Camp',
  'Existing Client',
  'Walk-in',
] as const;

export async function ensureBaseMetadata() {
  for (const s of DEFAULT_STAGES) {
    await db
      .insert(leadStages)
      .values({
        name: s.name,
        category: s.category,
        sortOrder: s.sortOrder,
        colorHex: s.colorHex,
        isActive: true,
      })
      .onConflictDoNothing({ target: leadStages.name });
  }

  for (const p of DEFAULT_PRODUCTS) {
    await db
      .insert(products)
      .values({
        name: p.name,
        code: p.code,
        description: p.description,
        isActive: true,
      })
      .onConflictDoNothing({ target: products.name });
  }

  for (const name of DEFAULT_SOURCES) {
    await db
      .insert(leadSources)
      .values({ name, isActive: true })
      .onConflictDoNothing({ target: leadSources.name });
  }
}

export async function seedDemoDataset(masterAdminId: number, demoPassword: string) {
  await ensureBaseMetadata();

  const existingLeadCount = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads);

  const pwHash = hashPassword(demoPassword);

  const upsertUser = async (data: {
    email: string;
    name: string;
    mobile: string;
    role: 'do' | 'agent';
    doId: number | null;
  }) => {
    const [existing] = await db
      .select()
      .from(users)
      .where(eq(users.email, data.email.toLowerCase()));
    if (existing) return existing;
    const [created] = await db
      .insert(users)
      .values({
        email: data.email.toLowerCase(),
        name: data.name,
        mobile: data.mobile,
        passwordHash: pwHash,
        role: data.role,
        doId: data.doId,
        isActive: true,
      })
      .returning();
    return created;
  };

  // Create two DOs and 3 Agents matching PDF Test Scenario setup (DO-A -> A1, A2; DO-B -> B1)
  const doA = await upsertUser({
    email: 'do-a@leadtrack.demo',
    name: 'Rajesh Sharma (DO-A)',
    mobile: '9848011001',
    role: 'do',
    doId: null,
  });
  const doB = await upsertUser({
    email: 'do-b@leadtrack.demo',
    name: 'Meenakshi Iyer (DO-B)',
    mobile: '9848011002',
    role: 'do',
    doId: null,
  });
  const a1 = await upsertUser({
    email: 'agent-a1@leadtrack.demo',
    name: 'Karthik Rao (A1)',
    mobile: '9848022001',
    role: 'agent',
    doId: doA.id,
  });
  const a2 = await upsertUser({
    email: 'agent-a2@leadtrack.demo',
    name: 'Sneha Reddy (A2)',
    mobile: '9848022002',
    role: 'agent',
    doId: doA.id,
  });
  const b1 = await upsertUser({
    email: 'agent-b1@leadtrack.demo',
    name: 'Vikram Patel (B1)',
    mobile: '9848022003',
    role: 'agent',
    doId: doB.id,
  });

  if ((existingLeadCount[0]?.count ?? 0) > 0) {
    return {
      seeded: false,
      message: 'Sample leads already exist. Base accounts and metadata verified.',
      accounts: [doA.email, doB.email, a1.email, a2.email, b1.email],
    };
  }

  const allStages = await db.select().from(leadStages).orderBy(leadStages.sortOrder);
  const stageByName = new Map(allStages.map((s) => [s.name, s]));
  const allProducts = await db.select().from(products);
  const allSources = await db.select().from(leadSources);

  const stageId = (name: string) => stageByName.get(name)?.id ?? allStages[0].id;
  const prodId = (idx: number) => allProducts[idx % allProducts.length].id;
  const srcId = (idx: number) => allSources[idx % allSources.length].id;

  const currentMonth = getISTMonthKey();
  const prevMonth = shiftISTMonth(currentMonth, -1);
  const twoMonthsAgo = shiftISTMonth(currentMonth, -2);
  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);
  const daysFromNow = (d: number) => {
    const dt = new Date(now.getTime() + d * 24 * 60 * 60 * 1000);
    return dt.toISOString().slice(0, 10);
  };

  // Seed monthly targets for current & previous month
  const targetSeeds = [
    { agentId: a1.id, doId: doA.id, monthIst: currentMonth, leadsTarget: 12, meetingsTarget: 10, policiesTarget: 4, premiumTarget: '240000' },
    { agentId: a2.id, doId: doA.id, monthIst: currentMonth, leadsTarget: 10, meetingsTarget: 8, policiesTarget: 3, premiumTarget: '180000' },
    { agentId: b1.id, doId: doB.id, monthIst: currentMonth, leadsTarget: 10, meetingsTarget: 9, policiesTarget: 3, premiumTarget: '200000' },
    { agentId: a1.id, doId: doA.id, monthIst: prevMonth, leadsTarget: 10, meetingsTarget: 8, policiesTarget: 3, premiumTarget: '180000' },
    { agentId: a2.id, doId: doA.id, monthIst: prevMonth, leadsTarget: 8, meetingsTarget: 6, policiesTarget: 2, premiumTarget: '120000' },
    { agentId: b1.id, doId: doB.id, monthIst: prevMonth, leadsTarget: 10, meetingsTarget: 8, policiesTarget: 3, premiumTarget: '175000' },
  ];

  for (const t of targetSeeds) {
    await db
      .insert(monthlyTargets)
      .values({ ...t, setById: t.doId })
      .onConflictDoNothing();
  }

  // Diverse realistic dummy leads covering all stages, stale (>14d), issued policies, lost, and IST month boundaries
  const leadDefs = [
    // DO-A / Agent A1
    { agent: a1, doUser: doA, name: 'Venkatesh Murthy', mobile: '9849010101', area: 'Bhimavaram', occ: 'College Professor', prod: 1, src: 0, exp: 65000, act: 68000, stage: 'Policy Issued', created: daysAgo(12), actAt: daysAgo(3), issuedAt: daysAgo(3), notes: 'Annual premium cheque cleared. Family rider added.', fu: null },
    { agent: a1, doUser: doA, name: 'Lakshmi Narayana', mobile: '9849010102', area: 'Juvvalapalem', occ: 'Rice Mill Owner', prod: 0, src: 1, exp: 120000, act: null, stage: 'Proposal Submitted', created: daysAgo(10), actAt: daysAgo(2), issuedAt: null, notes: 'Medical report submitted, awaiting underwriting clearance.', fu: daysFromNow(2) },
    { agent: a1, doUser: doA, name: 'Padma Srikanth', mobile: '9849010103', area: 'Palakollu', occ: 'Software Engineer', prod: 2, src: 0, exp: 48000, act: null, stage: 'DO Meeting', created: daysAgo(8), actAt: daysAgo(1), issuedAt: null, notes: 'Requested joint explanation with DO-A for child education milestone.', fu: daysFromNow(1) },
    { agent: a1, doUser: doA, name: 'Ramesh Babu', mobile: '9849010104', area: 'Bhimavaram', occ: 'Retail Trader', prod: 3, src: 2, exp: 52000, act: null, stage: 'Canvassing', created: daysAgo(24), actAt: daysAgo(19), issuedAt: null, notes: 'Asked to revisit after festival season.', fu: daysAgo(15).toISOString().slice(0, 10) },
    { agent: a1, doUser: doA, name: 'Surya Prakash', mobile: '9849010105', area: 'Tanuku', occ: 'Pharmacist', prod: 4, src: 3, exp: 36000, act: null, stage: 'Met', created: daysAgo(21), actAt: daysAgo(16), issuedAt: null, notes: 'Shared brochure comparison.', fu: daysAgo(12).toISOString().slice(0, 10) },
    { agent: a1, doUser: doA, name: 'Anitha Krishnan', mobile: '9849010106', area: 'Narsapuram', occ: 'Bank Officer', prod: 1, src: 4, exp: 75000, act: null, stage: 'Contacted', created: daysAgo(4), actAt: daysAgo(2), issuedAt: null, notes: 'Interested in 20-year endowment term.', fu: daysFromNow(3) },
    { agent: a1, doUser: doA, name: 'Harsha Vardhan', mobile: '9849010107', area: 'Bhimavaram', occ: 'Civil Contractor', prod: 0, src: 5, exp: 95000, act: null, stage: 'New', created: daysAgo(1), actAt: daysAgo(1), issuedAt: null, notes: 'Walked into office asking for term shield quotes.', fu: daysFromNow(1) },
    { agent: a1, doUser: doA, name: 'Kiranmayee Devi', mobile: '9849010108', area: 'Akividu', occ: 'School Teacher', prod: 2, src: 1, exp: 32000, act: null, stage: 'Lost', created: daysAgo(28), actAt: daysAgo(18), issuedAt: null, notes: 'Postponed policy purchase for next financial year.', fu: null },
    { agent: a1, doUser: doA, name: 'Gopalakrishna K', mobile: '9849010109', area: 'Bhimavaram', occ: 'Accountant', prod: 3, src: 4, exp: 55000, act: 55000, stage: 'Policy Issued', created: daysAgo(42), actAt: daysAgo(35), issuedAt: daysAgo(35), notes: 'Previous month issued annuity plan.', fu: null },
    // DO-A / Agent A2
    { agent: a2, doUser: doA, name: 'Srinivas Chary', mobile: '9849020201', area: 'Tanuku', occ: 'Physician', prod: 0, src: 0, exp: 150000, act: 145000, stage: 'Policy Issued', created: daysAgo(11), actAt: daysAgo(4), issuedAt: daysAgo(4), notes: 'High-value term cover issued after medical exam.', fu: null },
    { agent: a2, doUser: doA, name: 'Bhavani Shankar', mobile: '9849020202', area: 'Palakollu', occ: 'Textile Merchant', prod: 1, src: 1, exp: 60000, act: null, stage: 'DO Meeting', created: daysAgo(6), actAt: daysAgo(1), issuedAt: null, notes: 'Needs clarification on bonus payout schedule.', fu: daysFromNow(2) },
    { agent: a2, doUser: doA, name: 'Swathi Mohan', mobile: '9849020203', area: 'Bhimavaram', occ: 'Architect', prod: 2, src: 3, exp: 42000, act: null, stage: 'Met', created: daysAgo(9), actAt: daysAgo(5), issuedAt: null, notes: 'Presented two options for 5-year-old daughter.', fu: daysFromNow(4) },
    { agent: a2, doUser: doA, name: 'Mahesh Reddy', mobile: '9849020204', area: 'Undi', occ: 'Aqua Farmer', prod: 4, src: 2, exp: 80000, act: null, stage: 'Contacted', created: daysAgo(26), actAt: daysAgo(20), issuedAt: null, notes: 'Busy with harvest, call after two weeks.', fu: daysAgo(10).toISOString().slice(0, 10) },
    { agent: a2, doUser: doA, name: 'Divya Sree', mobile: '9849020205', area: 'Bhimavaram', occ: 'Dentist', prod: 3, src: 0, exp: 72000, act: null, stage: 'Proposal Submitted', created: daysAgo(7), actAt: daysAgo(2), issuedAt: null, notes: 'KYC verified and proposal logged.', fu: daysFromNow(1) },
    { agent: a2, doUser: doA, name: 'Nagaraju P', mobile: '9849020206', area: 'Juvvalapalem', occ: 'Hardware Store', prod: 1, src: 4, exp: 45000, act: 45000, stage: 'Policy Issued', created: daysAgo(45), actAt: daysAgo(38), issuedAt: daysAgo(38), notes: 'Renewal customer upgraded coverage.', fu: null },
    // DO-B / Agent B1 (strictly isolated from DO-A!)
    { agent: b1, doUser: doB, name: 'Arjun Deshmukh', mobile: '9849030301', area: 'Vijayawada', occ: 'Chartered Accountant', prod: 0, src: 0, exp: 110000, act: 110000, stage: 'Policy Issued', created: daysAgo(9), actAt: daysAgo(2), issuedAt: daysAgo(2), notes: 'Closed under Term Shield Plan.', fu: null },
    { agent: b1, doUser: doB, name: 'Kavitha Nair', mobile: '9849030302', area: 'Guntur', occ: 'Hospital Admin', prod: 2, src: 1, exp: 58000, act: null, stage: 'DO Meeting', created: daysAgo(5), actAt: daysAgo(1), issuedAt: null, notes: 'Scheduled review with DO-B.', fu: daysFromNow(1) },
    { agent: b1, doUser: doB, name: 'Praveen Kumar', mobile: '9849030303', area: 'Eluru', occ: 'Auto Dealer', prod: 1, src: 2, exp: 84000, act: null, stage: 'Canvassing', created: daysAgo(22), actAt: daysAgo(17), issuedAt: null, notes: 'Comparing benefit illustrations.', fu: daysAgo(9).toISOString().slice(0, 10) },
    { agent: b1, doUser: doB, name: 'Radhika Verma', mobile: '9849030304', area: 'Vijayawada', occ: 'HR Manager', prod: 3, src: 3, exp: 64000, act: null, stage: 'Met', created: daysAgo(6), actAt: daysAgo(3), issuedAt: null, notes: 'Follow up with spouse consultation.', fu: daysFromNow(3) },
    { agent: b1, doUser: doB, name: 'Deepak Joshi', mobile: '9849030305', area: 'Tenali', occ: 'Jeweller', prod: 4, src: 4, exp: 92000, act: 92000, stage: 'Policy Issued', created: daysAgo(40), actAt: daysAgo(34), issuedAt: daysAgo(34), notes: 'Whole life plan issued smoothly.', fu: null },
  ];

  // Add one extra previous-2-month won lead for multi-month trend chart richness
  const trendLeadDefs = [
    { agent: a1, doUser: doA, name: 'Satya Narayana M', mobile: '9849010199', area: 'Bhimavaram', occ: 'Lecturer', prod: 1, src: 0, exp: 50000, act: 50000, stage: 'Policy Issued', created: new Date(`${twoMonthsAgo}-12T10:00:00+05:30`), actAt: new Date(`${twoMonthsAgo}-22T15:00:00+05:30`), issuedAt: new Date(`${twoMonthsAgo}-22T15:00:00+05:30`), notes: 'Historical issued policy.', fu: null },
    { agent: b1, doUser: doB, name: 'Nikhil Varma', mobile: '9849030399', area: 'Vijayawada', occ: 'IT Lead', prod: 0, src: 1, exp: 78000, act: 78000, stage: 'Policy Issued', created: new Date(`${twoMonthsAgo}-10T11:00:00+05:30`), actAt: new Date(`${twoMonthsAgo}-25T16:30:00+05:30`), issuedAt: new Date(`${twoMonthsAgo}-25T16:30:00+05:30`), notes: 'Historical issued policy.', fu: null },
  ];

  const createdLeadIds = new Map<string, number>();

  for (const def of [...leadDefs, ...trendLeadDefs]) {
    const mobileNormalized = normalizeIndianMobile(def.mobile);
    const [lead] = await db
      .insert(leads)
      .values({
        agentId: def.agent.id,
        doId: def.doUser.id,
        createdById: def.agent.id,
        name: def.name,
        mobile: def.mobile,
        mobileNormalized,
        area: def.area,
        occupation: def.occ,
        sourceId: srcId(def.src),
        productId: prodId(def.prod),
        expectedAnnualPremium: String(def.exp),
        actualAnnualPremium: def.act !== null ? String(def.act) : null,
        stageId: stageId(def.stage),
        notes: def.notes,
        nextFollowUpDate: def.fu,
        policyIssuedAt: def.issuedAt,
        lastActivityAt: def.actAt,
        createdAt: def.created,
        updatedAt: def.actAt,
      })
      .onConflictDoNothing()
      .returning();

    if (!lead) continue;
    createdLeadIds.set(def.mobile, lead.id);

    await db.insert(leadStageHistory).values({
      leadId: lead.id,
      fromStageId: null,
      toStageId: stageId('New'),
      changedById: def.agent.id,
      note: 'Lead created',
      changedAt: def.created,
    });

    if (def.stage !== 'New') {
      await db.insert(leadStageHistory).values({
        leadId: lead.id,
        fromStageId: stageId('New'),
        toStageId: stageId(def.stage),
        changedById: def.agent.id,
        note: def.stage === 'Policy Issued' ? 'Policy issued with actual annual premium verified.' : `Moved to ${def.stage}`,
        changedAt: def.actAt,
      });
    }

    await db.insert(leadActivities).values({
      leadId: lead.id,
      userId: def.agent.id,
      activityType: 'created',
      summary: `Lead added for ${def.name} (${def.area}).`,
      createdAt: def.created,
    });

    // Log visits for engaged leads so meeting targets reflect real visit rows
    if (['Met', 'Canvassing', 'DO Meeting', 'Proposal Submitted', 'Policy Issued'].includes(def.stage)) {
      await db.insert(leadActivities).values({
        leadId: lead.id,
        userId: def.agent.id,
        activityType: 'visit',
        summary: `Customer visit logged at ${def.area}. Discussed ${allProducts[def.prod % allProducts.length].name}.`,
        visitedAt: def.actAt,
        createdAt: def.actAt,
      });
    }
  }

  // Create realistic DO meetings (pending, rescheduled, declined, completed)
  const addMeeting = async (
    leadMobile: string,
    reqBy: number,
    reqTo: number,
    scheduledAt: Date,
    status: string,
    requestNote: string,
    responseReason: string,
    outcome: string,
    completedAt: Date | null,
  ) => {
    const lid = createdLeadIds.get(leadMobile);
    if (!lid) return;
    await db.insert(meetings).values({
      leadId: lid,
      requestedById: reqBy,
      requestedToId: reqTo,
      scheduledAt,
      status,
      requestNote,
      responseReason,
      outcome,
      completedAt,
      respondedById: status === 'pending' ? null : reqTo,
      createdAt: daysAgo(3),
      updatedAt: daysAgo(1),
    });
  };

  await addMeeting('9849010103', a1.id, doA.id, new Date(now.getTime() + 2 * 86400000), 'pending', 'Parent wants detailed Child Future Plan payout comparison.', '', '', null);
  await addMeeting('9849020202', a2.id, doA.id, new Date(now.getTime() + 1 * 86400000), 'rescheduled', 'Evening store visit requested for bonus explanation.', 'Rescheduled to 6:30 PM IST due to branch review.', '', null);
  await addMeeting('9849010101', a1.id, doA.id, daysAgo(4), 'completed', 'Final closing meeting before policy issuance.', 'Accepted', 'Client agreed to ₹68,000 annual premium with family rider.', daysAgo(4));
  await addMeeting('9849010105', a1.id, doA.id, daysAgo(7), 'declined', 'Introductory meet at pharmacy.', 'Please gather income & nominee details before scheduling DO visit.', '', null);
  await addMeeting('9849030302', b1.id, doB.id, new Date(now.getTime() + 2 * 86400000), 'pending', 'Hospital admin reviewing education cover with DO-B.', '', '', null);
  await addMeeting('9849030301', b1.id, doB.id, daysAgo(3), 'completed', 'Joint closing discussion for term cover.', 'Accepted', 'Proposal signed and policy issued.', daysAgo(3));
  await addMeeting('9849010102', a1.id, masterAdminId, new Date(now.getTime() + 3 * 86400000), 'accepted', 'High-value rice mill owner requesting executive reassurance.', 'Confirmed slot for underwriting briefing.', '', null);

  return {
    seeded: true,
    message: 'Sample DOs, agents, leads, stage history, visits, meetings, and IST targets created.',
    accounts: [doA.email, doB.email, a1.email, a2.email, b1.email],
  };
}
