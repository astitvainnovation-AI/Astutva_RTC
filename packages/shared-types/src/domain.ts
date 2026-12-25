export type TenantNamespace = 'astitva' | 'yaro';

export type OrgStatus = 'active' | 'suspended';

export type OrgRole = 'org_owner' | 'org_admin' | 'developer' | 'viewer';

export type AdminRole = 'super_admin' | 'ops_admin' | 'auditor';

export type ProjectEnvironment = 'development' | 'production';

export type ProjectStatus = 'active' | 'disabled';

export type RtcParticipantRole =
  | 'publisher'
  | 'subscriber'
  | 'host'
  | 'co_host'
  | 'audience';

export type Permission =
  | 'org:read'
  | 'org:update'
  | 'org:members:read'
  | 'org:members:manage'
  | 'project:create'
  | 'project:read'
  | 'project:update'
  | 'project:delete'
  | 'credentials:generate'
  | 'credentials:rotate'
  | 'apikey:create'
  | 'apikey:read'
  | 'apikey:revoke'
  | 'token:rtc:generate'
  | 'audit:read';

export interface UserRecord {
  _id: string;
  email: string;
  name: string;
  passwordHash: string;
  status: 'active' | 'disabled';
  createdAt: Date;
  updatedAt: Date;
}

export interface OrganizationRecord {
  _id: string;
  name: string;
  slug: string;
  namespace: TenantNamespace;
  status: OrgStatus;
  planId: string;
  settings: {
    maxProjects: number;
    allowProductionProjects: boolean;
  };
  createdAt: Date;
  updatedAt: Date;
}

export interface OrganizationMemberRecord {
  _id: string;
  orgId: string;
  userId: string;
  email: string;
  role: OrgRole;
  status: 'active' | 'invited' | 'removed';
  invitedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectRecord {
  _id: string;
  orgId: string;
  name: string;
  description?: string;
  environment: ProjectEnvironment;
  appId: string;
  status: ProjectStatus;
  allowedIps: string[];
  limits: {
    maxConcurrentUsers: number;
    maxChannels: number;
  };
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Public-safe projection of a ProjectRecord. Never includes App Certificates.
 */
export interface PublicProjectDTO {
  id: string;
  orgId: string;
  name: string;
  description?: string;
  environment: ProjectEnvironment;
  appId: string;
  status: ProjectStatus;
  allowedIps: string[];
  limits: {
    maxConcurrentUsers: number;
    maxChannels: number;
  };
  hasActiveCertificate: boolean;
  certificateVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectCredentialRecord {
  _id: string;
  orgId: string;
  projectId: string;
  appId: string;
  certificateHash: string;
  certificateEncrypted: string;
  version: number;
  status: 'active' | 'rotated' | 'revoked';
  createdBy: string;
  createdAt: Date;
  rotatedAt?: Date;
  revokedAt?: Date;
}

export interface ApiKeyRecord {
  _id: string;
  orgId: string;
  projectId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: Permission[];
  createdBy: string;
  expiresAt?: Date;
  revokedAt?: Date;
  lastUsedAt?: Date;
  createdAt: Date;
}

export interface PublicApiKeyDTO {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  keyPrefix: string;
  scopes: Permission[];
  expiresAt?: string;
  revokedAt?: string;
  lastUsedAt?: string;
  createdAt: string;
}

export interface AdminUserRecord {
  _id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: AdminRole;
  mfaEnabled: boolean;
  mfaSecretEncrypted?: string;
  status: 'active' | 'disabled';
  lastLoginAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLogRecord {
  _id: string;
  orgId: string;
  actorId: string;
  actorType: 'user' | 'api_key' | 'admin' | 'system';
  action: string;
  targetType: string;
  targetId: string;
  ip?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

export interface RtcTokenClaims {
  version: 1;
  jti: string;
  nonce: string;
  appId: string;
  orgId: string;
  projectId: string;
  channelName: string;
  uid: string;
  role: RtcParticipantRole;
  issuedAt: number;
  expiresAt: number;
}

export interface AccessTokenClaims {
  sub: string;
  email: string;
  orgId: string;
  role: OrgRole;
  namespace: TenantNamespace;
  jti: string;
  type: 'access';
}
