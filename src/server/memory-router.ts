import { Router, type NextFunction, type Request, type Response } from 'express';
import { hashPassword, verifyPassword, generateSessionToken, hashSessionToken } from '../lib/auth-crypto.ts';
import {
  getISTDateString,
  getISTDayEnd,
  getISTDayStart,
  getISTMonthBounds,
  getISTMonthKey,
  isLeadStale,
  isValidIndianMobile,
  normalizeIndianMobile,
  safePercent,
  shiftISTMonth,
} from '../lib/ist.ts';
import type {
  AgentTargetRow,
  AuthUser,
  LeadItem,
  MeetingStatus,
  StageCategory,
  UserRole,
} from '../lib/types.ts';
import {
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  parseCookies,
  setSessionCookie,
} from './auth.ts';
import { DEFAULT_PRODUCTS, DEFAULT_SOURCES, DEFAULT_STAGES } from '../db/seed-core.ts';

interface MemUser {
  id: number;
  email: string;
  name: string;
  mobile: string;
  passwordHash: string;
  role: UserRole;
  doId: number | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface MemSession {
  tokenHash: string;
  userId: number;
  expiresAt: Date;
}

interface MemStage {
  id: number;
  name: string;
  category: StageCategory;
  sortOrder: number;
  colorHex: string;
  isActive: boolean;
}

interface MemProduct {
  id: number;
  name: string;
  code: string;
  description: string;
  isActive: boolean;
}

interface MemSource {
  id: number;
  name: string;
  isActive: boolean;
}

interface MemLead {
  id: number;
  clientMutationId: string | null;
  agentId: number;
  doId: number;
  createdById: number;
  name: string;
  mobile: string;
  mobileNormalized: string;
  area: string;
  occupation: string;
  sourceId: number;
  productId: number;
  expectedAnnualPremium: number;
  actualAnnualPremium: number | null;
  stageId: number;
  notes: string;
  nextFollowUpDate: string | null;
  policyIssuedAt: Date | null;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface MemStageHistory {
  id: number;
  leadId: number;
  fromStageId: number | null;
  toStageId: number;
  changedById: number;
  note: string;
  changedAt: Date;
}

interface MemActivity {
  id: number;
  leadId: number;
  userId: number;
  activityType: string;
  summary: string;
  followUpDate: string | null;
  visitedAt: Date | null;
  createdAt: Date;
}

interface MemMeeting {
  id: number;
  leadId: number;
  requestedById: number;
  requestedToId: number;
  scheduledAt: Date;
  status: MeetingStatus;
  requestNote: string;
  responseReason: string;
  outcome: string;
  completedAt: Date | null;
  respondedById: number | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MemTarget {
  id: number;
  agentId: number;
  doId: number;
  monthIst: string;
  leadsTarget: number;
  meetingsTarget: number;
  policiesTarget: number;
  premiumTarget: number;
  setById: number;
}

interface MemAuthedReq extends Request {
  memUser?: MemUser;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const usersStore: MemUser[] = [];
const sessionsStore: MemSession[] = [];
const stagesStore: MemStage[] = [];
const productsStore: MemProduct[] = [];
const sourcesStore: MemSource[] = [];
const leadsStore: MemLead[] = [];
const historyStore: MemStageHistory[] = [];
const activitiesStore: MemActivity[] = [];
const meetingsStore: MemMeeting[] = [];
const targetsStore: MemTarget[] = [];

let seqUser = 1;
let seqStage = 1;
let seqProduct = 1;
let seqSource = 1;
let seqLead = 1;
let seqHistory = 1;
let seqActivity = 1;
let seqMeeting = 1;
let seqTarget = 1;

function ensureBaseMetadata() {
  if (stagesStore.length === 0) {
    for (const s of DEFAULT_STAGES) {
      stagesStore.push({
        id: seqStage++,
        name: s.name,
        category: s.category as StageCategory,
        sortOrder: s.sortOrder,
        colorHex: s.colorHex,
        isActive: true,
      });
    }
  }
  if (productsStore.length === 0) {
    for (const p of DEFAULT_PRODUCTS) {
      productsStore.push({
        id: seqProduct++,
        name: p.name,
        code: p.code,
        description: p.description,
        isActive: true,
      });
    }
  }
  if (sourcesStore.length === 0) {
    for (const name of DEFAULT_SOURCES) {
      sourcesStore.push({
        id: seqSource++,
        name,
        isActive: true,
      });
    }
  }
}

function seedDemoData(masterAdminId: number, demoPassword: string) {
  ensureBaseMetadata();
  const pwHash = hashPassword(demoPassword);

  const upsertUser = (data: {
    email: string;
    name: string;
    mobile: string;
    role: UserRole;
    doId: number | null;
  }): MemUser => {
    const found = usersStore.find((u) => u.email === data.email.toLowerCase());
    if (found) return found;
    const created: MemUser = {
      id: seqUser++,
      email: data.email.toLowerCase(),
      name: data.name,
      mobile: data.mobile,
      passwordHash: pwHash,
      role: data.role,
      doId: data.doId,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    usersStore.push(created);
    return created;
  };

  const doA = upsertUser({ email: 'do-a@leadtrack.demo', name: 'Rajesh Sharma (DO-A)', mobile: '9848011001', role: 'do', doId: null });
  const doB = upsertUser({ email: 'do-b@leadtrack.demo', name: 'Meenakshi Iyer (DO-B)', mobile: '9848011002', role: 'do', doId: null });
  const a1 = upsertUser({ email: 'agent-a1@leadtrack.demo', name: 'Karthik Rao (A1)', mobile: '9848022001', role: 'agent', doId: doA.id });
  const a2 = upsertUser({ email: 'agent-a2@leadtrack.demo', name: 'Sneha Reddy (A2)', mobile: '9848022002', role: 'agent', doId: doA.id });
  const b1 = upsertUser({ email: 'agent-b1@leadtrack.demo', name: 'Vikram Patel (B1)', mobile: '9848022003', role: 'agent', doId: doB.id });

  if (leadsStore.length > 0) {
    return {
      seeded: false,
      message: 'Sample leads already exist.',
      accounts: [doA.email, doB.email, a1.email, a2.email, b1.email],
    };
  }

  const stageId = (name: string) => stagesStore.find((s) => s.name === name)?.id ?? stagesStore[0].id;
  const prodId = (i: number) => productsStore[i % productsStore.length].id;
  const srcId = (i: number) => sourcesStore[i % sourcesStore.length].id;

  const currentMonth = getISTMonthKey();
  const prevMonth = shiftISTMonth(currentMonth, -1);
  const twoMonthsAgo = shiftISTMonth(currentMonth, -2);
  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000);
  const daysFromNow = (d: number) => new Date(now.getTime() + d * 86400000).toISOString().slice(0, 10);

  const targetSeeds = [
    { agentId: a1.id, doId: doA.id, monthIst: currentMonth, leadsTarget: 12, meetingsTarget: 10, policiesTarget: 4, premiumTarget: 240000 },
    { agentId: a2.id, doId: doA.id, monthIst: currentMonth, leadsTarget: 10, meetingsTarget: 8, policiesTarget: 3, premiumTarget: 180000 },
    { agentId: b1.id, doId: doB.id, monthIst: currentMonth, leadsTarget: 10, meetingsTarget: 9, policiesTarget: 3, premiumTarget: 200000 },
    { agentId: a1.id, doId: doA.id, monthIst: prevMonth, leadsTarget: 10, meetingsTarget: 8, policiesTarget: 3, premiumTarget: 180000 },
    { agentId: a2.id, doId: doA.id, monthIst: prevMonth, leadsTarget: 8, meetingsTarget: 6, policiesTarget: 2, premiumTarget: 120000 },
    { agentId: b1.id, doId: doB.id, monthIst: prevMonth, leadsTarget: 10, meetingsTarget: 8, policiesTarget: 3, premiumTarget: 175000 },
  ];
  for (const t of targetSeeds) {
    targetsStore.push({ id: seqTarget++, ...t, setById: t.doId });
  }

  const leadDefs = [
    { agent: a1, doUser: doA, name: 'Venkatesh Murthy', mobile: '9849010101', area: 'Bhimavaram', occ: 'College Professor', prod: 1, src: 0, exp: 65000, act: 68000, stage: 'Policy Issued', created: daysAgo(12), actAt: daysAgo(3), issuedAt: daysAgo(3), notes: 'Annual premium cheque cleared. Family rider added.', fu: null },
    { agent: a1, doUser: doA, name: 'Lakshmi Narayana', mobile: '9849010102', area: 'Juvvalapalem', occ: 'Rice Mill Owner', prod: 0, src: 1, exp: 120000, act: null, stage: 'Proposal Submitted', created: daysAgo(10), actAt: daysAgo(2), issuedAt: null, notes: 'Medical report submitted, awaiting underwriting clearance.', fu: daysFromNow(2) },
    { agent: a1, doUser: doA, name: 'Padma Srikanth', mobile: '9849010103', area: 'Palakollu', occ: 'Software Engineer', prod: 2, src: 0, exp: 48000, act: null, stage: 'DO Meeting', created: daysAgo(8), actAt: daysAgo(1), issuedAt: null, notes: 'Requested joint explanation with DO-A for child education milestone.', fu: daysFromNow(1) },
    { agent: a1, doUser: doA, name: 'Ramesh Babu', mobile: '9849010104', area: 'Bhimavaram', occ: 'Retail Trader', prod: 3, src: 2, exp: 52000, act: null, stage: 'Canvassing', created: daysAgo(24), actAt: daysAgo(19), issuedAt: null, notes: 'Asked to revisit after festival season.', fu: daysAgo(15).toISOString().slice(0, 10) },
    { agent: a1, doUser: doA, name: 'Surya Prakash', mobile: '9849010105', area: 'Tanuku', occ: 'Pharmacist', prod: 4, src: 3, exp: 36000, act: null, stage: 'Met', created: daysAgo(21), actAt: daysAgo(16), issuedAt: null, notes: 'Shared brochure comparison.', fu: daysAgo(12).toISOString().slice(0, 10) },
    { agent: a1, doUser: doA, name: 'Anitha Krishnan', mobile: '9849010106', area: 'Narsapuram', occ: 'Bank Officer', prod: 1, src: 4, exp: 75000, act: null, stage: 'Contacted', created: daysAgo(4), actAt: daysAgo(2), issuedAt: null, notes: 'Interested in 20-year endowment term.', fu: daysFromNow(3) },
    { agent: a1, doUser: doA, name: 'Harsha Vardhan', mobile: '9849010107', area: 'Bhimavaram', occ: 'Civil Contractor', prod: 0, src: 5, exp: 95000, act: null, stage: 'New', created: daysAgo(1), actAt: daysAgo(1), issuedAt: null, notes: 'Walked into office asking for term shield quotes.', fu: daysFromNow(1) },
    { agent: a1, doUser: doA, name: 'Kiranmayee Devi', mobile: '9849010108', area: 'Akividu', occ: 'School Teacher', prod: 2, src: 1, exp: 32000, act: null, stage: 'Lost', created: daysAgo(28), actAt: daysAgo(18), issuedAt: null, notes: 'Postponed policy purchase for next financial year.', fu: null },
    { agent: a1, doUser: doA, name: 'Gopalakrishna K', mobile: '9849010109', area: 'Bhimavaram', occ: 'Accountant', prod: 3, src: 4, exp: 55000, act: 55000, stage: 'Policy Issued', created: daysAgo(42), actAt: daysAgo(35), issuedAt: daysAgo(35), notes: 'Previous month issued annuity plan.', fu: null },
    { agent: a2, doUser: doA, name: 'Srinivas Chary', mobile: '9849020201', area: 'Tanuku', occ: 'Physician', prod: 0, src: 0, exp: 150000, act: 145000, stage: 'Policy Issued', created: daysAgo(11), actAt: daysAgo(4), issuedAt: daysAgo(4), notes: 'High-value term cover issued after medical exam.', fu: null },
    { agent: a2, doUser: doA, name: 'Bhavani Shankar', mobile: '9849020202', area: 'Palakollu', occ: 'Textile Merchant', prod: 1, src: 1, exp: 60000, act: null, stage: 'DO Meeting', created: daysAgo(6), actAt: daysAgo(1), issuedAt: null, notes: 'Needs clarification on bonus payout schedule.', fu: daysFromNow(2) },
    { agent: a2, doUser: doA, name: 'Swathi Mohan', mobile: '9849020203', area: 'Bhimavaram', occ: 'Architect', prod: 2, src: 3, exp: 42000, act: null, stage: 'Met', created: daysAgo(9), actAt: daysAgo(5), issuedAt: null, notes: 'Presented two options for 5-year-old daughter.', fu: daysFromNow(4) },
    { agent: a2, doUser: doA, name: 'Mahesh Reddy', mobile: '9849020204', area: 'Undi', occ: 'Aqua Farmer', prod: 4, src: 2, exp: 80000, act: null, stage: 'Contacted', created: daysAgo(26), actAt: daysAgo(20), issuedAt: null, notes: 'Busy with harvest, call after two weeks.', fu: daysAgo(10).toISOString().slice(0, 10) },
    { agent: a2, doUser: doA, name: 'Divya Sree', mobile: '9849020205', area: 'Bhimavaram', occ: 'Dentist', prod: 3, src: 0, exp: 72000, act: null, stage: 'Proposal Submitted', created: daysAgo(7), actAt: daysAgo(2), issuedAt: null, notes: 'KYC verified and proposal logged.', fu: daysFromNow(1) },
    { agent: a2, doUser: doA, name: 'Nagaraju P', mobile: '9849020206', area: 'Juvvalapalem', occ: 'Hardware Store', prod: 1, src: 4, exp: 45000, act: 45000, stage: 'Policy Issued', created: daysAgo(45), actAt: daysAgo(38), issuedAt: daysAgo(38), notes: 'Renewal customer upgraded coverage.', fu: null },
    { agent: b1, doUser: doB, name: 'Arjun Deshmukh', mobile: '9849030301', area: 'Vijayawada', occ: 'Chartered Accountant', prod: 0, src: 0, exp: 110000, act: 110000, stage: 'Policy Issued', created: daysAgo(9), actAt: daysAgo(2), issuedAt: daysAgo(2), notes: 'Closed under Term Shield Plan.', fu: null },
    { agent: b1, doUser: doB, name: 'Kavitha Nair', mobile: '9849030302', area: 'Guntur', occ: 'Hospital Admin', prod: 2, src: 1, exp: 58000, act: null, stage: 'DO Meeting', created: daysAgo(5), actAt: daysAgo(1), issuedAt: null, notes: 'Scheduled review with DO-B.', fu: daysFromNow(1) },
    { agent: b1, doUser: doB, name: 'Praveen Kumar', mobile: '9849030303', area: 'Eluru', occ: 'Auto Dealer', prod: 1, src: 2, exp: 84000, act: null, stage: 'Canvassing', created: daysAgo(22), actAt: daysAgo(17), issuedAt: null, notes: 'Comparing benefit illustrations.', fu: daysAgo(9).toISOString().slice(0, 10) },
    { agent: b1, doUser: doB, name: 'Radhika Verma', mobile: '9849030304', area: 'Vijayawada', occ: 'HR Manager', prod: 3, src: 3, exp: 64000, act: null, stage: 'Met', created: daysAgo(6), actAt: daysAgo(3), issuedAt: null, notes: 'Follow up with spouse consultation.', fu: daysFromNow(3) },
    { agent: b1, doUser: doB, name: 'Deepak Joshi', mobile: '9849030305', area: 'Tenali', occ: 'Jeweller', prod: 4, src: 4, exp: 92000, act: 92000, stage: 'Policy Issued', created: daysAgo(40), actAt: daysAgo(34), issuedAt: daysAgo(34), notes: 'Whole life plan issued smoothly.', fu: null },
    { agent: a1, doUser: doA, name: 'Satya Narayana M', mobile: '9849010199', area: 'Bhimavaram', occ: 'Lecturer', prod: 1, src: 0, exp: 50000, act: 50000, stage: 'Policy Issued', created: new Date(`${twoMonthsAgo}-12T10:00:00+05:30`), actAt: new Date(`${twoMonthsAgo}-22T15:00:00+05:30`), issuedAt: new Date(`${twoMonthsAgo}-22T15:00:00+05:30`), notes: 'Historical issued policy.', fu: null },
    { agent: b1, doUser: doB, name: 'Nikhil Varma', mobile: '9849030399', area: 'Vijayawada', occ: 'IT Lead', prod: 0, src: 1, exp: 78000, act: 78000, stage: 'Policy Issued', created: new Date(`${twoMonthsAgo}-10T11:00:00+05:30`), actAt: new Date(`${twoMonthsAgo}-25T16:30:00+05:30`), issuedAt: new Date(`${twoMonthsAgo}-25T16:30:00+05:30`), notes: 'Historical issued policy.', fu: null },
  ];

  const byMobile = new Map<string, number>();
  for (const def of leadDefs) {
    const id = seqLead++;
    const mobileNormalized = normalizeIndianMobile(def.mobile);
    leadsStore.push({
      id,
      clientMutationId: null,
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
      expectedAnnualPremium: def.exp,
      actualAnnualPremium: def.act,
      stageId: stageId(def.stage),
      notes: def.notes,
      nextFollowUpDate: def.fu,
      policyIssuedAt: def.issuedAt,
      lastActivityAt: def.actAt,
      createdAt: def.created,
      updatedAt: def.actAt,
    });
    byMobile.set(def.mobile, id);

    historyStore.push({
      id: seqHistory++,
      leadId: id,
      fromStageId: null,
      toStageId: stageId('New'),
      changedById: def.agent.id,
      note: 'Lead created',
      changedAt: def.created,
    });
    if (def.stage !== 'New') {
      historyStore.push({
        id: seqHistory++,
        leadId: id,
        fromStageId: stageId('New'),
        toStageId: stageId(def.stage),
        changedById: def.agent.id,
        note: def.stage === 'Policy Issued' ? 'Policy issued with actual annual premium verified.' : `Moved to ${def.stage}`,
        changedAt: def.actAt,
      });
    }
    activitiesStore.push({
      id: seqActivity++,
      leadId: id,
      userId: def.agent.id,
      activityType: 'created',
      summary: `Lead added for ${def.name} (${def.area}).`,
      followUpDate: def.fu,
      visitedAt: null,
      createdAt: def.created,
    });
    if (['Met', 'Canvassing', 'DO Meeting', 'Proposal Submitted', 'Policy Issued'].includes(def.stage)) {
      activitiesStore.push({
        id: seqActivity++,
        leadId: id,
        userId: def.agent.id,
        activityType: 'visit',
        summary: `Customer visit logged at ${def.area}. Discussed ${productsStore[def.prod % productsStore.length].name}.`,
        followUpDate: null,
        visitedAt: def.actAt,
        createdAt: def.actAt,
      });
    }
  }

  const addMeeting = (mobile: string, reqBy: number, reqTo: number, scheduledAt: Date, status: MeetingStatus, requestNote: string, responseReason: string, outcome: string, completedAt: Date | null) => {
    const lid = byMobile.get(mobile);
    if (!lid) return;
    meetingsStore.push({
      id: seqMeeting++,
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
  addMeeting('9849010103', a1.id, doA.id, new Date(now.getTime() + 2 * 86400000), 'pending', 'Parent wants detailed Child Future Plan payout comparison.', '', '', null);
  addMeeting('9849020202', a2.id, doA.id, new Date(now.getTime() + 86400000), 'rescheduled', 'Evening store visit requested for bonus explanation.', 'Rescheduled to 6:30 PM IST due to branch review.', '', null);
  addMeeting('9849010101', a1.id, doA.id, daysAgo(4), 'completed', 'Final closing meeting before policy issuance.', 'Accepted', 'Client agreed to Rs 68,000 annual premium with family rider.', daysAgo(4));
  addMeeting('9849010105', a1.id, doA.id, daysAgo(7), 'declined', 'Introductory meet at pharmacy.', 'Please gather income & nominee details before scheduling DO visit.', '', null);
  addMeeting('9849030302', b1.id, doB.id, new Date(now.getTime() + 2 * 86400000), 'pending', 'Hospital admin reviewing education cover with DO-B.', '', '', null);
  addMeeting('9849030301', b1.id, doB.id, daysAgo(3), 'completed', 'Joint closing discussion for term cover.', 'Accepted', 'Proposal signed and policy issued.', daysAgo(3));
  addMeeting('9849010102', a1.id, masterAdminId, new Date(now.getTime() + 3 * 86400000), 'accepted', 'High-value rice mill owner requesting executive reassurance.', 'Confirmed slot for underwriting briefing.', '', null);

  return {
    seeded: true,
    message: 'Sample DOs, agents, leads, stage history, visits, meetings, and IST targets created (in-memory).',
    accounts: [doA.email, doB.email, a1.email, a2.email, b1.email],
  };
}

function toAuthUser(u: MemUser): AuthUser {
  const doUser = u.doId ? usersStore.find((x) => x.id === u.doId) : null;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    mobile: u.mobile,
    role: u.role,
    doId: u.doId,
    doName: doUser?.name ?? null,
    isActive: u.isActive,
    hasGoogleLinked: false,
  };
}

function createSession(userId: number) {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  sessionsStore.push({ tokenHash, userId, expiresAt });
  return { rawToken, expiresAt };
}

function revokeUserSessions(userId: number) {
  for (let i = sessionsStore.length - 1; i >= 0; i--) {
    if (sessionsStore[i].userId === userId) sessionsStore.splice(i, 1);
  }
}

function memRequireAuth(req: MemAuthedReq, res: Response, next: NextFunction) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const tokenHash = hashSessionToken(rawToken);
  const sess = sessionsStore.find((s) => s.tokenHash === tokenHash && s.expiresAt.getTime() > Date.now());
  if (!sess) {
    clearSessionCookie(res);
    res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    return;
  }
  const user = usersStore.find((u) => u.id === sess.userId);
  if (!user || !user.isActive) {
    revokeUserSessions(sess.userId);
    clearSessionCookie(res);
    res.status(403).json({ error: 'Your account has been deactivated. Access denied.' });
    return;
  }
  req.memUser = user;
  next();
}

function memRequireRoles(...roles: UserRole[]) {
  return (req: MemAuthedReq, res: Response, next: NextFunction) => {
    if (!req.memUser || !roles.includes(req.memUser.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}

function enrichLead(l: MemLead, nowMs = Date.now()): LeadItem {
  const stage = stagesStore.find((s) => s.id === l.stageId);
  const prod = productsStore.find((p) => p.id === l.productId);
  const src = sourcesStore.find((s) => s.id === l.sourceId);
  const agent = usersStore.find((u) => u.id === l.agentId);
  const doUser = usersStore.find((u) => u.id === l.doId);
  const cat: StageCategory = stage?.category ?? 'open';
  const days = Math.max(0, Math.floor((nowMs - l.lastActivityAt.getTime()) / 86400000));
  return {
    id: l.id,
    clientMutationId: l.clientMutationId,
    agentId: l.agentId,
    agentName: agent?.name ?? 'Assigned Agent',
    doId: l.doId,
    doName: doUser?.name ?? 'Assigned DO',
    name: l.name,
    mobile: l.mobile,
    area: l.area,
    occupation: l.occupation,
    sourceId: l.sourceId,
    sourceName: src?.name ?? 'Unknown',
    productId: l.productId,
    productName: prod?.name ?? 'Unknown',
    expectedAnnualPremium: l.expectedAnnualPremium,
    actualAnnualPremium: l.actualAnnualPremium,
    stageId: l.stageId,
    stageName: stage?.name ?? 'Stage',
    stageCategory: cat,
    stageColor: stage?.colorHex ?? '#1D4ED8',
    notes: l.notes,
    nextFollowUpDate: l.nextFollowUpDate,
    policyIssuedAt: l.policyIssuedAt ? l.policyIssuedAt.toISOString() : null,
    lastActivityAt: l.lastActivityAt.toISOString(),
    createdAt: l.createdAt.toISOString(),
    updatedAt: l.updatedAt.toISOString(),
    isStale: isLeadStale(l.lastActivityAt.toISOString(), cat, nowMs),
    daysSinceActivity: days,
  };
}

function canViewLead(me: MemUser, l: MemLead): boolean {
  if (me.role === 'master_admin') return true;
  if (me.role === 'do') return l.doId === me.id;
  return l.agentId === me.id;
}

function filterScopedLeads(me: MemUser, q: Request['query']): LeadItem[] {
  const nowMs = Date.now();
  const todayIst = getISTDateString();
  const search = String(q['search'] ?? '').trim().toLowerCase();
  const monthIst = String(q['monthIst'] ?? '');
  const issuedMonthIst = String(q['issuedMonthIst'] ?? '');
  const dateFrom = String(q['dateFrom'] ?? '');
  const dateTo = String(q['dateTo'] ?? '');
  const doId = q['doId'] ? Number(q['doId']) : null;
  const agentId = q['agentId'] ? Number(q['agentId']) : null;
  const stageId = q['stageId'] ? Number(q['stageId']) : null;
  const category = String(q['category'] ?? '');
  const productId = q['productId'] ? Number(q['productId']) : null;
  const sourceId = q['sourceId'] ? Number(q['sourceId']) : null;
  const area = String(q['area'] ?? '').trim().toLowerCase();
  const staleOnly = q['staleOnly'] === 'true';
  const followUpDue = q['followUpDue'] === 'true';

  return leadsStore
    .filter((l) => canViewLead(me, l))
    .map((l) => enrichLead(l, nowMs))
    .filter((l) => {
      if (search && !`${l.name} ${l.mobile} ${l.area} ${l.occupation} ${l.agentName} ${l.productName}`.toLowerCase().includes(search)) return false;
      if (monthIst && /^\d{4}-\d{2}$/.test(monthIst)) {
        const { start, end } = getISTMonthBounds(monthIst);
        const ms = new Date(l.createdAt).getTime();
        if (ms < start.getTime() || ms >= end.getTime()) return false;
      }
      if (issuedMonthIst && /^\d{4}-\d{2}$/.test(issuedMonthIst)) {
        if (!l.policyIssuedAt) return false;
        const { start, end } = getISTMonthBounds(issuedMonthIst);
        const ms = new Date(l.policyIssuedAt).getTime();
        if (ms < start.getTime() || ms >= end.getTime()) return false;
      }
      if (dateFrom && new Date(l.createdAt).getTime() < getISTDayStart(dateFrom).getTime()) return false;
      if (dateTo && new Date(l.createdAt).getTime() > getISTDayEnd(dateTo).getTime()) return false;
      if (doId && l.doId !== doId) return false;
      if (agentId && l.agentId !== agentId) return false;
      if (stageId && l.stageId !== stageId) return false;
      if (category && l.stageCategory !== category) return false;
      if (productId && l.productId !== productId) return false;
      if (sourceId && l.sourceId !== sourceId) return false;
      if (area && l.area.toLowerCase() !== area) return false;
      if (staleOnly && !l.isStale) return false;
      if (followUpDue && (l.stageCategory !== 'open' || !l.nextFollowUpDate || l.nextFollowUpDate > todayIst)) return false;
      return true;
    })
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

function computeTargetRows(me: MemUser, monthIst: string, filterDoId: number | null): AgentTargetRow[] {
  const { start, end } = getISTMonthBounds(monthIst);
  const startMs = start.getTime();
  const endMs = end.getTime();

  const agents = usersStore.filter((u) => {
    if (u.role !== 'agent') return false;
    if (me.role === 'agent') return u.id === me.id;
    if (me.role === 'do') return u.doId === me.id;
    return filterDoId ? u.doId === filterDoId : true;
  });

  return agents.map((agent) => {
    const t = targetsStore.find((x) => x.agentId === agent.id && x.monthIst === monthIst);
    const leadsAdded = leadsStore.filter((l) => l.agentId === agent.id && l.createdAt.getTime() >= startMs && l.createdAt.getTime() < endMs).length;
    const visitCount = activitiesStore.filter((a) => {
      if (a.activityType !== 'visit' || a.createdAt.getTime() < startMs || a.createdAt.getTime() >= endMs) return false;
      const lead = leadsStore.find((l) => l.id === a.leadId);
      return a.userId === agent.id || lead?.agentId === agent.id;
    }).length;
    const completedMeetings = meetingsStore.filter((m) => {
      if (m.status !== 'completed' || !m.completedAt || m.completedAt.getTime() < startMs || m.completedAt.getTime() >= endMs) return false;
      const lead = leadsStore.find((l) => l.id === m.leadId);
      return m.requestedById === agent.id || lead?.agentId === agent.id;
    }).length;
    const meetingsHeld = visitCount + completedMeetings;

    const issuedLeads = leadsStore.filter((l) => {
      if (l.agentId !== agent.id || !l.policyIssuedAt) return false;
      const st = stagesStore.find((s) => s.id === l.stageId);
      return st?.category === 'won' && l.policyIssuedAt.getTime() >= startMs && l.policyIssuedAt.getTime() < endMs;
    });
    const policiesIssued = issuedLeads.length;
    const actualPremium = issuedLeads.reduce((sum, l) => sum + (l.actualAnnualPremium ?? 0), 0);

    const lt = t?.leadsTarget ?? 0;
    const mt = t?.meetingsTarget ?? 0;
    const pt = t?.policiesTarget ?? 0;
    const prt = t?.premiumTarget ?? 0;

    const metrics = {
      leads: { target: lt, actual: leadsAdded, percent: safePercent(leadsAdded, lt) },
      meetings: { target: mt, actual: meetingsHeld, percent: safePercent(meetingsHeld, mt) },
      policies: { target: pt, actual: policiesIssued, percent: safePercent(policiesIssued, pt) },
      premium: { target: prt, actual: actualPremium, percent: safePercent(actualPremium, prt) },
    };
    const pcts = [
      lt > 0 ? metrics.leads.percent : null,
      mt > 0 ? metrics.meetings.percent : null,
      pt > 0 ? metrics.policies.percent : null,
      prt > 0 ? metrics.premium.percent : null,
    ].filter((x): x is number => x !== null);
    const overallPercent = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : 0;

    return {
      agentId: agent.id,
      agentName: agent.name,
      agentEmail: agent.email,
      agentActive: agent.isActive,
      doId: agent.doId ?? agent.id,
      doName: usersStore.find((u) => u.id === agent.doId)?.name ?? 'Assigned DO',
      monthIst,
      ...metrics,
      overallPercent,
    };
  });
}

function createLeadInMemory(me: MemUser, body: Record<string, unknown>) {
  const mutationId = typeof body['clientMutationId'] === 'string' && body['clientMutationId'] ? body['clientMutationId'] : null;
  if (mutationId) {
    const existing = leadsStore.find((l) => l.clientMutationId === mutationId);
    if (existing) return { leadId: existing.id, deduplicated: true };
  }
  const name = String(body['name'] ?? '').trim();
  if (name.length < 2) throw { status: 400, message: 'Customer name is required (min 2 characters).', field: 'name' };
  const normalized = normalizeIndianMobile(String(body['mobile'] ?? ''));
  if (!isValidIndianMobile(normalized)) throw { status: 400, message: 'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.', field: 'mobile' };
  const area = String(body['area'] ?? '').trim();
  if (area.length < 2) throw { status: 400, message: 'Area / locality is required.', field: 'area' };

  let agentId = me.id;
  let doId = me.role === 'do' ? me.id : me.doId ?? me.id;
  if (me.role !== 'agent' && body['agentId']) {
    const target = usersStore.find((u) => u.id === Number(body['agentId']) && u.isActive);
    if (!target) throw { status: 400, message: 'Selected agent is inactive or unavailable.' };
    agentId = target.id;
    doId = target.role === 'do' ? target.id : target.doId ?? target.id;
  }

  const dup = leadsStore.find((l) => l.doId === doId && l.mobileNormalized === normalized);
  if (dup) throw { status: 409, code: 'DUPLICATE_MOBILE', field: 'mobile', message: 'A lead with this mobile number already exists in your DO team.' };

  const firstStage = stagesStore.find((s) => s.isActive && s.category === 'open') ?? stagesStore[0];
  const now = new Date();
  const id = seqLead++;
  leadsStore.push({
    id,
    clientMutationId: mutationId,
    agentId,
    doId,
    createdById: me.id,
    name,
    mobile: normalized,
    mobileNormalized: normalized,
    area,
    occupation: String(body['occupation'] ?? '').trim(),
    sourceId: Number(body['sourceId']) || sourcesStore[0].id,
    productId: Number(body['productId']) || productsStore[0].id,
    expectedAnnualPremium: Math.max(0, Number(body['expectedAnnualPremium'] ?? 0)),
    actualAnnualPremium: null,
    stageId: firstStage.id,
    notes: String(body['notes'] ?? '').trim(),
    nextFollowUpDate: body['nextFollowUpDate'] ? String(body['nextFollowUpDate']) : null,
    policyIssuedAt: null,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
  });
  historyStore.push({ id: seqHistory++, leadId: id, fromStageId: null, toStageId: firstStage.id, changedById: me.id, note: 'Lead created', changedAt: now });
  activitiesStore.push({
    id: seqActivity++,
    leadId: id,
    userId: me.id,
    activityType: 'created',
    summary: `Lead added in stage "${firstStage.name}"`,
    followUpDate: body['nextFollowUpDate'] ? String(body['nextFollowUpDate']) : null,
    visitedAt: null,
    createdAt: now,
  });
  return { leadId: id, deduplicated: false };
}

function csvCell(val: unknown): string {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return `"${str.replace(/"/g, '""')}"`;
}

export const memoryRouter = Router();
ensureBaseMetadata();

memoryRouter.get('/auth/setup-status', (_req, res) => {
  const hasMasterAdmin = usersStore.some((u) => u.role === 'master_admin');
  res.json({ needsBootstrap: !hasMasterAdmin, hasEnvAdmin: false });
});

memoryRouter.post('/auth/bootstrap', (req, res) => {
  if (usersStore.some((u) => u.role === 'master_admin')) {
    res.status(403).json({ error: 'Initial setup is already complete. Please sign in.' });
    return;
  }
  const name = String(req.body?.name ?? '').trim();
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  if (name.length < 2 || !email.includes('@') || password.length < 8) {
    res.status(400).json({ error: 'Provide valid name, email, and password (min 8 characters).' });
    return;
  }
  ensureBaseMetadata();
  const owner: MemUser = {
    id: seqUser++,
    email,
    name,
    mobile: String(req.body?.mobile ?? '').trim(),
    passwordHash: hashPassword(password),
    role: 'master_admin',
    doId: null,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  usersStore.push(owner);
  const demoInfo = req.body?.loadDemoData !== false ? seedDemoData(owner.id, password) : null;
  const { rawToken, expiresAt } = createSession(owner.id);
  setSessionCookie(res, rawToken, expiresAt);
  res.status(201).json({ user: toAuthUser(owner), demoInfo });
});

memoryRouter.post('/auth/login', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const user = usersStore.find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  if (!user.isActive) {
    res.status(403).json({ error: 'Your account has been deactivated. Contact your administrator.' });
    return;
  }
  const { rawToken, expiresAt } = createSession(user.id);
  setSessionCookie(res, rawToken, expiresAt);
  res.json({ user: toAuthUser(user) });
});

memoryRouter.post('/auth/google', (_req, res) => {
  res.status(503).json({ error: 'Google Sign-In requires a connected database. Please use email and password.' });
});

memoryRouter.get('/auth/me', memRequireAuth, (req: MemAuthedReq, res) => {
  res.json({ user: toAuthUser(req.memUser!) });
});

memoryRouter.post('/auth/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (rawToken) {
    const hash = hashSessionToken(rawToken);
    const idx = sessionsStore.findIndex((s) => s.tokenHash === hash);
    if (idx !== -1) sessionsStore.splice(idx, 1);
  }
  clearSessionCookie(res);
  res.status(204).end();
});

memoryRouter.get('/metadata', memRequireAuth, (req: MemAuthedReq, res) => {
  const me = req.memUser!;
  const areas = Array.from(new Set(leadsStore.filter((l) => canViewLead(me, l)).map((l) => l.area).filter(Boolean))).sort();
  const stages = [...stagesStore].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => {
    const lc = leadsStore.filter((l) => l.stageId === s.id).length;
    const hc = historyStore.filter((h) => h.toStageId === s.id || h.fromStageId === s.id).length;
    return { ...s, leadCount: lc, historyCount: hc, inUse: lc > 0 || hc > 0 };
  });
  const meetingRecipients =
    me.role === 'agent'
      ? [
          ...usersStore.filter((u) => u.id === me.doId && u.isActive),
          ...usersStore.filter((u) => u.role === 'master_admin' && u.isActive),
        ]
      : me.role === 'do'
        ? usersStore.filter((u) => u.role === 'master_admin' && u.isActive)
        : usersStore.filter((u) => u.role === 'do' && u.isActive);

  res.json({
    stages,
    products: [...productsStore],
    sources: [...sourcesStore],
    dos: usersStore.filter((u) => u.role === 'do').map((u) => ({ id: u.id, name: u.name, email: u.email, isActive: u.isActive })),
    agents: usersStore
      .filter((u) => u.role === 'agent' && (me.role !== 'do' || u.doId === me.id))
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        doId: u.doId,
        doName: usersStore.find((x) => x.id === u.doId)?.name ?? null,
        isActive: u.isActive,
      })),
    areas,
    meetingRecipients: meetingRecipients.map((u) => ({ id: u.id, name: u.name, role: u.role, email: u.email })),
  });
});

memoryRouter.post('/admin/seed-demo', memRequireAuth, memRequireRoles('master_admin'), (req: MemAuthedReq, res) => {
  res.json(seedDemoData(req.memUser!.id, 'DemoPass@123'));
});

memoryRouter.post('/stages', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  if (!name) {
    res.status(400).json({ error: 'Stage name is required.' });
    return;
  }
  const maxOrder = stagesStore.reduce((m, s) => Math.max(m, s.sortOrder), 0);
  const created: MemStage = {
    id: seqStage++,
    name,
    category: req.body?.category === 'won' || req.body?.category === 'lost' ? req.body.category : 'open',
    colorHex: /^#[0-9a-fA-F]{6}$/.test(String(req.body?.colorHex ?? '')) ? String(req.body.colorHex) : '#1D4ED8',
    sortOrder: maxOrder + 1,
    isActive: true,
  };
  stagesStore.push(created);
  res.status(201).json(created);
});

memoryRouter.post('/stages/reorder', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const ids: number[] = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds.map(Number) : [];
  ids.forEach((id, idx) => {
    const s = stagesStore.find((x) => x.id === id);
    if (s) s.sortOrder = idx + 1;
  });
  res.json({ ok: true });
});

memoryRouter.patch('/stages/:id', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const s = stagesStore.find((x) => x.id === Number(req.params['id']));
  if (!s) {
    res.status(404).json({ error: 'Stage not found.' });
    return;
  }
  if (typeof req.body?.name === 'string' && req.body.name.trim()) s.name = req.body.name.trim();
  if (req.body?.category === 'open' || req.body?.category === 'won' || req.body?.category === 'lost') s.category = req.body.category;
  if (typeof req.body?.colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(req.body.colorHex)) s.colorHex = req.body.colorHex;
  if (typeof req.body?.isActive === 'boolean') s.isActive = req.body.isActive;
  res.json(s);
});

