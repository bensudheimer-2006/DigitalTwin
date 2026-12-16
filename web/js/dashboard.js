/**
 * Dashboard-Steuerungslogik (web/js/dashboard.js)
 * Implementiert alle Anforderungen aus Abschnitt 6, 9 und 10 des Datenblatts:
 * - Statuslämpchen (Broker, Twin, Pico via Last Will) + Modus-Anzeige
 * - Kachel „Messung“ (Soll, 6 Abstände, Eckpunkte, Zähler i.O./n.i.O., letzte 10 Zyklen)
 * - Kachel „Temperaturen“ (4 Gelenke, Quelle sim/pico, 60s-Chart mit 60/70-°C-Linien, Slider 20–100 °C, „Fehler auslösen“)
 * - Kachel „Steuerung“ (Start mit Hysterese-Sperre & Begründung, Pause, Neue Leinwand, Geschwindigkeit 0,5x–3x, Alarm quittieren)
 * - Alarm-Banner + abschaltbarer Web-Audio-Signalton
 * - Ersatzteil-Panel (aus data/ersatzteile.json) + simulierte Bestellung an roboter/bestellung
 * - MQTT-Nachrichten-Log (letzte 50 Nachrichten mit Topic-Filter)
 * - Optionaler lokaler Demo-Simulator zum vollständigen Testen ohne laufenden Twin/Broker
 */

import {
  BROKER_URL,
  WARNUNG_C,
  ALARM_C,
  NEUSTART_UNTER_C,
  T_UMGEBUNG_C,
  SLIDER_MIN_C,
  SLIDER_MAX_C,
  FEHLER_AUSLOESEN_C,
  VERLAUF_FENSTER_S,
  MQTT_LOG_LIMIT,
  MESSUNG_HISTORIE_LIMIT,
  TOLERANZ_MM,
  GELENKE,
  TOPICS
} from "./config.js?v=3";
import { MqttBridge } from "./mqtt-bridge.js?v=3";
import { RobotScene3D } from "./scene.js?v=3";
import { RobotSimulation } from "./sim.js?v=3";

// Instanzen für den eingebetteten 3D Digital Twin
let scene3d = null;
let robotSim = null;

// Fallback-Ersatzteildaten (identisch zu web/data/ersatzteile.json)
const FALLBACK_ERSATZTEILE = [
  { gelenk: 1, bezeichnung: "Servomotor Basis", modell: "SM-400 (Demo)", artikelnr: "ET-1001", preis_eur: 489.0, lager: 3, lieferzeit_tage: 2, abteilung: "Einkauf / Instandhaltung" },
  { gelenk: 2, bezeichnung: "Servomotor Schulter", modell: "SM-300 (Demo)", artikelnr: "ET-1002", preis_eur: 412.0, lager: 1, lieferzeit_tage: 3, abteilung: "Einkauf / Instandhaltung" },
  { gelenk: 3, bezeichnung: "Servomotor Ellbogen", modell: "SM-200 (Demo)", artikelnr: "ET-1003", preis_eur: 335.0, lager: 0, lieferzeit_tage: 7, abteilung: "Einkauf / Instandhaltung" },
  { gelenk: 4, bezeichnung: "Servomotor Handgelenk", modell: "SM-100 (Demo)", artikelnr: "ET-1004", preis_eur: 259.0, lager: 2, lieferzeit_tage: 2, abteilung: "Einkauf / Instandhaltung" }
];

// ============================================================================
// Hilfsfunktionen für deutsche Zahlen- und Zeitformatierung
// ============================================================================

function fmtTemp(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "–";
  return Number(val).toFixed(1).replace(".", ",");
}

function fmtMm(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "–";
  return Number(val).toFixed(2).replace(".", ",");
}

function fmtEur(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "–";
  return Number(val).toFixed(2).replace(".", ",") + " €";
}

function fmtTimeClock(ts) {
  const d = new Date(ts || Date.now());
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0").slice(0, 2);
  return `${hh}:${mm}:${ss}.${ms}`;
}

function fmtDateTimeShort(ts) {
  const d = new Date(ts || Date.now());
  return d.toLocaleString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function gaussNoise(sigma = 0.05) {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return sigma * Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

// ============================================================================
// Zentraler Dashboard-Zustand
// ============================================================================

const state = {
  brokerStatus: "offline",
  twinStatus: "offline",
  picoStatus: "offline",
  modus: "betrieb", // betrieb | pause | warnung | alarm_halt
  position: { ziel: "–", phase: "bereit" },
  geschwindigkeit: 1.0,

  // Alarm- und Quittierzustand (für Neustart-Hysterese gemäß Abschnitt 9.5)
  alarmAktiv: false,
  alarmQuittiert: true,
  alarmGelenk: 4,
  alarmTemperatur: 72.0,

  // Gelenkzustände 1..4
  gelenke: {
    1: { wert: 31.2, quelle: "sim", history: [] },
    2: { wert: 36.8, quelle: "sim", history: [] },
    3: { wert: 42.1, quelle: "sim", history: [] },
    4: { wert: 47.5, quelle: "sim", history: [] }
  },

  // Messungen
  letzteMessung: null,
  messungHistorie: [],
  zaehlerIO: 0,
  zaehlerNIO: 0,
  demoZyklusNr: 0,

  // Ersatzteile & Bestellungen
  ersatzteile: [...FALLBACK_ERSATZTEILE],
  selectedErsatzteilGelenk: 4,
  bestellZaehler: 42,
  bestellungen: [],

  // MQTT-Nachrichtenlog (max. 50)
  mqttLog: [],
  mqttFilter: "",

  // Audio & Demo-Simulator
  audioEnabled: true,
  audioCtx: null,
  demoRunning: false,
  demoIntervalId: null,
  demoMessungTick: 0
};

// Initiale Verlaufsdaten (letzte 15 s) füllen, damit die Charts sofort eine Basislinie zeigen
const initNow = Date.now();
for (const g of GELENKE) {
  const arr = [];
  for (let i = 15; i >= 0; i--) {
    arr.push({
      ts: initNow - i * 1000,
      wert: g.zielTempNormal - 1.5 + Math.sin(i * 0.5) * 0.2
    });
  }
  state.gelenke[g.nr].wert = arr[arr.length - 1].wert;
  state.gelenke[g.nr].history = arr;
}

// ============================================================================
// Web Audio Signalton für Alarm (Abschnitt 10.2)
// ============================================================================

function playAlarmTone() {
  if (!state.audioEnabled) return;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!state.audioCtx) {
      state.audioCtx = new AudioContextClass();
    }
    if (state.audioCtx.state === "suspended") {
      state.audioCtx.resume();
    }

    const now = state.audioCtx.currentTime;
    // Doppelter kurzer Industrie-Warnton (880 Hz / 1180 Hz)
    [0, 0.16].forEach((offset, idx) => {
      const osc = state.audioCtx.createOscillator();
      const gain = state.audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(idx === 0 ? 880 : 1180, now + offset);
      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.18, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.12);
      osc.connect(gain);
      gain.connect(state.audioCtx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.13);
    });
  } catch (err) {
    // Browser blockiert Audio vor erster Nutzerinteraktion -> ignorieren
  }
}

// ============================================================================
// DOM- Aufbau für die 4 Gelenk-Karten (Kachel „Temperaturen“)
// ============================================================================

const jointDomRefs = {};

