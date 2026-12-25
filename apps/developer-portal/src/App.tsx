import { useEffect, useState } from 'react';

const RTC_API =
  (import.meta as unknown as { env?: Record<string, string> }).env?.['VITE_RTC_API_URL'] ??
  'http://127.0.0.1:3201';

type Tab = 'projects' | 'tokens' | 'audits';

export default function App() {
  const [token, setToken] = useState<string>(() => sessionStorage.getItem('astitva_dev_token') ?? '');
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('dev@astitvainnovation.in');
  const [password, setPassword] = useState('');
  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  const [fullName, setFullName] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('projects');

  const [org, setOrg] = useState<Record<string, unknown> | null>(null);
  const [projects, setProjects] = useState<Array<Record<string, unknown>>>([]);
  const [audits, setAudits] = useState<Array<Record<string, unknown>>>([]);
  const [oneTimeSecret, setOneTimeSecret] = useState('');

  const [newProjName, setNewProjName] = useState('');
  const [newProjEnv, setNewProjEnv] = useState<'development' | 'production'>('development');
  const [tokAppId, setTokAppId] = useState('');
  const [tokChannel, setTokChannel] = useState('test-room');
  const [tokUid, setTokUid] = useState('user-1');
  const [generatedToken, setGeneratedToken] = useState('');

  async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${RTC_API}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
    });
    if (res.status === 204) return {} as T;
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      const errObj = data['error'] as { message?: string } | undefined;
      throw new Error(errObj?.message ?? `Error ${res.status}`);
    }
    return data as T;
  }

  async function loadDashboard() {
    if (!token) return;
    try {
      const [og, pr, au] = await Promise.all([
        apiFetch<{ organization: Record<string, unknown> }>('/v1/orgs/current'),
        apiFetch<{ projects: Array<Record<string, unknown>> }>('/v1/projects'),
        apiFetch<{ auditLogs: Array<Record<string, unknown>> }>('/v1/audit-logs'),
      ]);
      setOrg(og.organization);
      setProjects(pr.projects);
      setAudits(au.auditLogs);
      if (pr.projects[0]?.['appId'] && !tokAppId) {
        setTokAppId(String(pr.projects[0]['appId']));
      }
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void loadDashboard();
  }, [token]);

  async function handleAuth(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const url = authMode === 'login' ? `${RTC_API}/v1/auth/login` : `${RTC_API}/v1/auth/register`;
      const payload =
        authMode === 'login'
          ? { email, password }
          : {
              organizationName: orgName,
              organizationSlug: orgSlug,
              namespace: 'astitva',
              name: fullName,
              email,
              password,
            };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        tokens?: { accessToken: string };
        error?: { message?: string };
      };
      if (!res.ok || !data.tokens?.accessToken) {
        throw new Error(data.error?.message ?? 'Authentication failed');
      }
      sessionStorage.setItem('astitva_dev_token', data.tokens.accessToken);
      setToken(data.tokens.accessToken);
      setPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function createProject(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ name: newProjName, environment: newProjEnv }),
    });
    setNewProjName('');
    await loadDashboard();
  }

  async function generateOrRotateCert(projectId: string, rotate: boolean) {
    const endpoint = rotate ? 'rotate' : 'generate';
    const res = await apiFetch<{ credential: { appCertificate: string; version: number } }>(
      `/v1/projects/${projectId}/credentials/${endpoint}`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    setOneTimeSecret(
      `App Certificate (v${res.credential.version}) — Copy now, shown ONCE: ${res.credential.appCertificate}`,
    );
    await loadDashboard();
  }

  async function generateToken(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch<{ token: string }>('/v1/tokens/rtc', {
      method: 'POST',
      body: JSON.stringify({ appId: tokAppId, channelName: tokChannel, uid: tokUid, role: 'publisher' }),
    });
    setGeneratedToken(res.token);
  }

  if (!token) {
    return (
      <div className="login-wrap">
        <form className="login-card" onSubmit={(e) => void handleAuth(e)}>
          <div className="brand">ASTITVA RTC CLOUD — Developer Console</div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <button type="button" className={`btn ${authMode === 'login' ? 'primary' : ''}`} onClick={() => setAuthMode('login')}>Login</button>
            <button type="button" className={`btn ${authMode === 'register' ? 'primary' : ''}`} onClick={() => setAuthMode('register')}>Register Org</button>
          </div>
          {authMode === 'register' && (
            <>
              <input value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="Organization Name" required />
              <input value={orgSlug} onChange={(e) => setOrgSlug(e.target.value)} placeholder="org-slug" required />
              <input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Your Name" required />
            </>
          )}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" required />
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password (min 10 chars)" required />
          {error && <p className="err">{error}</p>}
          <button className="btn primary" type="submit">{authMode === 'login' ? 'Sign In' : 'Create Organization'}</button>
        </form>
      </div>
    );
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">ASTITVA DEVELOPER</div>
        <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 12 }}>
          Org: {String(org?.['name'] ?? '')}
        </div>
        <button className={`nav-btn ${tab === 'projects' ? 'active' : ''}`} onClick={() => setTab('projects')}>Projects &amp; Credentials</button>
        <button className={`nav-btn ${tab === 'tokens' ? 'active' : ''}`} onClick={() => setTab('tokens')}>RTC Token Generator</button>
        <button className={`nav-btn ${tab === 'audits' ? 'active' : ''}`} onClick={() => setTab('audits')}>Audit Logs</button>
        <button
          className="btn danger"
          style={{ marginTop: 'auto' }}
          onClick={() => {
            sessionStorage.removeItem('astitva_dev_token');
            setToken('');
          }}
        >
          Logout
        </button>
      </aside>

      <main className="main">
        {error && <p className="err">{error}</p>}
        {oneTimeSecret && (
          <div className="secret-banner">
            <strong>{oneTimeSecret}</strong>
            <div><button className="btn" onClick={() => setOneTimeSecret('')}>Dismiss</button></div>
          </div>
        )}

        {tab === 'projects' && (
          <>
            <form className="card" onSubmit={(e) => void createProject(e)}>
              <h3>Create RTC Project</h3>
              <input value={newProjName} onChange={(e) => setNewProjName(e.target.value)} placeholder="Project Name" required />
              <select value={newProjEnv} onChange={(e) => setNewProjEnv(e.target.value as 'development' | 'production')}>
                <option value="development">development</option>
                <option value="production">production</option>
              </select>
              <button className="btn primary" type="submit">Create Project</button>
            </form>

            <table>
              <thead><tr><th>Name</th><th>App ID</th><th>Env</th><th>Cert Version</th><th>Credentials</th></tr></thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={String(p['id'])}>
                    <td>{String(p['name'])}</td>
                    <td><code>{String(p['appId'])}</code></td>
                    <td>{String(p['environment'])}</td>
                    <td>{p['hasActiveCertificate'] ? `v${String(p['certificateVersion'])}` : 'None'}</td>
                    <td>
                      <button
                        className="btn primary"
                        onClick={() => void generateOrRotateCert(String(p['id']), Boolean(p['hasActiveCertificate']))}
                      >
                        {p['hasActiveCertificate'] ? 'Rotate Certificate' : 'Generate Certificate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {tab === 'tokens' && (
          <form className="card" onSubmit={(e) => void generateToken(e)}>
            <h3>Generate Short-Lived RTC Token</h3>
            <input value={tokAppId} onChange={(e) => setTokAppId(e.target.value)} placeholder="App ID (32 hex)" required />
            <input value={tokChannel} onChange={(e) => setTokChannel(e.target.value)} placeholder="Channel Name" required />
            <input value={tokUid} onChange={(e) => setTokUid(e.target.value)} placeholder="UID" required />
            <button className="btn primary" type="submit">Generate RTC Token</button>
            {generatedToken && (
              <div className="secret-banner" style={{ marginTop: 12 }}>
                <code>{generatedToken}</code>
              </div>
            )}
          </form>
        )}

        {tab === 'audits' && (
          <table>
            <thead><tr><th>Time</th><th>Action</th><th>Target</th></tr></thead>
            <tbody>
              {audits.map((a) => (
                <tr key={String(a['_id'])}>
                  <td>{String(a['createdAt'])}</td>
                  <td><code>{String(a['action'])}</code></td>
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
