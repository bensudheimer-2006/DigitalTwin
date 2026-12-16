#!/usr/bin/env node
/**
 * Lokaler Zero-Dependency MQTT 3.1.1 Broker + Web-Server (broker/broker.js)
 * - Lauscht auf TCP Port 1883 (0.0.0.0) für den Raspberry Pi Pico W (umqtt.simple)
 * - Lauscht auf WebSocket Port 9001 (0.0.0.0) für das Dashboard (mqtt.min.js)
 * - Startet optional HTTP Port 8000 (und stürzt NICHT ab, falls Port 8000 schon durch
 *   python3 -m http.server 8000 belegt ist).
 */

const net = require("net");
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");

const TCP_PORT = Number(process.env.MQTT_TCP_PORT || 1883);
const WS_PORT = Number(process.env.MQTT_WS_PORT || 9001);
const HTTP_PORT = Number(process.env.HTTP_PORT || 8000);
const MQTT_CONNECT_TIMEOUT_MS = 5000;
const WEB_ROOT = path.resolve(__dirname, "../web");

// ============================================================================
// 1. MQTT Topic-Matching & Zustandsverwaltung (Clients, Subscriptions, Retained)
// ============================================================================

function mqttTopicMatches(pattern, topic) {
  if (pattern === "#" || pattern === topic) return true;
  const pParts = pattern.split("/");
  const tParts = topic.split("/");
  for (let i = 0; i < pParts.length; i++) {
    const p = pParts[i];
    if (p === "#") return true;
    if (i >= tParts.length) return false;
    if (p !== "+" && p !== tParts[i]) return false;
  }
  return pParts.length === tParts.length;
}

const clients = new Set();
const retainedMessages = new Map(); // topic -> Buffer

function encodeVarInt(len) {
  const bytes = [];
  do {
    let encoded = len % 128;
    len = Math.floor(len / 128);
    if (len > 0) encoded |= 0x80;
    bytes.push(encoded);
  } while (len > 0);
  return Buffer.from(bytes);
}

function buildPublishPacket(topic, payloadBuf, retain = false) {
  const topicBuf = Buffer.from(topic, "utf8");
  const topicLenBuf = Buffer.alloc(2);
  topicLenBuf.writeUInt16BE(topicBuf.length, 0);

  const bodyLen = 2 + topicBuf.length + payloadBuf.length;
  const headerByte = 0x30 | (retain ? 0x01 : 0x00);
  return Buffer.concat([
    Buffer.from([headerByte]),
    encodeVarInt(bodyLen),
    topicLenBuf,
    topicBuf,
    payloadBuf
  ]);
}

function broadcastPublish(topic, payloadBuf, retain = false, sender = null) {
  if (retain) {
    if (payloadBuf.length === 0) {
      retainedMessages.delete(topic);
    } else {
      retainedMessages.set(topic, payloadBuf);
    }
  }

  const pkt = buildPublishPacket(topic, payloadBuf, false);
  for (const c of clients) {
    if (!c.connected) continue;
    for (const subPattern of c.subscriptions) {
      if (mqttTopicMatches(subPattern, topic)) {
        c.sendPacket(pkt);
        break;
      }
    }
  }

  const preview = payloadBuf.toString("utf8");
  const shortPreview = preview.length > 90 ? preview.slice(0, 87) + "..." : preview;
  console.log(
    `[MQTT] ${sender ? sender.clientId : "system"} -> ${topic}${retain ? " (retain)" : ""}: ${shortPreview}`
  );
}

// ============================================================================
// 2. MQTT 3.1.1 Stream-Parser & Protokoll-Handler (für TCP & WebSocket)
// ============================================================================

class MqttSession {
  constructor(sendRawFn, remoteLabel, destroyTransportFn = null) {
    this.sendPacket = sendRawFn;
    this.remoteLabel = remoteLabel;
    this.destroyTransport = destroyTransportFn;
    this.clientId = `anon_${Math.random().toString(16).slice(2, 7)}`;
    this.connected = false;
    this.cleanDisconnect = false;
    this.subscriptions = new Set();
    this.will = null;
    this.rxBuffer = Buffer.alloc(0);
  }

  onData(chunk) {
    this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);