function buildJointCards() {
  const container = document.getElementById("joints-container");
  if (!container) return;
  container.innerHTML = "";

  for (const g of GELENKE) {
    const card = document.createElement("div");
    card.className = "joint-card";
    card.id = `joint-card-${g.nr}`;

    const initialVal = Math.round(state.gelenke[g.nr].wert);

    card.innerHTML = `
      <div class="joint-header">
        <div class="joint-title-wrap">
          <span class="joint-title">Gelenk ${g.nr} – ${g.name}</span>
          <span class="joint-norm-hint">Normalbetrieb: ${g.normalbereich}</span>
        </div>
        <div class="joint-right-meta">
          <span class="source-badge" id="joint-source-${g.nr}" title="Datenquelle (sim = Simulation, pico = Raspberry Pi Pico W)">
            sim
          </span>
          <span class="joint-temp-value" id="joint-temp-${g.nr}">
            ${fmtTemp(state.gelenke[g.nr].wert)} °C
          </span>
        </div>
      </div>

      <div class="joint-chart-wrap">
        <canvas class="joint-chart-canvas" id="joint-canvas-${g.nr}" width="420" height="92"></canvas>
      </div>

      <div class="joint-controls">
        <div class="joint-slider-wrap">
          <input
            type="range"
            id="joint-slider-${g.nr}"
            min="${SLIDER_MIN_C}"
            max="${SLIDER_MAX_C}"
            step="1"
            value="${initialVal}"
            aria-label="Temperatur Gelenk ${g.nr} manuell setzen"
          />
          <span class="slider-readout" id="joint-slider-val-${g.nr}">${initialVal} °C</span>
        </div>
        <button
          type="button"
          class="btn btn-sm btn-danger-outline"
          id="joint-fault-btn-${g.nr}"
          title="Setzt Gelenk ${g.nr} sofort auf ${FEHLER_AUSLOESEN_C} °C (löst Übertemperatur-Alarm aus)"
        >
          Fehler (${FEHLER_AUSLOESEN_C} °C)
        </button>
      </div>
    `;

    container.appendChild(card);

    const slider = card.querySelector(`#joint-slider-${g.nr}`);
    const sliderReadout = card.querySelector(`#joint-slider-val-${g.nr}`);
    const faultBtn = card.querySelector(`#joint-fault-btn-${g.nr}`);
    const canvas = card.querySelector(`#joint-canvas-${g.nr}`);

    slider.addEventListener("input", () => {
      sliderReadout.textContent = `${slider.value} °C`;
    });

    slider.addEventListener("change", () => {
      const targetTemp = Number(slider.value);
      setManualJointTemperature(g.nr, targetTemp);
    });

    faultBtn.addEventListener("click", () => {
      slider.value = String(FEHLER_AUSLOESEN_C);
      sliderReadout.textContent = `${FEHLER_AUSLOESEN_C} °C`;
      setManualJointTemperature(g.nr, FEHLER_AUSLOESEN_C);
    });

    jointDomRefs[g.nr] = {
      card,
      sourceEl: card.querySelector(`#joint-source-${g.nr}`),
      tempEl: card.querySelector(`#joint-temp-${g.nr}`),
      slider,
      sliderReadout,
      canvas
    };
  }
}

// ============================================================================
// 60-Sekunden-Verlaufsgrafik je Gelenk zeichnen (mit Linien bei 60 °C & 70 °C)
// ============================================================================