memoryRouter.delete('/stages/:id', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const id = Number(req.params['id']);
  if (leadsStore.some((l) => l.stageId === id) || historyStore.some((h) => h.toStageId === id || h.fromStageId === id)) {
    res.status(409).json({ error: 'Cannot delete a stage that is in use by leads or stage history. Deactivate it instead.' });
    return;
  }
  const idx = stagesStore.findIndex((x) => x.id === id);
  if (idx === -1) {
    res.status(404).json({ error: 'Stage not found.' });
    return;
  }
  stagesStore.splice(idx, 1);
  res.json({ ok: true });
});

memoryRouter.post('/products', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const created: MemProduct = {
    id: seqProduct++,
    name: String(req.body?.name ?? '').trim(),
    code: String(req.body?.code ?? '').trim(),
    description: String(req.body?.description ?? '').trim(),
    isActive: true,
  };
  productsStore.push(created);
  res.status(201).json(created);
});

memoryRouter.patch('/products/:id', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const p = productsStore.find((x) => x.id === Number(req.params['id']));
  if (!p) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  if (typeof req.body?.name === 'string' && req.body.name.trim()) p.name = req.body.name.trim();
  if (typeof req.body?.code === 'string') p.code = req.body.code.trim();
  if (typeof req.body?.description === 'string') p.description = req.body.description.trim();
  if (typeof req.body?.isActive === 'boolean') p.isActive = req.body.isActive;
  res.json(p);
});

