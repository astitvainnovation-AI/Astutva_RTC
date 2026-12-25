import type { Db } from 'mongodb';
import {
  RTCAppError,
  RTCErrorCode,
  type AdminUserRecord,
  type ApiKeyRecord,
  type AuditLogRecord,
  type NodeStatus,
  type OrgRole,
  type OrganizationMemberRecord,
  type OrganizationRecord,
  type ProjectCredentialRecord,
  type ProjectRecord,
  type RtcConsumerRecord,
  type RtcNodeRecord,
  type RtcParticipantRecord,
  type RtcProducerRecord,
  type RtcQualityStatRecord,
  type RtcRoomRecord,
  type RtcSessionRecord,
  type RtcWorkerRecord,
  type UserRecord,
} from '@yarortc/shared-types';
import { COLLECTIONS } from './collections.js';

export interface DataStore {
  ping(): Promise<boolean>;

  // Users
  createUser(user: UserRecord): Promise<UserRecord>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(userId: string): Promise<UserRecord | null>;

  // Organizations
  createOrganization(org: OrganizationRecord): Promise<OrganizationRecord>;
  findOrganizationById(orgId: string): Promise<OrganizationRecord | null>;
  findOrganizationBySlug(slug: string): Promise<OrganizationRecord | null>;
  updateOrganization(
    orgId: string,
    patch: Partial<Pick<OrganizationRecord, 'name' | 'status' | 'updatedAt'>>,
  ): Promise<OrganizationRecord | null>;

  // Organization Members (org-scoped)
  addOrganizationMember(member: OrganizationMemberRecord): Promise<OrganizationMemberRecord>;
  findMember(orgId: string, userId: string): Promise<OrganizationMemberRecord | null>;
  findMemberById(orgId: string, memberId: string): Promise<OrganizationMemberRecord | null>;
  listMembershipsByUser(userId: string): Promise<OrganizationMemberRecord[]>;
  listOrganizationMembers(orgId: string): Promise<OrganizationMemberRecord[]>;
  updateMemberRole(
    orgId: string,
    memberId: string,
    role: OrgRole,
  ): Promise<OrganizationMemberRecord | null>;
  removeMember(orgId: string, memberId: string): Promise<boolean>;

  // Projects (strictly org-scoped)
  createProject(project: ProjectRecord): Promise<ProjectRecord>;
  listProjectsByOrg(orgId: string): Promise<ProjectRecord[]>;
  findProjectById(orgId: string, projectId: string): Promise<ProjectRecord | null>;
  findProjectByAppId(appId: string): Promise<ProjectRecord | null>;
  updateProject(
    orgId: string,
    projectId: string,
    patch: Partial<
      Pick<ProjectRecord, 'name' | 'description' | 'status' | 'allowedIps' | 'updatedAt'>
    >,
  ): Promise<ProjectRecord | null>;
  deleteProject(orgId: string, projectId: string): Promise<boolean>;

  // Project Credentials (strictly org-scoped)
  createProjectCredential(cred: ProjectCredentialRecord): Promise<ProjectCredentialRecord>;
  getActiveCredential(orgId: string, projectId: string): Promise<ProjectCredentialRecord | null>;
  getActiveCredentialByAppId(appId: string): Promise<ProjectCredentialRecord | null>;
  getLatestCredentialVersion(orgId: string, projectId: string): Promise<number>;
  markActiveCredentialsRotated(
    orgId: string,
    projectId: string,
    rotatedAt: Date,
  ): Promise<void>;

  // API Keys (strictly org-scoped)
  createApiKey(key: ApiKeyRecord): Promise<ApiKeyRecord>;
  listApiKeys(orgId: string, projectId: string): Promise<ApiKeyRecord[]>;
  findApiKeyByHash(keyHash: string): Promise<ApiKeyRecord | null>;
  revokeApiKey(
    orgId: string,
    projectId: string,
    keyId: string,
    revokedAt: Date,
  ): Promise<boolean>;
  touchApiKeyLastUsed(keyId: string, at: Date): Promise<void>;

  // Admin Users & Global Admin Queries
  createAdminUser(admin: AdminUserRecord): Promise<AdminUserRecord>;
  findAdminUserByEmail(email: string): Promise<AdminUserRecord | null>;
  listOrganizations(): Promise<OrganizationRecord[]>;
  listAllProjects(): Promise<ProjectRecord[]>;
  listAllAuditLogs(limit?: number): Promise<AuditLogRecord[]>;
  listActiveRooms(): Promise<RtcRoomRecord[]>;

  // Audit Logs (immutable append-only)
  appendAuditLog(log: AuditLogRecord): Promise<AuditLogRecord>;
  listAuditLogs(orgId: string, limit?: number): Promise<AuditLogRecord[]>;

