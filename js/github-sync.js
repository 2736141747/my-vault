/**
 * GitHub Contents API client & local persistence helper for My Vault.
 * Handles UTF-8 safe Base64 encoding/decoding and SHA-based conflict protection.
 */

const CONFIG_KEY = 'my_vault_gh_config_v1';
const TOKEN_KEY = 'my_vault_gh_token_v1';
const LOCAL_DRAFT_KEY = 'my_vault_local_draft_v1';

const FALLBACK_DEFAULTS = {
  owner: '2736141747',
  repo: 'my-vault',
  branch: 'main',
  path: 'data/vault.json',
  sessionOnly: false,
};

export function detectDefaultConfig() {
  const defaults = { ...FALLBACK_DEFAULTS };
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
    const owner = window.location.hostname.split('.')[0];
    const firstSeg = window.location.pathname.split('/').filter(Boolean)[0];
    if (owner) defaults.owner = owner;
    if (firstSeg) defaults.repo = firstSeg;
  }
  return defaults;
}

export function loadConfig() {
  const defaults = detectDefaultConfig();
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      owner: String(parsed.owner || defaults.owner).trim(),
      repo: String(parsed.repo || defaults.repo).trim(),
      branch: String(parsed.branch || defaults.branch).trim(),
      path: String(parsed.path || defaults.path).trim().replace(/^\/+/, ''),
      sessionOnly: Boolean(parsed.sessionOnly),
    };
  } catch {
    return defaults;
  }
}

export function saveConfig(cfg) {
  const clean = {
    owner: String(cfg.owner || '').trim(),
    repo: String(cfg.repo || '').trim(),
    branch: String(cfg.branch || 'main').trim(),
    path: String(cfg.path || 'data/vault.json').trim().replace(/^\/+/, ''),
    sessionOnly: Boolean(cfg.sessionOnly),
  };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export function loadToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function saveToken(token, sessionOnly = false) {
  const clean = String(token || '').trim();
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  if (!clean) return;
  if (sessionOnly) {
    sessionStorage.setItem(TOKEN_KEY, clean);
  } else {
    localStorage.setItem(TOKEN_KEY, clean);
  }
}

export function clearToken() {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
}

export function loadLocalDraft() {
  try {
    const raw = localStorage.getItem(LOCAL_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveLocalDraft(vaultData) {
  localStorage.setItem(LOCAL_DRAFT_KEY, JSON.stringify(vaultData));
}

export function clearLocalDraft() {
  localStorage.removeItem(LOCAL_DRAFT_KEY);
}

export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUtf8(base64) {
  const normalized = String(base64 || '').replace(/\s+/g, '');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function buildContentsUrl(cfg, includeRef = true) {
  const encodedPath = cfg.path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const base = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodedPath}`;
  return includeRef ? `${base}?ref=${encodeURIComponent(cfg.branch)}` : base;
}

function buildHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function formatApiError(status, message) {
  if (status === 401) return 'Token 无效或已过期，请检查后重新配置。';
  if (status === 403) return '权限不足：请确保该 Token 拥有本仓库 Contents 的 Read and write 权限。';
  if (status === 404) return '未找到目标仓库或数据文件，请核对仓库名、分支和文件路径。';
  if (status === 409) return '远端文件已被其他设备更新（版本冲突），请先点击「刷新」拉取最新数据。';
  return message ? `GitHub API 错误 (${status})：${message}` : `GitHub API 请求失败 (${status})`;
}

export async function fetchVaultStatic(path = 'data/vault.json', bustCache = false) {
  const cleanPath = String(path || 'data/vault.json').replace(/^\/+/, '');
  const url = bustCache ? `./${cleanPath}?t=${Date.now()}` : `./${cleanPath}`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`无法加载数据文件 (${res.status})`);
  }
  const data = await res.json();
  return normalizeVault(data);
}

export async function fetchVaultFromGitHub(cfg, token) {
  const url = buildContentsUrl(cfg, true);
  const res = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(token),
    cache: 'no-store',
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const err = new Error(formatApiError(res.status, errBody.message));
    err.status = res.status;
    throw err;
  }

  const payload = await res.json();
  const decodedText = base64ToUtf8(payload.content);
  const data = normalizeVault(JSON.parse(decodedText));
  return { data, sha: payload.sha };
}

export async function verifyGitHubConfig(cfg, token) {
  const repoUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
  const res = await fetch(repoUrl, {
    method: 'GET',
    headers: buildHeaders(token),
    cache: 'no-store',
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(formatApiError(res.status, errBody.message));
  }

  const repoInfo = await res.json();
  if (token && repoInfo.permissions && repoInfo.permissions.push === false) {
    throw new Error('该 Token 对此仓库仅有只读权限，请开启 Contents: Read and write。');
  }

  // Also test reading the target file (404 is allowed since first save will create it)
  try {
    const result = await fetchVaultFromGitHub(cfg, token);
    return { exists: true, sha: result.sha, data: result.data, isPrivate: Boolean(repoInfo.private) };
  } catch (err) {
    if (err.status === 404) {
      return { exists: false, sha: null, data: null, isPrivate: Boolean(repoInfo.private) };
    }
    throw err;
  }
}

export async function saveVaultToGitHub(cfg, token, vaultData, currentSha, commitMessage) {
  if (!token) {
    throw new Error('未配置 GitHub Token');
  }

  let sha = currentSha;
  if (!sha) {
    try {
      const latest = await fetchVaultFromGitHub(cfg, token);
      sha = latest.sha;
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }

  const serialized = `${JSON.stringify(normalizeVault(vaultData), null, 2)}\n`;
  const body = {
    message: commitMessage || `vault: 更新资料 (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`,
    content: utf8ToBase64(serialized),
    branch: cfg.branch,
  };
  if (sha) {
    body.sha = sha;
  }

  const res = await fetch(buildContentsUrl(cfg, false), {
    method: 'PUT',
    headers: {
      ...buildHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const err = new Error(formatApiError(res.status, errBody.message));
    err.status = res.status;
    throw err;
  }

  const payload = await res.json();
  return {
    sha: payload.content?.sha || null,
    commitUrl: payload.commit?.html_url || null,
  };
}

export function normalizeVault(raw) {
  const items = Array.isArray(raw?.items) ? raw.items.map(normalizeItem).filter(Boolean) : [];
  return {
    schemaVersion: 1,
    vaultTitle: typeof raw?.vaultTitle === 'string' && raw.vaultTitle.trim() ? raw.vaultTitle.trim() : 'My Vault',
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    items,
  };
}

export function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const validTypes = new Set(['note', 'link', 'record']);
  const now = new Date().toISOString();
  const type = validTypes.has(raw.type) ? raw.type : 'note';
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => String(t).trim()).filter(Boolean))]
    : [];
  const fields = Array.isArray(raw.fields)
    ? raw.fields
        .map((f) => ({
          key: String(f?.key ?? '').trim(),
          value: String(f?.value ?? '').trim(),
        }))
        .filter((f) => f.key || f.value)
    : [];

  return {
    id: String(raw.id || generateId()),
    type,
    title: String(raw.title || '未命名资料').trim(),
    summary: String(raw.summary || '').trim(),
    content: String(raw.content || ''),
    url: String(raw.url || '').trim(),
    fields,
    tags,
    pinned: Boolean(raw.pinned),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
  };
}

export function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return `item-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
