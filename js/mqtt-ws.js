/**
 * Zero-dependency MQTT 3.1.1 over WebSocket client + Web Crypto AES-GCM room codec.
 * Enables cross-device, multi-user real-time messaging from static GitHub Pages
 * using public WSS MQTT brokers (EMQX / HiveMQ) with end-to-end room encryption.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const PUBLIC_MQTT_BROKERS = [
  { name: 'EMQX 公共节点', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'HiveMQ 备用节点', url: 'wss://broker.hivemq.com:8884/mqtt' },
];

export function encodeRemainingLength(length) {
  const bytes = [];
  let x = length;
  do {
    let digit = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) digit |= 0x80;
    bytes.push(digit);
  } while (x > 0);
  return new Uint8Array(bytes);
}

export function decodeRemainingLength(buf, startOffset = 1) {
  let multiplier = 1;
  let value = 0;
  let offset = startOffset;

  for (let i = 0; i < 4; i += 1) {
    if (offset >= buf.length) return null; // incomplete header
    const encodedByte = buf[offset];
    offset += 1;
    value += (encodedByte & 0x7f) * multiplier;
    if ((encodedByte & 0x80) === 0) {
      return { length: value, headerBytes: offset };
    }
    multiplier *= 128;
  }
  throw new Error('Malformed MQTT remaining length');
}

function encodeUtf8String(str) {
  const data = textEncoder.encode(String(str));
  const out = new Uint8Array(2 + data.length);
  out[0] = (data.length >> 8) & 0xff;
  out[1] = data.length & 0xff;
  out.set(data, 2);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const arr of arrays) {
    out.set(arr, pos);
    pos += arr.length;
  }
  return out;
}

export function buildConnectPacket(clientId, keepAliveSec = 40) {
  const variableHeader = new Uint8Array([
    0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // "MQTT"
    0x04, // Protocol level 4 (3.1.1)
    0x02, // Clean Session
    (keepAliveSec >> 8) & 0xff,
    keepAliveSec & 0xff,
  ]);
  const payload = encodeUtf8String(clientId);
  const remaining = encodeRemainingLength(variableHeader.length + payload.length);
  return concatBytes(new Uint8Array([0x10]), remaining, variableHeader, payload);
}

export function buildSubscribePacket(packetId, topic) {
  const varHeader = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8String(topic);
  const qos = new Uint8Array([0x00]);
  const remaining = encodeRemainingLength(varHeader.length + topicBytes.length + qos.length);
  return concatBytes(new Uint8Array([0x82]), remaining, varHeader, topicBytes, qos);
}

export function buildPublishPacket(topic, messageText) {
  const topicBytes = encodeUtf8String(topic);
  const payload = textEncoder.encode(String(messageText));
  const remaining = encodeRemainingLength(topicBytes.length + payload.length);
  return concatBytes(new Uint8Array([0x30]), remaining, topicBytes, payload);
}

export function buildPingReqPacket() {
  return new Uint8Array([0xc0, 0x00]);
}

export function buildDisconnectPacket() {
  return new Uint8Array([0xe0, 0x00]);
}

export function parseMqttPackets(buffer) {
  const packets = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const slice = buffer.subarray(offset);
    const decodedLen = decodeRemainingLength(slice, 1);
    if (!decodedLen) break;

    const totalPacketLen = decodedLen.headerBytes + decodedLen.length;
    if (slice.length < totalPacketLen) break;

    const packetType = (firstByte >> 4) & 0x0f;
    const flags = firstByte & 0x0f;
    const body = slice.subarray(decodedLen.headerBytes, totalPacketLen);

    if (packetType === 2 && body.length >= 2) {
      packets.push({ type: 'CONNACK', sessionPresent: Boolean(body[0] & 0x01), returnCode: body[1] });
    } else if (packetType === 9 && body.length >= 3) {
      packets.push({
        type: 'SUBACK',
        packetId: (body[0] << 8) | body[1],
        returnCode: body[2],
      });
    } else if (packetType === 3 && body.length >= 2) {
      const qos = (flags >> 1) & 0x03;
      const topicLen = (body[0] << 8) | body[1];
      let pos = 2;
      const topic = textDecoder.decode(body.subarray(pos, pos + topicLen));
      pos += topicLen;
      if (qos > 0) pos += 2; // Skip Packet Identifier for QoS 1/2
      const payload = textDecoder.decode(body.subarray(pos));
      packets.push({ type: 'PUBLISH', topic, payload });
    } else if (packetType === 13) {
      packets.push({ type: 'PINGRESP' });
    }

    offset += totalPacketLen;
  }

  return { packets, remaining: buffer.subarray(offset) };
}

/* =========================================================
   Room Topic Hashing & End-to-End AES-GCM Encryption
   ========================================================= */

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createRoomCipher(namespace, roomCode) {
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : null;
  const seed = `${namespace}::${roomCode}`;

  if (!subtle) {
    // Fallback for non-secure HTTP contexts (should not occur on HTTPS GitHub Pages)
    const fallbackSlug = encodeURIComponent(roomCode).replaceAll('%', '_').slice(0, 40);
    return {
      topic: `my-vault/v1/${namespace}/${fallbackSlug}`,
      encrypted: false,
      async encrypt(plainText) {
        return plainText;
      },
      async decrypt(wireText) {
        return wireText;
      },
    };
  }

  const topicHash = new Uint8Array(
    await subtle.digest('SHA-256', textEncoder.encode(`topic:${seed}`))
  );
  const topic = `my-vault/v1/${bytesToHex(topicHash.subarray(0, 12))}`;

  const keyHash = await subtle.digest('SHA-256', textEncoder.encode(`aes-key:${seed}`));
  const cryptoKey = await subtle.importKey('raw', keyHash, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);

  return {
    topic,
    encrypted: true,
    async encrypt(plainText) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipherBuf = await subtle.encrypt(
        { name: 'AES-GCM', iv },
        cryptoKey,
        textEncoder.encode(plainText)
      );
      return JSON.stringify({
        enc: 'aes-gcm-v1',
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(cipherBuf)),
      });
    },
    async decrypt(wireText) {
      const parsed = JSON.parse(wireText);
      if (parsed?.enc !== 'aes-gcm-v1' || !parsed.iv || !parsed.ct) {
        return wireText;
      }
      const iv = base64ToBytes(parsed.iv);
      const ct = base64ToBytes(parsed.ct);
      const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, ct);
      return textDecoder.decode(plainBuf);
    },
  };
}

