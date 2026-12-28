import { escapeHtml, isSafeUrl } from './markdown.js';
import { generateId } from './github-sync.js';
import { createRoomCipher, MqttWsClient, PUBLIC_MQTT_BROKERS } from './mqtt-ws.js';

const SOCKET_CFG_KEY = 'my_vault_socket_cfg_v2';

function readUrlParams() {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  return {
    room: (params.get('room') || '').trim().slice(0, 48),
    ws: (params.get('ws') || '').trim(),
    broker: (params.get('broker') || '').trim(),
    hasSocketHash: window.location.hash === '#socket',
  };
}

function defaultSocketConfig() {
  return {
    transport: 'cloud',
    url: '',
    room: 'my-room',
    nickname: `用户-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
  };
}

function loadSocketConfig() {
  const fallback = defaultSocketConfig();
  let cfg = fallback;
  try {
    const raw = localStorage.getItem(SOCKET_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const validTransports = new Set(['cloud', 'websocket', 'local']);
      cfg = {
        transport: validTransports.has(parsed.transport) ? parsed.transport : fallback.transport,
        url: typeof parsed.url === 'string' ? parsed.url.trim() : fallback.url,
        room: typeof parsed.room === 'string' && parsed.room.trim() ? parsed.room.trim() : fallback.room,
        nickname:
          typeof parsed.nickname === 'string' && parsed.nickname.trim()
            ? parsed.nickname.trim()
            : fallback.nickname,
      };
    }
  } catch {
    cfg = fallback;
  }

  const urlParams = readUrlParams();
  if (urlParams.room) {
    cfg.room = urlParams.room;
    cfg.transport = urlParams.ws ? 'websocket' : 'cloud';
  }
  if (urlParams.ws) {
    cfg.url = urlParams.ws;
    cfg.transport = 'websocket';
  }
  return cfg;
}

function saveSocketConfig(cfg) {
  try {
    localStorage.setItem(SOCKET_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota issues
  }
}

export function shouldAutoOpenSocketView() {
  const params = readUrlParams();
  return Boolean(params.hasSocketHash || params.room);
}

export function createLiveSocketController({
  repoNamespace = '2736141747/my-vault',
  onSaveToVault,
  onToast,
  onConnectionChange,
  isSocketViewActive,
}) {
  const urlParams = readUrlParams();

  const state = {
    config: loadSocketConfig(),
    connected: false,
    connecting: false,
    clientId: generateId().slice(0, 8),
    peerCount: 0,
    latencyMs: null,
    activeNodeLabel: '',
    encrypted: false,
    activeTab: 'feed', // 'feed' | 'frames'
    messages: [],
    frames: [],
    seenMsgIds: new Set(),
    ws: null,
    mqtt: null,
    cipher: null,
    bc: null,
    heartbeatTimer: null,
    peers: new Map(),
  };

  const els = {
    navBadge: document.getElementById('socket-nav-badge'),
    transportSelect: document.getElementById('socket-transport'),
    urlWrap: document.getElementById('socket-url-wrap'),
    urlInput: document.getElementById('socket-url'),
    roomInput: document.getElementById('socket-room'),
    nickInput: document.getElementById('socket-nickname'),
    shareBtn: document.getElementById('socket-share-btn'),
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
    const t = els.transportSelect.value;
    state.config = {
      transport: t === 'websocket' || t === 'local' ? t : 'cloud',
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
    const mode = els.transportSelect.value;
    els.urlWrap.hidden = mode !== 'websocket';
    if (mode === 'cloud') {
      els.hintBanner.innerHTML =
        '跨设备即开即用：通过加密 WebSocket 公共中继（EMQX / HiveMQ 自动切换）连接，<strong>消息按房间口令进行浏览器端 AES-GCM 端到端加密</strong>。点击「复制邀请链接」发给别人，打开即可直接互通。';
    } else if (mode === 'websocket') {
      els.hintBanner.innerHTML =
        '连接你自己部署的 WebSocket 服务端（HTTPS 页面请使用 <code>wss://</code>；本地开发可用 <code>ws://127.0.0.1:8787</code>，仓库 <code>server/relay.mjs</code> 可零依赖直接启动）。';
    } else {
      els.hintBanner.innerHTML =
        '本机多标签模式基于浏览器 <code>BroadcastChannel</code>，仅在同一台设备的同一个浏览器标签页之间互通。';
    }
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
    if (msg.id && msg.type === 'message') {
      if (state.seenMsgIds.has(msg.id)) return;
      state.seenMsgIds.add(msg.id);
      if (state.seenMsgIds.size > 300) {
        const first = state.seenMsgIds.values().next().value;
        state.seenMsgIds.delete(first);
      }
    }

    state.messages.push(msg);
    if (state.messages.length > 150) {
      state.messages.shift();
    }
    renderMessages();

    if (
      msg.type === 'message' &&
      !msg.isMine &&
      typeof isSocketViewActive === 'function' &&
      !isSocketViewActive()
    ) {
      onToast(`收到来自 ${msg.sender || '好友'} 的实时消息`);
    }
  }

  function updateStatusUi() {
    els.statusDot.className = 'sync-dot';
    if (state.connecting) {
      els.statusDot.classList.add('is-syncing');
      els.statusText.textContent = '正在连接云端中继…';
      els.connectBtn.textContent = '取消连接';
      els.navBadge.textContent = '连接中';
      els.navBadge.className = 'nav-badge is-connecting';
    } else if (state.connected) {
      els.statusDot.classList.add('is-synced');
      if (state.config.transport === 'cloud') {
        const lockLabel = state.encrypted ? ' · 端到端加密' : '';
        els.statusText.textContent = `已连接「${state.config.room}」(${state.activeNodeLabel}${lockLabel})`;
      } else if (state.config.transport === 'websocket') {
        els.statusText.textContent = `已连接自建服务 · 房间「${state.config.room}」`;
      } else {
        els.statusText.textContent = `本机多标签已开启 · 房间「${state.config.room}」`;
      }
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

    els.peerText.textContent = state.connected ? `在线 ${Math.max(1, state.peerCount)} 端` : '0 端';
    els.latencyText.textContent =
      state.connected && state.latencyMs !== null ? `${state.latencyMs} ms` : '待测速';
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
        <p class="socket-empty-title">准备就绪，随时跨设备实时互传</p>
        <p class="socket-empty-desc">点击「连接通道」，再把「复制邀请链接」发给另一台设备或好友，输入相同房间口令即可实时互看消息，并支持一键存入 My Vault。</p>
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
      els.framesList.innerHTML =
        '<div class="socket-empty"><p class="socket-empty-desc">连接通道后，所有收发的原始协议帧将实时记录在这里。</p></div>';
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

    if (parsed.type === 'hello') {
      if (parsed.senderId && parsed.senderId !== state.clientId) {
        const isNew = !state.peers.has(parsed.senderId);
        state.peers.set(parsed.senderId, parsed.sender || '访客');
        state.peerCount = state.peers.size;
        updateStatusUi();
        if (isNew) {
          pushFeedMessage({
            id: generateId(),
            type: 'system',
            text: `${parsed.sender || '另一台设备'} 加入了房间`,
            ts: parsed.ts || new Date().toISOString(),
          });
        }
        publishCloudEvent({
          type: 'ack',
          senderId: state.clientId,
          sender: state.config.nickname,
          targetId: parsed.senderId,
          ts: new Date().toISOString(),
        });
      }
      return;
    }

    if (parsed.type === 'ack') {
      if (parsed.senderId && parsed.senderId !== state.clientId) {
        state.peers.set(parsed.senderId, parsed.sender || '访客');
        state.peerCount = state.peers.size;
        updateStatusUi();
      }
      return;
    }

    if (parsed.type === 'leave') {
      if (parsed.senderId && parsed.senderId !== state.clientId) {
        state.peers.delete(parsed.senderId);
        state.peerCount = Math.max(1, state.peers.size);
        updateStatusUi();
        pushFeedMessage({
          id: generateId(),
          type: 'system',
          text: `${parsed.sender || '另一台设备'} 离开了房间`,
          ts: parsed.ts || new Date().toISOString(),
        });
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
      if (parsed.senderId && parsed.senderId !== state.clientId && !state.peers.has(parsed.senderId)) {
        state.peers.set(parsed.senderId, parsed.sender || '访客');
        state.peerCount = state.peers.size;
        updateStatusUi();
      }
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

    pushFeedMessage({
      id: generateId(),
      type: 'message',
      sender: 'JSON 报文',
      text: JSON.stringify(parsed, null, 2),
      isMine: false,
      ts: new Date().toISOString(),
    });
  }

  async function publishCloudEvent(obj) {
    if (!state.mqtt || !state.cipher || !state.mqtt.ready) return false;
    const plain = typeof obj === 'string' ? obj : JSON.stringify(obj);
    const wire = await state.cipher.encrypt(plain);
    recordFrame('out', plain);
    return state.mqtt.publish(wire);
  }

  function disconnect(silent = false) {
    if (state.heartbeatTimer) {
      window.clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = null;
    }

    if (state.mqtt) {
      const client = state.mqtt;
      if (client.ready && state.cipher) {
        publishCloudEvent({
          type: 'leave',
          senderId: state.clientId,
          sender: state.config.nickname,
          ts: new Date().toISOString(),
        }).catch(() => {});
      }
      state.mqtt = null;
      client.close(true);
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
    state.activeNodeLabel = '';
    state.encrypted = false;
    state.cipher = null;
    state.peers.clear();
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

  async function connectCloudRelay() {
    state.connecting = true;
    updateStatusUi();

    const brokers = urlParams.broker
      ? [{ name: '自定义中继节点', url: urlParams.broker }]
      : PUBLIC_MQTT_BROKERS;

    let cipher;
    try {
      cipher = await createRoomCipher(repoNamespace, state.config.room);
    } catch (err) {
      state.connecting = false;
      updateStatusUi();
      onToast(`初始化房间密钥失败：${err.message}`, 'error');
      return;
    }

    state.cipher = cipher;
    state.encrypted = cipher.encrypted;

    let lastError = null;
    for (const broker of brokers) {
      if (!state.connecting) return; // cancelled by user
      recordFrame('sys', `尝试连接 ${broker.name} (${broker.url})…`);

      const client = new MqttWsClient({
        url: broker.url,
        clientId: `mv_${state.clientId}_${Math.random().toString(36).slice(2, 6)}`,
        topic: cipher.topic,
        onLog: (line) => recordFrame('sys', line),
        onPong: (rtt) => {
          state.latencyMs = rtt;
          updateStatusUi();
        },
        onMessage: async (wirePayload) => {
          try {
            const plain = await cipher.decrypt(wirePayload);
            handleIncomingPayload(plain);
          } catch {
            recordFrame('sys', '忽略了一条无法解密的外部报文');
          }
        },
        onClose: (code) => {
          if (state.mqtt !== client) return;
          recordFrame('sys', `云端中继连接关闭 (code ${code})`);
          disconnect(true);
          pushFeedMessage({
            id: generateId(),
            type: 'system',
            text: `云端中继已断开 (code ${code})，可重新点击「连接通道」`,
            ts: new Date().toISOString(),
          });
        },
      });

      try {
        await client.connect(7000);
        if (!state.connecting) {
          client.close(true);
          return;
        }
        state.mqtt = client;
        state.connecting = false;
        state.connected = true;
        state.activeNodeLabel = broker.name;
        state.peers.clear();
        state.peers.set(state.clientId, state.config.nickname);
        state.peerCount = 1;
        updateStatusUi();

        pushFeedMessage({
          id: generateId(),
          type: 'system',
          text: `已进入跨设备房间「${state.config.room}」（${broker.name}${cipher.encrypted ? '，端到端加密' : ''}）`,
          ts: new Date().toISOString(),
        });

        await publishCloudEvent({
          type: 'hello',
          senderId: state.clientId,
          sender: state.config.nickname,
          ts: new Date().toISOString(),
        });

        onToast(`已连接房间「${state.config.room}」`, 'success');
        return;
      } catch (err) {
        lastError = err;
        recordFrame('sys', `${broker.name} 连接失败：${err.message}`);
      }
    }

    state.connecting = false;
    state.cipher = null;
    updateStatusUi();
    onToast(lastError?.message || '所有云端中继节点均连接失败，请检查网络后重试', 'error');
  }

  function connectLocalChannel() {
    if (typeof BroadcastChannel === 'undefined') {
      onToast('当前浏览器不支持 BroadcastChannel，请使用云端公共中继模式', 'error');
      return;
    }

    const channelName = `my-vault-relay:${state.config.room}`;
    const bc = new BroadcastChannel(channelName);
    state.bc = bc;
    state.connected = true;
    state.connecting = false;
    state.latencyMs = 1;
    state.peers.clear();
    state.peers.set(state.clientId, state.config.nickname);
    state.peerCount = 1;

    recordFrame('sys', `已加入本机广播通道 ${channelName}`);
    pushFeedMessage({
      id: generateId(),
      type: 'system',
      text: `已开启本机多标签通道「${state.config.room}」（仅同浏览器内标签页互通）`,
      ts: new Date().toISOString(),
    });

    bc.onmessage = (event) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'local-hello') {
        state.peers.set(data.senderId, data.sender);
        state.peerCount = state.peers.size;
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
        state.peers.set(data.senderId, data.sender);
        state.peerCount = state.peers.size;
        updateStatusUi();
        return;
      }

      if (data.type === 'local-leave') {
        state.peers.delete(data.senderId);
        state.peerCount = Math.max(1, state.peers.size);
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
      onToast('请先填写自建 WebSocket 服务器地址（wss:// 或 ws://）', 'error');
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

  function connectCurrentMode() {
    syncConfigFromInputs();
    if (state.config.transport === 'cloud') {
      connectCloudRelay();
    } else if (state.config.transport === 'websocket') {
      connectWebSocket();
    } else {
      connectLocalChannel();
    }
  }

  function sendPing() {
    if (!state.connected) return;
    const sentAt = performance.now();
    if (state.config.transport === 'cloud' && state.mqtt) {
      state.mqtt.ping();
      recordFrame('out', 'MQTT PINGREQ');
    } else if (state.config.transport === 'websocket' && state.ws?.readyState === WebSocket.OPEN) {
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

  async function sendPayload({ text, title = '', url = '', raw = false }) {
    if (!state.connected) {
      onToast('请先连接实时通道', 'error');
      return false;
    }

    const cleanText = String(text ?? '').trim();
    if (!cleanText) return false;

    const msgObj = {
      type: 'message',
      id: generateId(),
      senderId: state.clientId,
      sender: state.config.nickname,
      title,
      url,
      text: cleanText,
      ts: new Date().toISOString(),
    };

    const envelope = raw ? cleanText : JSON.stringify(msgObj);

    if (state.config.transport === 'cloud') {
      const ok = await publishCloudEvent(envelope);
      if (!ok) {
        onToast('云端中继尚未就绪，请重新连接', 'error');
        return false;
      }
      // Show optimistically immediately; incoming echo is deduplicated by msg.id
      if (!raw) {
        pushFeedMessage({ ...msgObj, isMine: true });
      }
      return true;
    }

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
      pushFeedMessage({
        ...(raw
          ? {
              id: generateId(),
              type: 'message',
              sender: state.config.nickname,
              text: cleanText,
              ts: new Date().toISOString(),
            }
          : msgObj),
        isMine: true,
      });
      return true;
    }

    return false;
  }

  async function copyInviteLink() {
    syncConfigFromInputs();
    const shareUrl = new URL(window.location.href);
    shareUrl.search = '';
    shareUrl.searchParams.set('room', state.config.room);
    if (state.config.transport === 'websocket' && state.config.url) {
      shareUrl.searchParams.set('ws', state.config.url);
    }
    shareUrl.hash = 'socket';

    try {
      await navigator.clipboard.writeText(shareUrl.toString());
      onToast(`已复制房间「${state.config.room}」邀请链接，发给好友打开即可互通`, 'success');
    } catch {
      onToast(`邀请链接：${shareUrl.toString()}`);
    }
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

    els.shareBtn.addEventListener('click', copyInviteLink);

    els.connectBtn.addEventListener('click', () => {
      if (state.connected || state.connecting) {
        disconnect();
        return;
      }
      connectCurrentMode();
    });

    els.pingBtn.addEventListener('click', () => {
      sendPing();
      onToast('已发送心跳测速');
    });

    els.clearBtn.addEventListener('click', () => {
      state.messages = [];
      state.frames = [];
      renderMessages();
      renderFrames();
    });

    els.tabFeedBtn.addEventListener('click', () => switchTab('feed'));
    els.tabFramesBtn.addEventListener('click', () => switchTab('frames'));

    els.composerForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const raw = !els.rawModeWrap.hidden && els.rawModeCheck.checked;
      const sent = await sendPayload({ text: els.composerInput.value, raw });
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

  // Auto-connect when opened via shared invite link (?room=...#socket)
  if (urlParams.room) {
    window.setTimeout(() => {
      if (!state.connected && !state.connecting) {
        connectCurrentMode();
      }
    }, 80);
  }

  return {
    isConnected: () => state.connected,
    async sendVaultItem(item) {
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
      const ok = await sendPayload({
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