function drawJointChart(gelenkNr) {
  const ref = jointDomRefs[gelenkNr];
  if (!ref || !ref.canvas) return;
  const canvas = ref.canvas;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const wrap = canvas.parentElement || canvas;
  const rect = wrap.getBoundingClientRect();
  const w = Math.max(140, Math.floor(rect.width || 360));
  const h = Math.max(40, Math.floor(rect.height || 76));

  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  ctx.save();
  ctx.scale(dpr, dpr);

  // Hintergrund
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);

  // Y-Skala: 20 °C bis 100 °C
  const minT = 20;
  const maxT = 100;
  const padLeft = 32;
  const padRight = 8;
  const padTop = 8;
  const padBottom = 14;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  const tempToY = (t) => {
    const clamped = Math.max(minT, Math.min(maxT, t));
    return padTop + plotH * (1 - (clamped - minT) / (maxT - minT));
  };

  // Dezentrales Hilfsraster bei 40 °C und 80 °C
  ctx.strokeStyle = "#f0f0f2";
  ctx.lineWidth = 1;
  for (const gridT of [40, 80]) {
    const y = tempToY(gridT);
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(w - padRight, y);
    ctx.stroke();
  }

  // Grenzlinie 60 °C (Warnung - gelb/orange gestrichelt)
  const y60 = tempToY(WARNUNG_C);
  ctx.save();
  ctx.strokeStyle = "#eab308";
  ctx.lineWidth = 1.25;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(padLeft, y60);
  ctx.lineTo(w - padRight, y60);
  ctx.stroke();
  ctx.restore();

  // Grenzlinie 70 °C (Alarm - rot gestrichelt)
  const y70 = tempToY(ALARM_C);
  ctx.save();
  ctx.strokeStyle = "#dc2626";
  ctx.lineWidth = 1.25;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(padLeft, y70);
  ctx.lineTo(w - padRight, y70);
  ctx.stroke();
  ctx.restore();

  // Y-Achsen-Beschriftung (20°, 60°, 70°, 100°)
  ctx.font = "600 9px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  ctx.fillStyle = "#a1a1aa";
  ctx.fillText("100°", padLeft - 4, tempToY(100));
  ctx.fillText("20°", padLeft - 4, tempToY(20));

  ctx.fillStyle = "#b45309";
  ctx.fillText("60°", padLeft - 4, y60);

  ctx.fillStyle = "#b91c1c";
  ctx.fillText("70°", padLeft - 4, y70);

  // Zeitachse unten (-60s bis 0s)
  ctx.fillStyle = "#a1a1aa";
  ctx.textAlign = "left";
  ctx.fillText("-60 s", padLeft, h - 4);
  ctx.textAlign = "right";
  ctx.fillText("jetzt", w - padRight, h - 4);

  // Temperaturkurve der letzten 60 Sekunden zeichnen
  const now = Date.now();
  const windowMs = VERLAUF_FENSTER_S * 1000;
  const startTs = now - windowMs;
  const joint = state.gelenke[gelenkNr];
  const points = joint.history.filter((p) => p.ts >= startTs - 2000);

  if (points.length > 0) {
    const currentT = joint.wert;
    let strokeColor = "#1d1d1f";
    let gradTop = "rgba(29, 29, 31, 0.14)";
    let gradBottom = "rgba(29, 29, 31, 0.0)";
    if (currentT >= ALARM_C) {
      strokeColor = "#ff3b30";
      gradTop = "rgba(255, 59, 48, 0.22)";
      gradBottom = "rgba(255, 59, 48, 0.0)";
    } else if (currentT >= WARNUNG_C) {
      strokeColor = "#ff9f0a";
      gradTop = "rgba(255, 159, 10, 0.22)";
      gradBottom = "rgba(255, 159, 10, 0.0)";
    }

    const coords = points.map((p) => {
      const ratio = Math.max(0, Math.min(1, (p.ts - startTs) / windowMs));
      return {
        x: padLeft + ratio * plotW,
        y: tempToY(p.wert)
      };
    });

    // Aktuellen Zeitpunkt am rechten Rand ergänzen
    coords.push({
      x: padLeft + plotW,
      y: tempToY(currentT)
    });

    // Sanfter vertikaler Farbverlauf unter der Kurve (Apple-Chart-Stil)
    const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
    grad.addColorStop(0, gradTop);
    grad.addColorStop(1, gradBottom);

    ctx.beginPath();
    ctx.moveTo(coords[0].x, padTop + plotH);
    for (const c of coords) {
      ctx.lineTo(c.x, c.y);
    }
    ctx.lineTo(coords[coords.length - 1].x, padTop + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Kurvenlinie
    ctx.beginPath();
    coords.forEach((c, idx) => {
      if (idx === 0) ctx.moveTo(c.x, c.y);
      else ctx.lineTo(c.x, c.y);
    });
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();

    // Endpunkt rechts mit weißem Ring
    const last = coords[coords.length - 1];
    ctx.beginPath();
    ctx.arc(last.x, last.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(last.x, last.y, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = strokeColor;
    ctx.fill();
  }

  ctx.restore();
}

function drawAllCharts() {
  for (const g of GELENKE) {
    drawJointChart(g.nr);
  }
}

// ============================================================================
// UI-Aktualisierungen (Statuslämpchen, Modus, Temperaturen, Alarm & Hysterese)
// ============================================================================

function updateLampElement(lampId, textId, statusStr) {
  const lamp = document.getElementById(lampId);
  const text = document.getElementById(textId);
  if (!lamp || !text) return;

  lamp.classList.remove("is-online", "is-offline", "is-connecting");
  const normalized = String(statusStr || "offline").toLowerCase();

  if (normalized === "online") {
    lamp.classList.add("is-online");
    text.textContent = "online";
  } else if (normalized === "connecting" || normalized === "reconnecting") {
    lamp.classList.add("is-connecting");
    text.textContent = "verbinde…";
  } else {
    lamp.classList.add("is-offline");
    text.textContent = "offline";
  }
}

function updateHeaderStatus() {
  updateLampElement("lamp-broker", "lamp-broker-text", state.brokerStatus);
  updateLampElement("lamp-twin", "lamp-twin-text", state.twinStatus);
  updateLampElement("lamp-pico", "lamp-pico-text", state.picoStatus);

  const badge = document.getElementById("header-mode-badge");
  if (badge) {
    badge.className = `mode-badge mode-${state.modus}`;
    badge.textContent = state.modus;
  }
}

function evaluateTemperaturesAndAlarm() {
  // Prüfen, ob ein Gelenk Warnung (>= 60 °C) oder Alarm (>= 70 °C) erreicht hat
  let highestAlarmJoint = null;
  let highestAlarmTemp = -Infinity;
  let anyWarning = false;

  for (const g of GELENKE) {
    const val = state.gelenke[g.nr].wert;
    if (val >= ALARM_C && val > highestAlarmTemp) {
      highestAlarmTemp = val;
      highestAlarmJoint = g.nr;
    } else if (val >= WARNUNG_C) {
      anyWarning = true;
    }
  }

  // Wenn ein Gelenk >= 70 °C erreicht, Alarm auslösen
  if (highestAlarmJoint !== null) {
    const wasActive = state.alarmAktiv;
    state.alarmAktiv = true;
    state.alarmQuittiert = false;
    state.alarmGelenk = highestAlarmJoint;
    state.alarmTemperatur = highestAlarmTemp;
    state.modus = "alarm_halt";

    if (!wasActive) {
      playAlarmTone();
      // Ersatzteil-Panel automatisch auf das betroffene Gelenk schalten (Abschnitt 10.3)
      selectErsatzteilGelenk(highestAlarmJoint);
    }
  } else if (!state.alarmAktiv) {
    // Kein unquittierter Alarm aktiv -> Modus zwischen warnung und betrieb/pause anpassen
    if (state.modus !== "pause") {
      state.modus = anyWarning ? "warnung" : "betrieb";
    }
  }

  updateJointCardsUI();
  updateAlarmBannerAndHystereseUI();
  updateHeaderStatus();
}

function updateJointCardsUI() {
  for (const g of GELENKE) {
    const ref = jointDomRefs[g.nr];
    if (!ref) continue;
    const jState = state.gelenke[g.nr];
    const t = jState.wert;

    // Wichtige Regel zu Gelenk 4 (Abschnitt 6):
    // Ist Pico online, ist die Quelle "pico", sonst "sim"
    const effectiveSource =
      g.nr === 4 && state.picoStatus === "online" ? "pico" : jState.quelle || "sim";

    ref.tempEl.textContent = `${fmtTemp(t)} °C`;
    ref.sourceEl.textContent = effectiveSource;
    ref.sourceEl.classList.toggle("source-pico", effectiveSource === "pico");

    ref.card.classList.remove("state-warn", "state-alarm");
    if (t >= ALARM_C) {
      ref.card.classList.add("state-alarm");
    } else if (t >= WARNUNG_C) {
      ref.card.classList.add("state-warn");
    }

    // Tab im Ersatzteil-Panel rot markieren, wenn dieses Gelenk im Alarm ist
    const tabBtn = document.querySelector(`.et-tab-btn[data-gelenk="${g.nr}"]`);
    if (tabBtn) {
      tabBtn.classList.toggle("has-alarm", t >= ALARM_C);
    }
  }
}

function updateAlarmBannerAndHystereseUI() {
  const banner = document.getElementById("alarm-banner");
  const bannerText = document.getElementById("alarm-banner-text");
  const etCard = document.getElementById("card-ersatzteile");
  const startBtn = document.getElementById("btn-cmd-start");
  const ackBtn = document.getElementById("btn-cmd-ack");
  const hystBox = document.getElementById("hysterese-status-box");
  const hystTitle = document.getElementById("hysterese-title");
  const hystReason = document.getElementById("hysterese-reason");

  // Prüfen, welche Gelenke noch >= 60 °C (NEUSTART_UNTER_C) sind
  const hotJoints = [];
  for (const g of GELENKE) {
    const t = state.gelenke[g.nr].wert;
    if (t >= NEUSTART_UNTER_C) {
      hotJoints.push(`Gelenk ${g.nr} (${fmtTemp(t)} °C)`);
    }
  }

  // Alarm-Banner anzeigen, solange Alarm aktiv oder ein Gelenk >= 70 °C ist
  const showBanner = state.alarmAktiv || state.modus === "alarm_halt";
  if (banner && bannerText) {
    banner.hidden = !showBanner;
    if (showBanner) {
      const currentJointTemp =
        state.gelenke[state.alarmGelenk]?.wert >= ALARM_C
          ? state.gelenke[state.alarmGelenk].wert
          : state.alarmTemperatur;
      bannerText.textContent = `Achtung: Gelenk ${state.alarmGelenk} hat ${fmtTemp(currentJointTemp)} °C – Grenzwert ${ALARM_C} °C überschritten. Roboter gestoppt.`;
    }
  }

  if (etCard) {
    etCard.classList.toggle("is-alarm-highlighted", showBanner);
  }

  // Neustart-Bedingungen nach Alarm gemäß Abschnitt 9.5 prüfen:
  // (a) Alarm wurde quittiert UND (b) alle Gelenke liegen unter 60 °C
  const needsAck = state.alarmAktiv && !state.alarmQuittiert;
  const hasOver60 = hotJoints.length > 0;
  const wasInAlarmState = state.alarmAktiv || state.modus === "alarm_halt";

  let startLocked = false;
  let lockReasons = [];

  if (needsAck) {
    startLocked = true;
    lockReasons.push("(a) Alarm wurde noch nicht quittiert");
  }
  if ((wasInAlarmState || !state.alarmQuittiert) && hasOver60) {
    startLocked = true;
    lockReasons.push(`(b) Hysterese: ${hotJoints.join(", ")} noch ≥ ${NEUSTART_UNTER_C} °C`);
  }
  // Falls aktuell irgendein Gelenk >= 70 °C ist, ist Start ohnehin gesperrt
  for (const g of GELENKE) {
    if (state.gelenke[g.nr].wert >= ALARM_C) {
      startLocked = true;
    }
  }

  if (startBtn) {
    startBtn.disabled = startLocked;
    startBtn.title = startLocked
      ? `Start gesperrt: ${lockReasons.join(" | ")}`
      : "Messroboter starten (sendet {'befehl':'start'})";
  }

  if (ackBtn) {
    ackBtn.disabled = !needsAck && !showBanner;
  }

  if (hystBox && hystTitle && hystReason) {
    hystBox.classList.remove("is-locked", "is-ready");
    if (startLocked) {
      hystBox.classList.add("is-locked");
      hystTitle.textContent = "Neustart gesperrt (Sicherheits-Hysterese)";
      hystReason.textContent = ` Start erst möglich, wenn: ${lockReasons.join(" und ")}.`;
    } else if (wasInAlarmState && state.alarmQuittiert && !hasOver60) {
      hystBox.classList.add("is-ready");
      hystTitle.textContent = "Neustart freigegeben";
      hystReason.textContent =
        "Alarm ist quittiert und alle Gelenke sind unter 60 °C abgekühlt. Klicke auf „Start“, um den Betrieb fortzusetzen.";
    } else {
      hystTitle.textContent = "Freigabe aktiv";
      hystReason.textContent = hasOver60
        ? `Hinweis: ${hotJoints.join(", ")} im Warnbereich (≥ 60 °C), Betrieb läuft weiter.`
        : "Alle Gelenke unter 60 °C, kein aktiver Alarm.";
    }
  }
}

// ============================================================================
// Kachel „Messung“ aktualisieren (Abschnitt 9.2, 9.3 & 10.1)
// ============================================================================

function handleIncomingMessung(payload) {
  if (!payload || typeof payload !== "object") return;

  state.letzteMessung = payload;
  const ergebnis = payload.ergebnis || "i.O.";
  const isIO = ergebnis === "i.O." || ergebnis === "i. O.";

  if (isIO) {
    state.zaehlerIO += 1;
  } else {
    state.zaehlerNIO += 1;
  }

  state.messungHistorie.unshift(payload);
  if (state.messungHistorie.length > MESSUNG_HISTORIE_LIMIT) {
    state.messungHistorie.length = MESSUNG_HISTORIE_LIMIT;
  }

  renderMessungUI();
}

function renderMessungUI() {
  const m = state.letzteMessung;
  document.getElementById("count-io").textContent = String(state.zaehlerIO);
  document.getElementById("count-nio").textContent = String(state.zaehlerNIO);

  if (!m) return;

  const zyklus = m.zyklus ?? "–";
  const dauer = m.dauer_s !== undefined ? Number(m.dauer_s).toFixed(1).replace(".", ",") : "–";
  const sollB = m.soll?.breite_mm ?? 0;
  const sollH = m.soll?.hoehe_mm ?? 0;
  const abst = m.abstaende_mm || {};
  const pkt = m.punkte_mm || {};
  const isIO = m.ergebnis === "i.O." || m.ergebnis === "i. O.";

  document.getElementById("messung-zyklus-tag").textContent = `Zyklus #${zyklus}`;
  document.getElementById("messung-soll-text").textContent = `${sollB} × ${sollH} mm`;
  document.getElementById("messung-dauer-text").textContent =
    `Zyklusdauer: ${dauer} s | Toleranz: ±0,50 mm`;

  const badge = document.getElementById("messung-ergebnis-badge");
  badge.textContent = isIO ? "i. O." : "n. i. O.";
  badge.className = `ergebnis-badge ${isIO ? "is-io" : "is-nio"}`;

  // Abstände & Abweichungen prüfen (Abschnitt 9.2):
  // AB & CD = Höhe (linke/rechte Kante), BC & DA = Breite (obere/untere Kante)
  const diffAB = Math.abs((abst.AB ?? sollH) - sollH);
  const diffBC = Math.abs((abst.BC ?? sollB) - sollB);
  const diffCD = Math.abs((abst.CD ?? sollH) - sollH);
  const diffDA = Math.abs((abst.DA ?? sollB) - sollB);
  const diffABCD = Math.abs((abst.AB ?? 0) - (abst.CD ?? 0));
  const diffACBD = Math.abs((abst.AC ?? 0) - (abst.BD ?? 0));

  updateDistanceCard("AB", abst.AB, `Δ Soll: ${(abst.AB - sollH >= 0 ? "+" : "")}${fmtMm(abst.AB - sollH)} mm`, diffAB > TOLERANZ_MM);
  updateDistanceCard("BC", abst.BC, `Δ Soll: ${(abst.BC - sollB >= 0 ? "+" : "")}${fmtMm(abst.BC - sollB)} mm`, diffBC > TOLERANZ_MM);
  updateDistanceCard("CD", abst.CD, `Δ Soll: ${(abst.CD - sollH >= 0 ? "+" : "")}${fmtMm(abst.CD - sollH)} mm`, diffCD > TOLERANZ_MM);
  updateDistanceCard("DA", abst.DA, `Δ Soll: ${(abst.DA - sollB >= 0 ? "+" : "")}${fmtMm(abst.DA - sollB)} mm`, diffDA > TOLERANZ_MM);
  updateDistanceCard("AC", abst.AC, `|AB − CD|: ${fmtMm(diffABCD)} mm`, diffABCD > TOLERANZ_MM);
  updateDistanceCard("BD", abst.BD, `|AC − BD|: ${fmtMm(diffACBD)} mm`, diffACBD > TOLERANZ_MM);

  // Eckpunkte A, B, C, D
  for (const corner of ["A", "B", "C", "D"]) {
    const el = document.getElementById(`punkt-${corner}`);
    if (el && Array.isArray(pkt[corner])) {
      el.textContent = `(${fmtMm(pkt[corner][0])} | ${fmtMm(pkt[corner][1])})`;
    }
  }

  // Historientabelle der letzten 10 Zyklen
  const tbody = document.getElementById("messung-history-tbody");
  if (tbody) {
    tbody.innerHTML = state.messungHistorie
      .map((entry) => {
        const entryIO = entry.ergebnis === "i.O." || entry.ergebnis === "i. O.";
        const a = entry.abstaende_mm || {};
        const diagDiff = Math.abs((a.AC ?? 0) - (a.BD ?? 0));
        const dStr =
          entry.dauer_s !== undefined
            ? `${Number(entry.dauer_s).toFixed(1).replace(".", ",")} s`
            : "–";
        return `
          <tr>
            <td class="mono-cell">#${entry.zyklus ?? "–"}</td>
            <td class="mono-cell">${entry.soll?.breite_mm ?? "–"}×${entry.soll?.hoehe_mm ?? "–"}</td>
            <td class="mono-cell">${fmtMm(a.AB)} / ${fmtMm(a.CD)}</td>
            <td class="mono-cell">${fmtMm(a.BC)} / ${fmtMm(a.DA)}</td>
            <td class="mono-cell">${fmtMm(diagDiff)} mm</td>
            <td class="mono-cell">${dStr}</td>
            <td>
              <span class="mini-tag ${entryIO ? "tag-io" : "tag-nio"}">
                ${entryIO ? "i. O." : "n. i. O."}
              </span>
            </td>
          </tr>
        `;
      })
      .join("");
  }
}

function updateDistanceCard(code, val, diffText, outOfTol) {
  const card = document.getElementById(`mess-card-${code}`);
  const valEl = document.getElementById(`mess-val-${code}`);
  const diffEl = document.getElementById(`mess-diff-${code}`);
  if (valEl) valEl.textContent = `${fmtMm(val)} mm`;
  if (diffEl) diffEl.textContent = diffText;
  if (card) card.classList.toggle("is-out-of-tol", Boolean(outOfTol));
}

// ============================================================================
// Kachel „Ersatzteil-Panel“ & Bestell-Dialog (Abschnitt 10.3 & 10.4)
// ============================================================================

async function loadErsatzteile() {
  try {
    const res = await fetch("./data/ersatzteile.json", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        state.ersatzteile = data;
      }
    }
  } catch (_) {
    // Fallback-Daten sind bereits in state.ersatzteile hinterlegt
  }
  renderErsatzteilPanel();
}

function selectErsatzteilGelenk(gelenkNr) {
  state.selectedErsatzteilGelenk = Number(gelenkNr);
  renderErsatzteilPanel();
}

function renderErsatzteilPanel() {
  const nr = state.selectedErsatzteilGelenk;
  const item =
    state.ersatzteile.find((e) => Number(e.gelenk) === nr) || state.ersatzteile[0];
  if (!item) return;

  document.querySelectorAll(".et-tab-btn").forEach((btn) => {
    btn.classList.toggle("is-active", Number(btn.dataset.gelenk) === nr);
  });

  document.getElementById("et-bezeichnung").textContent =
    `Gelenk ${item.gelenk} – ${item.bezeichnung}`;
  document.getElementById("et-modell").textContent = item.modell;
  document.getElementById("et-artikelnr-preis").textContent =
    `${item.artikelnr} | ${fmtEur(item.preis_eur)}`;

  const ampel = document.getElementById("et-lager-ampel");
  ampel.classList.remove("stock-ok", "stock-low", "stock-empty");
  if (item.lager >= 2) {
    ampel.classList.add("stock-ok");
    ampel.textContent = `● ${item.lager} Stk. – vorrätig`;
  } else if (item.lager === 1) {
    ampel.classList.add("stock-low");
    ampel.textContent = `● 1 Stk. – knapp`;
  } else {
    ampel.classList.add("stock-empty");
    ampel.textContent = `● 0 Stk. – nicht vorrätig`;
  }

  document.getElementById("et-lieferzeit").textContent =
    `${item.lieferzeit_tage} ${item.lieferzeit_tage === 1 ? "Tag" : "Tage"}`;
  document.getElementById("et-abteilung").textContent = item.abteilung;
}

function openOrderModal() {
  const nr = state.selectedErsatzteilGelenk;
  const item =
    state.ersatzteile.find((e) => Number(e.gelenk) === nr) || state.ersatzteile[0];
  if (!item) return;

  const tempVal = state.gelenke[nr]?.wert ?? 72.0;
  const nowStr = fmtDateTimeShort(Date.now());

  document.getElementById("order-input-artikel").value =
    `${item.artikelnr} – ${item.bezeichnung} (${item.modell})`;
  document.getElementById("order-input-menge").value = "1";
  document.getElementById("order-input-abteilung").value = item.abteilung;
  document.getElementById("order-input-grund").value =
    `Übertemperatur Gelenk ${nr} (${fmtTemp(tempVal)} °C) am ${nowStr}`;

  document.getElementById("order-modal").hidden = false;
}

function closeOrderModal() {
  document.getElementById("order-modal").hidden = true;
}

function handleOrderSubmit(event) {
  event.preventDefault();
  const nr = state.selectedErsatzteilGelenk;
  const item =
    state.ersatzteile.find((e) => Number(e.gelenk) === nr) || state.ersatzteile[0];
  if (!item) return;

  const menge = Math.max(1, parseInt(document.getElementById("order-input-menge").value, 10) || 1);
  const grund = document.getElementById("order-input-grund").value.trim();
  const bestellnr = `B-2026-${String(state.bestellZaehler++).padStart(4, "0")}`;

  // Verbindliches Payload-Format gemäß Abschnitt 10.4
  const orderPayload = {
    bestellnr,
    artikelnr: item.artikelnr,
    menge,
    abteilung: item.abteilung,
    grund,
    ts: Date.now()
  };

  bridge.publish(TOPICS.BESTELLUNG, orderPayload);
  closeOrderModal();

  // Bestätigung anzeigen
  const confirmBox = document.getElementById("order-confirmation-box");
  if (confirmBox) {
    confirmBox.hidden = false;
    confirmBox.textContent = `✓ Bestellung an Einkauf übermittelt (Demo) – Bestell-Nr. ${bestellnr} (${menge}× ${item.artikelnr})`;
  }

  state.bestellungen.unshift(orderPayload);
  const histWrap = document.getElementById("order-history-wrap");
  const histList = document.getElementById("order-history-list");
  if (histWrap && histList) {
    histWrap.hidden = false;
    histList.innerHTML = state.bestellungen
      .slice(0, 5)
      .map(
        (b) =>
          `<div>• <strong>${b.bestellnr}</strong>: ${b.menge}× ${b.artikelnr} (${b.grund})</div>`
      )
      .join("");
  }
}

// ============================================================================
// Kachel „MQTT-Nachrichten“ (Live-Log der letzten 50 Nachrichten + Topic-Filter)
// ============================================================================

function addMqttLogEntry(entry) {
  state.mqttLog.unshift(entry);
  if (state.mqttLog.length > MQTT_LOG_LIMIT) {
    state.mqttLog.length = MQTT_LOG_LIMIT;
  }
  renderMqttLog();
}

function renderMqttLog() {
  const countBadge = document.getElementById("mqtt-count-badge");
  const listEl = document.getElementById("mqtt-log-list");
  if (!listEl) return;

  const filter = state.mqttFilter.trim().toLowerCase();
  const filtered = filter
    ? state.mqttLog.filter((item) => item.topic.toLowerCase().includes(filter))
    : state.mqttLog;

  if (countBadge) {
    countBadge.textContent = String(filtered.length);
  }

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div style="padding: 16px; text-align: center; color: var(--text-muted);">
        ${filter ? `Keine Nachrichten für Filter „${filter}“.` : "Warte auf MQTT-Nachrichten…"}
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((item) => {
      const timeStr = fmtTimeClock(item.ts);
      const dirClass = item.direction === "tx" ? "dir-tx" : "dir-rx";
      const dirLabel = item.direction === "tx" ? "TX" : "RX";
      const fullPayload = String(item.raw ?? "");
      const shortPayload =
        fullPayload.length > 85 ? fullPayload.slice(0, 82) + "…" : fullPayload;
      const escapedFull = fullPayload.replace(/"/g, "&quot;");
      const escapedShort = shortPayload
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");

      return `
        <div class="mqtt-log-entry" title="${escapedFull}">
          <span class="mqtt-log-time">${timeStr}</span>
          <span class="mqtt-log-dir ${dirClass}">${dirLabel}</span>
          <span class="mqtt-log-topic">${item.topic}</span>
          <span class="mqtt-log-payload">${escapedShort}</span>
        </div>
      `;
    })
    .join("");
}

// ============================================================================
// MQTT-Kommunikation, 3D-Viewport & Befehle senden (Abschnitt 6, 7, 8 & 9)
// ============================================================================

const bridge = new MqttBridge({
  brokerUrl: BROKER_URL,
  clientPrefix: "twin_dashboard",
  will: {
    topic: TOPICS.TWIN_STATUS,
    payload: "offline",
    qos: 0,
    retain: true
  },
  onlineMessage: {
    topic: TOPICS.TWIN_STATUS,
    payload: "online",
    retain: true
  }
});

/**
 * Publiziert ein Ereignis vom integrierten 3D-Twin:
 * - Wenn der MQTT-Broker verbunden ist, wird echt über WebSocket publiziert (und via Subscribe empfangen).
 * - Wenn kein Broker läuft, wird die Nachricht lokal eingespeist, sodass Dashboard & MQTT-Log live arbeiten.
 */
function publishTwinEvent(topic, payload, options = {}) {
  if (bridge.connected) {
    bridge.publish(topic, payload, options);
  } else {
    bridge.injectLocalMessage(topic, payload, {
      retain: Boolean(options.retain),
      direction: "rx"
    });
  }
}

function updateViewportHud(ziel, phase) {
  const hudStatus = document.getElementById("viewport-hud-status");
  if (hudStatus) {
    hudStatus.textContent = `Ziel: ${ziel} · Phase: ${phase}`;
  }
  const hudDot = document.getElementById("viewport-hud-dot");
  if (hudDot) {
    hudDot.classList.remove("is-warn", "is-alarm");
    if (state.modus === "alarm_halt" || state.alarmAktiv) {
      hudDot.classList.add("is-alarm");
    } else if (state.modus === "warnung") {
      hudDot.classList.add("is-warn");
    }
  }
}

async function init3DViewport() {
  const container = document.getElementById("twin-viewport-container");
  if (!container) return;

  scene3d = new RobotScene3D(container);

  // Kamera-Pill-Buttons oben rechts im Viewport binden
  const camLabels = {
    side: "Ansicht: Seitlich oben",
    probe: "Ansicht: Messspitze (Live)",
    top: "Ansicht: Top-Down"
  };

  document.querySelectorAll(".cam-pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.cam || "side";
      document.querySelectorAll(".cam-pill-btn").forEach((b) => {
        b.classList.toggle("is-active", b === btn);
      });
      scene3d.setCameraMode(mode);
      const hudCam = document.getElementById("viewport-hud-cam");
      if (hudCam) {
        hudCam.textContent = camLabels[mode] || camLabels.side;
      }
    });
  });

  // 3D-Modell mit den angepassten Blender-Farben laden (mit Fallback-Geometrie)
  await scene3d.loadModel("./models/roboterarm.glb");

  // Eingebetteter 3D-Twin ist ab sofort aktiv
  state.twinStatus = "online";
  updateHeaderStatus();

  robotSim = new RobotSimulation(scene3d, {
    onCanvasChange: ({ breite_mm, hoehe_mm }) => {
      const tag = document.getElementById("viewport-canvas-tag");
      if (tag) {
        tag.textContent = `Leinwand: ${breite_mm} × ${hoehe_mm} mm`;
      }
    },
    onPositionChange: ({ ziel, phase }) => {
      updateViewportHud(ziel, phase);
      publishTwinEvent(TOPICS.POSITION, { ziel, phase });
    },
    onMeasurementComplete: (messungPayload) => {
      publishTwinEvent(TOPICS.MESSUNG, messungPayload, { retain: true });
    },
    onTemperatureTick: (gelenkNr, tempPayload) => {
      publishTwinEvent(TOPICS.gelenkTemperatur(gelenkNr), tempPayload);
    },
    onStateChange: (modus) => {
      publishTwinEvent(TOPICS.ZUSTAND, { modus, ts: Date.now() }, { retain: true });
      updateViewportHud(state.position.ziel, state.position.phase);
    },
    onAlarmChange: (alarmPayload) => {
      publishTwinEvent(TOPICS.ALARM, alarmPayload, { retain: true });
      updateViewportHud(state.position.ziel, state.position.phase);
    }
  });

  // Wichtig: Falls die Retained-Nachricht `roboter/pico/status = online` schon
  // während des Ladens des 3D-Modells eingetroffen ist, Status sofort synchronisieren!
  robotSim.picoOnline = state.picoStatus === "online";
  if (state.gelenke[4]?.wert !== undefined) {
    robotSim.temps[4] = state.gelenke[4].wert;
  }

  // ResizeObserver für den 3D-Viewport
  if (typeof ResizeObserver !== "undefined") {
    const vpRo = new ResizeObserver(() => {
      scene3d?.resize();
    });
    vpRo.observe(container);
  }

  // 60-FPS Animations- und Simulationsschleife
  let lastTime = performance.now();
  function animateFrame(now) {
    const dt = (now - lastTime) / 1000;
    lastTime = now;
    if (robotSim) {
      robotSim.update(dt);
    }
    if (scene3d) {
      scene3d.render();
    }
    requestAnimationFrame(animateFrame);
  }
  requestAnimationFrame(animateFrame);
}

