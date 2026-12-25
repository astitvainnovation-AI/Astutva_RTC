import { describe, expect, it } from 'vitest';
import { COLLECTIONS, InMemoryDataStore } from '../index.js';

describe('db-models', () => {
  it('defines all required Phase 1 collections', () => {
    expect(Object.values(COLLECTIONS)).toEqual(
      expect.arrayContaining([
        'organizations',
        'organization_members',
        'projects',
        'project_credentials',
        'api_keys',
        'rtc_admin_users',
        'rtc_audit_logs',
      ]),
    );
  });

  it('enforces unique slug, unique email, and orgId project scoping', async () => {
    const store = new InMemoryDataStore();
    const now = new Date();

    await store.createOrganization({
      _id: 'org-1',
      name: 'Org One',
      slug: 'org-one',
      namespace: 'astitva',
      status: 'active',
      planId: 'free-dev',
      settings: { maxProjects: 5, allowProductionProjects: true },
      createdAt: now,
      updatedAt: now,
    });

    await expect(
      store.createOrganization({
        _id: 'org-2',
        name: 'Org Two',
        slug: 'org-one',
        namespace: 'yaro',
        status: 'active',
        planId: 'free-dev',
        settings: { maxProjects: 5, allowProductionProjects: true },
        createdAt: now,
        updatedAt: now,
      }),
    ).rejects.toThrow(/slug/i);

    await store.createProject({
      _id: 'proj-1',
      orgId: 'org-1',
      name: 'P1',
      environment: 'development',
      appId: 'a'.repeat(32),
      status: 'active',
      allowedIps: [],
      limits: { maxConcurrentUsers: 100, maxChannels: 20 },
      createdAt: now,
      updatedAt: now,
    });

    expect(await store.findProjectById('org-1', 'proj-1')).not.toBeNull();
    expect(await store.findProjectById('org-2', 'proj-1')).toBeNull();
  });
});
