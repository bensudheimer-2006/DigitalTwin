/**
 * MQTT-Bridge (web/js/mqtt-bridge.js)
 * Kapselt die WebSocket-MQTT-Verbindung zum Mosquitto-Broker, Publish/Subscribe,
 * Wildcard-Routing (+ und #), Wiederverbinden sowie Last-Will-Unterstützung.
 */

import { BROKER_URL } from "./config.js";

/**
 * Prüft, ob ein konkretes MQTT-Topic auf ein Filter-Pattern (mit + und #) passt.
 */
export function mqttTopicMatches(pattern, topic) {
  if (pattern === "#" || pattern === topic) return true;
  const patternParts = pattern.split("/");
  const topicParts = topic.split("/");

  for (let i = 0; i < patternParts.length; i++) {
    const p = patternParts[i];
    if (p === "#") {
      return true;
    }
    if (i >= topicParts.length) {
      return false;
    }
    if (p !== "+" && p !== topicParts[i]) {
      return false;
    }
  }
  return patternParts.length === topicParts.length;
}

export class MqttBridge {
  /**
   * @param {Object} options
   * @param {string} [options.brokerUrl] - WebSocket-URL des Brokers (Standard aus config.js)
   * @param {string} [options.clientPrefix] - Präfix für die Client-ID ("dashboard" oder "twin")
   * @param {Object} [options.will] - Optionaler Last Will { topic, payload, qos, retain }
   * @param {Object} [options.onlineMessage] - Optionale Online-Meldung bei Connect { topic, payload, retain }
   */
  constructor(options = {}) {
    this.brokerUrl = options.brokerUrl || BROKER_URL;
    const prefix = options.clientPrefix || "client";
    this.clientId = `${prefix}_${Math.random().toString(16).slice(2, 8)}`;
    this.will = options.will || null;
    this.onlineMessage = options.onlineMessage || null;

    this.client = null;
    this.connected = false;
    this._topicHandlers = [];
    this._statusListeners = new Set();
    this._rawListeners = new Set();
    this._subscribedFilters = new Set(["roboter/#"]);
  }

  /**
   * Startet die Verbindung zum MQTT-Broker über WebSockets.
   */
  connect(customUrl) {
    if (customUrl) {
      this.brokerUrl = customUrl;
    }
    if (this.client) {
      try {
        this.client.end(true);
      } catch (_) {}
      this.client = null;
    }

    const mqttLib = typeof window !== "undefined" ? window.mqtt : null;
    if (!mqttLib || typeof mqttLib.connect !== "function") {
      console.error("mqtt.min.js wurde nicht geladen!");
      this._notifyStatus("error", "mqtt.min.js fehlt");
      return this;
    }

    const connectOpts = {
      clientId: this.clientId,
      keepalive: 25,
      clean: true,
      reconnectPeriod: 2500,
      connectTimeout: 6000
    };

    if (this.will && this.will.topic) {
      connectOpts.will = {
        topic: this.will.topic,
        payload:
          typeof this.will.payload === "string"
            ? this.will.payload
            : JSON.stringify(this.will.payload),
        qos: this.will.qos || 0,
        retain: Boolean(this.will.retain)
      };
    }

    this._notifyStatus("connecting");
    this.client = mqttLib.connect(this.brokerUrl, connectOpts);

    this.client.on("connect", () => {
      this.connected = true;
      for (const filter of this._subscribedFilters) {
        this.client.subscribe(filter, { qos: 0 });
      }
      if (this.onlineMessage && this.onlineMessage.topic) {
        this.publish(this.onlineMessage.topic, this.onlineMessage.payload, {
          retain: Boolean(this.onlineMessage.retain),
          rawText: typeof this.onlineMessage.payload === "string"
        });
      }
      this._notifyStatus("online");
    });

    this.client.on("reconnect", () => {
      this.connected = false;
      this._notifyStatus("reconnecting");
    });

    this.client.on("offline", () => {
      this.connected = false;
      this._notifyStatus("offline");
    });

    this.client.on("close", () => {
      this.connected = false;
      this._notifyStatus("offline");
    });

    this.client.on("error", (err) => {
      this._notifyStatus("error", err ? err.message : "Verbindungsfehler");
    });

    this.client.on("message", (topic, payloadBuffer, packet) => {
      const rawString =
        payloadBuffer && typeof payloadBuffer.toString === "function"
          ? payloadBuffer.toString()
          : String(payloadBuffer ?? "");

      this._dispatchIncoming(topic, rawString, {
        retain: Boolean(packet && packet.retain),
        qos: (packet && packet.qos) || 0,
        direction: "rx",
        simulated: false
      });
    });

    return this;
  }