function recordJointTemperature(gelenkNr, wert, quelle = "sim") {
  const nr = Number(gelenkNr);
  if (!state.gelenke[nr]) return;
  const numVal = Number(wert);
  if (Number.isNaN(numVal)) return;

  // Sobald ein echtes Paket mit `quelle: "pico"` eintrifft, Pico-Status garantiert auf online setzen
  // und lokale Simulation für Gelenk 4 deaktivieren
  if (nr === 4 && quelle === "pico") {
    if (state.picoStatus !== "online") {
      state.picoStatus = "online";
      updateHeaderStatus();
    }
    if (robotSim) {
      robotSim.picoOnline = true;
    }
  }

  // Wichtige Regel zu Gelenk 4 (Abschnitt 6):
  // Ist der Pico online, werden nur Pico-Werte für Gelenk 4 übernommen
  if (nr === 4 && state.picoStatus === "online" && quelle === "sim") {
    return;
  }

  // Auch im 3D-Twin die Temperatur synchron halten (für gelb/rotes Pulsieren am 3D-Gelenk & Alarm-Stopp)
  if (robotSim && robotSim.temps[nr] !== undefined) {
    robotSim.temps[nr] = numVal;
    if (numVal >= ALARM_C && !robotSim.alarmLatched) {
      robotSim.triggerAlarmStop(nr, numVal);
    }
  }

  const now = Date.now();
  state.gelenke[nr].wert = numVal;
  state.gelenke[nr].quelle = quelle;
  state.gelenke[nr].history.push({ ts: now, wert: numVal });

  // Historie auf ca. 65 Sekunden begrenzen
  const cutoff = now - (VERLAUF_FENSTER_S + 5) * 1000;
  state.gelenke[nr].history = state.gelenke[nr].history.filter((p) => p.ts >= cutoff);

  // Slider-Anzeige synchron halten, sofern der Nutzer den Slider nicht gerade zieht
  const ref = jointDomRefs[nr];
  if (ref && document.activeElement !== ref.slider) {
    const clampedSlider = Math.max(SLIDER_MIN_C, Math.min(SLIDER_MAX_C, Math.round(numVal)));
    ref.slider.value = String(clampedSlider);
    ref.sliderReadout.textContent = `${clampedSlider} °C`;
  }

  evaluateTemperaturesAndAlarm();
  drawJointChart(nr);
}

