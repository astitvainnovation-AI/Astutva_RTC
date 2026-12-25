import crypto from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { ZodError, type ZodType, type ZodTypeDef } from 'zod';
import {
  AddOrgMemberSchema,
  CreateApiKeySchema,
  CreateProjectSchema,
  GenerateRtcTokenSchema,
  LoginSchema,
  RTCAppError,
  RTCErrorCode,
  RefreshTokenSchema,
  RegisterOrgSchema,
  UpdateOrgMemberRoleSchema,
  UpdateOrgSchema,
  UpdateProjectSchema,
  VerifyRtcTokenSchema,
  type OrgRole,
  type Permission,
  type ProjectRecord,
  type PublicApiKeyDTO,
  type PublicProjectDTO,
  type TenantNamespace,
} from '@yarortc/shared-types';
import type { AppConfig } from '@yarortc/rtc-config';
import {
  decryptSecret,
  encryptSecret,
  generateApiKey,
  generateAppCertificate,
  generateAppId,
  generateRtcToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
  verifyRtcToken,
} from '@yarortc/shared-crypto';
import type { DataStore } from '@yarortc/db-models';
import type { RedisStateStore } from '@yarortc/redis-state';
import {
  assertOrgScope,
  assertPermission,
  issueRefreshToken,
  rotateRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from '@yarortc/rtc-auth';

export interface AuthActor {
  actorId: string;
  actorType: 'user' | 'api_key';
  orgId: string;
  namespace: TenantNamespace;
  role?: OrgRole;
  apiKeyProjectId?: string;
  apiKeyScopes?: Permission[];
}

export interface BuildRtcApiOptions {
  config: AppConfig;
  dataStore: DataStore;
  redis: RedisStateStore;
  logger?: boolean;
}

function parseBody<T>(schema: ZodType<T, ZodTypeDef, unknown>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new RTCAppError(
      RTCErrorCode.VALIDATION_ERROR,
      'Request validation failed',
      400,
      result.error.flatten(),
    );
  }
  return result.data;
}

