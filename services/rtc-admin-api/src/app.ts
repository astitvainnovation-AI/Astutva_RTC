import crypto from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import {
  RTCAppError,
  RTCErrorCode,
  type AdminRole,
} from '@yarortc/shared-types';
import type { AppConfig } from '@yarortc/rtc-config';
import { hashPassword, verifyPassword } from '@yarortc/shared-crypto';
import type { DataStore } from '@yarortc/db-models';
import type { RedisStateStore } from '@yarortc/redis-state';

const ADMIN_ISSUER = 'astitva-rtc-admin';
const ADMIN_AUDIENCE = 'astitva-rtc-admin-api';

const AdminLoginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1).max(128),
});

const ConfirmActionSchema = z.object({
  confirm: z.literal(true),
  reason: z.string().trim().max(240).optional(),
});

export interface AdminActor {
  adminId: string;
  email: string;
  role: AdminRole;
  jti: string;
}

export interface BuildAdminApiOptions {
  config: AppConfig;
  dataStore: DataStore;
  redis: RedisStateStore;
  logger?: boolean;
}

export async function seedDevAdminAndTenant(
  dataStore: DataStore,
  creds: {
    adminEmail: string;
    adminPassword: string;
    devEmail: string;
    devPassword: string;
  },
): Promise<void> {
  const now = new Date();
  const existingAdmin = await dataStore.findAdminUserByEmail(creds.adminEmail);
  if (!existingAdmin) {
    await dataStore.createAdminUser({
      _id: crypto.randomUUID(),
      email: creds.adminEmail.toLowerCase(),
      name: 'Astitva Super Admin',
      passwordHash: await hashPassword(creds.adminPassword),
      role: 'super_admin',
      mfaEnabled: false,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
  }

  const existingDev = await dataStore.findUserByEmail(creds.devEmail);
  if (!existingDev) {
    const userId = crypto.randomUUID();
    const orgId = crypto.randomUUID();
    await dataStore.createUser({
      _id: userId,
      email: creds.devEmail.toLowerCase(),
      name: 'Astitva Developer',
      passwordHash: await hashPassword(creds.devPassword),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    await dataStore.createOrganization({
      _id: orgId,
      name: 'Astitva Innovation Cloud',
      slug: 'astitva-innovation',
      namespace: 'astitva',
      status: 'active',
      planId: 'enterprise',
      settings: { maxProjects: 25, allowProductionProjects: true },
      createdAt: now,
      updatedAt: now,
    });
    await dataStore.addOrganizationMember({
      _id: crypto.randomUUID(),
      orgId,
      userId,
      email: creds.devEmail.toLowerCase(),
      role: 'org_owner',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
  }
}

export async function buildAdminApiApp(
  opts: BuildAdminApiOptions,
): Promise<FastifyInstance> {
  const { config, dataStore, redis } = opts;
  const app = Fastify({
    logger: opts.logger ?? false,
    genReqId: (req) =>
      typeof req.headers['x-request-id'] === 'string'
        ? req.headers['x-request-id']
        : crypto.randomUUID(),
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin || config.corsOriginsList.includes(origin)) {
        cb(null, true);
        return;
      }
      cb(new Error('CORS origin not allowed'), false);
    },
    credentials: true,
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
    const ip = req.ip || 'unknown';
    const isLogin = req.url.startsWith('/v1/admin/auth/login');
    const limit = isLogin ? 10 : config.RATE_LIMIT_MAX;
    const rl = await redis.checkRateLimit(
      'astitva',
      isLogin ? 'admin_login' : 'admin_http',
      ip,
      limit,
      config.RATE_LIMIT_WINDOW_MS,
    );
    reply.header('x-ratelimit-remaining', String(rl.remaining));
    if (!rl.allowed) {
      throw new RTCAppError(
        RTCErrorCode.RATE_LIMITED,
        'Too many admin requests; rate limit exceeded',
        429,
      );
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof RTCAppError) {
      return reply.status(err.statusCode).send({
        error: { code: err.code, message: err.message, requestId: req.id },
      });
    }
    return reply.status(500).send({
      error: {
        code: RTCErrorCode.INTERNAL_ERROR,
        message: 'Internal admin API error',
        requestId: req.id,
      },
    });
  });

  async function authenticateAdmin(req: FastifyRequest): Promise<AdminActor> {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      throw new RTCAppError(RTCErrorCode.UNAUTHORIZED, 'Missing admin Bearer token', 401);
    }
    try {
      const key = new TextEncoder().encode(config.JWT_SECRET);
      const { payload } = await jwtVerify(auth.slice(7).trim(), key, {
        issuer: ADMIN_ISSUER,
        audience: ADMIN_AUDIENCE,
      });
      if (
        typeof payload.sub !== 'string' ||
        typeof payload.email !== 'string' ||
        typeof payload.role !== 'string' ||
        typeof payload.jti !== 'string'
      ) {
        throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Invalid admin token', 401);
      }
      if (await redis.isRtcTokenRevoked('astitva', `admin:${payload.jti}`)) {
        throw new RTCAppError(RTCErrorCode.TOKEN_REVOKED, 'Admin session revoked', 401);
      }
      return {
        adminId: payload.sub,
        email: payload.email,
        role: payload.role as AdminRole,
        jti: payload.jti,
      };
    } catch (e) {
      if (e instanceof RTCAppError) throw e;
      throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Invalid or expired admin token', 401);
    }
  }

  function requireWriteAdmin(actor: AdminActor): void {
    if (actor.role !== 'super_admin' && actor.role !== 'ops_admin') {
      throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'Auditor role is read-only', 403);
    }
  }

  app.get('/health', async (_req, reply) => {
    const [mongoOk, redisOk] = await Promise.all([dataStore.ping(), redis.ping()]);
    return reply.status(mongoOk && redisOk ? 200 : 503).send({
      service: 'rtc-admin-api',
      version: 'v1',
      status: mongoOk && redisOk ? 'ok' : 'degraded',
    });
  });

  app.post('/v1/admin/auth/login', async (req, reply) => {
    const parsed = AdminLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new RTCAppError(RTCErrorCode.VALIDATION_ERROR, 'Invalid login payload', 400);
    }
    const admin = await dataStore.findAdminUserByEmail(parsed.data.email);
    if (!admin || admin.status !== 'active') {
      throw new RTCAppError(RTCErrorCode.INVALID_CREDENTIALS, 'Invalid admin credentials', 401);
    }
    const ok = await verifyPassword(admin.passwordHash, parsed.data.password);
    if (!ok) {
      throw new RTCAppError(RTCErrorCode.INVALID_CREDENTIALS, 'Invalid admin credentials', 401);
    }

    const jti = crypto.randomUUID();
    const key = new TextEncoder().encode(config.JWT_SECRET);
    const accessToken = await new SignJWT({
      email: admin.email,
      role: admin.role,
      jti,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(admin._id)
      .setIssuer(ADMIN_ISSUER)
      .setAudience(ADMIN_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${config.JWT_ACCESS_TTL_SECONDS}s`)
      .sign(key);

    await dataStore.appendAuditLog({
      _id: crypto.randomUUID(),
      orgId: 'platform',
      actorId: admin._id,
      actorType: 'admin',
      action: 'admin.login',
      targetType: 'admin_user',
      targetId: admin._id,
      ip: req.ip,
      requestId: req.id,
      createdAt: new Date(),
    });

    return reply.send({
      admin: { id: admin._id, email: admin.email, name: admin.name, role: admin.role },
      accessToken,
      expiresIn: config.JWT_ACCESS_TTL_SECONDS,
    });
  });

  app.post('/v1/admin/auth/logout', async (req, reply) => {
    const actor = await authenticateAdmin(req);
    await redis.revokeRtcTokenJti(
      'astitva',
      `admin:${actor.jti}`,
      config.JWT_ACCESS_TTL_SECONDS,
    );
    await dataStore.appendAuditLog({
      _id: crypto.randomUUID(),
      orgId: 'platform',
      actorId: actor.adminId,
      actorType: 'admin',
      action: 'admin.logout',
      targetType: 'admin_user',
      targetId: actor.adminId,
      ip: req.ip,
      requestId: req.id,
      createdAt: new Date(),
    });
    return reply.status(204).send();
  });

  app.get('/v1/admin/overview', async (req, reply) => {
    await authenticateAdmin(req);
    const [orgs, projects, nodes, workers, rooms] = await Promise.all([
      dataStore.listOrganizations(),
      dataStore.listAllProjects(),
      dataStore.listRtcNodes(),
      dataStore.listRtcWorkers(),
      dataStore.listActiveRooms(),
    ]);
    let activeParticipants = 0;
    for (const r of rooms) {
      const parts = await dataStore.listActiveParticipants(r.roomId);
      activeParticipants += parts.length;
    }

    return reply.send({
      overview: {
        organizationsCount: orgs.length,
        activeOrganizations: orgs.filter((o) => o.status === 'active').length,
        projectsCount: projects.length,
        nodesCount: nodes.length,
        activeNodes: nodes.filter((n) => n.status === 'active').length,
        workersCount: workers.length,
        activeRooms: rooms.length,
        activeParticipants,
      },
    });
  });

  app.get('/v1/admin/organizations', async (req, reply) => {
    await authenticateAdmin(req);
    const organizations = await dataStore.listOrganizations();
    return reply.send({ organizations });
  });

  app.post<{ Params: { orgId: string } }>(
    '/v1/admin/organizations/:orgId/suspend',
    async (req, reply) => {
      const actor = await authenticateAdmin(req);
      requireWriteAdmin(actor);
      const body = ConfirmActionSchema.safeParse(req.body);
      if (!body.success) {
        throw new RTCAppError(
          RTCErrorCode.VALIDATION_ERROR,
          'Destructive action requires { confirm: true }',
          400,
        );
      }
      const updated = await dataStore.updateOrganization(req.params.orgId, {
        status: 'suspended',
        updatedAt: new Date(),
      });
      if (!updated) throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Organization not found', 404);

      await dataStore.appendAuditLog({
        _id: crypto.randomUUID(),
        orgId: updated._id,
        actorId: actor.adminId,
        actorType: 'admin',
        action: 'admin.org.suspended',
        targetType: 'organization',
        targetId: updated._id,
        ip: req.ip,
        requestId: req.id,
        metadata: { reason: body.data.reason },
        createdAt: new Date(),
      });
      return reply.send({ organization: updated });
    },
  );

  app.post<{ Params: { orgId: string } }>(
    '/v1/admin/organizations/:orgId/reactivate',
    async (req, reply) => {
      const actor = await authenticateAdmin(req);
      requireWriteAdmin(actor);
      const updated = await dataStore.updateOrganization(req.params.orgId, {
        status: 'active',
        updatedAt: new Date(),
      });
      if (!updated) throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Organization not found', 404);

      await dataStore.appendAuditLog({
        _id: crypto.randomUUID(),
        orgId: updated._id,
        actorId: actor.adminId,
        actorType: 'admin',
        action: 'admin.org.reactivated',
        targetType: 'organization',
        targetId: updated._id,
        ip: req.ip,
        requestId: req.id,
        createdAt: new Date(),
      });
      return reply.send({ organization: updated });
    },
  );

  app.get('/v1/admin/projects', async (req, reply) => {
    await authenticateAdmin(req);
    const projects = await dataStore.listAllProjects();
    return reply.send({
      projects: projects.map((p) => ({
        id: p._id,
        orgId: p.orgId,
        name: p.name,
        environment: p.environment,
        appId: p.appId,
        status: p.status,
        limits: p.limits,
        createdAt: p.createdAt,
      })),
    });
  });

  app.get('/v1/admin/nodes', async (req, reply) => {
    await authenticateAdmin(req);
    const [nodes, workers] = await Promise.all([
      dataStore.listRtcNodes(),
      dataStore.listRtcWorkers(),
    ]);
    return reply.send({ nodes, workers });
  });

  app.post<{ Params: { nodeId: string; action: string } }>(
    '/v1/admin/nodes/:nodeId/:action',
    async (req, reply) => {
      const actor = await authenticateAdmin(req);
      requireWriteAdmin(actor);
      const map: Record<string, 'active' | 'disabled' | 'draining'> = {
        enable: 'active',
        disable: 'disabled',
        drain: 'draining',
      };
      const targetStatus = map[req.params.action];
      if (!targetStatus) {
        throw new RTCAppError(RTCErrorCode.VALIDATION_ERROR, 'Invalid node action', 400);
      }
      const updated = await dataStore.updateRtcNodeStatus(req.params.nodeId, targetStatus);
      if (!updated) throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Node not found', 404);

      await dataStore.appendAuditLog({
        _id: crypto.randomUUID(),
        orgId: 'platform',
        actorId: actor.adminId,
        actorType: 'admin',
        action: `admin.node.${req.params.action}`,
        targetType: 'rtc_node',
        targetId: req.params.nodeId,
        ip: req.ip,
        requestId: req.id,
        createdAt: new Date(),
      });
      return reply.send({ node: updated });
    },
  );

  app.get('/v1/admin/sessions', async (req, reply) => {
    await authenticateAdmin(req);
    const rooms = await dataStore.listActiveRooms();
    const sessions = await Promise.all(
      rooms.map(async (r) => ({
        roomId: r.roomId,
        orgId: r.orgId,
        projectId: r.projectId,
        channelName: r.channelName,
        nodeId: r.nodeId,
        participants: await dataStore.listActiveParticipants(r.roomId),
        createdAt: r.createdAt,
      })),
    );
    return reply.send({ sessions });
  });

  app.get('/v1/admin/audit-logs', async (req, reply) => {
    await authenticateAdmin(req);
    const auditLogs = await dataStore.listAllAuditLogs(100);
    return reply.send({ auditLogs });
  });

  return app;
}