  /**
   * Abonniert ein MQTT-Topic oder Wildcard-Muster (z. B. "roboter/#").
   * Callback-Signatur: (parsedData, topic, rawString, meta) => void
   */
  subscribe(topicPattern, callback) {
    this._subscribedFilters.add(topicPattern);
    if (this.client && this.connected) {
      this.client.subscribe(topicPattern, { qos: 0 });
    }
    if (typeof callback === "function") {
      this._topicHandlers.push({ pattern: topicPattern, callback });
    }
    return () => {
      this._topicHandlers = this._topicHandlers.filter(
        (h) => !(h.pattern === topicPattern && h.callback === callback)
      );
    };
  }

  /**
   * Publiziert eine Nachricht an den Broker.
   * Objekte werden automatisch als UTF-8 JSON serialisiert; Strings bei rawText=true unverändert gesendet.
   */
  publish(topic, payload, options = {}) {
    const isRawText =
      options.rawText === true ||
      (typeof payload === "string" && (payload === "online" || payload === "offline"));

    const rawString = isRawText
      ? String(payload)
      : typeof payload === "string"
      ? payload
      : JSON.stringify(payload);

    const retain = Boolean(options.retain);
    const qos = options.qos || 0;

    // Im Live-Log als ausgehende Nachricht (TX) vermerken
    this._notifyRaw({
      ts: Date.now(),
      topic,
      raw: rawString,
      retain,
      direction: "tx",
      simulated: !this.connected
    });

    if (this.client && this.connected) {
      this.client.publish(topic, rawString, { qos, retain });
      return true;
    }
    return false;
  }

  /**
   * Speist eine Nachricht lokal ein (z. B. für den lokalen Demo-/Test-Simulator im Dashboard),
   * sodass alle Subscriber und das MQTT-Nachrichtenlog exakt wie bei echten Broker-Paketen reagieren.
   */
  injectLocalMessage(topic, payload, meta = {}) {
    const rawString =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    this._dispatchIncoming(topic, rawString, {
      retain: Boolean(meta.retain),
      qos: 0,
      direction: meta.direction || "rx",
      simulated: true
    });
  }

  _dispatchIncoming(topic, rawString, meta) {
    let parsed = rawString;
    const trimmed = rawString.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        parsed = JSON.parse(trimmed);
      } catch (_) {
        parsed = rawString;
      }
    }

    this._notifyRaw({
      ts: Date.now(),
      topic,
      raw: rawString,
      parsed,
      retain: meta.retain,
      direction: meta.direction || "rx",
      simulated: Boolean(meta.simulated)
    });

    for (const handler of this._topicHandlers) {
      if (mqttTopicMatches(handler.pattern, topic)) {
        try {
          handler.callback(parsed, topic, rawString, meta);
        } catch (err) {
          console.error(`[MqttBridge] Fehler im Handler für ${topic}:`, err);
        }
      }
    }
  }

  /**
   * Registriert einen Listener für Verbindungsstatus-Änderungen ("online", "offline", "connecting", "reconnecting", "error").
   */
  onStatusChange(listener) {
    this._statusListeners.add(listener);
    return () => this._statusListeners.delete(listener);
  }

  /**
   * Registriert einen Listener für alle ein- und ausgehenden MQTT-Nachrichten (für das Live-Log).
   */
  onRawMessage(listener) {
    this._rawListeners.add(listener);
    return () => this._rawListeners.delete(listener);
  }

  _notifyStatus(state, detail = "") {
    for (const fn of this._statusListeners) {
      try {
        fn({ state, connected: this.connected, brokerUrl: this.brokerUrl, detail });
      } catch (err) {
        console.error(err);
      }
    }
  }

  _notifyRaw(entry) {
    for (const fn of this._rawListeners) {
      try {
        fn(entry);
      } catch (err) {
        console.error(err);
      }
    }
  }
}

export default MqttBridge;