function setManualJointTemperature(gelenkNr, targetTemp) {
  const nr = Number(gelenkNr);
  const val = Number(targetTemp);
  const setTopic = TOPICS.gelenkTemperaturSet(nr);

  // Befehl per MQTT publizieren (Gelenk 4 -> Pico, Gelenk 1–3 -> Twin)
  bridge.publish(setTopic, { wert: val });

  // Sofort im Dashboard und 3D-Twin übernehmen (auch als direkte Vorschau für Gelenk 4,
  // während der Pico den neuen Wert übernimmt und zurückmeldet)
  const quelle = nr === 4 && state.picoStatus === "online" ? "pico" : "sim";
  if (robotSim && !(nr === 4 && state.picoStatus === "online" && !state.demoRunning)) {
    robotSim.setJointTemperature(nr, val, quelle === "pico");
  } else {
    recordJointTemperature(nr, val, quelle);
  }
}

function sendControlCommand(befehl, extra = {}) {
  const payload = { befehl, ...extra };
  bridge.publish(TOPICS.STEUERUNG, payload);

  // Direkt an den eingebetteten 3D-Twin weiterreichen
  if (befehl === "start") {
    const started = robotSim ? robotSim.start() : true;
    if (started) {
      state.alarmAktiv = false;
      state.modus = "betrieb";
      updateAlarmBannerAndHystereseUI();
      updateHeaderStatus();
      updateViewportHud(state.position.ziel, state.position.phase);
    }
  } else if (befehl === "pause") {
    robotSim?.pause();
    state.modus = "pause";
    updateHeaderStatus();
  } else if (befehl === "neue_leinwand") {
    if (robotSim) {
      robotSim.rollNewCanvasAndBuildCycle();
    } else {
      simulateSingleMeasurementCycle();
    }
  } else if (befehl === "geschwindigkeit" && extra.wert !== undefined) {
    robotSim?.setSpeed(extra.wert);
  }
}

