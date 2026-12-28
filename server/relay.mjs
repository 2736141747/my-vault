#!/usr/bin/env node
/**
 * My Vault · Zero-dependency RFC 6455 WebSocket Room Relay Server
 * Requires only Node.js >= 18 (no npm install needed).
 *
 * Usage:
 *   PORT=8787 node server/relay.mjs
 *
 * Connect via WebSocket:
 *   ws://localhost:8787/?room=my-room&name=Alice
 */

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_PAYLOAD_BYTES = 256 * 1024; // 256 KB per message
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** @type {Map<string, Set<Client>>} */
const rooms = new Map();

class Client {
  constructor(socket, room, name) {
    this.id = crypto.randomUUID().slice(0, 8);
    this.socket = socket;
    this.room = room;
    this.name = name;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
  }

  sendFrame(opcode, payloadBuf) {
    if (this.closed || this.socket.destroyed) return;
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    this.socket.write(Buffer.concat([header, payloadBuf]));
  }

  sendText(text) {
    this.sendFrame(0x1, Buffer.from(String(text), 'utf8'));
  }

  sendJson(obj) {
    this.sendText(JSON.stringify(obj));
  }

  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    try {
      this.sendFrame(0x8, payload);
    } catch {
      // ignore write after end
    }
    this.socket.end();
  }
}

function getRoomClients(roomName) {
  let set = rooms.get(roomName);
  if (!set) {
    set = new Set();
    rooms.set(roomName, set);
  }
  return set;
}

function broadcastRoom(roomName, payload, excludeClient = null) {
  const set = rooms.get(roomName);
  if (!set) return;
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const peer of set) {
    if (peer !== excludeClient && !peer.closed) {
      peer.sendText(serialized);
    }
  }
}

function broadcastPresence(roomName) {
  const set = rooms.get(roomName);
  if (!set) return;
  const peers = [...set].map((c) => ({ id: c.id, name: c.name }));
  broadcastRoom(roomName, {
    type: 'presence',
    room: roomName,
    count: peers.length,
    peers,
    ts: new Date().toISOString(),
  });
}

function removeClient(client) {
  if (client.closed) return;
  client.closed = true;
  const set = rooms.get(client.room);
  if (set) {
    set.delete(client);
    if (set.size === 0) {
      rooms.delete(client.room);
    } else {
      broadcastRoom(client.room, {
        type: 'system',
        event: 'leave',
        text: `${client.name} 离开了房间`,
        ts: new Date().toISOString(),
      });
      broadcastPresence(client.room);
    }
  }
}

function parseFrames(client, chunk) {
  client.buffer = Buffer.concat([client.buffer, chunk]);

  while (client.buffer.length >= 2) {
    const firstByte = client.buffer[0];
    const secondByte = client.buffer[1];
    const opcode = firstByte & 0x0f;
    const masked = Boolean(secondByte & 0x80);
    let payloadLen = secondByte & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (client.buffer.length < 4) return;
      payloadLen = client.buffer.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (client.buffer.length < 10) return;
      const bigLen = client.buffer.readBigUInt64BE(2);
      if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
        client.close(1009);
        return;
      }
      payloadLen = Number(bigLen);
      offset = 10;
    }

    if (payloadLen > MAX_PAYLOAD_BYTES) {
      client.close(1009);
      return;
    }

    const maskLen = masked ? 4 : 0;
    const totalLen = offset + maskLen + payloadLen;
    if (client.buffer.length < totalLen) return;

    let payload = client.buffer.subarray(offset + maskLen, totalLen);
    if (masked) {
      const mask = client.buffer.subarray(offset, offset + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }

    client.buffer = client.buffer.subarray(totalLen);

    if (opcode === 0x8) {
      removeClient(client);
      client.socket.end();
      return;
    }
    if (opcode === 0x9) {
      client.sendFrame(0xa, payload); // Pong
      continue;
    }
    if (opcode === 0xa) {
      continue; // Ignore Pong
    }
    if (opcode === 0x1) {
      handleTextMessage(client, payload.toString('utf8'));
    }
  }
}

function handleTextMessage(client, rawText) {
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    // Plain text message: wrap in standard relay envelope
    broadcastRoom(client.room, {
      type: 'message',
      id: crypto.randomUUID().slice(0, 10),
      room: client.room,
      senderId: client.id,
      sender: client.name,
      text: rawText,
      ts: new Date().toISOString(),
    });
    return;
  }

  if (parsed && parsed.type === 'ping') {
    client.sendJson({
      type: 'pong',
      sentAt: parsed.sentAt || Date.now(),
      serverTs: new Date().toISOString(),
    });
    return;
  }

  if (parsed && parsed.type === 'message') {
    const text = String(parsed.text ?? '').trim();
    if (!text) return;
    broadcastRoom(client.room, {
      type: 'message',
      id: parsed.id || crypto.randomUUID().slice(0, 10),
      room: client.room,
      senderId: client.id,
      sender: String(parsed.sender || client.name).slice(0, 32),
      kind: parsed.kind || 'text',
      title: parsed.title ? String(parsed.title).slice(0, 160) : '',
      url: parsed.url ? String(parsed.url).slice(0, 1000) : '',
      text,
      ts: new Date().toISOString(),
    });
    return;
  }

  // Forward arbitrary JSON frames cleanly to the room
  broadcastRoom(client.room, rawText);
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/health' || req.url === '/') {
    const activeRooms = rooms.size;
    let activeClients = 0;
    for (const set of rooms.values()) activeClients += set.size;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'my-vault-relay',
        activeRooms,
        activeClients,
        ts: new Date().toISOString(),
      })
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }

  const acceptKey = crypto
    .createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const room = (url.searchParams.get('room') || 'lobby').trim().slice(0, 48) || 'lobby';
  const name = (url.searchParams.get('name') || '访客').trim().slice(0, 32) || '访客';

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n',
    ].join('\r\n')
  );

  const client = new Client(socket, room, name);
  getRoomClients(room).add(client);

  client.sendJson({
    type: 'welcome',
    clientId: client.id,
    room,
    name,
    ts: new Date().toISOString(),
  });

  broadcastRoom(
    room,
    {
      type: 'system',
      event: 'join',
      text: `${client.name} 加入了房间「${room}」`,
      ts: new Date().toISOString(),
    },
    client
  );
  broadcastPresence(room);

  socket.on('data', (chunk) => {
    try {
      parseFrames(client, chunk);
    } catch {
      removeClient(client);
      socket.destroy();
    }
  });

  socket.on('close', () => removeClient(client));
  socket.on('error', () => removeClient(client));
});

server.listen(PORT, HOST, () => {
  console.log(`[my-vault-relay] WebSocket relay listening on ws://${HOST}:${PORT}`);
});
