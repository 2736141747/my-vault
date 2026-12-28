import { escapeHtml, isSafeUrl } from './markdown.js';
import { generateId } from './github-sync.js';

const SOCKET_CFG_KEY = 'my_vault_socket_cfg_v1';

function defaultSocketConfig() {
  const isLocal =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  return {
    transport: isLocal ? 'websocket' : 'local',
    url: isLocal ? 'ws://127.0.0.1:8787' : '',
    room: 'my-room',
    nickname: isLocal ? '本机设备' : `设备-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
  };
}

function loadSocketConfig() {
  const fallback = defaultSocketConfig();
  try {
    const raw = localStorage.getItem(SOCKET_CFG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      transport: parsed.transport === 'websocket' ? 'websocket' : 'local',
      url: typeof parsed.url === 'string' ? parsed.url.trim() : fallback.url,
      room: typeof parsed.room === 'string' && parsed.room.trim() ? parsed.room.trim() : fallback.room,
      nickname:
        typeof parsed.nickname === 'string' && parsed.nickname.trim()
          ? parsed.nickname.trim()
          : fallback.nickname,
    };
  } catch {
    return fallback;
  }
}

function saveSocketConfig(cfg) {
  try {
    localStorage.setItem(SOCKET_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota issues
  }
}

export function createLiveSocketController({ onSaveToVault, onToast, onConnectionChange }) {
  const state = {
    config: loadSocketConfig(),
    connected: false,
    connecting: false,
    clientId: generateId().slice(0, 8),
    peerCount: 0,
    latencyMs: null,
    activeTab: 'feed', // 'feed' | 'frames'
    messages: [],
    frames: [],
    ws: null,
    bc: null,
    heartbeatTimer: null,
    localPeers: new Map(),
  };

  const els = {
    navBadge: document.getElementById('socket-nav-badge'),
    transportSelect: document.getElementById('socket-transport'),
    urlWrap: document.getElementById('socket-url-wrap'),
    urlInput: document.getElementById('socket-url'),
    roomInput: document.getElementById('socket-room'),
    nickInput: document.getElementById('socket-nickname'),
    connectBtn: document.getElementById('socket-connect-btn'),
    pingBtn: document.getElementById('socket-ping-btn'),
    clearBtn: document.getElementById('socket-clear-btn'),
    statusDot: document.getElementById('socket-status-dot'),
    statusText: document.getElementById('socket-status-text'),
    peerText: document.getElementById('socket-peer-text'),
    latencyText: document.getElementById('socket-latency-text'),
    tabFeedBtn: document.getElementById('socket-tab-feed'),
    tabFramesBtn: document.getElementById('socket-tab-frames'),
    feedPanel: document.getElementById('socket-feed-panel'),
    framesPanel: document.getElementById('socket-frames-panel'),
    messagesList: document.getElementById('socket-messages'),
    framesList: document.getElementById('socket-frames-log'),
    composerForm: document.getElementById('socket-composer-form'),
    composerInput: document.getElementById('socket-input'),
    rawModeCheck: document.getElementById('socket-raw-mode'),
    rawModeWrap: document.getElementById('socket-raw-wrap'),
    sendBtn: document.getElementById('socket-send-btn'),
    hintBanner: document.getElementById('socket-mode-hint'),
  };

  function syncConfigFromInputs() {
    state.config = {
      transport: els.transportSelect.value === 'websocket' ? 'websocket' : 'local',
      url: els.urlInput.value.trim(),
      room: els.roomInput.value.trim() || 'my-room',
      nickname: els.nickInput.value.trim() || '访客',
    };
    saveSocketConfig(state.config);
  }

  function applyConfigToInputs() {
    els.transportSelect.value = state.config.transport;
    els.urlInput.value = state.config.url;
    els.roomInput.value = state.config.room;
    els.nickInput.value = state.config.nickname;
    syncTransportUi();
  }

  function syncTransportUi() {
    const isWs = els.transportSelect.value === 'websocket';
    els.urlWrap.hidden = !isWs;
    els.hintBanner.innerHTML = isWs
      ? '使用标准 WebSocket 协议连接远端或本地中继服务（HTTPS 页面请使用 <code>wss://</code>；本地开发可用 <code>ws://127.0.0.1:8787</code>，仓库 <code>server/relay.mjs</code> 可零依赖直接启动）。'
      : '本机多标签通道基于浏览器 <code>BroadcastChannel</code>，无需服务器——在同一浏览器打开两个本网页并连接相同房间号，即可毫秒级实时互传并测试「一键存入资料库」。';
  }

  function recordFrame(direction, payload) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    state.frames.push({
      id: generateId(),
      direction, // 'in' | 'out' | 'sys'
      text,
      ts: new Date().toISOString(),
    });
    if (state.frames.length > 200) {
      state.frames.shift();
    }
    renderFrames();
  }

  function pushFeedMessage(msg) {
    state.messages.push(msg);
    if (state.messages.length > 150) {
      state.messages.shift();
    }
    renderMessages();
  }

  function updateStatusUi() {
    els.statusDot.className = 'sync-dot';
    if (state.connecting) {
      els.statusDot.classList.add('is-syncing');
      els.statusText.textContent = '正在连接…';
      els.connectBtn.textContent = '取消连接';
      els.navBadge.textContent = '连接中';
      els.navBadge.className = 'nav-badge is-connecting';
    } else if (state.connected) {
      els.statusDot.classList.add('is-synced');
      els.statusText.textContent =
        state.config.transport === 'websocket'
          ? `已连接 · 房间「${state.config.room}」`
          : `本机通道已开启 · 房间「${state.config.room}」`;
      els.connectBtn.textContent = '断开连接';
      els.navBadge.textContent = state.peerCount > 0 ? `在线 ${state.peerCount}` : '在线';
      els.navBadge.className = 'nav-badge is-online';
    } else {
      els.statusDot.classList.add('is-readonly');
      els.statusText.textContent = '未连接';
      els.connectBtn.textContent = '连接通道';
      els.navBadge.textContent = '离线';
      els.navBadge.className = 'nav-badge';
    }

    els.peerText.textContent = state.connected ? `在线 ${Math.max(1, state.peerCount)} 端` : '—';
    els.latencyText.textContent =
      state.connected && state.latencyMs !== null ? `${state.latencyMs} ms` : '—';
    els.pingBtn.disabled = !state.connected;
    els.sendBtn.disabled = !state.connected;
    els.transportSelect.disabled = state.connected || state.connecting;
    els.urlInput.disabled = state.connected || state.connecting;
    els.roomInput.disabled = state.connected || state.connecting;
    els.nickInput.disabled = state.connected || state.connecting;

    if (typeof onConnectionChange === 'function') {
      onConnectionChange(state.connected);
    }
  }

  function renderMessages() {
    if (state.messages.length === 0) {
      els.messagesList.innerHTML = `<div class="socket-empty">
        <p class="socket-empty-title">暂无实时消息</p>
        <p class="socket-empty-desc">点击上方「连接通道」后，即可实时发送文字、网址或代码片段；收到的内容支持一键复制或直接存入 My Vault 资料库。</p>
      </div>`;
      return;
    }

    els.messagesList.innerHTML = state.messages
      .map((msg) => {
        if (msg.type === 'system') {
          return `<div class="socket-sys-line"><span>${escapeHtml(msg.text)}</span><time>${escapeHtml(formatClock(msg.ts))}</time></div>`;
        }
        const mineClass = msg.isMine ? ' is-mine' : '';
        const safeUrl = isSafeUrl(msg.url) ? msg.url : isSafeUrl(msg.text.trim()) ? msg.text.trim() : '';
        const urlHtml = safeUrl
          ? `<a class="socket-msg-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeUrl)}</a>`
          : '';
        const titleHtml = msg.title ? `<div class="socket-msg-title">${escapeHtml(msg.title)}</div>` : '';

        return `<article class="socket-msg${mineClass}" data-msg-id="${escapeHtml(msg.id)}">
          <div class="socket-msg-meta">
            <span class="socket-msg-sender">${escapeHtml(msg.sender || '未知设备')}${msg.isMine ? '（我）' : ''}</span>
            <time class="socket-msg-time">${escapeHtml(formatClock(msg.ts))}</time>
          </div>
          ${titleHtml}
          ${urlHtml}
          <pre class="socket-msg-body">${escapeHtml(msg.text)}</pre>
          <div class="socket-msg-actions">
            <button class="btn btn-ghost btn-xs" type="button" data-socket-copy="${escapeHtml(msg.id)}">复制</button>
            <button class="btn btn-secondary btn-xs" type="button" data-socket-save="${escapeHtml(msg.id)}">存入资料库</button>
          </div>
        </article>`;
      })
      .join('');

    els.messagesList.scrollTop = els.messagesList.scrollHeight;
  }

  function renderFrames() {
    if (state.frames.length === 0) {
      els.framesList.innerHTML = '<div class="socket-empty"><p class="socket-empty-desc">连接通道后，所有收发的原始协议帧将实时记录在这里。</p></div>';
      return;
    }

    els.framesList.innerHTML = state.frames
      .map((frame) => {
        const arrow = frame.direction === 'out' ? '↑ OUT' : frame.direction === 'in' ? '↓ IN' : '• SYS';
        return `<div class="frame-row is-${frame.direction}">
          <span class="frame-dir">${arrow}</span>
          <time class="frame-time">${escapeHtml(formatClock(frame.ts))}</time>
          <code class="frame-payload">${escapeHtml(frame.text)}</code>
        </div>`;
      })
      .join('');

    els.framesList.scrollTop = els.framesList.scrollHeight;
  }

  function handleIncomingPayload(rawText) {
    recordFrame('in', rawText);

    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      pushFeedMessage({
        id: generateId(),
        type: 'message',
        sender: '远端服务',
        text: rawText,
        isMine: false,
        ts: new Date().toISOString(),
      });
      return;
    }

    if (!parsed || typeof parsed !== 'object') return;

    if (parsed.type === 'welcome') {
      state.clientId = parsed.clientId || state.clientId;
      pushFeedMessage({
        id: generateId(),
        type: 'system',
        text: `已进入房间「${parsed.room || state.config.room}」`,
        ts: parsed.ts || new Date().toISOString(),
      });
      return;
    }

    if (parsed.type === 'presence') {
      state.peerCount = Number(parsed.count) || 1;
      updateStatusUi();
      return;
    }

    if (parsed.type === 'pong') {
      if (typeof parsed.sentAt === 'number') {
        state.latencyMs = Math.max(1, Math.round(performance.now() - parsed.sentAt));
        updateStatusUi();
      }
      return;
    }

    if (parsed.type === 'system') {
      pushFeedMessage({
        id: generateId(),
        type: 'system',
        text: String(parsed.text || '系统事件'),
        ts: parsed.ts || new Date().toISOString(),
      });
      return;
    }

    if (parsed.type === 'message') {
      const isMine = parsed.senderId === state.clientId;
      pushFeedMessage({
        id: parsed.id || generateId(),
        type: 'message',
        sender: parsed.sender || '访客',
        title: parsed.title || '',
        url: parsed.url || '',
        text: String(parsed.text || ''),
        isMine,
        ts: parsed.ts || new Date().toISOString(),
      });
      return;
    }

    // Any arbitrary JSON frame from a custom WebSocket server
    pushFeedMessage({
      id: generateId(),
      type: 'message',
      sender: 'JSON 报文',
      text: JSON.stringify(parsed, null, 2),
      isMine: false,
      ts: new Date().toISOString(),
    });
  }

  function disconnect(silent = false) {
    if (state.heartbeatTimer) {
      window.clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = null;
    }
    if (state.ws) {
      const socket = state.ws;
      state.ws = null;
      try {
        socket.close(1000, 'user disconnect');
      } catch {
        // ignore
      }
    }
    if (state.bc) {
      try {
        state.bc.postMessage({
          type: 'local-leave',
          senderId: state.clientId,
          sender: state.config.nickname,
        });
        state.bc.close();
      } catch {
        // ignore
      }
      state.bc = null;
    }

    const wasActive = state.connected || state.connecting;
    state.connected = false;
    state.connecting = false;
    state.peerCount = 0;
    state.latencyMs = null;
    state.localPeers.clear();
    updateStatusUi();

    if (wasActive && !silent) {
      recordFrame('sys', '连接已断开');
      pushFeedMessage({
        id: generateId(),
        type: 'system',
        text: '已断开实时通道',
        ts: new Date().toISOString(),
      });
    }
  }

  function connectLocalChannel() {
    if (typeof BroadcastChannel === 'undefined') {
      onToast('当前浏览器不支持 BroadcastChannel，请改用 WebSocket 模式', 'error');
      return;
    }

    const channelName = `my-vault-relay:${state.config.room}`;
    const bc = new BroadcastChannel(channelName);
    state.bc = bc;
    state.connected = true;
    state.connecting = false;
    state.latencyMs = 1;
    state.localPeers.clear();
    state.localPeers.set(state.clientId, state.config.nickname);
    state.peerCount = 1;

    recordFrame('sys', `已加入本机广播通道 ${channelName}`);
    pushFeedMessage({
      id: generateId(),
      type: 'system',
      text: `已开启本机多标签通道「${state.config.room}」（再开一个本页面连接同房间即可互传）`,
      ts: new Date().toISOString(),
    });

    bc.onmessage = (event) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'local-hello') {
        state.localPeers.set(data.senderId, data.sender);
        state.peerCount = state.localPeers.size;
        updateStatusUi();
        bc.postMessage({
          type: 'local-ack',
          senderId: state.clientId,
          sender: state.config.nickname,
        });
        pushFeedMessage({
          id: generateId(),
          type: 'system',
          text: `${data.sender} 加入了本机房间`,
          ts: new Date().toISOString(),
        });
        return;
      }

      if (data.type === 'local-ack') {
        state.localPeers.set(data.senderId, data.sender);
        state.peerCount = state.localPeers.size;
        updateStatusUi();
        return;
      }

      if (data.type === 'local-leave') {
        state.localPeers.delete(data.senderId);
        state.peerCount = Math.max(1, state.localPeers.size);
        updateStatusUi();
        pushFeedMessage({
          id: generateId(),
          type: 'system',
          text: `${data.sender || '其他标签页'} 离开了房间`,
          ts: new Date().toISOString(),
        });
        return;
      }

      if (data.type === 'local-ping') {
        bc.postMessage({
          type: 'local-pong',
          targetId: data.senderId,
          sentAt: data.sentAt,
        });
        return;
      }

      if (data.type === 'local-pong' && data.targetId === state.clientId) {
        state.latencyMs = Math.max(1, Math.round(performance.now() - data.sentAt));
        recordFrame('in', JSON.stringify(data));
        updateStatusUi();
        return;
      }

      if (data.type === 'raw') {
        handleIncomingPayload(String(data.payload ?? ''));
      }
    };

    bc.postMessage({
      type: 'local-hello',
      senderId: state.clientId,
      sender: state.config.nickname,
    });

    updateStatusUi();
    onToast(`本机通道「${state.config.room}」已就绪`, 'success');
  }

  function connectWebSocket() {
    const rawUrl = state.config.url;
    if (!rawUrl) {
      onToast('请先填写 WebSocket 服务器地址（wss:// 或 ws://）', 'error');
      els.urlInput.focus();
      return;
    }

    let endpoint;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
        throw new Error('protocol');
      }
      if (window.location.protocol === 'https:' && parsed.protocol === 'ws:') {
        onToast('当前是 HTTPS 网页，浏览器仅允许连接加密的 wss:// 地址', 'error');
        return;
      }
      parsed.searchParams.set('room', state.config.room);
      parsed.searchParams.set('name', state.config.nickname);
      endpoint = parsed.toString();
    } catch {
      onToast('WebSocket 地址格式无效，请以 wss:// 或 ws:// 开头', 'error');
      els.urlInput.focus();
      return;
    }

    state.connecting = true;
    updateStatusUi();
    recordFrame('sys', `正在连接 ${endpoint}`);

    let ws;
    try {
      ws = new WebSocket(endpoint);
    } catch (err) {
      state.connecting = false;
      updateStatusUi();
      onToast(`无法创建 WebSocket 连接：${err.message}`, 'error');
      return;
    }

    state.ws = ws;

    ws.addEventListener('open', () => {
      if (state.ws !== ws) return;
      state.connecting = false;
      state.connected = true;
      state.peerCount = 1;
      recordFrame('sys', 'WebSocket 握手成功 (101 Switching Protocols)');
      updateStatusUi();
      sendPing();
      state.heartbeatTimer = window.setInterval(sendPing, 25000);
      onToast('WebSocket 已连接', 'success');
    });

    ws.addEventListener('message', (event) => {
      if (state.ws !== ws) return;
      handleIncomingPayload(String(event.data ?? ''));
    });

    ws.addEventListener('error', () => {
      if (state.ws !== ws) return;
      recordFrame('sys', 'WebSocket 连接出现错误');
    });

    ws.addEventListener('close', (event) => {
      if (state.ws !== ws) return;
      const reason = event.code === 1000 ? '正常关闭' : `连接关闭 (code ${event.code})`;
      recordFrame('sys', reason);
      disconnect(true);
      pushFeedMessage({
        id: generateId(),
        type: 'system',
        text: `WebSocket 已断开（${reason}）`,
        ts: new Date().toISOString(),
      });
    });
  }

  function sendPing() {
    if (!state.connected) return;
    const sentAt = performance.now();
    if (state.config.transport === 'websocket' && state.ws?.readyState === WebSocket.OPEN) {
      const payload = JSON.stringify({ type: 'ping', sentAt });
      state.ws.send(payload);
      recordFrame('out', payload);
    } else if (state.config.transport === 'local' && state.bc) {
      state.latencyMs = 1;
      const payload = { type: 'local-ping', senderId: state.clientId, sentAt };
      state.bc.postMessage(payload);
      recordFrame('out', JSON.stringify(payload));
      updateStatusUi();
    }
  }

  function sendPayload({ text, title = '', url = '', raw = false }) {
    if (!state.connected) {
      onToast('请先连接实时通道', 'error');
      return false;
    }

    const cleanText = String(text ?? '').trim();
    if (!cleanText) return false;

    const envelope = raw
      ? cleanText
      : JSON.stringify({
          type: 'message',
          id: generateId(),
          senderId: state.clientId,
          sender: state.config.nickname,
          title,
          url,
          text: cleanText,
          ts: new Date().toISOString(),
        });

    if (state.config.transport === 'websocket') {
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        onToast('WebSocket 尚未就绪', 'error');
        return false;
      }
      state.ws.send(envelope);
      recordFrame('out', envelope);
      return true;
    }

    if (state.config.transport === 'local' && state.bc) {
      recordFrame('out', envelope);
      state.bc.postMessage({ type: 'raw', payload: envelope });
      // Echo locally so single-tab & multi-tab both see sent messages immediately
      if (raw) {
        pushFeedMessage({
          id: generateId(),
          type: 'message',
          sender: state.config.nickname,
          text: cleanText,
          isMine: true,
          ts: new Date().toISOString(),
        });
      } else {
        const parsed = JSON.parse(envelope);
        pushFeedMessage({
          ...parsed,
          isMine: true,
        });
      }
      return true;
    }

    return false;
  }

  function switchTab(tab) {
    state.activeTab = tab === 'frames' ? 'frames' : 'feed';
    const isFeed = state.activeTab === 'feed';
    els.tabFeedBtn.classList.toggle('is-active', isFeed);
    els.tabFeedBtn.setAttribute('aria-pressed', String(isFeed));
    els.tabFramesBtn.classList.toggle('is-active', !isFeed);
    els.tabFramesBtn.setAttribute('aria-pressed', String(!isFeed));
    els.feedPanel.hidden = !isFeed;
    els.framesPanel.hidden = isFeed;
    els.rawModeWrap.hidden = isFeed;
    if (isFeed) {
      els.rawModeCheck.checked = false;
    }
  }

  function bindEvents() {
    els.transportSelect.addEventListener('change', () => {
      syncTransportUi();
      syncConfigFromInputs();
    });

    els.connectBtn.addEventListener('click', () => {
      if (state.connected || state.connecting) {
        disconnect();
        return;
      }
      syncConfigFromInputs();
      if (state.config.transport === 'websocket') {
        connectWebSocket();
      } else {
        connectLocalChannel();
      }
    });

    els.pingBtn.addEventListener('click', () => {
      sendPing();
      onToast('已发送心跳探测');
    });

    els.clearBtn.addEventListener('click', () => {
      state.messages = [];
      state.frames = [];
      renderMessages();
      renderFrames();
    });

    els.tabFeedBtn.addEventListener('click', () => switchTab('feed'));
    els.tabFramesBtn.addEventListener('click', () => switchTab('frames'));

    els.composerForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const raw = !els.rawModeWrap.hidden && els.rawModeCheck.checked;
      const sent = sendPayload({ text: els.composerInput.value, raw });
      if (sent) {
        els.composerInput.value = '';
        els.composerInput.focus();
      }
    });

    els.composerInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        els.composerForm.requestSubmit();
      }
    });

    els.messagesList.addEventListener('click', async (event) => {
      const copyBtn = event.target.closest('[data-socket-copy]');
      if (copyBtn) {
        const msg = state.messages.find((m) => m.id === copyBtn.dataset.socketCopy);
        if (msg) {
          try {
            await navigator.clipboard.writeText(msg.text);
            onToast('已复制消息内容', 'success');
          } catch {
            onToast('复制失败，请手动选中复制', 'error');
          }
        }
        return;
      }

      const saveBtn = event.target.closest('[data-socket-save]');
      if (saveBtn) {
        const msg = state.messages.find((m) => m.id === saveBtn.dataset.socketSave);
        if (msg && typeof onSaveToVault === 'function') {
          await onSaveToVault(msg);
        }
      }
    });

    window.addEventListener('beforeunload', () => disconnect(true));
  }

  applyConfigToInputs();
  bindEvents();
  switchTab('feed');
  updateStatusUi();
  renderMessages();
  renderFrames();

  return {
    isConnected: () => state.connected,
    sendVaultItem(item) {
      if (!state.connected) {
        onToast('请先在「实时传话筒」中连接通道', 'error');
        return false;
      }
      const bodyParts = [];
      if (item.summary) bodyParts.push(item.summary);
      if (item.fields?.length) {
        bodyParts.push(item.fields.map((f) => `${f.key}: ${f.value}`).join('\n'));
      }
      if (item.content?.trim()) bodyParts.push(item.content.trim());
      const ok = sendPayload({
        title: item.title,
        url: item.url || '',
        text: bodyParts.join('\n\n') || item.url || item.title,
      });
      if (ok) onToast(`已将「${item.title}」发送到实时传话筒`, 'success');
      return ok;
    },
  };
}

function formatClock(isoStr) {
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}