  // Phase 2: RTC Nodes, Workers, Rooms, Sessions, Participants, Producers, Consumers, Quality
  upsertRtcNode(node: RtcNodeRecord): Promise<RtcNodeRecord>;
  findRtcNode(nodeId: string): Promise<RtcNodeRecord | null>;
  updateRtcNodeStatus(nodeId: string, status: NodeStatus): Promise<RtcNodeRecord | null>;
  listRtcNodes(): Promise<RtcNodeRecord[]>;
  upsertRtcWorker(worker: RtcWorkerRecord): Promise<RtcWorkerRecord>;
  listRtcWorkers(nodeId?: string): Promise<RtcWorkerRecord[]>;

  createRtcRoom(room: RtcRoomRecord): Promise<RtcRoomRecord>;
  findActiveRoom(projectId: string, channelName: string): Promise<RtcRoomRecord | null>;
  findRoomById(roomId: string): Promise<RtcRoomRecord | null>;
  closeRtcRoom(roomId: string, closedAt: Date): Promise<void>;

  createRtcSession(session: RtcSessionRecord): Promise<RtcSessionRecord>;
  findRtcSession(sessionId: string): Promise<RtcSessionRecord | null>;
  closeRtcSession(sessionId: string, disconnectedAt: Date): Promise<void>;

  upsertRtcParticipant(participant: RtcParticipantRecord): Promise<RtcParticipantRecord>;
  markParticipantDisconnected(participantId: string, leftAt: Date): Promise<void>;
  listActiveParticipants(roomId: string): Promise<RtcParticipantRecord[]>;

  createRtcProducer(producer: RtcProducerRecord): Promise<RtcProducerRecord>;
  closeRtcProducer(producerId: string, closedAt: Date): Promise<void>;
  listActiveProducers(roomId: string): Promise<RtcProducerRecord[]>;

  createRtcConsumer(consumer: RtcConsumerRecord): Promise<RtcConsumerRecord>;
  closeRtcConsumer(consumerId: string, closedAt: Date): Promise<void>;

  appendQualityStat(stat: RtcQualityStatRecord): Promise<RtcQualityStatRecord>;
  listQualityStats(roomId: string, limit?: number): Promise<RtcQualityStatRecord[]>;
}

export class MongoDataStore implements DataStore {
  constructor(private readonly db: Db) {}

