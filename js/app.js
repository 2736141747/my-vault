import { escapeHtml, isSafeUrl, renderMarkdown, stripMarkdown } from './markdown.js';
import { createLiveSocketController, shouldAutoOpenSocketView } from './live-socket.js';
import {
  clearLocalDraft,
  clearToken,
  fetchVaultFromGitHub,
  fetchVaultStatic,
  generateId,
  loadConfig,
  loadLocalDraft,
  loadToken,
  normalizeItem,
  normalizeVault,
  saveConfig,
  saveLocalDraft,
  saveToken,
  saveVaultToGitHub,
  verifyGitHubConfig,
} from './github-sync.js';

const THEME_KEY = 'my_vault_theme_v1';
const LAYOUT_KEY = 'my_vault_layout_v1';

const TYPE_META = {
  note: { label: '笔记', badgeClass: 'is-note' },
  link: { label: '书签', badgeClass: 'is-link' },
  record: { label: '条目', badgeClass: 'is-record' },
};

const VIEW_LABELS = {
  all: '全部资料',
  pinned: '置顶收藏',
  note: '笔记文档',
  link: '网址书签',
  record: '结构化条目',
};

const state = {
  config: loadConfig(),
  token: loadToken(),
  vault: normalizeVault({ items: [] }),
  remoteSha: null,
  hasUnsyncedChanges: false,
  isSyncing: false,
  activeView: 'all',
  activeTag: null,
  searchQuery: '',
  sortBy: 'updated-desc',
  layout: localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid',
  viewingItemId: null,
  pendingConfirmAction: null,
};

let liveSocket = null;

