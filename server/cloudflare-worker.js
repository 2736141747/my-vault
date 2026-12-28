/**
 * My Vault · Cloudflare Workers + Durable Objects WebSocket Room Relay
 * Deploy for free HTTPS/WSS cross-device relay with Wrangler.
 */

export class RelayRoom {
  constructor(state) {
    this.state = state;
    this.clients = new Map();
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket Upgrade', { status: 426 });
    }

    const url = new URL(request.url);
    const room = (url.searchParams.get('room') || 'lobby').slice(0, 48);
    const name = (url.searchParams.get('name') || '访客').slice(0, 32);
    const clientId = crypto.randomUUID().slice(0, 8);

    const pair = new WebSocketPair();
    const [clientSocket, serverSocket] = Object.values(pair);
    serverSocket.accept();

    const meta = { id: clientId, name, room };
    this.clients.set(serverSocket, meta);

    serverSocket.send(
      JSON.stringify({
        type: 'welcome',
        clientId,
        room,
        name,
        ts: new Date().toISOString(),
      })
    );

    this.broadcast(
      {
        type: 'system',
        event: 'join',
        text: `${name} 加入了房间「${room}」`,
        ts: new Date().toISOString(),
      },
      serverSocket
    );
    this.broadcastPresence(room);

    serverSocket.addEventListener('message', (event) => {
      const raw = String(event.data ?? '');
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.broadcast({
          type: 'message',
          id: crypto.randomUUID().slice(0, 10),
          room,
          senderId: clientId,
          sender: name,
          text: raw,
          ts: new Date().toISOString(),
        });
        return;
      }

      if (parsed?.type === 'ping') {
        serverSocket.send(
          JSON.stringify({
            type: 'pong',
            sentAt: parsed.sentAt || Date.now(),
            serverTs: new Date().toISOString(),
          })
        );
        return;
      }

      if (parsed?.type === 'message') {
        const text = String(parsed.text ?? '').trim();
        if (!text) return;
        this.broadcast({
          type: 'message',
          id: parsed.id || crypto.randomUUID().slice(0, 10),
          room,
          senderId: clientId,
          sender: String(parsed.sender || name).slice(0, 32),
          kind: parsed.kind || 'text',
          title: parsed.title ? String(parsed.title).slice(0, 160) : '',
          url: parsed.url ? String(parsed.url).slice(0, 1000) : '',
          text,
          ts: new Date().toISOString(),
        });
        return;
      }

      this.broadcast(raw);
    });

    const cleanup = () => {
      if (!this.clients.has(serverSocket)) return;
      this.clients.delete(serverSocket);
      this.broadcast({
        type: 'system',
        event: 'leave',
        text: `${name} 离开了房间`,
        ts: new Date().toISOString(),
      });
      this.broadcastPresence(room);
    };

    serverSocket.addEventListener('close', cleanup);
    serverSocket.addEventListener('error', cleanup);

    return new Response(null, { status: 101, webSocket: clientSocket });
  }

  broadcast(payload, exclude = null) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const ws of this.clients.keys()) {
      if (ws !== exclude) {
        try {
          ws.send(text);
        } catch {
          this.clients.delete(ws);
        }
      }
    }
  }

  broadcastPresence(room) {
    const peers = [...this.clients.values()].map((c) => ({ id: c.id, name: c.name }));
    this.broadcast({
      type: 'presence',
      room,
      count: peers.length,
      peers,
      ts: new Date().toISOString(),
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade') === 'websocket') {
      const room = (url.searchParams.get('room') || 'lobby').trim().slice(0, 48) || 'lobby';
      const id = env.RELAY_ROOM.idFromName(room);
      return env.RELAY_ROOM.get(id).fetch(request);
    }
    return new Response(
      JSON.stringify({ ok: true, service: 'my-vault-relay-worker' }),
      { headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  },
};