    while (this.rxBuffer.length >= 2) {
      const byte1 = this.rxBuffer[0];
      const msgType = byte1 >> 4;
      const flags = byte1 & 0x0f;

      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let completeLen = false;

      while (idx < this.rxBuffer.length && idx <= 4) {
        const b = this.rxBuffer[idx++];
        remLen += (b & 0x7f) * multiplier;
        multiplier *= 128;
        if ((b & 0x80) === 0) {
          completeLen = true;
          break;
        }
      }

      if (!completeLen) return;
      if (this.rxBuffer.length < idx + remLen) return;

      const body = this.rxBuffer.subarray(idx, idx + remLen);
      this.rxBuffer = this.rxBuffer.subarray(idx + remLen);

      this._handlePacket(msgType, flags, body);
    }
  }

  _readString(buf, offset) {
    if (offset + 2 > buf.length) return { str: "", next: buf.length };
    const len = buf.readUInt16BE(offset);
    const str = buf.subarray(offset + 2, offset + 2 + len).toString("utf8");
    return { str, next: offset + 2 + len };
  }

  _readBytes(buf, offset) {
    if (offset + 2 > buf.length) return { data: Buffer.alloc(0), next: buf.length };
    const len = buf.readUInt16BE(offset);
    const data = Buffer.from(buf.subarray(offset + 2, offset + 2 + len));
    return { data, next: offset + 2 + len };
  }

  _handlePacket(msgType, flags, body) {
    switch (msgType) {
      case 1: {
        // CONNECT
        let pos = 0;
        const proto = this._readString(body, pos);
        pos = proto.next;
        const level = body[pos++];
        const connectFlags = body[pos++];
        const keepAlive = body.readUInt16BE(pos);
        pos += 2;

        const cid = this._readString(body, pos);
        pos = cid.next;
        if (cid.str) this.clientId = cid.str;

        const hasWill = (connectFlags & 0x04) !== 0;
        const willQos = (connectFlags >> 3) & 0x03;
        const willRetain = (connectFlags & 0x20) !== 0;

        if (hasWill) {
          const wTopic = this._readString(body, pos);
          pos = wTopic.next;
          const wMsg = this._readBytes(body, pos);
          pos = wMsg.next;
          this.will = {
            topic: wTopic.str,
            payload: wMsg.data,
            qos: willQos,
            retain: willRetain
          };
        }

        // MQTT 3.1.1 Session-Takeover: Falls bereits eine ältere Verbindung mit
        // derselben clientId existiert (z. B. nach WLAN-Reconnect des Pico W),
        // diese lautlos ohne Auslösen eines veralteten Last-Will ("offline") schließen!
        for (const existing of [...clients]) {
          if (existing !== this && existing.clientId === this.clientId) {
            existing.cleanDisconnect = true;
            existing.connected = false;
            clients.delete(existing);
            if (typeof existing.destroyTransport === "function") {
              try {
                existing.destroyTransport();
              } catch (_) {}
            }
          }
        }

        this.connected = true;
        clients.add(this);
        console.log(
          `[CONNECT] Client '${this.clientId}' verbunden (${this.remoteLabel}, keepalive=${keepAlive}s)`
        );

        // CONNACK
        this.sendPacket(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        break;
      }

      case 3: {
        // PUBLISH
        const qos = (flags >> 1) & 0x03;
        const retain = (flags & 0x01) !== 0;

        let pos = 0;
        const t = this._readString(body, pos);
        pos = t.next;

        let packetId = null;
        if (qos > 0) {
          packetId = body.readUInt16BE(pos);
          pos += 2;
        }

        const payloadBuf = Buffer.from(body.subarray(pos));

        if (qos === 1 && packetId !== null) {
          const puback = Buffer.alloc(4);
          puback[0] = 0x40;
          puback[1] = 0x02;
          puback.writeUInt16BE(packetId, 2);
          this.sendPacket(puback);
        }

        broadcastPublish(t.str, payloadBuf, retain, this);
        break;
      }

      case 8: {
        // SUBSCRIBE
        if (body.length < 2) break;
        const packetId = body.readUInt16BE(0);
        let pos = 2;
        const granted = [];
        const newTopics = [];

        while (pos < body.length) {
          const sub = this._readString(body, pos);
          pos = sub.next;
          const reqQos = pos < body.length ? body[pos++] & 0x03 : 0;
          this.subscriptions.add(sub.str);
          newTopics.push(sub.str);
          granted.push(Math.min(1, reqQos));
        }

        const subackBody = Buffer.alloc(2 + granted.length);
        subackBody.writeUInt16BE(packetId, 0);
        for (let i = 0; i < granted.length; i++) {
          subackBody[2 + i] = granted[i];
        }
        this.sendPacket(
          Buffer.concat([
            Buffer.from([0x90]),
            encodeVarInt(subackBody.length),
            subackBody
          ])
        );

        for (const [rTopic, rPayload] of retainedMessages.entries()) {
          for (const pat of newTopics) {
            if (mqttTopicMatches(pat, rTopic)) {
              this.sendPacket(buildPublishPacket(rTopic, rPayload, true));
              break;
            }
          }
        }
        break;
      }

      case 10: {
        // UNSUBSCRIBE
        if (body.length < 2) break;
        const packetId = body.readUInt16BE(0);
        let pos = 2;
        while (pos < body.length) {
          const sub = this._readString(body, pos);
          pos = sub.next;
          this.subscriptions.delete(sub.str);
        }
        const unsuback = Buffer.alloc(4);
        unsuback[0] = 0xb0;
        unsuback[1] = 0x02;
        unsuback.writeUInt16BE(packetId, 2);
        this.sendPacket(unsuback);
        break;
      }

      case 12: {
        // PINGREQ -> PINGRESP
        this.sendPacket(Buffer.from([0xd0, 0x00]));
        break;
      }

      case 14: {
        // DISCONNECT
        this.cleanDisconnect = true;
        this.onClose();
        break;
      }

      default:
        break;
    }
  }

  onClose() {
    if (!this.connected) return;
    this.connected = false;
    clients.delete(this);
    console.log(
      `[DISCONNECT] Client '${this.clientId}' getrennt (${this.cleanDisconnect ? "sauber" : "Verbindungsabbruch"})`
    );

    const hasActiveSameClient = [...clients].some(
      (c) => c.connected && c.clientId === this.clientId
    );

    if (!this.cleanDisconnect && !hasActiveSameClient && this.will && this.will.topic) {
      console.log(
        `[LAST WILL] Sende Last Will für '${this.clientId}': ${this.will.topic} = ${this.will.payload.toString("utf8")}`
      );
      broadcastPublish(
        this.will.topic,
        this.will.payload,
        Boolean(this.will.retain),
        null
      );
    }
  }
}