memoryRouter.post('/sources', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const created: MemSource = { id: seqSource++, name: String(req.body?.name ?? '').trim(), isActive: true };
  sourcesStore.push(created);
  res.status(201).json(created);
});

memoryRouter.patch('/sources/:id', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const s = sourcesStore.find((x) => x.id === Number(req.params['id']));
  if (!s) {
    res.status(404).json({ error: 'Source not found.' });
    return;
  }
  if (typeof req.body?.name === 'string' && req.body.name.trim()) s.name = req.body.name.trim();
  if (typeof req.body?.isActive === 'boolean') s.isActive = req.body.isActive;
  res.json(s);
});

memoryRouter.get('/users', memRequireAuth, memRequireRoles('master_admin', 'do'), (req: MemAuthedReq, res) => {
  const me = req.memUser!;
  const users = usersStore
    .filter((u) => (me.role === 'master_admin' ? true : u.id === me.id || u.doId === me.id))
    .map((u) => {
      const owned = leadsStore.filter((l) => (u.role === 'do' ? l.doId === u.id : l.agentId === u.id));
      return {
        id: u.id,
        email: u.email,
        name: u.name,
        mobile: u.mobile,
        role: u.role,
        doId: u.doId,
        doName: usersStore.find((x) => x.id === u.doId)?.name ?? null,
        isActive: u.isActive,
        activeAgentCount: u.role === 'do' ? usersStore.filter((a) => a.role === 'agent' && a.doId === u.id && a.isActive).length : 0,
        leadCount: owned.length,
        openLeadCount: owned.filter((l) => stagesStore.find((s) => s.id === l.stageId)?.category === 'open').length,
        issuedPolicyCount: owned.filter((l) => stagesStore.find((s) => s.id === l.stageId)?.category === 'won').length,
        createdAt: u.createdAt.toISOString(),
      };
    });
  res.json({ users });
});