const els = {
  sidebar: document.getElementById('sidebar'),
  sidebarBackdrop: document.getElementById('sidebar-backdrop'),
  sidebarOpenBtn: document.getElementById('sidebar-open-btn'),
  sidebarCloseBtn: document.getElementById('sidebar-close-btn'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  newItemBtn: document.getElementById('new-item-btn'),
  viewNavList: document.getElementById('view-nav-list'),
  tagList: document.getElementById('tag-list'),
  clearTagBtn: document.getElementById('clear-tag-btn'),
  syncDot: document.getElementById('sync-dot'),
  syncStatusLabel: document.getElementById('sync-status-label'),
  syncRepoLabel: document.getElementById('sync-repo-label'),
  openSettingsBtn: document.getElementById('open-settings-btn'),
  pullNowBtn: document.getElementById('pull-now-btn'),

  searchInput: document.getElementById('search-input'),
  sortSelect: document.getElementById('sort-select'),
  layoutGridBtn: document.getElementById('layout-grid-btn'),
  layoutListBtn: document.getElementById('layout-list-btn'),
  dataToolsBtn: document.getElementById('data-tools-btn'),

  unsyncedBanner: document.getElementById('unsynced-banner'),
  unsyncedBannerDetail: document.getElementById('unsynced-banner-detail'),
  bannerSyncBtn: document.getElementById('banner-sync-btn'),
  bannerDiscardBtn: document.getElementById('banner-discard-btn'),

  vaultWorkspace: document.getElementById('vault-workspace'),
  socketWorkspace: document.getElementById('socket-workspace'),

  viewHeading: document.getElementById('view-heading'),
  resultCount: document.getElementById('result-count'),
  activeFilters: document.getElementById('active-filters'),
  itemsContainer: document.getElementById('items-container'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDesc: document.getElementById('empty-desc'),
  emptyCreateBtn: document.getElementById('empty-create-btn'),
  emptyResetBtn: document.getElementById('empty-reset-btn'),

  detailDialog: document.getElementById('detail-dialog'),
  detailTypeBadge: document.getElementById('detail-type-badge'),
  detailPinBadge: document.getElementById('detail-pin-badge'),
  detailRelayBtn: document.getElementById('detail-relay-btn'),
  detailPinBtn: document.getElementById('detail-pin-btn'),
  detailEditBtn: document.getElementById('detail-edit-btn'),
  detailDeleteBtn: document.getElementById('detail-delete-btn'),
  detailTitle: document.getElementById('detail-title'),
  detailSummary: document.getElementById('detail-summary'),
  detailUrlBox: document.getElementById('detail-url-box'),
  detailUrlLink: document.getElementById('detail-url-link'),
  detailCopyUrlBtn: document.getElementById('detail-copy-url-btn'),
  detailFieldsWrap: document.getElementById('detail-fields-wrap'),
  detailFieldsList: document.getElementById('detail-fields-list'),
  detailContentWrap: document.getElementById('detail-content-wrap'),
  detailContent: document.getElementById('detail-content'),
  detailTags: document.getElementById('detail-tags'),
  detailTimestamps: document.getElementById('detail-timestamps'),

  editorDialog: document.getElementById('editor-dialog'),
  editorForm: document.getElementById('editor-form'),
  editorHeading: document.getElementById('editor-heading'),
  itemId: document.getElementById('item-id'),
  itemPinned: document.getElementById('item-pinned'),
  itemTitle: document.getElementById('item-title'),
  itemSummary: document.getElementById('item-summary'),
  itemUrl: document.getElementById('item-url'),
  urlFieldGroup: document.getElementById('url-field-group'),
  fieldsEditorGroup: document.getElementById('fields-editor-group'),
  kvRows: document.getElementById('kv-rows'),
  addKvBtn: document.getElementById('add-kv-btn'),
  itemContent: document.getElementById('item-content'),
  itemTags: document.getElementById('item-tags'),
  editorSaveHint: document.getElementById('editor-save-hint'),
  editorSubmitBtn: document.getElementById('editor-submit-btn'),

  settingsDialog: document.getElementById('settings-dialog'),
  settingsForm: document.getElementById('settings-form'),
  cfgOwner: document.getElementById('cfg-owner'),
  cfgRepo: document.getElementById('cfg-repo'),
  cfgBranch: document.getElementById('cfg-branch'),
  cfgPath: document.getElementById('cfg-path'),
  cfgToken: document.getElementById('cfg-token'),
  cfgSessionOnly: document.getElementById('cfg-session-only'),
  settingsTestResult: document.getElementById('settings-test-result'),
  clearTokenBtn: document.getElementById('clear-token-btn'),
  settingsSaveBtn: document.getElementById('settings-save-btn'),

  dataDialog: document.getElementById('data-dialog'),
  exportJsonBtn: document.getElementById('export-json-btn'),
  exportCsvBtn: document.getElementById('export-csv-btn'),
  copyJsonBtn: document.getElementById('copy-json-btn'),
  importFileInput: document.getElementById('import-file-input'),
  runImportBtn: document.getElementById('run-import-btn'),

  confirmDialog: document.getElementById('confirm-dialog'),
  confirmHeading: document.getElementById('confirm-heading'),
  confirmMessage: document.getElementById('confirm-message'),
  confirmOkBtn: document.getElementById('confirm-ok-btn'),

  toastRegion: document.getElementById('toast-region'),
};

/* =========================================================
   Initialization
   ========================================================= */

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = saved || (prefersDark ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem(THEME_KEY, next);
}

async function saveRelayMessageToVault(msg) {
  const rawText = String(msg.text || '').trim();
  const safeHref = isSafeUrl(msg.url) ? msg.url.trim() : isSafeUrl(rawText) ? rawText : '';
  const isPureLink = Boolean(safeHref && rawText === safeHref && !msg.title);
  const firstLine = rawText.split('\n')[0].trim().slice(0, 48);
  const title = msg.title || (isPureLink ? safeHref : firstLine || '实时传话筒消息');
  const now = new Date().toISOString();

  const item = normalizeItem({
    id: generateId(),
    type: safeHref ? 'link' : 'note',
    title,
    summary: `来自实时传话筒（${msg.sender || '设备'}）`,
    url: safeHref,
    content: isPureLink ? '' : rawText,
    fields: [],
    tags: ['实时传话筒'],
    pinned: false,
    createdAt: now,
    updatedAt: now,
  });

  state.vault.items.unshift(item);
  await persistVault(`vault: 收藏传话筒消息「${item.title}」`);
}

async function init() {
  initTheme();
  applyLayoutButtons();
  if (shouldAutoOpenSocketView()) {
    state.activeView = 'socket';
  }
  liveSocket = createLiveSocketController({
    repoNamespace: `${state.config.owner}/${state.config.repo}`,
    onSaveToVault: saveRelayMessageToVault,
    onToast: showToast,
    onConnectionChange: (connected) => {
      els.detailRelayBtn.hidden = !connected;
    },
    isSocketViewActive: () => state.activeView === 'socket',
  });
  bindEvents();
  updateSyncUi();
  await loadInitialData();
}

async function loadInitialData(forceRemote = false) {
  setSyncing(true);
  try {
    const localDraft = !forceRemote ? loadLocalDraft() : null;

    if (state.token) {
      const { data, sha } = await fetchVaultFromGitHub(state.config, state.token);
      state.remoteSha = sha;
      if (localDraft && !forceRemote) {
        state.vault = normalizeVault(localDraft);
        state.hasUnsyncedChanges = true;
      } else {
        state.vault = data;
        state.hasUnsyncedChanges = false;
        clearLocalDraft();
      }
    } else {
      const staticData = await fetchVaultStatic(state.config.path, forceRemote);
      if (localDraft && !forceRemote) {
        state.vault = normalizeVault(localDraft);
        state.hasUnsyncedChanges = true;
      } else {
        state.vault = staticData;
        state.hasUnsyncedChanges = false;
        clearLocalDraft();
      }
    }
  } catch (err) {
    const fallbackDraft = loadLocalDraft();
    if (fallbackDraft) {
      state.vault = normalizeVault(fallbackDraft);
      state.hasUnsyncedChanges = true;
    }
    showToast(err.message || '加载资料失败', 'error');
  } finally {
    setSyncing(false);
    renderAll();
  }
}

/* =========================================================
   Persistence & GitHub Sync
   ========================================================= */

async function persistVault(commitMessage) {
  state.vault.updatedAt = new Date().toISOString();

  if (!state.token) {
    saveLocalDraft(state.vault);
    state.hasUnsyncedChanges = true;
    updateSyncUi();
    renderAll();
    showToast('已保存到浏览器本地（配置 GitHub Token 后可同步到仓库）');
    return true;
  }

  setSyncing(true);
  try {
    const result = await saveVaultToGitHub(
      state.config,
      state.token,
      state.vault,
      state.remoteSha,
      commitMessage
    );
    state.remoteSha = result.sha;
    state.hasUnsyncedChanges = false;
    clearLocalDraft();
    showToast('已同步保存到 GitHub 仓库', 'success');
    return true;
  } catch (err) {
    saveLocalDraft(state.vault);
    state.hasUnsyncedChanges = true;
    showToast(err.message || '同步失败，修改已暂存在本地', 'error');
    return false;
  } finally {
    setSyncing(false);
    renderAll();
  }
}

function setSyncing(flag) {
  state.isSyncing = flag;
  els.pullNowBtn.disabled = flag;
  els.bannerSyncBtn.disabled = flag;
  updateSyncUi();
}

function updateSyncUi() {
  els.syncRepoLabel.textContent = `${state.config.owner}/${state.config.repo}`;
  els.syncDot.className = 'sync-dot';

  if (state.isSyncing) {
    els.syncDot.classList.add('is-syncing');
    els.syncStatusLabel.textContent = '正在与 GitHub 同步…';
  } else if (state.token && !state.hasUnsyncedChanges) {
    els.syncDot.classList.add('is-synced');
    els.syncStatusLabel.textContent = '已连接 GitHub（实时同步）';
  } else if (state.hasUnsyncedChanges) {
    els.syncDot.classList.add('is-local');
    els.syncStatusLabel.textContent = state.token ? '有待同步变更' : '本地暂存模式';
  } else {
    els.syncDot.classList.add('is-readonly');
    els.syncStatusLabel.textContent = '只读浏览（未配置 Token）';
  }

  els.unsyncedBanner.hidden = !state.hasUnsyncedChanges;
  if (state.hasUnsyncedChanges) {
    els.unsyncedBannerDetail.textContent = state.token
      ? '检测到本地未提交的变更，点击右侧按钮立即同步到 GitHub 仓库。'
      : '当前修改仅保存在此浏览器本地。点击右侧配置 GitHub Token 后即可提交保存到仓库。';
  }
}

/* =========================================================
   Rendering
   ========================================================= */

function renderAll() {
  const isSocketView = state.activeView === 'socket';
  document.body.classList.toggle('is-socket-view', isSocketView);
  els.vaultWorkspace.hidden = isSocketView;
  els.socketWorkspace.hidden = !isSocketView;
  updateSyncUi();
  renderCounts();
  renderTags();
  if (!isSocketView) {
    renderItems();
  }
}

function renderCounts() {
  const items = state.vault.items;
  const counts = {
    all: items.length,
    pinned: items.filter((it) => it.pinned).length,
    note: items.filter((it) => it.type === 'note').length,
    link: items.filter((it) => it.type === 'link').length,
    record: items.filter((it) => it.type === 'record').length,
  };

  for (const [key, value] of Object.entries(counts)) {
    const el = els.viewNavList.querySelector(`[data-count="${key}"]`);
    if (el) el.textContent = String(value);
  }

  els.viewNavList.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.view === state.activeView);
  });
}

