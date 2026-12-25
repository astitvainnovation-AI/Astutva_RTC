import { z } from 'zod';

export const TenantNamespaceSchema = z.enum(['astitva', 'yaro']);
export const OrgRoleSchema = z.enum(['org_owner', 'org_admin', 'developer', 'viewer']);
export const ProjectEnvironmentSchema = z.enum(['development', 'production']);
export const ProjectStatusSchema = z.enum(['active', 'disabled']);
export const RtcParticipantRoleSchema = z.enum([
  'publisher',
  'subscriber',
  'host',
  'co_host',
  'audience',
]);

export const RegisterOrgSchema = z.object({
  organizationName: z.string().trim().min(2).max(80),
  organizationSlug: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9-]+$/, 'Slug must contain lowercase letters, numbers, and hyphens only'),
  namespace: TenantNamespaceSchema.default('astitva'),
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(10).max(128),
});

export const LoginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1).max(128),
  orgSlug: z.string().trim().optional(),
});

export const RefreshTokenSchema = z.object({
  refreshToken: z.string().min(20),
});

export const UpdateOrgSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
});

export const AddOrgMemberSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  name: z.string().trim().min(2).max(80),
  password: z.string().min(10).max(128),
  role: OrgRoleSchema.exclude(['org_owner']),
});

export const UpdateOrgMemberRoleSchema = z.object({
  role: OrgRoleSchema.exclude(['org_owner']),
});

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional(),
  environment: ProjectEnvironmentSchema.default('development'),
  allowedIps: z.array(z.string().trim().min(3).max(64)).max(50).default([]),
});

export const UpdateProjectSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  status: ProjectStatusSchema.optional(),
  allowedIps: z.array(z.string().trim().min(3).max(64)).max(50).optional(),
});

export const CreateApiKeySchema = z.object({
  name: z.string().trim().min(2).max(64),
  scopes: z
    .array(
      z.enum([
        'project:read',
        'token:rtc:generate',
        'audit:read',
      ]),
    )
    .min(1),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export const GenerateRtcTokenSchema = z.object({
  appId: z.string().trim().regex(/^[a-f0-9]{32}$/, 'Invalid App ID format'),
  channelName: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid channelName characters'),
  uid: z.string().trim().min(1).max(64),
  role: RtcParticipantRoleSchema.default('publisher'),
  ttlSeconds: z.number().int().min(30).max(86400).optional(),
});

export const VerifyRtcTokenSchema = z.object({
  appId: z.string().trim().regex(/^[a-f0-9]{32}$/),
  token: z.string().min(10),
});