/* =========================================================
   MQTT-over-WebSocket Session Wrapper
   ========================================================= */

export class MqttWsClient {
  constructor({ url, clientId, topic, onConnected, onMessage, onPong, onClose, onError, onLog }) {
    this.url = url;
    this.clientId = clientId || `mv_${Math.random().toString(36).slice(2, 10)}`;
    this.topic = topic;
    this.onConnected = onConnected;
    this.onMessage = onMessage;
    this.onPong = onPong;
    this.onClose = onClose;
    this.onError = onError;
    this.onLog = onLog;

    this.ws = null;
    this.rxBuffer = new Uint8Array(0);
    this.pingTimer = null;
    this.lastPingAt = null;
    this.ready = false;
    this.closedByUser = false;
  }

  connect(timeoutMs = 7000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finishResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.close(true);
        reject(err);
      };

      const timer = setTimeout(() => {
        finishReject(new Error('连接中继节点超时'));
      }, timeoutMs);

      let ws;
      try {
        ws = new WebSocket(this.url, 'mqtt');
        ws.binaryType = 'arraybuffer';
      } catch (err) {
        finishReject(err);
        return;
      }

      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.ws !== ws) return;
        this.onLog?.(`WebSocket 已连上 ${this.url}，正在握手 MQTT…`);
        ws.send(buildConnectPacket(this.clientId, 40));
      });

      ws.addEventListener('message', (event) => {
        if (this.ws !== ws) return;
        const incoming =
          event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : textEncoder.encode(String(event.data ?? ''));

        this.rxBuffer = concatBytes(this.rxBuffer, incoming);

        let parsed;
        try {
          parsed = parseMqttPackets(this.rxBuffer);
        } catch (err) {
          finishReject(err);
          return;
        }
        this.rxBuffer = parsed.remaining;

        for (const pkt of parsed.packets) {
          if (pkt.type === 'CONNACK') {
            if (pkt.returnCode !== 0) {
              finishReject(new Error(`MQTT 节点拒绝连接 (code ${pkt.returnCode})`));
              return;
            }
            this.onLog?.(`MQTT 握手成功，订阅频道 ${this.topic}`);
            ws.send(buildSubscribePacket(1, this.topic));
          } else if (pkt.type === 'SUBACK') {
            if (pkt.returnCode === 0x80) {
              finishReject(new Error('订阅房间频道失败'));
              return;
            }
            this.ready = true;
            this.startKeepAlive();
            this.onConnected?.();
            finishResolve();
          } else if (pkt.type === 'PINGRESP') {
            if (this.lastPingAt !== null) {
              const rtt = Math.max(1, Math.round(performance.now() - this.lastPingAt));
              this.lastPingAt = null;
              this.onPong?.(rtt);
            }
          } else if (pkt.type === 'PUBLISH') {
            this.onMessage?.(pkt.payload, pkt.topic);
          }
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          finishReject(new Error(`无法连接到 ${this.url}`));
          return;
        }
        this.onError?.();
      });

      ws.addEventListener('close', (event) => {
        this.stopKeepAlive();
        const wasReady = this.ready;
        this.ready = false;
        if (!settled) {
          finishReject(new Error(`连接关闭 (code ${event.code})`));
          return;
        }
        if (wasReady && !this.closedByUser) {
          this.onClose?.(event.code);
        }
      });
    });
  }

  startKeepAlive() {
    this.stopKeepAlive();
    this.ping();
    this.pingTimer = setInterval(() => this.ping(), 25000);
  }

  stopKeepAlive() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  ping() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.lastPingAt = performance.now();
    this.ws.send(buildPingReqPacket());
  }

  publish(messageText) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.ready) {
      return false;
    }
    this.ws.send(buildPublishPacket(this.topic, messageText));
    return true;
  }

  close(silent = false) {
    this.closedByUser = true;
    this.stopKeepAlive();
    this.ready = false;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(buildDisconnectPacket());
        }
        ws.close(1000, 'client disconnect');
      } catch {
        // ignore
      }
    }
    if (!silent) {
      this.onClose?.(1000);
    }
  }
}
