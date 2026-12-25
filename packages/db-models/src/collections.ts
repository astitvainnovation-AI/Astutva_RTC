import type { Db } from 'mongodb';

export const COLLECTIONS = {
  USERS: 'rtc_users',
  ORGANIZATIONS: 'organizations',
  ORGANIZATION_MEMBERS: 'organization_members',
  PROJECTS: 'projects',
  PROJECT_CREDENTIALS: 'project_credentials',
  API_KEYS: 'api_keys',
  ADMIN_USERS: 'rtc_admin_users',
  AUDIT_LOGS: 'rtc_audit_logs',
  RTC_NODES: 'rtc_nodes',
  RTC_WORKERS: 'rtc_workers',
  RTC_ROOMS: 'rtc_rooms',
  RTC_SESSIONS: 'rtc_sessions',
  RTC_PARTICIPANTS: 'rtc_participants',
  RTC_PRODUCERS: 'rtc_producers',
  RTC_CONSUMERS: 'rtc_consumers',
  RTC_QUALITY_STATS: 'rtc_quality_stats',
} as const;

const COLLECTION_VALIDATORS: Record<string, Record<string, unknown>> = {
  [COLLECTIONS.ORGANIZATIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['_id', 'name', 'slug', 'namespace', 'status', 'planId', 'createdAt'],
      properties: {
        _id: { bsonType: 'string' },
        name: { bsonType: 'string' },
        slug: { bsonType: 'string' },
        namespace: { enum: ['astitva', 'yaro'] },
        status: { enum: ['active', 'suspended'] },
      },
    },
  },
  [COLLECTIONS.PROJECTS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['_id', 'orgId', 'name', 'environment', 'appId', 'status', 'createdAt'],
      properties: {
        _id: { bsonType: 'string' },
        orgId: { bsonType: 'string' },
        appId: { bsonType: 'string' },
        environment: { enum: ['development', 'production'] },
        status: { enum: ['active', 'disabled'] },
      },
    },
  },
  [COLLECTIONS.AUDIT_LOGS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['_id', 'orgId', 'actorId', 'actorType', 'action', 'targetType', 'targetId', 'createdAt'],
    },
  },
};

/**
 * Idempotent MongoDB schema validation and index migration for astitva_rtc_dev.
 */
export async function ensureIndexesAndValidation(db: Db): Promise<void> {
  const existing = new Set((await db.listCollections().toArray()).map((c) => c.name));

  for (const name of Object.values(COLLECTIONS)) {
    const validator = COLLECTION_VALIDATORS[name];
    if (!existing.has(name)) {
      await db.createCollection(name, validator ? { validator } : undefined);
    } else if (validator) {
      await db.command({ collMod: name, validator });
    }
  }

  await db.collection(COLLECTIONS.USERS).createIndex({ email: 1 }, { unique: true });

  await db.collection(COLLECTIONS.ORGANIZATIONS).createIndex({ slug: 1 }, { unique: true });
  await db.collection(COLLECTIONS.ORGANIZATIONS).createIndex({ namespace: 1, status: 1 });

  await db
    .collection(COLLECTIONS.ORGANIZATION_MEMBERS)
    .createIndex({ orgId: 1, userId: 1 }, { unique: true });
  await db
    .collection(COLLECTIONS.ORGANIZATION_MEMBERS)
    .createIndex({ userId: 1, status: 1 });

  await db.collection(COLLECTIONS.PROJECTS).createIndex({ appId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.PROJECTS).createIndex({ orgId: 1, environment: 1 });

  await db
    .collection(COLLECTIONS.PROJECT_CREDENTIALS)
    .createIndex({ projectId: 1, version: -1 });
  await db
    .collection(COLLECTIONS.PROJECT_CREDENTIALS)
    .createIndex({ orgId: 1, appId: 1, status: 1 });

  await db.collection(COLLECTIONS.API_KEYS).createIndex({ keyHash: 1 }, { unique: true });
  await db.collection(COLLECTIONS.API_KEYS).createIndex({ orgId: 1, projectId: 1 });

  await db.collection(COLLECTIONS.ADMIN_USERS).createIndex({ email: 1 }, { unique: true });

  await db
    .collection(COLLECTIONS.AUDIT_LOGS)
    .createIndex({ orgId: 1, createdAt: -1 });
  await db
    .collection(COLLECTIONS.AUDIT_LOGS)
    .createIndex({ targetType: 1, targetId: 1 });

  // Phase 2 RTC Media & Session Indexes
  await db.collection(COLLECTIONS.RTC_NODES).createIndex({ nodeId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.RTC_NODES).createIndex({ status: 1, lastHeartbeatAt: -1 });

  await db.collection(COLLECTIONS.RTC_WORKERS).createIndex({ workerId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.RTC_WORKERS).createIndex({ nodeId: 1, status: 1 });

  await db.collection(COLLECTIONS.RTC_ROOMS).createIndex({ roomId: 1 }, { unique: true });
  await db
    .collection(COLLECTIONS.RTC_ROOMS)
    .createIndex({ projectId: 1, channelName: 1, status: 1 });

  await db.collection(COLLECTIONS.RTC_SESSIONS).createIndex({ sessionId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.RTC_SESSIONS).createIndex({ roomId: 1, uid: 1 });

  await db
    .collection(COLLECTIONS.RTC_PARTICIPANTS)
    .createIndex({ participantId: 1 }, { unique: true });
  await db
    .collection(COLLECTIONS.RTC_PARTICIPANTS)
    .createIndex({ roomId: 1, status: 1 });

  await db.collection(COLLECTIONS.RTC_PRODUCERS).createIndex({ producerId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.RTC_PRODUCERS).createIndex({ roomId: 1, closedAt: 1 });

  await db.collection(COLLECTIONS.RTC_CONSUMERS).createIndex({ consumerId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.RTC_CONSUMERS).createIndex({ roomId: 1, sessionId: 1 });

  await db
    .collection(COLLECTIONS.RTC_QUALITY_STATS)
    .createIndex({ roomId: 1, recordedAt: -1 });
}