function acknowledgeAlarm() {
  bridge.publish(TOPICS.ALARM_QUITTIEREN, { von: "dashboard" });
  state.alarmQuittiert = true;
  robotSim?.acknowledgeAlarm();

  // Prüfen, ob aktuell noch ein Gelenk >= 70 °C liegt
  const stillOver70 = GELENKE.some((g) => state.gelenke[g.nr].wert >= ALARM_C);
  if (!stillOver70) {
    state.alarmAktiv = false;
  }
  updateAlarmBannerAndHystereseUI();
}

function setupMqttSubscriptions() {
  bridge.onStatusChange(({ state: connState }) => {
    if (connState === "online") {
      state.brokerStatus = "online";
    } else if (connState === "connecting" || connState === "reconnecting") {
      state.brokerStatus = "connecting";
    } else {
      state.brokerStatus = state.demoRunning ? "online" : "offline";
    }
    updateHeaderStatus();
  });

  bridge.onRawMessage((entry) => {
    addMqttLogEntry(entry);
  });

  // Alle Roboter-Topics abonnieren
  bridge.subscribe("roboter/#", (data, topic) => {
    // 1. Last-Will Status-Topics
    if (topic === TOPICS.PICO_STATUS) {
      const txt = String(data).trim().toLowerCase();
      state.picoStatus = txt === "online" ? "online" : "offline";
      if (robotSim) {
        robotSim.picoOnline = state.picoStatus === "online";
      }
      updateJointCardsUI();
      updateHeaderStatus();
      return;
    }

    if (topic === TOPICS.TWIN_STATUS) {
      const txt = String(data).trim().toLowerCase();
      state.twinStatus = robotSim ? "online" : txt === "online" ? "online" : "offline";
      updateHeaderStatus();
      return;
    }

    // 2. Gelenk 4 Temperatur (roboter/gelenk4/temperatur oder roboter/gelenk/4/temperatur)
    if (topic === TOPICS.GELENK4_TEMP || topic === "roboter/gelenk/4/temperatur") {
      if (data && typeof data === "object" && data.wert !== undefined) {
        const quelle = data.quelle || (state.picoStatus === "online" ? "pico" : "sim");
        recordJointTemperature(4, data.wert, quelle);
      }
      return;
    }

    // 3. Gelenke 1–3 Temperatur (roboter/gelenk/{1-3}/temperatur oder roboter/gelenk{1-3}/temperatur)
    const matchJoint =
      topic.match(/^roboter\/gelenk\/([1-3])\/temperatur$/) ||
      topic.match(/^roboter\/gelenk([1-3])\/temperatur$/);
    if (matchJoint) {
      const nr = Number(matchJoint[1]);
      if (data && typeof data === "object" && data.wert !== undefined) {
        recordJointTemperature(nr, data.wert, data.quelle || "sim");
      }
      return;
    }

    // 4. Messung (roboter/messung)
    if (topic === TOPICS.MESSUNG) {
      handleIncomingMessung(data);
      return;
    }

    // 5. Roboter-Position & Phase (roboter/position)
    if (topic === TOPICS.POSITION && data && typeof data === "object") {
      state.position = {
        ziel: data.ziel || "–",
        phase: data.phase || "–"
      };
      const posEl = document.getElementById("robot-position-text");
      if (posEl) {
        posEl.textContent = `Ziel: ${state.position.ziel} | Phase: ${state.position.phase}`;
      }
      return;
    }

    // 6. Roboter-Zustand (roboter/zustand)
    if (topic === TOPICS.ZUSTAND && data && typeof data === "object" && data.modus) {
      state.modus = data.modus;
      if (data.modus === "betrieb") {
        state.alarmAktiv = false;
      }
      updateAlarmBannerAndHystereseUI();
      updateHeaderStatus();
      return;
    }

    // 7. Alarm (roboter/alarm)
    if (topic === TOPICS.ALARM && data && typeof data === "object") {
      if (data.aktiv) {
        const wasActive = state.alarmAktiv;
        state.alarmAktiv = true;
        state.alarmQuittiert = false;
        state.alarmGelenk = Number(data.gelenk) || 4;
        state.alarmTemperatur = Number(data.temperatur) || 72.0;
        state.modus = "alarm_halt";
        if (!wasActive) {
          playAlarmTone();
          selectErsatzteilGelenk(state.alarmGelenk);
        }
      } else {
        state.alarmAktiv = false;
      }
      updateAlarmBannerAndHystereseUI();
      updateHeaderStatus();
    }
  });
}