  async ping(): Promise<boolean> {
    try {
      const res = await this.db.command({ ping: 1 });
      return res['ok'] === 1;
    } catch {
      return false;
    }
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    try {
      await this.db.collection<UserRecord>(COLLECTIONS.USERS).insertOne(user);
      return user;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000) {
        throw new RTCAppError(RTCErrorCode.CONFLICT, 'Email already registered', 409);
      }
      throw err;
    }
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return this.db.collection<UserRecord>(COLLECTIONS.USERS).findOne({ email: email.toLowerCase() });
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    return this.db.collection<UserRecord>(COLLECTIONS.USERS).findOne({ _id: userId });
  }

  async createOrganization(org: OrganizationRecord): Promise<OrganizationRecord> {
    try {
      await this.db.collection<OrganizationRecord>(COLLECTIONS.ORGANIZATIONS).insertOne(org);
      return org;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000) {
        throw new RTCAppError(RTCErrorCode.CONFLICT, 'Organization slug already exists', 409);
      }
      throw err;
    }
  }

  async findOrganizationById(orgId: string): Promise<OrganizationRecord | null> {
    return this.db.collection<OrganizationRecord>(COLLECTIONS.ORGANIZATIONS).findOne({ _id: orgId });
  }

  async findOrganizationBySlug(slug: string): Promise<OrganizationRecord | null> {
    return this.db.collection<OrganizationRecord>(COLLECTIONS.ORGANIZATIONS).findOne({ slug });
  }

  async updateOrganization(
    orgId: string,
    patch: Partial<Pick<OrganizationRecord, 'name' | 'status' | 'updatedAt'>>,
  ): Promise<OrganizationRecord | null> {
    return this.db
      .collection<OrganizationRecord>(COLLECTIONS.ORGANIZATIONS)
      .findOneAndUpdate({ _id: orgId }, { $set: patch }, { returnDocument: 'after' });
  }

  async addOrganizationMember(
    member: OrganizationMemberRecord,
  ): Promise<OrganizationMemberRecord> {
    try {
      await this.db
        .collection<OrganizationMemberRecord>(COLLECTIONS.ORGANIZATION_MEMBERS)
        .insertOne(member);
      return member;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000) {
        throw new RTCAppError(
          RTCErrorCode.CONFLICT,
          'User is already a member of this organization',
          409,
        );
      }
      throw err;
    }
  }

  async findMember(orgId: string, userId: string): Promise<OrganizationMemberRecord | null> {
    return this.db
      .collection<OrganizationMemberRecord>(COLLECTIONS.ORGANIZATION_MEMBERS)
      .findOne({ orgId, userId, status: 'active' });
  }

  async findMemberById(
    orgId: string,
    memberId: string,
  ): Promise<OrganizationMemberRecord | null> {
    return this.db
      .collection<OrganizationMemberRecord>(COLLECTIONS.ORGANIZATION_MEMBERS)
      .findOne({ _id: memberId, orgId, status: 'active' });
  }

  async listMembershipsByUser(userId: string): Promise<OrganizationMemberRecord[]> {
    return this.db
      .collection<OrganizationMemberRecord>(COLLECTIONS.ORGANIZATION_MEMBERS)
      .find({ userId, status: 'active' })
      .toArray();
  }

  async listOrganizationMembers(orgId: string): Promise<OrganizationMemberRecord[]> {
    return this.db
      .collection<OrganizationMemberRecord>(COLLECTIONS.ORGANIZATION_MEMBERS)
      .find({ orgId, status: 'active' })
      .toArray();
  }

  async updateMemberRole(
    orgId: string,
    memberId: string,
    role: OrgRole,
  ): Promise<OrganizationMemberRecord | null> {
    return this.db
      .collection<OrganizationMemberRecord>(COLLECTIONS.ORGANIZATION_MEMBERS)
      .findOneAndUpdate(
        { _id: memberId, orgId, status: 'active' },
        { $set: { role, updatedAt: new Date() } },
        { returnDocument: 'after' },
      );
  }

  async removeMember(orgId: string, memberId: string): Promise<boolean> {
    const res = await this.db
      .collection<OrganizationMemberRecord>(COLLECTIONS.ORGANIZATION_MEMBERS)
      .updateOne(
        { _id: memberId, orgId, status: 'active' },
        { $set: { status: 'removed', updatedAt: new Date() } },
      );
    return res.modifiedCount === 1;
  }

  async createProject(project: ProjectRecord): Promise<ProjectRecord> {
    try {
      await this.db.collection<ProjectRecord>(COLLECTIONS.PROJECTS).insertOne(project);
      return project;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000) {
        throw new RTCAppError(RTCErrorCode.CONFLICT, 'Duplicate App ID', 409);
      }
      throw err;
    }
  }

  async listProjectsByOrg(orgId: string): Promise<ProjectRecord[]> {
    return this.db
      .collection<ProjectRecord>(COLLECTIONS.PROJECTS)
      .find({ orgId })
      .sort({ createdAt: -1 })
      .toArray();
  }

  async findProjectById(orgId: string, projectId: string): Promise<ProjectRecord | null> {
    return this.db
      .collection<ProjectRecord>(COLLECTIONS.PROJECTS)
      .findOne({ _id: projectId, orgId });
  }

  async findProjectByAppId(appId: string): Promise<ProjectRecord | null> {
    return this.db.collection<ProjectRecord>(COLLECTIONS.PROJECTS).findOne({ appId });
  }

  async updateProject(
    orgId: string,
    projectId: string,
    patch: Partial<
      Pick<ProjectRecord, 'name' | 'description' | 'status' | 'allowedIps' | 'updatedAt'>
    >,
  ): Promise<ProjectRecord | null> {
    return this.db
      .collection<ProjectRecord>(COLLECTIONS.PROJECTS)
      .findOneAndUpdate(
        { _id: projectId, orgId },
        { $set: patch },
        { returnDocument: 'after' },
      );
  }

  async deleteProject(orgId: string, projectId: string): Promise<boolean> {
    const res = await this.db
      .collection<ProjectRecord>(COLLECTIONS.PROJECTS)
      .deleteOne({ _id: projectId, orgId });
    return res.deletedCount === 1;
  }

  async createProjectCredential(
    cred: ProjectCredentialRecord,
  ): Promise<ProjectCredentialRecord> {
    await this.db
      .collection<ProjectCredentialRecord>(COLLECTIONS.PROJECT_CREDENTIALS)
      .insertOne(cred);
    return cred;
  }

  async getActiveCredential(
    orgId: string,
    projectId: string,
  ): Promise<ProjectCredentialRecord | null> {
    return this.db
      .collection<ProjectCredentialRecord>(COLLECTIONS.PROJECT_CREDENTIALS)
      .findOne({ orgId, projectId, status: 'active' });
  }

  async getActiveCredentialByAppId(
    appId: string,
  ): Promise<ProjectCredentialRecord | null> {
    return this.db
      .collection<ProjectCredentialRecord>(COLLECTIONS.PROJECT_CREDENTIALS)
      .findOne({ appId, status: 'active' });
  }

  async getLatestCredentialVersion(orgId: string, projectId: string): Promise<number> {
    const latest = await this.db
      .collection<ProjectCredentialRecord>(COLLECTIONS.PROJECT_CREDENTIALS)
      .find({ orgId, projectId })
      .sort({ version: -1 })
      .limit(1)
      .toArray();
    return latest[0]?.version ?? 0;
  }

  async markActiveCredentialsRotated(
    orgId: string,
    projectId: string,
    rotatedAt: Date,
  ): Promise<void> {
    await this.db
      .collection<ProjectCredentialRecord>(COLLECTIONS.PROJECT_CREDENTIALS)
      .updateMany(
        { orgId, projectId, status: 'active' },
        { $set: { status: 'rotated', rotatedAt } },
      );
  }

  async createApiKey(key: ApiKeyRecord): Promise<ApiKeyRecord> {
    await this.db.collection<ApiKeyRecord>(COLLECTIONS.API_KEYS).insertOne(key);
    return key;
  }

  async listApiKeys(orgId: string, projectId: string): Promise<ApiKeyRecord[]> {
    return this.db
      .collection<ApiKeyRecord>(COLLECTIONS.API_KEYS)
      .find({ orgId, projectId })
      .sort({ createdAt: -1 })
      .toArray();
  }

  async findApiKeyByHash(keyHash: string): Promise<ApiKeyRecord | null> {
    return this.db.collection<ApiKeyRecord>(COLLECTIONS.API_KEYS).findOne({ keyHash });
  }

  async revokeApiKey(
    orgId: string,
    projectId: string,
    keyId: string,
    revokedAt: Date,
  ): Promise<boolean> {
    const res = await this.db
      .collection<ApiKeyRecord>(COLLECTIONS.API_KEYS)
      .updateOne(
        { _id: keyId, orgId, projectId, revokedAt: { $exists: false } },
        { $set: { revokedAt } },
      );
    return res.modifiedCount === 1;
  }

  async touchApiKeyLastUsed(keyId: string, at: Date): Promise<void> {
    await this.db
      .collection<ApiKeyRecord>(COLLECTIONS.API_KEYS)
      .updateOne({ _id: keyId }, { $set: { lastUsedAt: at } });
  }

  async createAdminUser(admin: AdminUserRecord): Promise<AdminUserRecord> {
    await this.db.collection<AdminUserRecord>(COLLECTIONS.ADMIN_USERS).insertOne(admin);
    return admin;
  }

  async findAdminUserByEmail(email: string): Promise<AdminUserRecord | null> {
    return this.db
      .collection<AdminUserRecord>(COLLECTIONS.ADMIN_USERS)
      .findOne({ email: email.toLowerCase() });
  }

  async listOrganizations(): Promise<OrganizationRecord[]> {
    return this.db
      .collection<OrganizationRecord>(COLLECTIONS.ORGANIZATIONS)
      .find({})
      .sort({ createdAt: -1 })
      .toArray();
  }

  async listAllProjects(): Promise<ProjectRecord[]> {
    return this.db
      .collection<ProjectRecord>(COLLECTIONS.PROJECTS)
      .find({})
      .sort({ createdAt: -1 })
      .toArray();
  }

  async listAllAuditLogs(limit = 100): Promise<AuditLogRecord[]> {
    return this.db
      .collection<AuditLogRecord>(COLLECTIONS.AUDIT_LOGS)
      .find({})
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
  }

  async listActiveRooms(): Promise<RtcRoomRecord[]> {
    return this.db
      .collection<RtcRoomRecord>(COLLECTIONS.RTC_ROOMS)
      .find({ status: 'active' })
      .sort({ createdAt: -1 })
      .toArray();
  }

  async appendAuditLog(log: AuditLogRecord): Promise<AuditLogRecord> {
    await this.db.collection<AuditLogRecord>(COLLECTIONS.AUDIT_LOGS).insertOne(log);
    return log;
  }

  async listAuditLogs(orgId: string, limit = 100): Promise<AuditLogRecord[]> {
    return this.db
      .collection<AuditLogRecord>(COLLECTIONS.AUDIT_LOGS)
      .find({ orgId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
  }

  // Phase 2 implementations
  async upsertRtcNode(node: RtcNodeRecord): Promise<RtcNodeRecord> {
    await this.db
      .collection<RtcNodeRecord>(COLLECTIONS.RTC_NODES)
      .updateOne({ nodeId: node.nodeId }, { $set: node }, { upsert: true });
    return node;
  }

  async findRtcNode(nodeId: string): Promise<RtcNodeRecord | null> {
    return this.db.collection<RtcNodeRecord>(COLLECTIONS.RTC_NODES).findOne({ nodeId });
  }

  async updateRtcNodeStatus(nodeId: string, status: NodeStatus): Promise<RtcNodeRecord | null> {
    return this.db
      .collection<RtcNodeRecord>(COLLECTIONS.RTC_NODES)
      .findOneAndUpdate(
        { nodeId },
        { $set: { status, updatedAt: new Date() } },
        { returnDocument: 'after' },
      );
  }

  async listRtcNodes(): Promise<RtcNodeRecord[]> {
    return this.db.collection<RtcNodeRecord>(COLLECTIONS.RTC_NODES).find({}).toArray();
  }

  async upsertRtcWorker(worker: RtcWorkerRecord): Promise<RtcWorkerRecord> {
    await this.db
      .collection<RtcWorkerRecord>(COLLECTIONS.RTC_WORKERS)
      .updateOne({ workerId: worker.workerId }, { $set: worker }, { upsert: true });
    return worker;
  }

  async listRtcWorkers(nodeId?: string): Promise<RtcWorkerRecord[]> {
    return this.db
      .collection<RtcWorkerRecord>(COLLECTIONS.RTC_WORKERS)
      .find(nodeId ? { nodeId } : {})
      .toArray();
  }

  async createRtcRoom(room: RtcRoomRecord): Promise<RtcRoomRecord> {
    await this.db.collection<RtcRoomRecord>(COLLECTIONS.RTC_ROOMS).insertOne(room);
    return room;
  }

  async findActiveRoom(projectId: string, channelName: string): Promise<RtcRoomRecord | null> {
    return this.db
      .collection<RtcRoomRecord>(COLLECTIONS.RTC_ROOMS)
      .findOne({ projectId, channelName, status: 'active' });
  }

  async findRoomById(roomId: string): Promise<RtcRoomRecord | null> {
    return this.db.collection<RtcRoomRecord>(COLLECTIONS.RTC_ROOMS).findOne({ roomId });
  }

  async closeRtcRoom(roomId: string, closedAt: Date): Promise<void> {
    await this.db
      .collection<RtcRoomRecord>(COLLECTIONS.RTC_ROOMS)
      .updateOne({ roomId }, { $set: { status: 'closed', closedAt } });
  }

  async createRtcSession(session: RtcSessionRecord): Promise<RtcSessionRecord> {
    await this.db.collection<RtcSessionRecord>(COLLECTIONS.RTC_SESSIONS).insertOne(session);
    return session;
  }

  async findRtcSession(sessionId: string): Promise<RtcSessionRecord | null> {
    return this.db.collection<RtcSessionRecord>(COLLECTIONS.RTC_SESSIONS).findOne({ sessionId });
  }

  async closeRtcSession(sessionId: string, disconnectedAt: Date): Promise<void> {
    await this.db
      .collection<RtcSessionRecord>(COLLECTIONS.RTC_SESSIONS)
      .updateOne({ sessionId }, { $set: { disconnectedAt } });
  }

  async upsertRtcParticipant(participant: RtcParticipantRecord): Promise<RtcParticipantRecord> {
    await this.db
      .collection<RtcParticipantRecord>(COLLECTIONS.RTC_PARTICIPANTS)
      .updateOne(
        { participantId: participant.participantId },
        { $set: participant },
        { upsert: true },
      );
    return participant;
  }

  async markParticipantDisconnected(participantId: string, leftAt: Date): Promise<void> {
    await this.db
      .collection<RtcParticipantRecord>(COLLECTIONS.RTC_PARTICIPANTS)
      .updateOne({ participantId }, { $set: { status: 'disconnected', leftAt } });
  }

  async listActiveParticipants(roomId: string): Promise<RtcParticipantRecord[]> {
    return this.db
      .collection<RtcParticipantRecord>(COLLECTIONS.RTC_PARTICIPANTS)
      .find({ roomId, status: 'connected' })
      .toArray();
  }

  async createRtcProducer(producer: RtcProducerRecord): Promise<RtcProducerRecord> {
    await this.db.collection<RtcProducerRecord>(COLLECTIONS.RTC_PRODUCERS).insertOne(producer);
    return producer;
  }

  async closeRtcProducer(producerId: string, closedAt: Date): Promise<void> {
    await this.db
      .collection<RtcProducerRecord>(COLLECTIONS.RTC_PRODUCERS)
      .updateOne({ producerId }, { $set: { closedAt } });
  }

  async listActiveProducers(roomId: string): Promise<RtcProducerRecord[]> {
    return this.db
      .collection<RtcProducerRecord>(COLLECTIONS.RTC_PRODUCERS)
      .find({ roomId, closedAt: { $exists: false } })
      .toArray();
  }

  async createRtcConsumer(consumer: RtcConsumerRecord): Promise<RtcConsumerRecord> {
    await this.db.collection<RtcConsumerRecord>(COLLECTIONS.RTC_CONSUMERS).insertOne(consumer);
    return consumer;
  }

  async closeRtcConsumer(consumerId: string, closedAt: Date): Promise<void> {
    await this.db
      .collection<RtcConsumerRecord>(COLLECTIONS.RTC_CONSUMERS)
      .updateOne({ consumerId }, { $set: { closedAt } });
  }

  async appendQualityStat(stat: RtcQualityStatRecord): Promise<RtcQualityStatRecord> {
    await this.db.collection<RtcQualityStatRecord>(COLLECTIONS.RTC_QUALITY_STATS).insertOne(stat);
    return stat;
  }

  async listQualityStats(roomId: string, limit = 100): Promise<RtcQualityStatRecord[]> {
    return this.db
      .collection<RtcQualityStatRecord>(COLLECTIONS.RTC_QUALITY_STATS)
      .find({ roomId })
      .sort({ recordedAt: -1 })
      .limit(limit)
      .toArray();
  }
}

export class InMemoryDataStore implements DataStore {
  private readonly users = new Map<string, UserRecord>();
  private readonly orgs = new Map<string, OrganizationRecord>();
  private readonly members = new Map<string, OrganizationMemberRecord>();
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly credentials = new Map<string, ProjectCredentialRecord>();
  private readonly apiKeys = new Map<string, ApiKeyRecord>();
  private readonly admins = new Map<string, AdminUserRecord>();
  private readonly auditLogs: AuditLogRecord[] = [];
  private readonly nodes = new Map<string, RtcNodeRecord>();
  private readonly workers = new Map<string, RtcWorkerRecord>();
  private readonly rooms = new Map<string, RtcRoomRecord>();
  private readonly sessions = new Map<string, RtcSessionRecord>();
  private readonly participants = new Map<string, RtcParticipantRecord>();
  private readonly producers = new Map<string, RtcProducerRecord>();
  private readonly consumers = new Map<string, RtcConsumerRecord>();
  private readonly qualityStats: RtcQualityStatRecord[] = [];

  async ping(): Promise<boolean> {
    return true;
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    for (const existing of this.users.values()) {
      if (existing.email === user.email.toLowerCase()) {
        throw new RTCAppError(RTCErrorCode.CONFLICT, 'Email already registered', 409);
      }
    }
    const copy = { ...user, email: user.email.toLowerCase() };
    this.users.set(copy._id, copy);
    return copy;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email === normalized) return { ...u };
    }
    return null;
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    const u = this.users.get(userId);
    return u ? { ...u } : null;
  }

  async createOrganization(org: OrganizationRecord): Promise<OrganizationRecord> {
    for (const existing of this.orgs.values()) {
      if (existing.slug === org.slug) {
        throw new RTCAppError(RTCErrorCode.CONFLICT, 'Organization slug already exists', 409);
      }
    }
    const copy = { ...org, settings: { ...org.settings } };
    this.orgs.set(copy._id, copy);
    return copy;
  }

  async findOrganizationById(orgId: string): Promise<OrganizationRecord | null> {
    const o = this.orgs.get(orgId);
    return o ? { ...o, settings: { ...o.settings } } : null;
  }

  async findOrganizationBySlug(slug: string): Promise<OrganizationRecord | null> {
    for (const o of this.orgs.values()) {
      if (o.slug === slug) return { ...o, settings: { ...o.settings } };
    }
    return null;
  }

  async updateOrganization(
    orgId: string,
    patch: Partial<Pick<OrganizationRecord, 'name' | 'status' | 'updatedAt'>>,
  ): Promise<OrganizationRecord | null> {
    const existing = this.orgs.get(orgId);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    this.orgs.set(orgId, updated);
    return { ...updated };
  }

  async addOrganizationMember(
    member: OrganizationMemberRecord,
  ): Promise<OrganizationMemberRecord> {
    for (const m of this.members.values()) {
      if (m.orgId === member.orgId && m.userId === member.userId && m.status === 'active') {
        throw new RTCAppError(
          RTCErrorCode.CONFLICT,
          'User is already a member of this organization',
          409,
        );
      }
    }
    const copy = { ...member };
    this.members.set(copy._id, copy);
    return copy;
  }

  async findMember(orgId: string, userId: string): Promise<OrganizationMemberRecord | null> {
    for (const m of this.members.values()) {
      if (m.orgId === orgId && m.userId === userId && m.status === 'active') {
        return { ...m };
      }
    }
    return null;
  }

  async findMemberById(
    orgId: string,
    memberId: string,
  ): Promise<OrganizationMemberRecord | null> {
    const m = this.members.get(memberId);
    if (!m || m.orgId !== orgId || m.status !== 'active') return null;
    return { ...m };
  }

  async listMembershipsByUser(userId: string): Promise<OrganizationMemberRecord[]> {
    return [...this.members.values()]
      .filter((m) => m.userId === userId && m.status === 'active')
      .map((m) => ({ ...m }));
  }

  async listOrganizationMembers(orgId: string): Promise<OrganizationMemberRecord[]> {
    return [...this.members.values()]
      .filter((m) => m.orgId === orgId && m.status === 'active')
      .map((m) => ({ ...m }));
  }

  async updateMemberRole(
    orgId: string,
    memberId: string,
    role: OrgRole,
  ): Promise<OrganizationMemberRecord | null> {
    const m = this.members.get(memberId);
    if (!m || m.orgId !== orgId || m.status !== 'active') return null;
    const updated = { ...m, role, updatedAt: new Date() };
    this.members.set(memberId, updated);
    return { ...updated };
  }

  async removeMember(orgId: string, memberId: string): Promise<boolean> {
    const m = this.members.get(memberId);
    if (!m || m.orgId !== orgId || m.status !== 'active') return false;
    m.status = 'removed';
    m.updatedAt = new Date();
    return true;
  }

  async createProject(project: ProjectRecord): Promise<ProjectRecord> {
    for (const p of this.projects.values()) {
      if (p.appId === project.appId) {
        throw new RTCAppError(RTCErrorCode.CONFLICT, 'Duplicate App ID', 409);
      }
    }
    const copy = {
      ...project,
      allowedIps: [...project.allowedIps],
      limits: { ...project.limits },
    };
    this.projects.set(copy._id, copy);
    return copy;
  }

  async listProjectsByOrg(orgId: string): Promise<ProjectRecord[]> {
    return [...this.projects.values()]
      .filter((p) => p.orgId === orgId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((p) => ({ ...p, allowedIps: [...p.allowedIps], limits: { ...p.limits } }));
  }

  async findProjectById(orgId: string, projectId: string): Promise<ProjectRecord | null> {
    const p = this.projects.get(projectId);
    if (!p || p.orgId !== orgId) return null;
    return { ...p, allowedIps: [...p.allowedIps], limits: { ...p.limits } };
  }

  async findProjectByAppId(appId: string): Promise<ProjectRecord | null> {
    for (const p of this.projects.values()) {
      if (p.appId === appId) {
        return { ...p, allowedIps: [...p.allowedIps], limits: { ...p.limits } };
      }
    }
    return null;
  }

  async updateProject(
    orgId: string,
    projectId: string,
    patch: Partial<
      Pick<ProjectRecord, 'name' | 'description' | 'status' | 'allowedIps' | 'updatedAt'>
    >,
  ): Promise<ProjectRecord | null> {
    const p = this.projects.get(projectId);
    if (!p || p.orgId !== orgId) return null;
    const updated = { ...p, ...patch };
    this.projects.set(projectId, updated);
    return { ...updated, allowedIps: [...updated.allowedIps], limits: { ...updated.limits } };
  }

  async deleteProject(orgId: string, projectId: string): Promise<boolean> {
    const p = this.projects.get(projectId);
    if (!p || p.orgId !== orgId) return false;
    return this.projects.delete(projectId);
  }

  async createProjectCredential(
    cred: ProjectCredentialRecord,
  ): Promise<ProjectCredentialRecord> {
    const copy = { ...cred };
    this.credentials.set(copy._id, copy);
    return copy;
  }

  async getActiveCredential(
    orgId: string,
    projectId: string,
  ): Promise<ProjectCredentialRecord | null> {
    for (const c of this.credentials.values()) {
      if (c.orgId === orgId && c.projectId === projectId && c.status === 'active') {
        return { ...c };
      }
    }
    return null;
  }

  async getActiveCredentialByAppId(
    appId: string,
  ): Promise<ProjectCredentialRecord | null> {
    for (const c of this.credentials.values()) {
      if (c.appId === appId && c.status === 'active') {
        return { ...c };
      }
    }
    return null;
  }

  async getLatestCredentialVersion(orgId: string, projectId: string): Promise<number> {
    let max = 0;
    for (const c of this.credentials.values()) {
      if (c.orgId === orgId && c.projectId === projectId && c.version > max) {
        max = c.version;
      }
    }
    return max;
  }

  async markActiveCredentialsRotated(
    orgId: string,
    projectId: string,
    rotatedAt: Date,
  ): Promise<void> {
    for (const c of this.credentials.values()) {
      if (c.orgId === orgId && c.projectId === projectId && c.status === 'active') {
        c.status = 'rotated';
        c.rotatedAt = rotatedAt;
      }
    }
  }

  async createApiKey(key: ApiKeyRecord): Promise<ApiKeyRecord> {
    const copy = { ...key, scopes: [...key.scopes] };
    this.apiKeys.set(copy._id, copy);
    return copy;
  }

  async listApiKeys(orgId: string, projectId: string): Promise<ApiKeyRecord[]> {
    return [...this.apiKeys.values()]
      .filter((k) => k.orgId === orgId && k.projectId === projectId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((k) => ({ ...k, scopes: [...k.scopes] }));
  }

  async findApiKeyByHash(keyHash: string): Promise<ApiKeyRecord | null> {
    for (const k of this.apiKeys.values()) {
      if (k.keyHash === keyHash) return { ...k, scopes: [...k.scopes] };
    }
    return null;
  }

  async revokeApiKey(
    orgId: string,
    projectId: string,
    keyId: string,
    revokedAt: Date,
  ): Promise<boolean> {
    const k = this.apiKeys.get(keyId);
    if (!k || k.orgId !== orgId || k.projectId !== projectId || k.revokedAt) {
      return false;
    }
    k.revokedAt = revokedAt;
    return true;
  }

  async touchApiKeyLastUsed(keyId: string, at: Date): Promise<void> {
    const k = this.apiKeys.get(keyId);
    if (k) k.lastUsedAt = at;
  }

  async createAdminUser(admin: AdminUserRecord): Promise<AdminUserRecord> {
    const copy = { ...admin, email: admin.email.toLowerCase() };
    this.admins.set(copy._id, copy);
    return copy;
  }

  async findAdminUserByEmail(email: string): Promise<AdminUserRecord | null> {
    const normalized = email.toLowerCase();
    for (const a of this.admins.values()) {
      if (a.email === normalized) return { ...a };
    }
    return null;
  }

  async listOrganizations(): Promise<OrganizationRecord[]> {
    return [...this.orgs.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((o) => ({ ...o, settings: { ...o.settings } }));
  }

  async listAllProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((p) => ({ ...p, allowedIps: [...p.allowedIps], limits: { ...p.limits } }));
  }

  async listAllAuditLogs(limit = 100): Promise<AuditLogRecord[]> {
    return [...this.auditLogs]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((l) => ({ ...l }));
  }

  async listActiveRooms(): Promise<RtcRoomRecord[]> {
    return [...this.rooms.values()]
      .filter((r) => r.status === 'active')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((r) => ({ ...r }));
  }

  async appendAuditLog(log: AuditLogRecord): Promise<AuditLogRecord> {
    const copy = { ...log };
    this.auditLogs.push(copy);
    return copy;
  }

  async listAuditLogs(orgId: string, limit = 100): Promise<AuditLogRecord[]> {
    return this.auditLogs
      .filter((l) => l.orgId === orgId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((l) => ({ ...l }));
  }

  // Phase 2 implementations
  async upsertRtcNode(node: RtcNodeRecord): Promise<RtcNodeRecord> {
    const copy = { ...node };
    this.nodes.set(copy.nodeId, copy);
    return copy;
  }

  async findRtcNode(nodeId: string): Promise<RtcNodeRecord | null> {
    const n = this.nodes.get(nodeId);
    return n ? { ...n } : null;
  }

  async updateRtcNodeStatus(nodeId: string, status: NodeStatus): Promise<RtcNodeRecord | null> {
    const n = this.nodes.get(nodeId);
    if (!n) return null;
    n.status = status;
    n.updatedAt = new Date();
    return { ...n };
  }

  async listRtcNodes(): Promise<RtcNodeRecord[]> {
    return [...this.nodes.values()].map((n) => ({ ...n }));
  }

  async upsertRtcWorker(worker: RtcWorkerRecord): Promise<RtcWorkerRecord> {
    const copy = { ...worker };
    this.workers.set(copy.workerId, copy);
    return copy;
  }

  async listRtcWorkers(nodeId?: string): Promise<RtcWorkerRecord[]> {
    return [...this.workers.values()]
      .filter((w) => !nodeId || w.nodeId === nodeId)
      .map((w) => ({ ...w }));
  }

  async createRtcRoom(room: RtcRoomRecord): Promise<RtcRoomRecord> {
    const copy = { ...room };
    this.rooms.set(copy.roomId, copy);
    return copy;
  }

  async findActiveRoom(projectId: string, channelName: string): Promise<RtcRoomRecord | null> {
    for (const r of this.rooms.values()) {
      if (r.projectId === projectId && r.channelName === channelName && r.status === 'active') {
        return { ...r };
      }
    }
    return null;
  }

  async findRoomById(roomId: string): Promise<RtcRoomRecord | null> {
    const r = this.rooms.get(roomId);
    return r ? { ...r } : null;
  }

  async closeRtcRoom(roomId: string, closedAt: Date): Promise<void> {
    const r = this.rooms.get(roomId);
    if (r) {
      r.status = 'closed';
      r.closedAt = closedAt;
    }
  }

  async createRtcSession(session: RtcSessionRecord): Promise<RtcSessionRecord> {
    const copy = { ...session };
    this.sessions.set(copy.sessionId, copy);
    return copy;
  }

  async findRtcSession(sessionId: string): Promise<RtcSessionRecord | null> {
    const s = this.sessions.get(sessionId);
    return s ? { ...s } : null;
  }

  async closeRtcSession(sessionId: string, disconnectedAt: Date): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (s) s.disconnectedAt = disconnectedAt;
  }

  async upsertRtcParticipant(participant: RtcParticipantRecord): Promise<RtcParticipantRecord> {
    const copy = { ...participant };
    this.participants.set(copy.participantId, copy);
    return copy;
  }

  async markParticipantDisconnected(participantId: string, leftAt: Date): Promise<void> {
    const p = this.participants.get(participantId);
    if (p) {
      p.status = 'disconnected';
      p.leftAt = leftAt;
    }
  }

  async listActiveParticipants(roomId: string): Promise<RtcParticipantRecord[]> {
    return [...this.participants.values()]
      .filter((p) => p.roomId === roomId && p.status === 'connected')
      .map((p) => ({ ...p }));
  }

  async createRtcProducer(producer: RtcProducerRecord): Promise<RtcProducerRecord> {
    const copy = { ...producer };
    this.producers.set(copy.producerId, copy);
    return copy;
  }

  async closeRtcProducer(producerId: string, closedAt: Date): Promise<void> {
    const p = this.producers.get(producerId);
    if (p) p.closedAt = closedAt;
  }

  async listActiveProducers(roomId: string): Promise<RtcProducerRecord[]> {
    return [...this.producers.values()]
      .filter((p) => p.roomId === roomId && !p.closedAt)
      .map((p) => ({ ...p }));
  }

  async createRtcConsumer(consumer: RtcConsumerRecord): Promise<RtcConsumerRecord> {
    const copy = { ...consumer };
    this.consumers.set(copy.consumerId, copy);
    return copy;
  }

  async closeRtcConsumer(consumerId: string, closedAt: Date): Promise<void> {
    const c = this.consumers.get(consumerId);
    if (c) c.closedAt = closedAt;
  }

  async appendQualityStat(stat: RtcQualityStatRecord): Promise<RtcQualityStatRecord> {
    const copy = { ...stat };
    this.qualityStats.push(copy);
    return copy;
  }

  async listQualityStats(roomId: string, limit = 100): Promise<RtcQualityStatRecord[]> {
    return this.qualityStats
      .filter((q) => q.roomId === roomId)
      .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())
      .slice(0, limit)
      .map((q) => ({ ...q }));
  }
}