// ============================================================================
// 3. TCP-Server auf Port 1883 (für Raspberry Pi Pico W)
// ============================================================================

function attachTcpSocketToMqttSession(socket, label) {
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 10000);
  const session = new MqttSession(
    (pkt) => {
      if (!socket.destroyed) {
        try {
          socket.write(pkt);
        } catch (_) {}
      }
    },
    label,
    () => {
      if (!socket.destroyed) {
        socket.destroy();
      }
    }
  );

  socket.on("data", (chunk) => session.onData(chunk));
  socket.on("close", () => session.onClose());
  socket.on("error", () => session.onClose());

  // Sendet die Gegenstelle innerhalb von 5 s kein MQTT-CONNECT, Verbindung schließen
  // (verhindert "tote" Sitzungen)
  const connectTimer = setTimeout(() => {
    if (!session.connected && !socket.destroyed) {
      console.log(`[TCP] ${label}: kein MQTT-CONNECT erhalten – Verbindung geschlossen`);
      socket.destroy();
    }
  }, MQTT_CONNECT_TIMEOUT_MS);
  socket.once("close", () => clearTimeout(connectTimer));
  return session;
}

const tcpServer = net.createServer((socket) => {
  const label = `TCP ${socket.remoteAddress}:${socket.remotePort}`;
  attachTcpSocketToMqttSession(socket, label);
});

// ============================================================================
// 4. WebSocket-Server auf Port 9001 (für Browser-Dashboard)
// ============================================================================

function encodeWsFrame(payloadBuf, opcode = 0x02) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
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
  return Buffer.concat([header, payloadBuf]);
}

const wsHttpServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("MQTT over WebSockets Broker laeuft auf Port " + WS_PORT + "\n");
});