// ============================================================================
// Lokaler Demo-Simulator (zum Testen aller Funktionen ohne Broker/Twin)
// ============================================================================

function simulateSingleMeasurementCycle() {
  state.demoZyklusNr += 1;
  const zyklus = state.demoZyklusNr;

  // Zufällige Sollgröße: Breite 300–900 mm, Höhe 200–700 mm (Abschnitt 9.1)
  const breite = Math.floor(300 + Math.random() * 601);
  const hoehe = Math.floor(200 + Math.random() * 501);

  // Ca. 1 von 8 Zyklen ist die Leinwand „schief“ -> n.i.O. (Abschnitt 9.2)
  const isSkewed = zyklus % 8 === 0;
  const skewOffset = isSkewed ? 1.35 : 0.0;

  const A = [Number(gaussNoise(0.05).toFixed(2)), Number(gaussNoise(0.05).toFixed(2))];
  const B = [Number((gaussNoise(0.05) + skewOffset).toFixed(2)), Number((hoehe + gaussNoise(0.05)).toFixed(2))];
  const C = [
    Number((breite + gaussNoise(0.05) + skewOffset).toFixed(2)),
    Number((hoehe + gaussNoise(0.05) - (isSkewed ? 0.9 : 0)).toFixed(2))
  ];
  const D = [Number((breite + gaussNoise(0.05)).toFixed(2)), Number(gaussNoise(0.05).toFixed(2))];

  const dist = (p1, p2) =>
    Number(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]).toFixed(2));

  const AB = dist(A, B);
  const BC = dist(B, C);
  const CD = dist(C, D);
  const DA = dist(D, A);
  const AC = dist(A, C);
  const BD = dist(B, D);

  // Bewertung gemäß Abschnitt 9.2
  const ok =
    Math.abs(AB - CD) <= TOLERANZ_MM &&
    Math.abs(BC - DA) <= TOLERANZ_MM &&
    Math.abs(AC - BD) <= TOLERANZ_MM &&
    Math.abs(AB - hoehe) <= TOLERANZ_MM &&
    Math.abs(CD - hoehe) <= TOLERANZ_MM &&
    Math.abs(BC - breite) <= TOLERANZ_MM &&
    Math.abs(DA - breite) <= TOLERANZ_MM;

  const dauer_s = Number(((16.8 / state.geschwindigkeit) + (Math.random() * 1.2 - 0.6)).toFixed(1));

  const payload = {
    zyklus,
    soll: { breite_mm: breite, hoehe_mm: hoehe },
    punkte_mm: { A, B, C, D },
    abstaende_mm: { AB, BC, CD, DA, AC, BD },
    ergebnis: ok ? "i.O." : "n.i.O.",
    dauer_s,
    ts: Date.now()
  };

  bridge.injectLocalMessage(TOPICS.MESSUNG, payload, { retain: true });
}

