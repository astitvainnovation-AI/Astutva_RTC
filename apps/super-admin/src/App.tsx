import { useEffect, useState } from 'react';

const ADMIN_API =
  (import.meta as unknown as { env?: Record<string, string> }).env?.['VITE_ADMIN_API_URL'] ??
  'http://127.0.0.1:3203';

type Tab = 'overview' | 'orgs' | 'projects' | 'nodes' | 'sessions' | 'audits';

interface Overview {
  organizationsCount: number;
  activeOrganizations: number;
  projectsCount: number;
  nodesCount: number;
  activeNodes: number;
  workersCount: number;
  activeRooms: number;
  activeParticipants: number;
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [token, setToken] = useState<string>(() => sessionStorage.getItem('astitva_admin_token') ?? '');
  const [adminEmail, setAdminEmail] = useState('admin@astitvainnovation.in');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('overview');

  const [overview, setOverview] = useState<Overview | null>(null);
  const [orgs, setOrgs] = useState<Array<Record<string, unknown>>>([]);
  const [projects, setProjects] = useState<Array<Record<string, unknown>>>([]);
  const [nodes, setNodes] = useState<Array<Record<string, unknown>>>([]);
  const [sessions, setSessions] = useState<Array<Record<string, unknown>>>([]);
  const [audits, setAudits] = useState<Array<Record<string, unknown>>>([]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${ADMIN_API}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      const errObj = data['error'] as { message?: string } | undefined;
      throw new Error(errObj?.message ?? `Request failed (${res.status})`);
    }
    return data as T;
  }

  async function loadAll() {
    if (!token) return;
    try {
      const [ov, og, pr, nd, ss, au] = await Promise.all([
        apiFetch<{ overview: Overview }>('/v1/admin/overview'),
        apiFetch<{ organizations: Array<Record<string, unknown>> }>('/v1/admin/organizations'),
        apiFetch<{ projects: Array<Record<string, unknown>> }>('/v1/admin/projects'),
        apiFetch<{ nodes: Array<Record<string, unknown>> }>('/v1/admin/nodes'),
        apiFetch<{ sessions: Array<Record<string, unknown>> }>('/v1/admin/sessions'),
        apiFetch<{ auditLogs: Array<Record<string, unknown>> }>('/v1/admin/audit-logs'),
      ]);
      setOverview(ov.overview);
      setOrgs(og.organizations);
      setProjects(pr.projects);
      setNodes(nd.nodes);
      setSessions(ss.sessions);
      setAudits(au.auditLogs);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void loadAll();
  }, [token]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const res = await fetch(`${ADMIN_API}/v1/admin/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: adminEmail, password }),
      });
      const data = (await res.json()) as { accessToken?: string; error?: { message?: string } };
      if (!res.ok || !data.accessToken) {
        throw new Error(data.error?.message ?? 'Login failed');
      }
      sessionStorage.setItem('astitva_admin_token', data.accessToken);
      setToken(data.accessToken);
      setPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function suspendOrg(orgId: string) {
    if (!window.confirm('Confirm suspending this organization? Active API calls will be blocked.')) return;
    await apiFetch(`/v1/admin/organizations/${orgId}/suspend`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true, reason: 'Admin console action' }),
    });
    await loadAll();
  }

  async function reactivateOrg(orgId: string) {
    await apiFetch(`/v1/admin/organizations/${orgId}/reactivate`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await loadAll();
  }

  async function nodeAction(nodeId: string, action: 'enable' | 'disable' | 'drain') {
    if (action !== 'enable' && !window.confirm(`Confirm ${action} on media node ${nodeId}?`)) return;
    await apiFetch(`/v1/admin/nodes/${nodeId}/${action}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await loadAll();
  }

  if (!token) {
    return (
      <div className="login-wrap">
        <form className="login-card" onSubmit={(e) => void handleLogin(e)}>
          <div className="brand">ASTITVA RTC CLOUD — Super Admin</div>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Domain: rtc-admin.astitvainnovation.in
          </div>
          <input
            type="email"
            value={adminEmail}
            onChange={(e) => setAdminEmail(e.target.value)}
            placeholder="Admin Email"
            required
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            required
          />
          {error && <div className="err">{error}</div>}
          <button className="btn primary" type="submit">
            Sign In
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">ASTITVA RTC ADMIN</div>
        {(['overview', 'orgs', 'projects', 'nodes', 'sessions', 'audits'] as Tab[]).map((t) => (
          <button
            key={t}
            className={`nav-btn ${tab === t ? 'active' : ''}`}
            onClick={() => setTab(t)}
          >
            {t.toUpperCase()}
          </button>
        ))}
        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button className="btn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            Theme: {theme}
          </button>
          <button
            className="btn danger"
            onClick={() => {
              sessionStorage.removeItem('astitva_admin_token');
              setToken('');
            }}
          >
            Logout
          </button>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <h2 style={{ margin: 0 }}>{tab.toUpperCase()}</h2>
          <button className="btn" onClick={() => void loadAll()}>
            Refresh
          </button>
        </div>
        {error && <p className="err">{error}</p>}

        {tab === 'overview' && overview && (
          <div className="grid">
            <div className="card"><h3>Organizations</h3><div className="val">{overview.organizationsCount}</div></div>
            <div className="card"><h3>Projects</h3><div className="val">{overview.projectsCount}</div></div>
            <div className="card"><h3>Active Nodes</h3><div className="val">{overview.activeNodes} / {overview.nodesCount}</div></div>
            <div className="card"><h3>SFU Workers</h3><div className="val">{overview.workersCount}</div></div>
            <div className="card"><h3>Active Rooms</h3><div className="val">{overview.activeRooms}</div></div>
            <div className="card"><h3>Participants</h3><div className="val">{overview.activeParticipants}</div></div>
          </div>
        )}

        {tab === 'orgs' && (
          <table>
            <thead><tr><th>Name</th><th>Slug</th><th>Namespace</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              {orgs.map((o) => (
                <tr key={String(o['_id'])}>
                  <td>{String(o['name'])}</td>
                  <td>{String(o['slug'])}</td>
                  <td>{String(o['namespace'])}</td>
                  <td><span className="badge">{String(o['status'])}</span></td>
                  <td>
                    {o['status'] === 'active' ? (
                      <button className="btn danger" onClick={() => void suspendOrg(String(o['_id']))}>Suspend</button>
                    ) : (
                      <button className="btn primary" onClick={() => void reactivateOrg(String(o['_id']))}>Reactivate</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'projects' && (
          <table>
            <thead><tr><th>Name</th><th>App ID</th><th>Env</th><th>Status</th></tr></thead>
            <tbody>
              {projects.map((p) => (
                <tr key={String(p['id'])}>
                  <td>{String(p['name'])}</td>
                  <td><code>{String(p['appId'])}</code></td>
                  <td>{String(p['environment'])}</td>
                  <td><span className="badge">{String(p['status'])}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'nodes' && (
          <table>
            <thead><tr><th>Node ID</th><th>IP</th><th>Status</th><th>Rooms</th><th>CPU %</th><th>Controls</th></tr></thead>
            <tbody>
              {nodes.map((n) => (
                <tr key={String(n['nodeId'])}>
                  <td>{String(n['nodeId'])}</td>
                  <td>{String(n['publicIp'])}</td>
                  <td><span className="badge">{String(n['status'])}</span></td>
                  <td>{String(n['activeRooms'])} / {String(n['maxRooms'])}</td>
                  <td>{String(n['cpuPercent'])}</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <button className="btn" onClick={() => void nodeAction(String(n['nodeId']), 'enable')}>Enable</button>
                    <button className="btn" onClick={() => void nodeAction(String(n['nodeId']), 'drain')}>Drain</button>
                    <button className="btn danger" onClick={() => void nodeAction(String(n['nodeId']), 'disable')}>Disable</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'sessions' && (
          <table>
            <thead><tr><th>Room ID</th><th>Channel</th><th>Node</th><th>Participants</th></tr></thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={String(s['roomId'])}>
                  <td><code>{String(s['roomId'])}</code></td>
                  <td>{String(s['channelName'])}</td>
                  <td>{String(s['nodeId'])}</td>
                  <td>{Array.isArray(s['participants']) ? s['participants'].length : 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'audits' && (
          <table>
            <thead><tr><th>Time</th><th>Action</th><th>Actor</th><th>Target</th></tr></thead>
            <tbody>
              {audits.map((a) => (
                <tr key={String(a['_id'])}>
                  <td>{String(a['createdAt'])}</td>
                  <td><code>{String(a['action'])}</code></td>
                  <td>{String(a['actorType'])}:{String(a['actorId'])}</td>
                  <td>{String(a['targetType'])}:{String(a['targetId'])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>
    </div>
  );
}