memoryRouter.post('/users', memRequireAuth, memRequireRoles('master_admin', 'do'), (req: MemAuthedReq, res) => {
  const me = req.memUser!;
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  if (!email.includes('@') || password.length < 8) {
    res.status(400).json({ error: 'Valid email and password (min 8 chars) required.' });
    return;
  }
  if (usersStore.some((u) => u.email === email)) {
    res.status(409).json({ error: 'A user with this email already exists.' });
    return;
  }
  const role: UserRole = me.role === 'do' ? 'agent' : req.body?.role === 'do' ? 'do' : 'agent';
  const doId = me.role === 'do' ? me.id : role === 'agent' && req.body?.doId ? Number(req.body.doId) : null;
  const created: MemUser = {
    id: seqUser++,
    email,
    name: String(req.body?.name ?? '').trim(),
    mobile: String(req.body?.mobile ?? '').trim(),
    passwordHash: hashPassword(password),
    role,
    doId,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  usersStore.push(created);
  res.status(201).json({ user: toAuthUser(created) });
});

memoryRouter.patch('/users/:id', memRequireAuth, memRequireRoles('master_admin', 'do'), (req: MemAuthedReq, res) => {
  const me = req.memUser!;
  const target = usersStore.find((u) => u.id === Number(req.params['id']));
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (me.role === 'do' && target.doId !== me.id) {
    res.status(403).json({ error: 'You can only manage agents in your own team.' });
    return;
  }
  if (req.body?.isActive === false && target.role === 'do') {
    const activeAgents = usersStore.filter((a) => a.role === 'agent' && a.doId === target.id && a.isActive).length;
    if (activeAgents > 0) {
      res.status(409).json({ error: 'Cannot deactivate DO with active agents. Move agents first.' });
      return;
    }
  }
  if (typeof req.body?.name === 'string' && req.body.name.trim()) target.name = req.body.name.trim();
  if (typeof req.body?.mobile === 'string') target.mobile = req.body.mobile.trim();
  if (typeof req.body?.isActive === 'boolean') {
    target.isActive = req.body.isActive;
    if (!target.isActive) revokeUserSessions(target.id);
  }
  target.updatedAt = new Date();
  res.json({ user: toAuthUser(target) });
});

memoryRouter.post('/users/:id/move-agents', memRequireAuth, memRequireRoles('master_admin'), (req, res) => {
  const fromDoId = Number(req.params['id']);
  const toDoId = Number(req.body?.toDoId);
  const movedAgents = usersStore.filter((u) => u.role === 'agent' && u.doId === fromDoId);
  for (const a of movedAgents) a.doId = toDoId;
  for (const l of leadsStore) if (l.doId === fromDoId) l.doId = toDoId;
  for (const t of targetsStore) if (t.doId === fromDoId) t.doId = toDoId;
  res.json({ movedAgents: movedAgents.length });
});

memoryRouter.post('/users/:id/reassign-leads', memRequireAuth, memRequireRoles('master_admin', 'do'), (req: MemAuthedReq, res) => {
  const fromId = Number(req.params['id']);
  const toAgent = usersStore.find((u) => u.id === Number(req.body?.toAgentId) && u.isActive);
  if (!toAgent) {
    res.status(400).json({ error: 'Select an active target agent.' });
    return;
  }
  const toDoId = toAgent.role === 'do' ? toAgent.id : toAgent.doId ?? toAgent.id;
  const matched = leadsStore.filter((l) => l.agentId === fromId);
  const now = new Date();
  for (const l of matched) {
    l.agentId = toAgent.id;
    l.doId = toDoId;
    l.lastActivityAt = now;
    l.updatedAt = now;
    activitiesStore.push({ id: seqActivity++, leadId: l.id, userId: req.memUser!.id, activityType: 'reassigned', summary: `Bulk reassigned to ${toAgent.name}.`, followUpDate: null, visitedAt: null, createdAt: now });
  }
  res.json({ movedCount: matched.length });
});

memoryRouter.get('/leads', memRequireAuth, (req: MemAuthedReq, res) => {
  const leads = filterScopedLeads(req.memUser!, req.query);
  res.json({ leads, total: leads.length });
});

memoryRouter.get('/leads/export', memRequireAuth, (req: MemAuthedReq, res) => {
  const leads = filterScopedLeads(req.memUser!, req.query);
  const headers = ['Lead ID', 'Name', 'Mobile', 'Area', 'Occupation', 'Product', 'Source', 'Stage', 'Category', 'Expected Annual Premium', 'Actual Annual Premium', 'Agent', 'DO', 'Next Follow-Up', 'Stale', 'Policy Issued At', 'Created At'];
  const lines = [headers.map(csvCell).join(',')];
  for (const l of leads) {
    lines.push([l.id, l.name, l.mobile, l.area, l.occupation, l.productName, l.sourceName, l.stageName, l.stageCategory, l.expectedAnnualPremium, l.actualAnnualPremium ?? '', l.agentName, l.doName, l.nextFollowUpDate ?? '', l.isStale ? 'Yes' : 'No', l.policyIssuedAt ?? '', l.createdAt].map(csvCell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="leadtrack-leads-${getISTDateString()}.csv"`);
  res.send(lines.join('\r\n'));
});

memoryRouter.post('/leads', memRequireAuth, (req: MemAuthedReq, res) => {
  try {
    const out = createLeadInMemory(req.memUser!, req.body ?? {});
    res.status(out.deduplicated ? 200 : 201).json(out);
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string; code?: string; field?: string };
    res.status(e.status ?? 400).json({ error: e.message ?? 'Failed to create lead.', code: e.code, field: e.field });
  }
});

memoryRouter.post('/leads/sync', memRequireAuth, (req: MemAuthedReq, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const results = items.map((item: Record<string, unknown>) => {
    const clientMutationId = String(item['clientMutationId'] ?? '');
    try {
      const out = createLeadInMemory(req.memUser!, item);
      return { clientMutationId, status: 'synced', message: out.deduplicated ? 'Already synced.' : 'Synced.' };
    } catch (err: unknown) {
      const e = err as { code?: string; message?: string };
      return { clientMutationId, status: e.code === 'DUPLICATE_MOBILE' ? 'duplicate' : 'error', message: e.message ?? 'Sync failed.' };
    }
  });
  res.json({ results });
});

memoryRouter.get('/leads/:id', memRequireAuth, (req: MemAuthedReq, res) => {
  const lead = leadsStore.find((l) => l.id === Number(req.params['id']));
  if (!lead || !canViewLead(req.memUser!, lead)) {
    res.status(403).json({ error: 'Lead not found or you do not have access to this team record.' });
    return;
  }
  const stageHistory = historyStore
    .filter((h) => h.leadId === lead.id)
    .sort((a, b) => b.changedAt.getTime() - a.changedAt.getTime())
    .map((h) => {
      const u = usersStore.find((x) => x.id === h.changedById);
      return {
        id: h.id,
        leadId: h.leadId,
        fromStageId: h.fromStageId,
        fromStageName: h.fromStageId ? (stagesStore.find((s) => s.id === h.fromStageId)?.name ?? 'Stage') : null,
        toStageId: h.toStageId,
        toStageName: stagesStore.find((s) => s.id === h.toStageId)?.name ?? 'Stage',
        changedById: h.changedById,
        changedByName: u?.name ?? 'Team member',
        changedByRole: u?.role ?? 'agent',
        note: h.note,
        changedAt: h.changedAt.toISOString(),
      };
    });
  const activities = activitiesStore
    .filter((a) => a.leadId === lead.id)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((a) => {
      const u = usersStore.find((x) => x.id === a.userId);
      return {
        id: a.id,
        leadId: a.leadId,
        userId: a.userId,
        userName: u?.name ?? 'Team member',
        userRole: u?.role ?? 'agent',
        activityType: a.activityType,
        summary: a.summary,
        followUpDate: a.followUpDate,
        visitedAt: a.visitedAt ? a.visitedAt.toISOString() : null,
        createdAt: a.createdAt.toISOString(),
      };
    });
  const meetings = meetingsStore
    .filter((m) => m.leadId === lead.id)
    .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())
    .map((m) => {
      const reqBy = usersStore.find((u) => u.id === m.requestedById);
      const reqTo = usersStore.find((u) => u.id === m.requestedToId);
      const resp = m.respondedById ? usersStore.find((u) => u.id === m.respondedById) : null;
      return {
        id: m.id,
        leadId: m.leadId,
        leadName: lead.name,
        leadArea: lead.area,
        requestedById: m.requestedById,
        requestedByName: reqBy?.name ?? 'Agent',
        requestedToId: m.requestedToId,
        requestedToName: reqTo?.name ?? 'DO',
        requestedToRole: reqTo?.role ?? 'do',
        scheduledAt: m.scheduledAt.toISOString(),
        status: m.status,
        requestNote: m.requestNote,
        responseReason: m.responseReason,
        outcome: m.outcome,
        completedAt: m.completedAt ? m.completedAt.toISOString() : null,
        respondedByName: resp?.name ?? null,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      };
    });
  res.json({ lead: enrichLead(lead), stageHistory, activities, meetings });
});

memoryRouter.patch('/leads/:id', memRequireAuth, (req: MemAuthedReq, res) => {
  const lead = leadsStore.find((l) => l.id === Number(req.params['id']));
  if (!lead || !canViewLead(req.memUser!, lead)) {
    res.status(403).json({ error: 'Lead not found or access denied.' });
    return;
  }
  if (typeof req.body?.name === 'string' && req.body.name.trim().length >= 2) lead.name = req.body.name.trim();
  if (typeof req.body?.area === 'string' && req.body.area.trim().length >= 2) lead.area = req.body.area.trim();
  if (typeof req.body?.occupation === 'string') lead.occupation = req.body.occupation.trim();
  if (typeof req.body?.notes === 'string') lead.notes = req.body.notes.trim();
  if (req.body?.productId) lead.productId = Number(req.body.productId);
  if (req.body?.sourceId) lead.sourceId = Number(req.body.sourceId);
  if (req.body?.expectedAnnualPremium !== undefined) lead.expectedAnnualPremium = Math.max(0, Number(req.body.expectedAnnualPremium));
  if (req.body?.nextFollowUpDate !== undefined) lead.nextFollowUpDate = req.body.nextFollowUpDate || null;
  lead.lastActivityAt = new Date();
  lead.updatedAt = new Date();
  res.json({ lead: enrichLead(lead) });
});

memoryRouter.post('/leads/:id/stage', memRequireAuth, (req: MemAuthedReq, res) => {
  const lead = leadsStore.find((l) => l.id === Number(req.params['id']));
  if (!lead || !canViewLead(req.memUser!, lead)) {
    res.status(403).json({ error: 'Lead not found or access denied.' });
    return;
  }
  const fromStage = stagesStore.find((s) => s.id === lead.stageId);
  const toStage = stagesStore.find((s) => s.id === Number(req.body?.toStageId));
  if (!toStage) {
    res.status(400).json({ error: 'Invalid target stage.' });
    return;
  }
  const now = new Date();
  if (toStage.category === 'won') {
    const amt = Number(req.body?.actualAnnualPremium);
    if (!Number.isFinite(amt) || amt <= 0) {
      res.status(400).json({ error: 'Actual annual premium (> 0) is required when issuing a policy.', field: 'actualAnnualPremium' });
      return;
    }
    lead.actualAnnualPremium = amt;
    lead.policyIssuedAt = lead.policyIssuedAt ?? now;
  } else if (fromStage?.category === 'won') {
    lead.actualAnnualPremium = null;
    lead.policyIssuedAt = null;
  }
  lead.stageId = toStage.id;
  lead.lastActivityAt = now;
  lead.updatedAt = now;
  const note = String(req.body?.note ?? '').trim();
  historyStore.push({ id: seqHistory++, leadId: lead.id, fromStageId: fromStage?.id ?? null, toStageId: toStage.id, changedById: req.memUser!.id, note, changedAt: now });
  activitiesStore.push({
    id: seqActivity++,
    leadId: lead.id,
    userId: req.memUser!.id,
    activityType: 'stage_change',
    summary: `Stage changed from "${fromStage?.name ?? '-'}" to "${toStage.name}"${note ? ` — ${note}` : ''}`,
    followUpDate: null,
    visitedAt: null,
    createdAt: now,
  });
  res.json({ ok: true });
});

memoryRouter.post('/leads/:id/activities', memRequireAuth, (req: MemAuthedReq, res) => {
  const lead = leadsStore.find((l) => l.id === Number(req.params['id']));
  if (!lead || !canViewLead(req.memUser!, lead)) {
    res.status(403).json({ error: 'Lead not found or access denied.' });
    return;
  }
  const now = new Date();
  const actType = req.body?.activityType === 'visit' || req.body?.activityType === 'follow_up' ? req.body.activityType : 'note';
  const summary = String(req.body?.summary ?? '').trim();
  if (!summary) {
    res.status(400).json({ error: 'Summary is required.' });
    return;
  }
  activitiesStore.push({
    id: seqActivity++,
    leadId: lead.id,
    userId: req.memUser!.id,
    activityType: actType,
    summary,
    followUpDate: req.body?.followUpDate ? String(req.body.followUpDate) : null,
    visitedAt: actType === 'visit' ? now : null,
    createdAt: now,
  });
  lead.lastActivityAt = now;
  lead.updatedAt = now;
  if (req.body?.followUpDate) lead.nextFollowUpDate = String(req.body.followUpDate);
  res.status(201).json({ ok: true });
});

memoryRouter.post('/leads/:id/reassign', memRequireAuth, memRequireRoles('master_admin', 'do'), (req: MemAuthedReq, res) => {
  const lead = leadsStore.find((l) => l.id === Number(req.params['id']));
  const newAgent = usersStore.find((u) => u.id === Number(req.body?.newAgentId) && u.isActive);
  if (!lead || !newAgent) {
    res.status(400).json({ error: 'Lead or target agent not found.' });
    return;
  }
  const now = new Date();
  lead.agentId = newAgent.id;
  lead.doId = newAgent.role === 'do' ? newAgent.id : newAgent.doId ?? newAgent.id;
  lead.lastActivityAt = now;
  lead.updatedAt = now;
  activitiesStore.push({
    id: seqActivity++,
    leadId: lead.id,
    userId: req.memUser!.id,
    activityType: 'reassigned',
    summary: `Reassigned to ${newAgent.name}${req.body?.reason ? ` — ${String(req.body.reason).trim()}` : ''}`,
    followUpDate: null,
    visitedAt: null,
    createdAt: now,
  });
  res.json({ ok: true });
});

memoryRouter.get('/meetings', memRequireAuth, (req: MemAuthedReq, res) => {
  const me = req.memUser!;
  const items = meetingsStore
    .filter((m) => (me.role === 'master_admin' ? true : m.requestedById === me.id || m.requestedToId === me.id))
    .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())
    .map((m) => {
      const lead = leadsStore.find((l) => l.id === m.leadId);
      const reqBy = usersStore.find((u) => u.id === m.requestedById);
      const reqTo = usersStore.find((u) => u.id === m.requestedToId);
      const resp = m.respondedById ? usersStore.find((u) => u.id === m.respondedById) : null;
      return {
        id: m.id,
        leadId: m.leadId,
        leadName: lead?.name ?? 'Lead',
        leadArea: lead?.area ?? '',
        requestedById: m.requestedById,
        requestedByName: reqBy?.name ?? 'Agent',
        requestedToId: m.requestedToId,
        requestedToName: reqTo?.name ?? 'DO',
        requestedToRole: reqTo?.role ?? 'do',
        scheduledAt: m.scheduledAt.toISOString(),
        status: m.status,
        requestNote: m.requestNote,
        responseReason: m.responseReason,
        outcome: m.outcome,
        completedAt: m.completedAt ? m.completedAt.toISOString() : null,
        respondedByName: resp?.name ?? null,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      };
    });
  res.json({ meetings: items });
});

memoryRouter.post('/meetings', memRequireAuth, (req: MemAuthedReq, res) => {
  const me = req.memUser!;
  const lead = leadsStore.find((l) => l.id === Number(req.body?.leadId));
  if (!lead || !canViewLead(me, lead)) {
    res.status(403).json({ error: 'Lead not found or access denied.' });
    return;
  }
  const now = new Date();
  const created: MemMeeting = {
    id: seqMeeting++,
    leadId: lead.id,
    requestedById: me.id,
    requestedToId: Number(req.body?.requestedToId) || lead.doId,
    scheduledAt: new Date(String(req.body?.scheduledAt ?? now.toISOString())),
    status: 'pending',
    requestNote: String(req.body?.requestNote ?? '').trim(),
    responseReason: '',
    outcome: '',
    completedAt: null,
    respondedById: null,
    createdAt: now,
    updatedAt: now,
  };
  meetingsStore.push(created);
  res.status(201).json({ id: created.id });
});

memoryRouter.patch('/meetings/:id', memRequireAuth, memRequireRoles('master_admin', 'do'), (req: MemAuthedReq, res) => {
  const m = meetingsStore.find((x) => x.id === Number(req.params['id']));
  if (!m) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }
  const now = new Date();
  if (req.body?.status) m.status = req.body.status as MeetingStatus;
  if (req.body?.scheduledAt) m.scheduledAt = new Date(String(req.body.scheduledAt));
  if (typeof req.body?.responseReason === 'string') m.responseReason = req.body.responseReason.trim();
  if (typeof req.body?.outcome === 'string') m.outcome = req.body.outcome.trim();
  if (m.status === 'completed' && !m.completedAt) m.completedAt = now;
  m.respondedById = req.memUser!.id;
  m.updatedAt = now;
  res.json({ ok: true });
});

memoryRouter.get('/targets', memRequireAuth, (req: MemAuthedReq, res) => {
  const monthIst = typeof req.query['monthIst'] === 'string' && /^\d{4}-\d{2}$/.test(req.query['monthIst']) ? req.query['monthIst'] : getISTMonthKey();
  const doId = req.query['doId'] ? Number(req.query['doId']) : null;
  res.json({ monthIst, targets: computeTargetRows(req.memUser!, monthIst, doId) });
});

memoryRouter.put('/targets', memRequireAuth, memRequireRoles('master_admin', 'do'), (req: MemAuthedReq, res) => {
  const agent = usersStore.find((u) => u.id === Number(req.body?.agentId));
  if (!agent) {
    res.status(404).json({ error: 'Agent not found.' });
    return;
  }
  const monthIst = String(req.body?.monthIst ?? getISTMonthKey());
  const existing = targetsStore.find((t) => t.agentId === agent.id && t.monthIst === monthIst);
  if (existing) {
    existing.leadsTarget = Math.max(0, Number(req.body?.leadsTarget ?? 0));
    existing.meetingsTarget = Math.max(0, Number(req.body?.meetingsTarget ?? 0));
    existing.policiesTarget = Math.max(0, Number(req.body?.policiesTarget ?? 0));
    existing.premiumTarget = Math.max(0, Number(req.body?.premiumTarget ?? 0));
  } else {
    targetsStore.push({
      id: seqTarget++,
      agentId: agent.id,
      doId: agent.doId ?? agent.id,
      monthIst,
      leadsTarget: Math.max(0, Number(req.body?.leadsTarget ?? 0)),
      meetingsTarget: Math.max(0, Number(req.body?.meetingsTarget ?? 0)),
      policiesTarget: Math.max(0, Number(req.body?.policiesTarget ?? 0)),
      premiumTarget: Math.max(0, Number(req.body?.premiumTarget ?? 0)),
      setById: req.memUser!.id,
    });
  }
  res.json({ ok: true });
});

memoryRouter.get('/dashboard', memRequireAuth, (req: MemAuthedReq, res) => {
  const me = req.memUser!;
  const monthIst = typeof req.query['monthIst'] === 'string' && /^\d{4}-\d{2}$/.test(req.query['monthIst']) ? req.query['monthIst'] : getISTMonthKey();
  const doId = req.query['doId'] ? Number(req.query['doId']) : null;
  const agentId = req.query['agentId'] ? Number(req.query['agentId']) : null;

  const portfolioLeads = filterScopedLeads(me, { ...req.query, monthIst: '' });
  const todayIst = getISTDateString();
  const openLeads = portfolioLeads.filter((l) => l.stageCategory === 'open');
  const wonLeads = portfolioLeads.filter((l) => l.stageCategory === 'won');
  const lostLeads = portfolioLeads.filter((l) => l.stageCategory === 'lost');
  const staleLeads = openLeads.filter((l) => l.isStale);
  const upcomingFollowUps = openLeads.filter((l) => l.nextFollowUpDate && l.nextFollowUpDate <= todayIst);

  const stageDistribution = [...stagesStore].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => {
    const m = portfolioLeads.filter((l) => l.stageId === s.id);
    return {
      stageId: s.id,
      name: s.name,
      category: s.category,
      colorHex: s.colorHex,
      count: m.length,
      expectedValue: m.reduce((sum, l) => sum + (s.category === 'won' ? (l.actualAnnualPremium ?? 0) : l.expectedAnnualPremium), 0),
      sortOrder: s.sortOrder,
    };
  });

  const sourceCounts = new Map<number, { sourceId: number; name: string; count: number }>();
  const productCounts = new Map<number, { productId: number; name: string; count: number; issuedCount: number; actualPremium: number }>();
  for (const l of portfolioLeads) {
    const s = sourceCounts.get(l.sourceId) ?? { sourceId: l.sourceId, name: l.sourceName, count: 0 };
    s.count++;
    sourceCounts.set(l.sourceId, s);

    const p = productCounts.get(l.productId) ?? { productId: l.productId, name: l.productName, count: 0, issuedCount: 0, actualPremium: 0 };
    p.count++;
    if (l.stageCategory === 'won') {
      p.issuedCount++;
      p.actualPremium += l.actualAnnualPremium ?? 0;
    }
    productCounts.set(l.productId, p);
  }

  let targetRows = computeTargetRows(me, monthIst, doId);
  if (agentId) targetRows = targetRows.filter((r) => r.agentId === agentId);

  const sumMetric = (fn: (r: AgentTargetRow) => { target: number; actual: number }) => {
    const target = targetRows.reduce((s, r) => s + fn(r).target, 0);
    const actual = targetRows.reduce((s, r) => s + fn(r).actual, 0);
    return { target, actual, percent: safePercent(actual, target) };
  };

  const { start: mStart, end: mEnd } = getISTMonthBounds(monthIst);
  const meetingsPending = meetingsStore.filter((m) => m.status === 'pending' && (me.role === 'master_admin' || m.requestedById === me.id || m.requestedToId === me.id)).length;
  const meetingsCompletedThisMonth = meetingsStore.filter((m) => m.status === 'completed' && m.completedAt && m.completedAt >= mStart && m.completedAt < mEnd && (me.role === 'master_admin' || m.requestedById === me.id || m.requestedToId === me.id)).length;
  const visitsThisMonth = activitiesStore.filter((a) => a.activityType === 'visit' && a.createdAt >= mStart && a.createdAt < mEnd && portfolioLeads.some((l) => l.id === a.leadId)).length;

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthlyTrend = [-5, -4, -3, -2, -1, 0].map((offset) => {
    const mk = shiftISTMonth(monthIst, offset);
    const [, mm] = mk.split('-').map(Number);
    const { start, end } = getISTMonthBounds(mk);
    const leadsAdded = portfolioLeads.filter((l) => {
      const ms = new Date(l.createdAt).getTime();
      return ms >= start.getTime() && ms < end.getTime();
    }).length;
    const issued = portfolioLeads.filter((l) => {
      if (!l.policyIssuedAt || l.stageCategory !== 'won') return false;
      const ms = new Date(l.policyIssuedAt).getTime();
      return ms >= start.getTime() && ms < end.getTime();
    });
    const mHeld =
      activitiesStore.filter((a) => a.activityType === 'visit' && a.createdAt >= start && a.createdAt < end && portfolioLeads.some((l) => l.id === a.leadId)).length +
      meetingsStore.filter((m) => m.status === 'completed' && m.completedAt && m.completedAt >= start && m.completedAt < end && portfolioLeads.some((l) => l.id === m.leadId)).length;
    return {
      monthIst: mk,
      label: monthNames[mm - 1] ?? mk,
      leadsAdded,
      policiesIssued: issued.length,
      actualPremium: issued.reduce((s, l) => s + (l.actualAnnualPremium ?? 0), 0),
      meetingsHeld: mHeld,
    };
  });

  const scopedIds = new Set(portfolioLeads.map((l) => l.id));
  const recentActivities = activitiesStore
    .filter((a) => scopedIds.has(a.leadId))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 10)
    .map((a) => ({
      id: a.id,
      leadId: a.leadId,
      leadName: leadsStore.find((l) => l.id === a.leadId)?.name ?? 'Lead',
      userName: usersStore.find((u) => u.id === a.userId)?.name ?? 'Team member',
      activityType: a.activityType,
      summary: a.summary,
      createdAt: a.createdAt.toISOString(),
    }));

  res.json({
    monthIst,
    totalLeads: portfolioLeads.length,
    openLeads: openLeads.length,
    policiesIssued: wonLeads.length,
    lostLeads: lostLeads.length,
    staleLeads: staleLeads.length,
    upcomingFollowUps: upcomingFollowUps.length,
    expectedPipeline: openLeads.reduce((s, l) => s + l.expectedAnnualPremium, 0),
    actualPremiumTotal: wonLeads.reduce((s, l) => s + (l.actualAnnualPremium ?? 0), 0),
    meetingsPending,
    meetingsCompletedThisMonth,
    visitsThisMonth,
    targets: {
      leads: sumMetric((r) => r.leads),
      meetings: sumMetric((r) => r.meetings),
      policies: sumMetric((r) => r.policies),
      premium: sumMetric((r) => r.premium),
    },
    stageDistribution,
    sourceBreakdown: Array.from(sourceCounts.values()).sort((a, b) => b.count - a.count),
    productBreakdown: Array.from(productCounts.values()).sort((a, b) => b.count - a.count),
    monthlyTrend,
    agentRanking: [...targetRows].sort((a, b) => b.premium.actual - a.premium.actual || b.policies.actual - a.policies.actual || b.overallPercent - a.overallPercent),
    recentActivities,
  });
});