function toPublicProject(
  project: ProjectRecord,
  activeCertVersion?: number,
): PublicProjectDTO {
  return {
    id: project._id,
    orgId: project.orgId,
    name: project.name,
    description: project.description,
    environment: project.environment,
    appId: project.appId,
    status: project.status,
    allowedIps: project.allowedIps,
    limits: project.limits,
    hasActiveCertificate: typeof activeCertVersion === 'number',
    certificateVersion: activeCertVersion,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}

function toPublicApiKey(k: {
  _id: string;
  orgId: string;
  projectId: string;
  name: string;
  keyPrefix: string;
  scopes: Permission[];
  expiresAt?: Date;
  revokedAt?: Date;
  lastUsedAt?: Date;
  createdAt: Date;
}): PublicApiKeyDTO {
  return {
    id: k._id,
    orgId: k.orgId,
    projectId: k.projectId,
    name: k.name,
    keyPrefix: k.keyPrefix,
    scopes: k.scopes,
    expiresAt: k.expiresAt?.toISOString(),
    revokedAt: k.revokedAt?.toISOString(),
    lastUsedAt: k.lastUsedAt?.toISOString(),
    createdAt: k.createdAt.toISOString(),
  };
}

export async function buildRtcApiApp(opts: BuildRtcApiOptions): Promise<FastifyInstance> {
  const { config, dataStore, redis } = opts;

  const app = Fastify({
    logger: opts.logger ?? false,
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && incoming.length > 0
        ? incoming
        : crypto.randomUUID();
    },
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

  // Request ID & Rate Limiting Hook
  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);

    const ip = req.ip || 'unknown';
    const rl = await redis.checkRateLimit(
      'astitva',
      'http',
      ip,
      config.RATE_LIMIT_MAX,
      config.RATE_LIMIT_WINDOW_MS,
    );
    reply.header('x-ratelimit-remaining', String(rl.remaining));
    if (!rl.allowed) {
      throw new RTCAppError(
        RTCErrorCode.RATE_LIMITED,
        'Too many requests; rate limit exceeded',
        429,
      );
    }
  });

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof RTCAppError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          requestId: req.id,
          details: error.details,
        },
      });
    }
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: RTCErrorCode.VALIDATION_ERROR,
          message: 'Validation failed',
          requestId: req.id,
          details: error.flatten(),
        },
      });
    }
    req.log.error(error);
    return reply.status(500).send({
      error: {
        code: RTCErrorCode.INTERNAL_ERROR,
        message: 'Internal server error',
        requestId: req.id,
      },
    });
  });

  async function authenticateActor(req: FastifyRequest): Promise<AuthActor> {
    const apiKeyHeader = req.headers['x-api-key'];
    if (typeof apiKeyHeader === 'string' && apiKeyHeader.length > 0) {
      const keyHash = sha256Hex(apiKeyHeader);
      const apiKey = await dataStore.findApiKeyByHash(keyHash);
      if (!apiKey || apiKey.revokedAt) {
        throw new RTCAppError(RTCErrorCode.UNAUTHORIZED, 'Invalid or revoked API key', 401);
      }
      if (apiKey.expiresAt && apiKey.expiresAt.getTime() <= Date.now()) {
        throw new RTCAppError(RTCErrorCode.TOKEN_EXPIRED, 'API key expired', 401);
      }
      const org = await dataStore.findOrganizationById(apiKey.orgId);
      if (!org) {
        throw new RTCAppError(RTCErrorCode.UNAUTHORIZED, 'Organization not found', 401);
      }
      if (org.status === 'suspended') {
        throw new RTCAppError(RTCErrorCode.ORG_SUSPENDED, 'Organization is suspended', 403);
      }
      await dataStore.touchApiKeyLastUsed(apiKey._id, new Date());
      return {
        actorId: apiKey._id,
        actorType: 'api_key',
        orgId: apiKey.orgId,
        namespace: org.namespace,
        apiKeyProjectId: apiKey.projectId,
        apiKeyScopes: apiKey.scopes,
      };
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new RTCAppError(
        RTCErrorCode.UNAUTHORIZED,
        'Missing Bearer token or X-API-Key header',
        401,
      );
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const claims = await verifyAccessToken(token, config.JWT_SECRET);
    const org = await dataStore.findOrganizationById(claims.orgId);
    if (!org) {
      throw new RTCAppError(RTCErrorCode.UNAUTHORIZED, 'Organization not found', 401);
    }
    if (org.status === 'suspended') {
      throw new RTCAppError(RTCErrorCode.ORG_SUSPENDED, 'Organization is suspended', 403);
    }
    const member = await dataStore.findMember(claims.orgId, claims.sub);
    if (!member) {
      throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'Membership is no longer active', 403);
    }
    return {
      actorId: claims.sub,
      actorType: 'user',
      orgId: claims.orgId,
      namespace: org.namespace,
      role: member.role,
    };
  }

  function authorize(actor: AuthActor, permission: Permission, targetProjectId?: string): void {
    if (actor.actorType === 'api_key') {
      if (!actor.apiKeyScopes?.includes(permission)) {
        throw new RTCAppError(
          RTCErrorCode.FORBIDDEN,
          `API key lacks scope "${permission}"`,
          403,
        );
      }
      if (targetProjectId && actor.apiKeyProjectId !== targetProjectId) {
        throw new RTCAppError(
          RTCErrorCode.FORBIDDEN,
          'API key is not authorized for this project',
          403,
        );
      }
      return;
    }

    if (!actor.role) {
      throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'Missing role', 403);
    }
    assertPermission(actor.role, permission);
  }

  async function recordAudit(
    req: FastifyRequest,
    params: {
      orgId: string;
      actorId: string;
      actorType: 'user' | 'api_key' | 'admin' | 'system';
      action: string;
      targetType: string;
      targetId: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await dataStore.appendAuditLog({
      _id: crypto.randomUUID(),
      orgId: params.orgId,
      actorId: params.actorId,
      actorType: params.actorType,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      ip: req.ip,
      requestId: req.id,
      metadata: params.metadata,
      createdAt: new Date(),
    });
  }

  // Health endpoints
  const healthHandler = async (_req: FastifyRequest, reply: FastifyReply) => {
    const [mongoOk, redisOk] = await Promise.all([dataStore.ping(), redis.ping()]);
    const status = mongoOk && redisOk ? 'ok' : 'degraded';
    return reply.status(mongoOk && redisOk ? 200 : 503).send({
      service: 'rtc-api',
      version: 'v1',
      status,
      dependencies: {
        mongodb: mongoOk ? 'up' : 'down',
        redis: redisOk ? 'up' : 'down',
      },
      timestamp: new Date().toISOString(),
    });
  };
  app.get('/health', healthHandler);
  app.get('/v1/health', healthHandler);

  // Auth: Register Organization + Owner
  app.post('/v1/auth/register', async (req, reply) => {
    const input = parseBody(RegisterOrgSchema, req.body);
    const now = new Date();

    const existingUser = await dataStore.findUserByEmail(input.email);
    if (existingUser) {
      throw new RTCAppError(RTCErrorCode.CONFLICT, 'Email already registered', 409);
    }

    const existingOrg = await dataStore.findOrganizationBySlug(input.organizationSlug);
    if (existingOrg) {
      throw new RTCAppError(RTCErrorCode.CONFLICT, 'Organization slug already exists', 409);
    }

    const passwordHash = await hashPassword(input.password);
    const userId = crypto.randomUUID();
    const orgId = crypto.randomUUID();
    const memberId = crypto.randomUUID();

    await dataStore.createUser({
      _id: userId,
      email: input.email,
      name: input.name,
      passwordHash,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    const org = await dataStore.createOrganization({
      _id: orgId,
      name: input.organizationName,
      slug: input.organizationSlug,
      namespace: input.namespace,
      status: 'active',
      planId: 'free-dev',
      settings: {
        maxProjects: 10,
        allowProductionProjects: true,
      },
      createdAt: now,
      updatedAt: now,
    });

    await dataStore.addOrganizationMember({
      _id: memberId,
      orgId,
      userId,
      email: input.email,
      role: 'org_owner',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    const accessToken = await signAccessToken(
      {
        sub: userId,
        email: input.email,
        orgId,
        role: 'org_owner',
        namespace: org.namespace,
      },
      config.JWT_SECRET,
      config.JWT_ACCESS_TTL_SECONDS,
    );

    const refreshToken = await issueRefreshToken(redis, {
      userId,
      orgId,
      namespace: org.namespace,
      ttlSeconds: config.JWT_REFRESH_TTL_SECONDS,
    });

    await recordAudit(req, {
      orgId,
      actorId: userId,
      actorType: 'user',
      action: 'org.registered',
      targetType: 'organization',
      targetId: orgId,
      metadata: { slug: org.slug, namespace: org.namespace },
    });

    return reply.status(201).send({
      user: { id: userId, email: input.email, name: input.name },
      organization: {
        id: org._id,
        name: org.name,
        slug: org.slug,
        namespace: org.namespace,
        status: org.status,
      },
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: config.JWT_ACCESS_TTL_SECONDS,
      },
    });
  });

  // Auth: Login
  app.post('/v1/auth/login', async (req, reply) => {
    const input = parseBody(LoginSchema, req.body);
    const user = await dataStore.findUserByEmail(input.email);
    if (!user || user.status !== 'active') {
      throw new RTCAppError(
        RTCErrorCode.INVALID_CREDENTIALS,
        'Invalid email or password',
        401,
      );
    }

    const valid = await verifyPassword(user.passwordHash, input.password);
    if (!valid) {
      throw new RTCAppError(
        RTCErrorCode.INVALID_CREDENTIALS,
        'Invalid email or password',
        401,
      );
    }

    const memberships = await dataStore.listMembershipsByUser(user._id);
    if (memberships.length === 0) {
      throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'No active organization membership', 403);
    }

    let selectedOrg = null;
    let selectedMembership = memberships[0]!;
    if (input.orgSlug) {
      const targetOrg = await dataStore.findOrganizationBySlug(input.orgSlug);
      if (!targetOrg) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Organization not found', 404);
      }
      const match = memberships.find((m) => m.orgId === targetOrg._id);
      if (!match) {
        throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'Not a member of this organization', 403);
      }
      selectedOrg = targetOrg;
      selectedMembership = match;
    } else {
      selectedOrg = await dataStore.findOrganizationById(selectedMembership.orgId);
    }

    if (!selectedOrg) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Organization not found', 404);
    }
    if (selectedOrg.status === 'suspended') {
      throw new RTCAppError(RTCErrorCode.ORG_SUSPENDED, 'Organization is suspended', 403);
    }

    const accessToken = await signAccessToken(
      {
        sub: user._id,
        email: user.email,
        orgId: selectedOrg._id,
        role: selectedMembership.role,
        namespace: selectedOrg.namespace,
      },
      config.JWT_SECRET,
      config.JWT_ACCESS_TTL_SECONDS,
    );

    const refreshToken = await issueRefreshToken(redis, {
      userId: user._id,
      orgId: selectedOrg._id,
      namespace: selectedOrg.namespace,
      ttlSeconds: config.JWT_REFRESH_TTL_SECONDS,
    });

    await recordAudit(req, {
      orgId: selectedOrg._id,
      actorId: user._id,
      actorType: 'user',
      action: 'auth.login',
      targetType: 'user',
      targetId: user._id,
    });

    return reply.send({
      user: { id: user._id, email: user.email, name: user.name },
      organization: {
        id: selectedOrg._id,
        name: selectedOrg.name,
        slug: selectedOrg.slug,
        namespace: selectedOrg.namespace,
      },
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: config.JWT_ACCESS_TTL_SECONDS,
      },
    });
  });

  // Auth: Refresh Token Rotation
  app.post('/v1/auth/refresh', async (req, reply) => {
    const input = parseBody(RefreshTokenSchema, req.body);
    const rotated = await rotateRefreshToken(
      redis,
      input.refreshToken,
      config.JWT_REFRESH_TTL_SECONDS,
    );

    const user = await dataStore.findUserById(rotated.userId);
    const org = await dataStore.findOrganizationById(rotated.orgId);
    const member = await dataStore.findMember(rotated.orgId, rotated.userId);

    if (!user || !org || !member || org.status === 'suspended') {
      throw new RTCAppError(RTCErrorCode.UNAUTHORIZED, 'Session is no longer valid', 401);
    }

    const accessToken = await signAccessToken(
      {
        sub: user._id,
        email: user.email,
        orgId: org._id,
        role: member.role,
        namespace: org.namespace,
      },
      config.JWT_SECRET,
      config.JWT_ACCESS_TTL_SECONDS,
    );

    return reply.send({
      tokens: {
        accessToken,
        refreshToken: rotated.nextRefreshToken,
        expiresIn: config.JWT_ACCESS_TTL_SECONDS,
      },
    });
  });

  // Organizations
  app.get('/v1/orgs/current', async (req, reply) => {
    const actor = await authenticateActor(req);
    authorize(actor, 'org:read');
    const org = await dataStore.findOrganizationById(actor.orgId);
    if (!org) throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Organization not found', 404);
    return reply.send({ organization: org });
  });

  app.patch('/v1/orgs/current', async (req, reply) => {
    const actor = await authenticateActor(req);
    authorize(actor, 'org:update');
    const input = parseBody(UpdateOrgSchema, req.body);
    const updated = await dataStore.updateOrganization(actor.orgId, {
      ...input,
      updatedAt: new Date(),
    });
    if (!updated) throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Organization not found', 404);
    await recordAudit(req, {
      orgId: actor.orgId,
      actorId: actor.actorId,
      actorType: actor.actorType,
      action: 'org.updated',
      targetType: 'organization',
      targetId: actor.orgId,
    });
    return reply.send({ organization: updated });
  });

  // Organization Members
  app.get('/v1/orgs/members', async (req, reply) => {
    const actor = await authenticateActor(req);
    authorize(actor, 'org:members:read');
    const members = await dataStore.listOrganizationMembers(actor.orgId);
    return reply.send({ members });
  });

  app.post('/v1/orgs/members', async (req, reply) => {
    const actor = await authenticateActor(req);
    authorize(actor, 'org:members:manage');
    const input = parseBody(AddOrgMemberSchema, req.body);
    const now = new Date();

    let user = await dataStore.findUserByEmail(input.email);
    if (!user) {
      user = await dataStore.createUser({
        _id: crypto.randomUUID(),
        email: input.email,
        name: input.name,
        passwordHash: await hashPassword(input.password),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    }

    const member = await dataStore.addOrganizationMember({
      _id: crypto.randomUUID(),
      orgId: actor.orgId,
      userId: user._id,
      email: user.email,
      role: input.role,
      status: 'active',
      invitedBy: actor.actorId,
      createdAt: now,
      updatedAt: now,
    });

    await recordAudit(req, {
      orgId: actor.orgId,
      actorId: actor.actorId,
      actorType: actor.actorType,
      action: 'org.member.added',
      targetType: 'organization_member',
      targetId: member._id,
      metadata: { role: input.role },
    });

    return reply.status(201).send({ member });
  });

  app.patch<{ Params: { memberId: string } }>(
    '/v1/orgs/members/:memberId',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'org:members:manage');
      const input = parseBody(UpdateOrgMemberRoleSchema, req.body);

      const target = await dataStore.findMemberById(actor.orgId, req.params.memberId);
      if (!target) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Member not found', 404);
      }
      assertOrgScope(actor.orgId, target.orgId);
      if (target.role === 'org_owner') {
        throw new RTCAppError(
          RTCErrorCode.FORBIDDEN,
          'Cannot modify organization owner role',
          403,
        );
      }

      const updated = await dataStore.updateMemberRole(
        actor.orgId,
        req.params.memberId,
        input.role,
      );
      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'org.member.role_updated',
        targetType: 'organization_member',
        targetId: req.params.memberId,
        metadata: { role: input.role },
      });
      return reply.send({ member: updated });
    },
  );

  app.delete<{ Params: { memberId: string } }>(
    '/v1/orgs/members/:memberId',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'org:members:manage');
      const target = await dataStore.findMemberById(actor.orgId, req.params.memberId);
      if (!target) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Member not found', 404);
      }
      if (target.role === 'org_owner') {
        throw new RTCAppError(
          RTCErrorCode.FORBIDDEN,
          'Cannot remove organization owner',
          403,
        );
      }
      await dataStore.removeMember(actor.orgId, req.params.memberId);
      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'org.member.removed',
        targetType: 'organization_member',
        targetId: req.params.memberId,
      });
      return reply.status(204).send();
    },
  );

  // Projects (strictly orgId-scoped, never returns App Certificate)
  app.post('/v1/projects', async (req, reply) => {
    const actor = await authenticateActor(req);
    authorize(actor, 'project:create');
    const input = parseBody(CreateProjectSchema, req.body);

    const org = await dataStore.findOrganizationById(actor.orgId);
    if (!org) throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Organization not found', 404);

    const existing = await dataStore.listProjectsByOrg(actor.orgId);
    if (existing.length >= org.settings.maxProjects) {
      throw new RTCAppError(
        RTCErrorCode.FORBIDDEN,
        'Organization project limit reached',
        403,
      );
    }

    const now = new Date();
    const project = await dataStore.createProject({
      _id: crypto.randomUUID(),
      orgId: actor.orgId,
      name: input.name,
      description: input.description,
      environment: input.environment,
      appId: generateAppId(),
      status: 'active',
      allowedIps: input.allowedIps,
      limits: {
        maxConcurrentUsers: input.environment === 'production' ? 5000 : 100,
        maxChannels: input.environment === 'production' ? 500 : 20,
      },
      createdAt: now,
      updatedAt: now,
    });

    await recordAudit(req, {
      orgId: actor.orgId,
      actorId: actor.actorId,
      actorType: actor.actorType,
      action: 'project.created',
      targetType: 'project',
      targetId: project._id,
      metadata: { environment: project.environment, appId: project.appId },
    });

    return reply.status(201).send({ project: toPublicProject(project) });
  });

  app.get('/v1/projects', async (req, reply) => {
    const actor = await authenticateActor(req);
    authorize(actor, 'project:read');
    const projects = await dataStore.listProjectsByOrg(actor.orgId);
    const enriched = await Promise.all(
      projects.map(async (p) => {
        const cred = await dataStore.getActiveCredential(actor.orgId, p._id);
        return toPublicProject(p, cred?.version);
      }),
    );
    return reply.send({ projects: enriched });
  });

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'project:read', req.params.projectId);
      const project = await dataStore.findProjectById(actor.orgId, req.params.projectId);
      if (!project) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project not found', 404);
      }
      const cred = await dataStore.getActiveCredential(actor.orgId, project._id);
      return reply.send({ project: toPublicProject(project, cred?.version) });
    },
  );

  app.patch<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'project:update', req.params.projectId);
      const input = parseBody(UpdateProjectSchema, req.body);
      const updated = await dataStore.updateProject(actor.orgId, req.params.projectId, {
        ...input,
        updatedAt: new Date(),
      });
      if (!updated) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project not found', 404);
      }
      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'project.updated',
        targetType: 'project',
        targetId: updated._id,
      });
      const cred = await dataStore.getActiveCredential(actor.orgId, updated._id);
      return reply.send({ project: toPublicProject(updated, cred?.version) });
    },
  );

  app.delete<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'project:delete', req.params.projectId);
      const deleted = await dataStore.deleteProject(actor.orgId, req.params.projectId);
      if (!deleted) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project not found', 404);
      }
      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'project.deleted',
        targetType: 'project',
        targetId: req.params.projectId,
      });
      return reply.status(204).send();
    },
  );

  // Project Credentials (App Certificate Generation & Rotation)
  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/credentials/generate',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'credentials:generate', req.params.projectId);
      const project = await dataStore.findProjectById(actor.orgId, req.params.projectId);
      if (!project) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project not found', 404);
      }

      const existingActive = await dataStore.getActiveCredential(actor.orgId, project._id);
      if (existingActive) {
        throw new RTCAppError(
          RTCErrorCode.CONFLICT,
          'Active App Certificate already exists; use rotate endpoint',
          409,
        );
      }

      const appCertificate = generateAppCertificate();
      const latestVersion = await dataStore.getLatestCredentialVersion(
        actor.orgId,
        project._id,
      );
      const nextVersion = latestVersion + 1;

      const cred = await dataStore.createProjectCredential({
        _id: crypto.randomUUID(),
        orgId: actor.orgId,
        projectId: project._id,
        appId: project.appId,
        certificateHash: sha256Hex(appCertificate),
        certificateEncrypted: encryptSecret(
          appCertificate,
          config.CREDENTIALS_ENCRYPTION_KEY,
        ),
        version: nextVersion,
        status: 'active',
        createdBy: actor.actorId,
        createdAt: new Date(),
      });

      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'credentials.generated',
        targetType: 'project_credential',
        targetId: cred._id,
        metadata: { projectId: project._id, version: nextVersion },
      });

      return reply.status(201).send({
        credential: {
          id: cred._id,
          projectId: project._id,
          appId: project.appId,
          version: cred.version,
          appCertificate, // Returned ONCE upon generation
          createdAt: cred.createdAt.toISOString(),
        },
      });
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/credentials/rotate',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'credentials:rotate', req.params.projectId);
      const project = await dataStore.findProjectById(actor.orgId, req.params.projectId);
      if (!project) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project not found', 404);
      }

      const now = new Date();
      await dataStore.markActiveCredentialsRotated(actor.orgId, project._id, now);
      const latestVersion = await dataStore.getLatestCredentialVersion(
        actor.orgId,
        project._id,
      );
      const nextVersion = latestVersion + 1;
      const appCertificate = generateAppCertificate();

      const cred = await dataStore.createProjectCredential({
        _id: crypto.randomUUID(),
        orgId: actor.orgId,
        projectId: project._id,
        appId: project.appId,
        certificateHash: sha256Hex(appCertificate),
        certificateEncrypted: encryptSecret(
          appCertificate,
          config.CREDENTIALS_ENCRYPTION_KEY,
        ),
        version: nextVersion,
        status: 'active',
        createdBy: actor.actorId,
        createdAt: now,
      });

      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'credentials.rotated',
        targetType: 'project_credential',
        targetId: cred._id,
        metadata: { projectId: project._id, version: nextVersion },
      });

      return reply.status(201).send({
        credential: {
          id: cred._id,
          projectId: project._id,
          appId: project.appId,
          version: cred.version,
          appCertificate, // Returned ONCE upon rotation
          createdAt: cred.createdAt.toISOString(),
        },
      });
    },
  );

  // API Keys
  app.post<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/api-keys',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'apikey:create', req.params.projectId);
      const project = await dataStore.findProjectById(actor.orgId, req.params.projectId);
      if (!project) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project not found', 404);
      }
      const input = parseBody(CreateApiKeySchema, req.body);
      const generated = generateApiKey(project.environment);
      const now = new Date();
      const expiresAt = input.expiresInDays
        ? new Date(now.getTime() + input.expiresInDays * 86400 * 1000)
        : undefined;

      const record = await dataStore.createApiKey({
        _id: crypto.randomUUID(),
        orgId: actor.orgId,
        projectId: project._id,
        name: input.name,
        keyPrefix: generated.keyPrefix,
        keyHash: generated.keyHash,
        scopes: input.scopes,
        createdBy: actor.actorId,
        expiresAt,
        createdAt: now,
      });

      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'apikey.created',
        targetType: 'api_key',
        targetId: record._id,
        metadata: { projectId: project._id, scopes: input.scopes },
      });

      return reply.status(201).send({
        apiKey: {
          ...toPublicApiKey(record),
          rawKey: generated.rawKey, // Returned ONCE upon creation
        },
      });
    },
  );

  app.get<{ Params: { projectId: string } }>(
    '/v1/projects/:projectId/api-keys',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'apikey:read', req.params.projectId);
      const project = await dataStore.findProjectById(actor.orgId, req.params.projectId);
      if (!project) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project not found', 404);
      }
      const keys = await dataStore.listApiKeys(actor.orgId, project._id);
      return reply.send({ apiKeys: keys.map(toPublicApiKey) });
    },
  );

  app.delete<{ Params: { projectId: string; keyId: string } }>(
    '/v1/projects/:projectId/api-keys/:keyId',
    async (req, reply) => {
      const actor = await authenticateActor(req);
      authorize(actor, 'apikey:revoke', req.params.projectId);
      const revoked = await dataStore.revokeApiKey(
        actor.orgId,
        req.params.projectId,
        req.params.keyId,
        new Date(),
      );
      if (!revoked) {
        throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'API key not found', 404);
      }
      await recordAudit(req, {
        orgId: actor.orgId,
        actorId: actor.actorId,
        actorType: actor.actorType,
        action: 'apikey.revoked',
        targetType: 'api_key',
        targetId: req.params.keyId,
      });
      return reply.status(204).send();
    },
  );

  // RTC Token Generation & Verification
  app.post('/v1/tokens/rtc', async (req, reply) => {
    const actor = await authenticateActor(req);
    const input = parseBody(GenerateRtcTokenSchema, req.body);

    const project = await dataStore.findProjectByAppId(input.appId);
    if (!project) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project App ID not found', 404);
    }

    assertOrgScope(actor.orgId, project.orgId);
    authorize(actor, 'token:rtc:generate', project._id);

    if (project.status !== 'active') {
      throw new RTCAppError(
        RTCErrorCode.PROJECT_DISABLED,
        'Project is currently disabled',
        403,
      );
    }

    if (project.allowedIps.length > 0 && !project.allowedIps.includes(req.ip)) {
      throw new RTCAppError(
        RTCErrorCode.IP_NOT_ALLOWED,
        'Caller IP is not in project allowedIps',
        403,
      );
    }

    const activeCred = await dataStore.getActiveCredential(actor.orgId, project._id);
    if (!activeCred) {
      throw new RTCAppError(
        RTCErrorCode.NOT_FOUND,
        'Project has no active App Certificate; generate one first',
        400,
      );
    }

    const appCertificate = decryptSecret(
      activeCred.certificateEncrypted,
      config.CREDENTIALS_ENCRYPTION_KEY,
    );

    const ttlSeconds = input.ttlSeconds ?? config.RTC_TOKEN_TTL_SECONDS;
    const { token, claims } = generateRtcToken(
      {
        appId: project.appId,
        orgId: project.orgId,
        projectId: project._id,
        channelName: input.channelName,
        uid: input.uid,
        role: input.role,
        ttlSeconds,
      },
      appCertificate,
    );

    await recordAudit(req, {
      orgId: actor.orgId,
      actorId: actor.actorId,
      actorType: actor.actorType,
      action: 'token.rtc.generated',
      targetType: 'project',
      targetId: project._id,
      metadata: {
        channelName: input.channelName,
        uid: input.uid,
        role: input.role,
        jti: claims.jti,
      },
    });

    return reply.status(201).send({
      token,
      expiresAt: claims.expiresAt,
      jti: claims.jti,
      appId: claims.appId,
      channelName: claims.channelName,
      uid: claims.uid,
      role: claims.role,
    });
  });

  app.post('/v1/tokens/rtc/verify', async (req, reply) => {
    const actor = await authenticateActor(req);
    const input = parseBody(VerifyRtcTokenSchema, req.body);

    const project = await dataStore.findProjectByAppId(input.appId);
    if (!project) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Project App ID not found', 404);
    }
    assertOrgScope(actor.orgId, project.orgId);

    const activeCred = await dataStore.getActiveCredential(actor.orgId, project._id);
    if (!activeCred) {
      throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'No active App Certificate', 401);
    }

    const appCertificate = decryptSecret(
      activeCred.certificateEncrypted,
      config.CREDENTIALS_ENCRYPTION_KEY,
    );
    const claims = verifyRtcToken(input.token, appCertificate, project.appId);

    const revoked = await redis.isRtcTokenRevoked(actor.namespace, claims.jti);
    if (revoked) {
      throw new RTCAppError(RTCErrorCode.TOKEN_REVOKED, 'RTC token has been revoked', 401);
    }

    return reply.send({ valid: true, claims });
  });

  // Audit Logs
  app.get('/v1/audit-logs', async (req, reply) => {
    const actor = await authenticateActor(req);
    authorize(actor, 'audit:read');
    const logs = await dataStore.listAuditLogs(actor.orgId, 100);
    return reply.send({ auditLogs: logs });
  });

  return app;
}