function renderTags() {
  const tagMap = new Map();
  for (const item of state.vault.items) {
    for (const tag of item.tags) {
      tagMap.set(tag, (tagMap.get(tag) || 0) + 1);
    }
  }

  const sorted = [...tagMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  els.clearTagBtn.hidden = !state.activeTag;

  if (sorted.length === 0) {
    els.tagList.innerHTML = '<p class="tag-empty-hint">暂无标签</p>';
    return;
  }

  els.tagList.innerHTML = sorted
    .map(([tag, count]) => {
      const activeClass = state.activeTag === tag ? ' is-active' : '';
      return `<button class="tag-pill${activeClass}" type="button" data-tag="${escapeHtml(tag)}">
        <span>#${escapeHtml(tag)}</span>
        <span class="tag-pill-count">${count}</span>
      </button>`;
    })
    .join('');
}

function getFilteredItems() {
  const query = state.searchQuery.trim().toLowerCase();

  let list = state.vault.items.filter((item) => {
    if (state.activeView === 'pinned' && !item.pinned) return false;
    if (['note', 'link', 'record'].includes(state.activeView) && item.type !== state.activeView) {
      return false;
    }
    if (state.activeTag && !item.tags.includes(state.activeTag)) return false;

    if (query) {
      const haystack = [
        item.title,
        item.summary,
        item.content,
        item.url,
        ...item.tags,
        ...item.fields.flatMap((f) => [f.key, f.value]),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  list = [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (state.sortBy === 'created-desc') {
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    }
    if (state.sortBy === 'title-asc') {
      return a.title.localeCompare(b.title, 'zh-CN');
    }
    return (b.updatedAt || '').localeCompare(a.updatedAt || '');
  });

  return list;
}

function renderActiveFilters() {
  const chips = [];
  if (state.activeTag) {
    chips.push(
      `<span class="filter-chip">标签: #${escapeHtml(state.activeTag)} <button type="button" data-remove-filter="tag" aria-label="清除标签筛选">×</button></span>`
    );
  }
  if (state.searchQuery.trim()) {
    chips.push(
      `<span class="filter-chip">搜索: “${escapeHtml(state.searchQuery.trim())}” <button type="button" data-remove-filter="search" aria-label="清除搜索条件">×</button></span>`
    );
  }

  els.activeFilters.innerHTML = chips.join('');
  els.activeFilters.hidden = chips.length === 0;
}

function renderItems() {
  const items = getFilteredItems();
  els.viewHeading.textContent = VIEW_LABELS[state.activeView] || '全部资料';
  els.resultCount.textContent = `${items.length} 条`;
  renderActiveFilters();

  els.itemsContainer.className = state.layout === 'list' ? 'items-list' : 'items-grid';

  if (items.length === 0) {
    els.itemsContainer.innerHTML = '';
    els.emptyState.hidden = false;
    const hasFilters = Boolean(state.activeTag || state.searchQuery.trim() || state.activeView !== 'all');
    els.emptyTitle.textContent = hasFilters ? '没有匹配的资料' : '资料库还是空的';
    els.emptyDesc.textContent = hasFilters
      ? '试试更换关键词，或清除当前的视图与标签筛选。'
      : '点击下方按钮创建你的第一条笔记、书签或结构化资料。';
    els.emptyResetBtn.hidden = !hasFilters;
    return;
  }

  els.emptyState.hidden = true;
  els.itemsContainer.innerHTML = items.map((item, idx) => renderItemCard(item, idx)).join('');
}

function renderItemCard(item, index = 0) {
  const meta = TYPE_META[item.type] || TYPE_META.note;
  const excerpt = item.summary || stripMarkdown(item.content);
  const safeHref = isSafeUrl(item.url) ? item.url : '';

  let domainHtml = '';
  if (safeHref) {
    let hostLabel = safeHref;
    try {
      const parsed = new URL(safeHref);
      hostLabel = `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`;
    } catch {
      // keep raw
    }
    domainHtml = `<a class="item-domain" href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" data-stop-card-open>
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
      <span>${escapeHtml(hostLabel)}</span>
    </a>`;
  }

  let kvHtml = '';
  if (item.fields.length > 0) {
    const previewFields = item.fields.slice(0, 3);
    kvHtml = `<div class="item-kv-preview">
      ${previewFields
        .map(
          (f) => `<div class="item-kv-line">
            <span class="item-kv-key">${escapeHtml(f.key || '字段')}</span>
            <span class="item-kv-val">${escapeHtml(f.value)}</span>
          </div>`
        )
        .join('')}
    </div>`;
  }

  const tagsHtml = item.tags
    .slice(0, 4)
    .map((t) => `<span class="card-tag">#${escapeHtml(t)}</span>`)
    .join('');

  return `<article class="item-card" style="--stagger:${index}" tabindex="0" role="button" data-open-item="${escapeHtml(item.id)}" aria-label="查看 ${escapeHtml(item.title)}">
    <div class="item-card-top">
      <div class="item-card-meta">
        <span class="meta-kind">${meta.label}</span>
        ${item.pinned ? '<span class="meta-dot" aria-hidden="true">·</span><span class="meta-pinned">已置顶</span>' : ''}
      </div>
      <div class="item-card-actions" data-stop-card-open>
        <button class="icon-btn" type="button" data-quick-pin="${escapeHtml(item.id)}" title="${item.pinned ? '取消置顶' : '置顶'}" aria-label="${item.pinned ? '取消置顶' : '置顶'}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="${item.pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
        </button>
        <button class="icon-btn" type="button" data-quick-edit="${escapeHtml(item.id)}" title="编辑" aria-label="编辑">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/></svg>
        </button>
      </div>
    </div>

    <h3 class="item-card-title">${escapeHtml(item.title)}</h3>
    ${domainHtml}
    ${excerpt ? `<p class="item-card-excerpt">${escapeHtml(excerpt)}</p>` : ''}
    ${kvHtml}

    <div class="item-card-footer">
      <div class="card-tags">${tagsHtml}</div>
      <time class="item-time" datetime="${escapeHtml(item.updatedAt)}" title="${escapeHtml(formatExactDate(item.updatedAt))}">${escapeHtml(formatRelativeDate(item.updatedAt))}</time>
    </div>
  </article>`;
}

/* =========================================================
   Detail, Editor, Settings & Data Dialogs
   ========================================================= */

function openDetailDialog(itemId) {
  const item = state.vault.items.find((it) => it.id === itemId);
  if (!item) return;
  state.viewingItemId = item.id;

  const meta = TYPE_META[item.type] || TYPE_META.note;
  els.detailTypeBadge.textContent = meta.label;
  els.detailPinBadge.hidden = !item.pinned;
  els.detailPinBtn.textContent = item.pinned ? '取消置顶' : '置顶';

  els.detailTitle.textContent = item.title;
  els.detailSummary.textContent = item.summary;
  els.detailSummary.hidden = !item.summary;

  if (isSafeUrl(item.url)) {
    els.detailUrlBox.hidden = false;
    els.detailUrlLink.href = item.url;
    els.detailUrlLink.textContent = item.url;
  } else {
    els.detailUrlBox.hidden = true;
    els.detailUrlLink.href = '#';
    els.detailUrlLink.textContent = '';
  }

  if (item.fields.length > 0) {
    els.detailFieldsWrap.hidden = false;
    els.detailFieldsList.innerHTML = item.fields
      .map(
        (field, idx) => `<div class="detail-field-row">
          <dt>${escapeHtml(field.key || '字段')}</dt>
          <dd>${escapeHtml(field.value)}</dd>
          <button class="btn btn-ghost btn-xs" type="button" data-copy-field="${idx}">复制</button>
        </div>`
      )
      .join('');
  } else {
    els.detailFieldsWrap.hidden = true;
    els.detailFieldsList.innerHTML = '';
  }

  if (item.content.trim()) {
    els.detailContentWrap.hidden = false;
    els.detailContent.innerHTML = renderMarkdown(item.content);
  } else {
    els.detailContentWrap.hidden = true;
    els.detailContent.innerHTML = '';
  }

  els.detailTags.innerHTML = item.tags.map((t) => `<span class="card-tag">#${escapeHtml(t)}</span>`).join('');
  els.detailTimestamps.textContent = `创建于 ${formatExactDate(item.createdAt)} · 更新于 ${formatExactDate(item.updatedAt)}`;

  els.detailDialog.showModal();
}

function openEditorDialog(itemId = null) {
  const item = itemId ? state.vault.items.find((it) => it.id === itemId) : null;
  els.editorHeading.textContent = item ? '编辑资料' : '新建资料';
  els.itemId.value = item ? item.id : '';

  const defaultType =
    item?.type || (['note', 'link', 'record'].includes(state.activeView) ? state.activeView : 'note');
  const radio = els.editorForm.querySelector(`input[name="itemType"][value="${defaultType}"]`);
  if (radio) radio.checked = true;

  els.itemPinned.checked = Boolean(item?.pinned);
  els.itemTitle.value = item?.title || '';
  els.itemSummary.value = item?.summary || '';
  els.itemUrl.value = item?.url || '';
  els.itemContent.value = item?.content || '';
  els.itemTags.value = item ? item.tags.join(', ') : state.activeTag || '';

  els.kvRows.innerHTML = '';
  const initialFields = item?.fields?.length ? item.fields : defaultType === 'record' ? [{ key: '', value: '' }] : [];
  initialFields.forEach((f) => appendKvRow(f.key, f.value));

  syncEditorTypeUi();
  els.editorSaveHint.textContent = state.token
    ? `保存后将自动提交到 ${state.config.owner}/${state.config.repo}`
    : '未连接 GitHub Token：将先保存到本地浏览器';

  els.editorDialog.showModal();
  els.itemTitle.focus();
}

function syncEditorTypeUi() {
  const selectedType = els.editorForm.querySelector('input[name="itemType"]:checked')?.value || 'note';
  const urlLabel = els.urlFieldGroup.querySelector('label');
  if (urlLabel) {
    urlLabel.innerHTML =
      selectedType === 'link'
        ? '网址 URL <span class="required-mark">*</span>'
        : '关联链接（可选）';
  }
  els.itemUrl.required = selectedType === 'link';

  if (selectedType === 'record' && els.kvRows.children.length === 0) {
    appendKvRow('', '');
  }
}

function appendKvRow(key = '', value = '') {
  const row = document.createElement('div');
  row.className = 'kv-row';
  row.innerHTML = `
    <input class="text-input kv-key" type="text" placeholder="属性名（如：作者 / 端口）" value="${escapeHtml(key)}" />
    <input class="text-input kv-val" type="text" placeholder="属性值" value="${escapeHtml(value)}" />
    <button class="icon-btn kv-remove-btn" type="button" aria-label="移除该字段" title="移除">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
    </button>
  `;
  els.kvRows.appendChild(row);
}

async function handleEditorSubmit(event) {
  event.preventDefault();

  const title = els.itemTitle.value.trim();
  const type = els.editorForm.querySelector('input[name="itemType"]:checked')?.value || 'note';
  const url = els.itemUrl.value.trim();

  if (!title) {
    els.itemTitle.focus();
    showToast('请填写标题', 'error');
    return;
  }

  if (type === 'link' && !url) {
    els.itemUrl.focus();
    showToast('书签类型请填写有效的 http(s) 网址', 'error');
    return;
  }

  if (url && !isSafeUrl(url)) {
    els.itemUrl.focus();
    showToast('链接必须以 http:// 或 https:// 开头', 'error');
    return;
  }

  const fields = [...els.kvRows.querySelectorAll('.kv-row')]
    .map((row) => ({
      key: row.querySelector('.kv-key')?.value.trim() || '',
      value: row.querySelector('.kv-val')?.value.trim() || '',
    }))
    .filter((f) => f.key || f.value);

  const tags = [
    ...new Set(
      els.itemTags.value
        .split(/[,，\s]+/)
        .map((t) => t.replace(/^#/, '').trim())
        .filter(Boolean)
    ),
  ];

  const existingId = els.itemId.value.trim();
  const now = new Date().toISOString();

  let commitMessage = `vault: 添加「${title}」`;
  if (existingId) {
    const idx = state.vault.items.findIndex((it) => it.id === existingId);
    if (idx !== -1) {
      state.vault.items[idx] = normalizeItem({
        ...state.vault.items[idx],
        type,
        title,
        summary: els.itemSummary.value.trim(),
        url,
        fields,
        content: els.itemContent.value,
        tags,
        pinned: els.itemPinned.checked,
        updatedAt: now,
      });
      commitMessage = `vault: 更新「${title}」`;
    }
  } else {
    const newItem = normalizeItem({
      id: generateId(),
      type,
      title,
      summary: els.itemSummary.value.trim(),
      url,
      fields,
      content: els.itemContent.value,
      tags,
      pinned: els.itemPinned.checked,
      createdAt: now,
      updatedAt: now,
    });
    state.vault.items.unshift(newItem);
  }

  els.editorSubmitBtn.disabled = true;
  try {
    els.editorDialog.close();
    await persistVault(commitMessage);
  } finally {
    els.editorSubmitBtn.disabled = false;
  }
}

async function togglePinItem(itemId) {
  const item = state.vault.items.find((it) => it.id === itemId);
  if (!item) return;
  item.pinned = !item.pinned;
  item.updatedAt = new Date().toISOString();

  if (els.detailDialog.open && state.viewingItemId === itemId) {
    els.detailPinBadge.hidden = !item.pinned;
    els.detailPinBtn.textContent = item.pinned ? '取消置顶' : '置顶';
  }

  await persistVault(`vault: ${item.pinned ? '置顶' : '取消置顶'}「${item.title}」`);
}

function promptDeleteItem(itemId) {
  const item = state.vault.items.find((it) => it.id === itemId);
  if (!item) return;
  els.confirmHeading.textContent = '确认删除资料';
  els.confirmMessage.textContent = `确定要删除「${item.title}」吗？${state.token ? '删除后将同步提交到 GitHub 仓库。' : ''}`;
  els.confirmOkBtn.textContent = '确认删除';
  state.pendingConfirmAction = async () => {
    state.vault.items = state.vault.items.filter((it) => it.id !== itemId);
    if (els.detailDialog.open) els.detailDialog.close();
    await persistVault(`vault: 删除「${item.title}」`);
  };
  els.confirmDialog.showModal();
}

function openSettingsDialog() {
  els.cfgOwner.value = state.config.owner;
  els.cfgRepo.value = state.config.repo;
  els.cfgBranch.value = state.config.branch;
  els.cfgPath.value = state.config.path;
  els.cfgToken.value = state.token;
  els.cfgSessionOnly.checked = Boolean(state.config.sessionOnly);
  els.settingsTestResult.hidden = true;
  els.settingsDialog.showModal();
}

async function handleSettingsSubmit(event) {
  event.preventDefault();
  const nextConfig = {
    owner: els.cfgOwner.value.trim(),
    repo: els.cfgRepo.value.trim(),
    branch: els.cfgBranch.value.trim() || 'main',
    path: els.cfgPath.value.trim().replace(/^\/+/, '') || 'data/vault.json',
    sessionOnly: els.cfgSessionOnly.checked,
  };
  const nextToken = els.cfgToken.value.trim();

  if (!nextConfig.owner || !nextConfig.repo) {
    showSettingsFeedback('请填写完整的仓库所有者和仓库名称。', 'error');
    return;
  }

  els.settingsSaveBtn.disabled = true;
  showSettingsFeedback('正在验证仓库连接与权限…', 'success');

  try {
    if (nextToken) {
      const check = await verifyGitHubConfig(nextConfig, nextToken);
      state.config = saveConfig(nextConfig);
      saveToken(nextToken, nextConfig.sessionOnly);
      state.token = nextToken;
      state.remoteSha = check.sha;

      if (state.hasUnsyncedChanges) {
        showSettingsFeedback('验证通过！正在将本地变更同步到 GitHub…', 'success');
        const synced = await persistVault('vault: 同步本地资料变更');
        if (synced) els.settingsDialog.close();
      } else {
        if (check.data) state.vault = check.data;
        renderAll();
        showToast('GitHub 连接成功，已开启自动同步', 'success');
        els.settingsDialog.close();
      }
    } else {
      state.config = saveConfig(nextConfig);
      clearToken();
      state.token = '';
      state.remoteSha = null;
      updateSyncUi();
      showToast('已保存仓库配置（当前为只读/本地模式）');
      els.settingsDialog.close();
    }
  } catch (err) {
    showSettingsFeedback(err.message || '连接验证失败', 'error');
  } finally {
    els.settingsSaveBtn.disabled = false;
  }
}

function showSettingsFeedback(message, kind) {
  els.settingsTestResult.textContent = message;
  els.settingsTestResult.className = `status-feedback is-${kind}`;
  els.settingsTestResult.hidden = false;
}

/* =========================================================
   Export / Import
   ========================================================= */

function downloadBlob(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function exportJson() {
  const text = `${JSON.stringify(normalizeVault(state.vault), null, 2)}\n`;
  downloadBlob(text, `vault-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json;charset=utf-8');
  showToast('已导出 JSON 备份', 'success');
}

function csvCell(val) {
  const str = String(val ?? '');
  return /[",\r\n]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
}

function exportCsv() {
  const headers = ['ID', '类型', '标题', '简介', '链接', '标签', '置顶', '结构化字段', '正文', '创建时间', '更新时间'];
  const rows = state.vault.items.map((it) => [
    it.id,
    TYPE_META[it.type]?.label || it.type,
    it.title,
    it.summary,
    it.url,
    it.tags.join('; '),
    it.pinned ? '是' : '否',
    it.fields.map((f) => `${f.key}: ${f.value}`).join(' | '),
    it.content,
    it.createdAt,
    it.updatedAt,
  ]);

  const csv = '\uFEFF' + [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
  downloadBlob(csv, `vault-export-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8');
  showToast('已导出 CSV 表格', 'success');
}

async function copyJson() {
  const text = `${JSON.stringify(normalizeVault(state.vault), null, 2)}\n`;
  await copyText(text, '已复制完整 JSON 数据');
}

async function handleImportJson() {
  const file = els.importFileInput.files?.[0];
  if (!file) {
    showToast('请先选择一个 .json 文件', 'error');
    return;
  }

  try {
    const rawText = await file.text();
    const parsed = JSON.parse(rawText);
    const incoming = Array.isArray(parsed)
      ? parsed.map(normalizeItem).filter(Boolean)
      : normalizeVault(parsed).items;

    if (incoming.length === 0) {
      showToast('文件中没有可导入的有效资料条目', 'error');
      return;
    }

    const mode = els.dataDialog.querySelector('input[name="importMode"]:checked')?.value || 'merge';
    if (mode === 'replace') {
      state.vault.items = incoming;
    } else {
      const map = new Map(state.vault.items.map((it) => [it.id, it]));
      for (const item of incoming) {
        map.set(item.id, item);
      }
      state.vault.items = [...map.values()];
    }

    els.importFileInput.value = '';
    els.dataDialog.close();
    await persistVault(`vault: 导入 ${incoming.length} 条资料 (${mode === 'replace' ? '替换' : '合并'})`);
  } catch {
    showToast('JSON 格式解析失败，请确认文件内容有效', 'error');
  }
}

/* =========================================================
   Events & Utilities
   ========================================================= */

function applyLayoutButtons() {
  const isGrid = state.layout === 'grid';
  els.layoutGridBtn.classList.toggle('is-active', isGrid);
  els.layoutGridBtn.setAttribute('aria-pressed', String(isGrid));
  els.layoutListBtn.classList.toggle('is-active', !isGrid);
  els.layoutListBtn.setAttribute('aria-pressed', String(!isGrid));
}

function closeSidebarMobile() {
  els.sidebar.classList.remove('is-open');
  els.sidebarBackdrop.hidden = true;
}

function openSidebarMobile() {
  els.sidebar.classList.add('is-open');
  els.sidebarBackdrop.hidden = false;
}

function attachBackdropLightDismiss(dialog) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
}

function bindEvents() {
  els.themeToggleBtn.addEventListener('click', toggleTheme);
  els.sidebarOpenBtn.addEventListener('click', openSidebarMobile);
  els.sidebarCloseBtn.addEventListener('click', closeSidebarMobile);
  els.sidebarBackdrop.addEventListener('click', closeSidebarMobile);

  els.newItemBtn.addEventListener('click', () => {
    closeSidebarMobile();
    openEditorDialog(null);
  });
  els.emptyCreateBtn.addEventListener('click', () => openEditorDialog(null));

  els.emptyResetBtn.addEventListener('click', () => {
    state.activeView = 'all';
    state.activeTag = null;
    state.searchQuery = '';
    els.searchInput.value = '';
    renderAll();
  });

  // View nav
  els.viewNavList.addEventListener('click', (event) => {
    const btn = event.target.closest('.nav-item');
    if (!btn) return;
    state.activeView = btn.dataset.view;
    closeSidebarMobile();
    renderAll();
  });

  // Tags
  els.tagList.addEventListener('click', (event) => {
    const pill = event.target.closest('.tag-pill');
    if (!pill) return;
    const tag = pill.dataset.tag;
    state.activeTag = state.activeTag === tag ? null : tag;
    if (state.activeView === 'socket') state.activeView = 'all';
    closeSidebarMobile();
    renderAll();
  });

  els.clearTagBtn.addEventListener('click', () => {
    state.activeTag = null;
    renderAll();
  });

  // Active filter chips
  els.activeFilters.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-remove-filter]');
    if (!btn) return;
    if (btn.dataset.removeFilter === 'tag') state.activeTag = null;
    if (btn.dataset.removeFilter === 'search') {
      state.searchQuery = '';
      els.searchInput.value = '';
    }
    renderAll();
  });

  // Search, sort, layout
  els.searchInput.addEventListener('input', () => {
    state.searchQuery = els.searchInput.value;
    if (state.activeView === 'socket' && state.searchQuery.trim()) {
      state.activeView = 'all';
      renderAll();
      return;
    }
    renderItems();
  });

  els.sortSelect.addEventListener('change', () => {
    state.sortBy = els.sortSelect.value;
    renderItems();
  });

  els.layoutGridBtn.addEventListener('click', () => {
    state.layout = 'grid';
    localStorage.setItem(LAYOUT_KEY, 'grid');
    applyLayoutButtons();
    renderItems();
  });

  els.layoutListBtn.addEventListener('click', () => {
    state.layout = 'list';
    localStorage.setItem(LAYOUT_KEY, 'list');
    applyLayoutButtons();
    renderItems();
  });

  // Cards delegation
  els.itemsContainer.addEventListener('click', (event) => {
    const pinBtn = event.target.closest('[data-quick-pin]');
    if (pinBtn) {
      event.stopPropagation();
      togglePinItem(pinBtn.dataset.quickPin);
      return;
    }

    const editBtn = event.target.closest('[data-quick-edit]');
    if (editBtn) {
      event.stopPropagation();
      openEditorDialog(editBtn.dataset.quickEdit);
      return;
    }

    if (event.target.closest('[data-stop-card-open]')) return;

    const card = event.target.closest('[data-open-item]');
    if (card) {
      openDetailDialog(card.dataset.openItem);
    }
  });

  els.itemsContainer.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-open-item]');
    if (card && event.target === card) {
      event.preventDefault();
      openDetailDialog(card.dataset.openItem);
    }
  });

  // Detail actions
  els.detailRelayBtn.addEventListener('click', () => {
    const item = state.vault.items.find((it) => it.id === state.viewingItemId);
    if (item && liveSocket) liveSocket.sendVaultItem(item);
  });

  els.detailPinBtn.addEventListener('click', () => {
    if (state.viewingItemId) togglePinItem(state.viewingItemId);
  });

  els.detailEditBtn.addEventListener('click', () => {
    const id = state.viewingItemId;
    els.detailDialog.close();
    if (id) openEditorDialog(id);
  });

  els.detailDeleteBtn.addEventListener('click', () => {
    if (state.viewingItemId) promptDeleteItem(state.viewingItemId);
  });

  els.detailCopyUrlBtn.addEventListener('click', () => {
    const item = state.vault.items.find((it) => it.id === state.viewingItemId);
    if (item?.url) copyText(item.url, '已复制链接');
  });

  els.detailFieldsList.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-copy-field]');
    if (!btn) return;
    const item = state.vault.items.find((it) => it.id === state.viewingItemId);
    const field = item?.fields?.[Number(btn.dataset.copyField)];
    if (field) copyText(field.value, `已复制「${field.key || '字段'}」`);
  });

  // Editor form
  els.editorForm.addEventListener('change', (event) => {
    if (event.target.name === 'itemType') syncEditorTypeUi();
  });
  els.addKvBtn.addEventListener('click', () => {
    appendKvRow('', '');
    els.kvRows.lastElementChild?.querySelector('.kv-key')?.focus();
  });
  els.kvRows.addEventListener('click', (event) => {
    const removeBtn = event.target.closest('.kv-remove-btn');
    if (removeBtn) removeBtn.closest('.kv-row')?.remove();
  });
  els.editorForm.addEventListener('submit', handleEditorSubmit);

  // Sync & Settings
  els.openSettingsBtn.addEventListener('click', () => {
    closeSidebarMobile();
    openSettingsDialog();
  });

  els.pullNowBtn.addEventListener('click', async () => {
    if (state.hasUnsyncedChanges) {
      els.confirmHeading.textContent = '拉取远端数据';
      els.confirmMessage.textContent = '当前有未同步的本地修改，强制刷新会覆盖本地草稿。确定继续吗？';
      els.confirmOkBtn.textContent = '强制刷新';
      state.pendingConfirmAction = async () => {
        await loadInitialData(true);
        showToast('已拉取仓库最新数据', 'success');
      };
      els.confirmDialog.showModal();
      return;
    }
    await loadInitialData(true);
    showToast('已拉取仓库最新数据', 'success');
  });

  els.bannerSyncBtn.addEventListener('click', async () => {
    if (!state.token) {
      openSettingsDialog();
      return;
    }
    await persistVault('vault: 同步本地资料变更');
  });

  els.bannerDiscardBtn.addEventListener('click', () => {
    els.confirmHeading.textContent = '丢弃本地变更';
    els.confirmMessage.textContent = '确定丢弃尚未同步到 GitHub 的本地修改，并恢复为仓库当前版本吗？';
    els.confirmOkBtn.textContent = '确认丢弃';
    state.pendingConfirmAction = async () => {
      clearLocalDraft();
      state.hasUnsyncedChanges = false;
      await loadInitialData(true);
      showToast('已恢复为仓库最新版本');
    };
    els.confirmDialog.showModal();
  });

  els.settingsForm.addEventListener('submit', handleSettingsSubmit);
  els.clearTokenBtn.addEventListener('click', () => {
    clearToken();
    state.token = '';
    state.remoteSha = null;
    els.cfgToken.value = '';
    updateSyncUi();
    showSettingsFeedback('已清除当前浏览器中保存的 Token。', 'success');
  });

  // Data Import / Export
  els.dataToolsBtn.addEventListener('click', () => els.dataDialog.showModal());
  els.exportJsonBtn.addEventListener('click', exportJson);
  els.exportCsvBtn.addEventListener('click', exportCsv);
  els.copyJsonBtn.addEventListener('click', copyJson);
  els.runImportBtn.addEventListener('click', handleImportJson);

  // Confirm Dialog
  els.confirmOkBtn.addEventListener('click', async () => {
    const action = state.pendingConfirmAction;
    state.pendingConfirmAction = null;
    els.confirmDialog.close();
    if (action) await action();
  });

  // Generic close dialog buttons & light dismiss
  document.querySelectorAll('dialog').forEach((dialog) => {
    attachBackdropLightDismiss(dialog);
    dialog.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => dialog.close());
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.sidebar.classList.contains('is-open')) {
      closeSidebarMobile();
      return;
    }

    const activeTag = document.activeElement?.tagName;
    const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';
    const anyDialogOpen = Boolean(document.querySelector('dialog[open]'));

    if (isTyping || anyDialogOpen || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }

    if (event.key === '/') {
      event.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
    } else if (event.key.toLowerCase() === 'n') {
      event.preventDefault();
      openEditorDialog(null);
    }
  });
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg || '已复制到剪贴板', 'success');
  } catch {
    showToast('复制失败，请手动选中复制', 'error');
  }
}

function showToast(message, variant = 'default') {
  const toast = document.createElement('div');
  toast.className = `toast${variant !== 'default' ? ` is-${variant}` : ''}`;
  toast.textContent = message;
  els.toastRegion.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 3200);
}

function formatRelativeDate(isoStr) {
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} 天前`;
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function formatExactDate(isoStr) {
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

init();