wsHttpServer.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }

  const accept = crypto
    .createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");

  const protoHeader = req.headers["sec-websocket-protocol"] || "";
  const selectedProto = protoHeader
    .split(",")
    .map((s) => s.trim())
    .find((p) => p.startsWith("mqtt"));

  const headers = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`
  ];
  if (selectedProto) {
    headers.push(`Sec-WebSocket-Protocol: ${selectedProto}`);
  }
  socket.write(headers.join("\r\n") + "\r\n\r\n");

  const label = `WS ${socket.remoteAddress}:${socket.remotePort}`;
  const session = new MqttSession((pkt) => {
    if (!socket.destroyed) {
      try {
        socket.write(encodeWsFrame(pkt, 0x02));
      } catch (_) {}
    }
  }, label);

  let wsRx = Buffer.alloc(0);

  socket.on("data", (chunk) => {
    wsRx = Buffer.concat([wsRx, chunk]);

    while (wsRx.length >= 2) {
      const b0 = wsRx[0];
      const b1 = wsRx[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (wsRx.length < 4) return;
        payloadLen = wsRx.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (wsRx.length < 10) return;
        payloadLen = Number(wsRx.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (wsRx.length < offset + maskLen + payloadLen) return;

      const maskKey = masked ? wsRx.subarray(offset, offset + 4) : null;
      offset += maskLen;

      const frameData = Buffer.from(wsRx.subarray(offset, offset + payloadLen));
      wsRx = wsRx.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < frameData.length; i++) {
          frameData[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x08) {
        session.onClose();
        socket.end();
        return;
      } else if (opcode === 0x09) {
        socket.write(encodeWsFrame(frameData, 0x0a));
      } else if (opcode === 0x01 || opcode === 0x02 || opcode === 0x00) {
        session.onData(frameData);
      }
    }
  });

  socket.on("close", () => session.onClose());
  socket.on("error", () => session.onClose());
});

// ============================================================================
// 5. Statischer HTTP-Server auf Port 8000 (tolerant falls Port 8000 schon läuft)
// ============================================================================

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

const webServer = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const relPath = urlPath === "/" ? "/dashboard.html" : urlPath;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
  const fullPath = path.join(WEB_ROOT, safePath);

  if (!fullPath.startsWith(WEB_ROOT)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404 Nicht gefunden: " + safePath);
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    res.end(data);
  });
});

// ============================================================================
// 6. Start & Fehlerbehandlung bei bereits belegten Ports
// ============================================================================

function getLocalIPv4Addresses() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const a of addrs || []) {
      if (a.family === "IPv4" && !a.internal) {
        list.push(`${name}: ${a.address}`);
      }
    }
  }
  return list;
}

function printStartupBanner(httpStatusText) {
  const ips = getLocalIPv4Addresses();
  console.log("============================================================");
  console.log("Digital Twin – MQTT-Broker & Web-Server aktiv!");
  console.log(`- MQTT TCP (für Pico W)      : 0.0.0.0:${TCP_PORT}`);
  console.log(`- MQTT WebSocket (Dashboard) : ws://localhost:${WS_PORT}`);
  console.log(`- Dashboard im Browser       : ${httpStatusText}`);
  if (ips.length > 0) {
    console.log(`- IP-Adresse(n) dieses PCs   : ${ips.join(" | ")}`);
    console.log(`  (Diese IP kannst du in pico/config.py als BROKER_IP eintragen)`);
  } else {
    console.log(`- Hinweis                    : Noch mit keinem WLAN verbunden`);
  }
  console.log("============================================================");
}

tcpServer.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `[FEHLER] Port ${TCP_PORT} (MQTT TCP) ist bereits belegt! Bitte laufenden Broker beenden mit: lsof -ti :1883 -ti :9001 | xargs kill -9`
    );
    process.exit(1);
  }
});

wsHttpServer.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `[FEHLER] Port ${WS_PORT} (MQTT WebSocket) ist bereits belegt! Bitte laufenden Broker beenden mit: lsof -ti :1883 -ti :9001 | xargs kill -9`
    );
    process.exit(1);
  }
});

webServer.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    // Kein Absturz, wenn Port 8000 bereits durch python3 -m http.server 8000 bedient wird!
    printStartupBanner(`http://localhost:${HTTP_PORT}/dashboard.html (Port ${HTTP_PORT} lief bereits)`);
  } else {
    console.error("[HTTP-Server Fehler]:", err.message);
  }
});

tcpServer.listen(TCP_PORT, "0.0.0.0", () => {
  wsHttpServer.listen(WS_PORT, "0.0.0.0", () => {
    webServer.listen(HTTP_PORT, "0.0.0.0", () => {
      printStartupBanner(`http://localhost:${HTTP_PORT}/dashboard.html`);
    });
  });
});