function toggleDemoSimulator() {
  const btn = document.getElementById("btn-toggle-demo");
  if (state.demoRunning) {
    state.demoRunning = false;
    clearInterval(state.demoIntervalId);
    state.demoIntervalId = null;
    if (!bridge.connected) {
      state.brokerStatus = "offline";
      state.twinStatus = robotSim ? "online" : "offline";
      state.picoStatus = "offline";
      if (robotSim) robotSim.picoOnline = false;
    }
    if (btn) {
      btn.textContent = "Demo-Simulator";
      btn.classList.remove("btn-active-demo");
    }
    updateHeaderStatus();
    return;
  }

  state.demoRunning = true;
  if (btn) {
    btn.textContent = "Demo-Simulator aktiv";
    btn.classList.add("btn-active-demo");
  }

  // Online-Status im Demo-Modus simulieren
  state.brokerStatus = "online";
  bridge.injectLocalMessage(TOPICS.TWIN_STATUS, "online", { retain: true });
  bridge.injectLocalMessage(TOPICS.PICO_STATUS, "online", { retain: true });

  // Sofort eine erste Messung erzeugen, falls noch keine vorhanden ist
  if (!state.letzteMessung) {
    simulateSingleMeasurementCycle();
  }

  const corners = ["A", "B", "C", "D"];
  const phases = ["anfahren", "absenken", "messen", "anheben"];

  state.demoIntervalId = setInterval(() => {
    state.demoMessungTick += 1;

    // 1. Temperaturen gemäß Abschnitt 9.4 simulieren (abkühlend Richtung Zielwert im Betrieb bzw. T_umgebung bei Stopp)
    const isMoving = state.modus === "betrieb" || state.modus === "warnung";
    for (const g of GELENKE) {
      const curr = state.gelenke[g.nr].wert;
      const target = isMoving ? g.zielTempNormal : T_UMGEBUNG_C;
      // Sanfte Annäherung an Zieltemperatur + leichtes Rauschen ±0,15 °C
      const next = curr + (target - curr) * 0.08 + (Math.random() - 0.5) * 0.25;
      const rounded = Number(next.toFixed(1));
      const topic = TOPICS.gelenkTemperatur(g.nr);
      const payload =
        g.nr === 4
          ? { wert: rounded, einheit: "C", quelle: "pico", uptime: state.demoMessungTick * 1000 }
          : { wert: rounded, einheit: "C", quelle: "sim", ts: Date.now() };

      bridge.injectLocalMessage(topic, payload);
    }

    // 2. Im Betriebsmodus Position & periodische Messungen simulieren
    if (isMoving) {
      const corner = corners[Math.floor(state.demoMessungTick / 2) % corners.length];
      const phase = phases[state.demoMessungTick % phases.length];
      bridge.injectLocalMessage(TOPICS.POSITION, { ziel: corner, phase });

      if (state.demoMessungTick % 6 === 0) {
        simulateSingleMeasurementCycle();
      }
    }
  }, 1000);
}

// ============================================================================
// Event-Listener & Initialisierung
// ============================================================================

function bindEvents() {
  // Broker-URL in der Kopfzeile anzeigen
  const brokerUrlEl = document.getElementById("broker-url-display");
  if (brokerUrlEl) {
    brokerUrlEl.textContent = BROKER_URL;
  }

  // Ton ein/aus
  const audioBtn = document.getElementById("btn-toggle-audio");
  if (audioBtn) {
    audioBtn.addEventListener("click", () => {
      state.audioEnabled = !state.audioEnabled;
      audioBtn.textContent = state.audioEnabled ? "Ton: An" : "Ton: Aus";
    });
  }

  // Demo-Simulator
  const demoBtn = document.getElementById("btn-toggle-demo");
  if (demoBtn) {
    demoBtn.addEventListener("click", toggleDemoSimulator);
  }

  // Einzelne Test-Messung auslösen
  const demoMessungBtn = document.getElementById("btn-demo-messung");
  if (demoMessungBtn) {
    demoMessungBtn.addEventListener("click", () => {
      simulateSingleMeasurementCycle();
    });
  }

  // Steuerungs-Buttons
  document.getElementById("btn-cmd-start")?.addEventListener("click", () => {
    sendControlCommand("start");
  });
  document.getElementById("btn-cmd-pause")?.addEventListener("click", () => {
    sendControlCommand("pause");
  });
  document.getElementById("btn-cmd-canvas")?.addEventListener("click", () => {
    sendControlCommand("neue_leinwand");
  });
  document.getElementById("btn-cmd-ack")?.addEventListener("click", acknowledgeAlarm);
  document.getElementById("btn-banner-ack")?.addEventListener("click", acknowledgeAlarm);

  // Alle Gelenke unter 50 °C abkühlen (praktisch für die Live-Präsentation nach einem Alarm-Test)
  document.getElementById("btn-cool-all")?.addEventListener("click", () => {
    for (const g of GELENKE) {
      setManualJointTemperature(g.nr, g.zielTempNormal);
    }
  });

  // Geschwindigkeit 0,5x – 3,0x
  const speedSlider = document.getElementById("slider-speed");
  const speedReadout = document.getElementById("speed-readout");
  const applySpeed = (val) => {
    const num = Math.max(0.5, Math.min(3.0, Number(val) || 1.0));
    state.geschwindigkeit = num;
    if (speedSlider) speedSlider.value = String(num);
    if (speedReadout) speedReadout.textContent = `${num.toFixed(1).replace(".", ",")}×`;
    sendControlCommand("geschwindigkeit", { wert: num });
  };

  speedSlider?.addEventListener("input", () => {
    if (speedReadout) {
      speedReadout.textContent = `${Number(speedSlider.value).toFixed(1).replace(".", ",")}×`;
    }
  });
  speedSlider?.addEventListener("change", () => {
    applySpeed(speedSlider.value);
  });

  document.querySelectorAll(".speed-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applySpeed(btn.dataset.speed);
    });
  });

  // Ersatzteil-Tabs & Bestell-Modal
  document.querySelectorAll(".et-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectErsatzteilGelenk(Number(btn.dataset.gelenk));
    });
  });

  document.getElementById("btn-open-order-modal")?.addEventListener("click", openOrderModal);
  document.getElementById("btn-banner-order")?.addEventListener("click", () => {
    selectErsatzteilGelenk(state.alarmGelenk);
    openOrderModal();
  });
  document.getElementById("btn-close-order-modal")?.addEventListener("click", closeOrderModal);
  document.getElementById("btn-cancel-order-modal")?.addEventListener("click", closeOrderModal);
  document.getElementById("order-form")?.addEventListener("submit", handleOrderSubmit);

  // MQTT-Filter
  const filterInput = document.getElementById("mqtt-filter-input");
  filterInput?.addEventListener("input", () => {
    state.mqttFilter = filterInput.value;
    document.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.classList.toggle("is-active", chip.dataset.filter === state.mqttFilter);
    });
    renderMqttLog();
  });

  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const f = chip.dataset.filter || "";
      state.mqttFilter = f;
      if (filterInput) filterInput.value = f;
      document.querySelectorAll(".filter-chip").forEach((c) => {
        c.classList.toggle("is-active", c === chip);
      });
      renderMqttLog();
    });
  });

  document.getElementById("btn-clear-mqtt-log")?.addEventListener("click", () => {
    state.mqttLog = [];
    renderMqttLog();
  });

  window.addEventListener("resize", drawAllCharts);
}

// Regelmäßiges Neuzeichnen der 60s-Charts, damit die Zeitachse flüssig weiterläuft
setInterval(drawAllCharts, 1000);

function initDashboard() {
  buildJointCards();
  bindEvents();
  loadErsatzteile();
  evaluateTemperaturesAndAlarm();
  drawAllCharts();
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      drawAllCharts();
      scene3d?.resize();
    });
    const mainEl = document.querySelector(".dashboard-main");
    if (mainEl) ro.observe(mainEl);
  }
  setupMqttSubscriptions();
  init3DViewport();
  bridge.connect();
}

initDashboard();
