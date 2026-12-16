/**
 * Simulations-Steuerung, Messzyklus & Temperaturmodell (web/js/sim.js)
 * Gemäß Abschnitt 9 des Datenblatts:
 * - Endlosschleife: Leinwandgröße würfeln (300–900 × 200–700 mm, Erreichbarkeit prüfen)
 *   -> Ecken A -> B -> C -> D (50 mm darüber -> absenken -> messen -> anheben)
 *   -> Parkposition -> Messung auswerten & senden -> 1 s Pause -> nächster Zyklus
 * - Temperaturmodell: T += (k_heiz[i] * |omega_i| - k_kuehl * (T - T_umgebung)) * dt
 * - Grenzwerte: Warnung >= 60 °C, Alarm >= 70 °C (sofortige Fahrt in Parkposition + Stopp)
 */

import {
  WARNUNG_C,
  ALARM_C,
  NEUSTART_UNTER_C,
  T_UMGEBUNG_C,
  TOLERANZ_MM,
  MESSRAUSCHEN_SIGMA_MM
} from "./config.js";
import {
  solveIK,
  computeCanvasCornersWorld,
  checkCanvasReachable,
  JointInterpolator,
  PARK_JOINTS
} from "./ik.js";

function gaussRandom(sigma = MESSRAUSCHEN_SIGMA_MM) {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return sigma * Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

export class RobotSimulation {
  /**
   * @param {import('./scene.js').RobotScene3D} scene3d
   * @param {Object} callbacks
   * @param {Function} callbacks.onPositionChange - ({ ziel, phase }) => void
   * @param {Function} callbacks.onCanvasChange - ({ breite_mm, hoehe_mm }) => void
   * @param {Function} callbacks.onMeasurementComplete - (messungPayload) => void
   * @param {Function} callbacks.onTemperatureTick - (gelenkNr, payload) => void
   * @param {Function} callbacks.onStateChange - (modus) => void
   * @param {Function} callbacks.onAlarmChange - (alarmPayload) => void
   */
  constructor(scene3d, callbacks = {}) {
    this.scene3d = scene3d;
    this.cb = callbacks;

    this.interpolator = new JointInterpolator(PARK_JOINTS);
    this.scene3d.applyJointAngles(PARK_JOINTS);

    // Zustand: "betrieb" | "pause" | "warnung" | "alarm_halt"
    this.modus = "betrieb";
    this.speedMultiplier = 1.0;
    this.zyklusNr = 0;
    this.zyklusStartTime = performance.now();

    // Aktuelle Leinwand (in mm)
    this.currentCanvas = { breite_mm: 640, hoehe_mm: 410, isSkewed: false };
    this.cornersWorld = {};
    this.measuredPointsMm = {};

    // Schrittkette (Queue) für den aktuellen Messzyklus
    this.stepQueue = [];
    this.currentStep = null;
    this.waitTimer = 0;

    // Temperaturmodell für Gelenke 1–4 (Start bei leicht vorgewärmten Werten, damit man sofort die Staffelung sieht)
    this.temps = {
      1: 31.5,
      2: 36.8,
      3: 42.2,
      4: 47.6
    };
    // Heiz- und Kühlkonstanten gemäß Abschnitt 9.4 (steigende Temperaturen von Basis zur Spitze)
    this.k_kuehl = 0.042;
    this.k_heiz = {
      1: 0.95,
      2: 1.35,
      3: 1.75,
      4: 2.25
    };
    // Grundwärme durch Haltemoment im aktiven Betrieb, damit die Richtwerte (32/37/42/48 °C) stabil gehalten werden
    this.idleHeatOffset = {
      1: 10.5,
      2: 15.8,
      3: 20.5,
      4: 26.2
    };

    this.picoOnline = false;
    this.alarmLatched = false;
    this.alarmQuittiert = true;
    this._tempPublishAccumulator = 0;
    this._elapsedTotal = 0;

    this.rollNewCanvasAndBuildCycle();
  }

  /**
   * Würfelt eine neue erreichbare Leinwandgröße (Breite 300–900 mm, Höhe 200–700 mm)
   * und erstellt die Schrittkette A -> B -> C -> D -> Parkposition.
   */
  rollNewCanvasAndBuildCycle() {
    let breite = 600;
    let hoehe = 400;
    let found = false;

    for (let attempt = 0; attempt < 40; attempt++) {
      const b = Math.floor(300 + Math.random() * 601); // 300..900 mm
      const h = Math.floor(200 + Math.random() * 501); // 200..700 mm
      if (
        checkCanvasReachable(
          b,
          h,
          this.scene3d.canvasCenter,
          this.scene3d.shoulderWorldPos,
          this.scene3d.lengths
        )
      ) {
        breite = b;
        hoehe = h;
        found = true;
        break;
      }
    }

    if (!found) {
      breite = 600;
      hoehe = 400;
    }

    this.zyklusNr += 1;
    this.zyklusStartTime = performance.now();

    // Ca. 1 von 8 Zyklen ist optional „schief“ -> n.i.O. (Abschnitt 9.2)
    const isSkewed = this.zyklusNr % 8 === 0;
    this.currentCanvas = { breite_mm: breite, hoehe_mm: hoehe, isSkewed };
    this.measuredPointsMm = {};

    this.cornersWorld = this.scene3d.setCanvasDimensions(breite, hoehe);
    this.cb.onCanvasChange?.({ breite_mm: breite, hoehe_mm: hoehe });

    // Schrittkette A -> B -> C -> D -> Parkposition -> Auswertung -> Pause (1 s)
    const steps = [];
    for (const corner of ["A", "B", "C", "D"]) {
      const pt = this.cornersWorld[corner];
      const hoverPos = { x: pt.x, y: pt.y + 0.05, z: pt.z }; // 50 mm darüber
      const contactPos = { x: pt.x, y: pt.y, z: pt.z };      // Kontakt auf Leinwand

      steps.push({ type: "move", ziel: corner, phase: "anfahren", targetPos: hoverPos, minDur: 0.65 });
      steps.push({ type: "move", ziel: corner, phase: "absenken", targetPos: contactPos, minDur: 0.35 });
      steps.push({ type: "measure", ziel: corner, phase: "messen", duration: 0.25 });
      steps.push({ type: "move", ziel: corner, phase: "anheben", targetPos: hoverPos, minDur: 0.32 });
    }

    steps.push({ type: "park", ziel: "Park", phase: "parken", minDur: 0.65 });
    steps.push({ type: "evaluate", ziel: "Park", phase: "auswerten" });
    steps.push({ type: "pause_cycle", ziel: "Park", phase: "zyklus_pause", duration: 1.0 });

    this.stepQueue = steps;
    this.currentStep = null;
    this._advanceStep();
  }

  _advanceStep() {
    if (this.stepQueue.length === 0) {
      this.rollNewCanvasAndBuildCycle();
      return;
    }

    this.currentStep = this.stepQueue.shift();
    const step = this.currentStep;

    this.cb.onPositionChange?.({ ziel: step.ziel, phase: step.phase });

    if (step.type === "move") {
      this.scene3d.setActiveCorner(step.ziel, false);
      const ikSol = solveIK(
        step.targetPos,
        this.scene3d.shoulderWorldPos,
        this.scene3d.lengths
      );
      if (!ikSol.reachable) {
        // Ziel nicht erreichbar -> neue Leinwand würfeln (Abschnitt 8.3)
        this.rollNewCanvasAndBuildCycle();
        return;
      }
      this.interpolator.moveTo(ikSol, this.speedMultiplier, step.minDur || 0.45);
    } else if (step.type === "measure") {
      this.scene3d.setActiveCorner(step.ziel, true);
      this.waitTimer = (step.duration || 0.25) / Math.max(0.5, this.speedMultiplier);
      this._recordCornerMeasurement(step.ziel);
    } else if (step.type === "park") {
      this.scene3d.setActiveCorner(null, false);
      this.interpolator.moveTo(PARK_JOINTS, this.speedMultiplier, step.minDur || 0.6);
    } else if (step.type === "evaluate") {
      this.scene3d.setActiveCorner(null, false);
      this._evaluateAndPublishCycle();
      this._advanceStep();
    } else if (step.type === "pause_cycle") {
      this.waitTimer = step.duration || 1.0;
    }
  }

  _recordCornerMeasurement(corner) {
    const { breite_mm, hoehe_mm, isSkewed } = this.currentCanvas;
    const skew = isSkewed ? 1.25 : 0.0;

    // Ideale Eckpunkte im lokalen Leinwand-Koordinatensystem (in mm):
    // A = (0, 0), B = (0, H), C = (B, H), D = (B, 0)
    const ideal = {
      A: [0, 0],
      B: [skew, hoehe_mm],
      C: [breite_mm + skew, hoehe_mm - (isSkewed ? 0.85 : 0)],
      D: [breite_mm, 0]
    }[corner] || [0, 0];

    this.measuredPointsMm[corner] = [
      Number((ideal[0] + gaussRandom(MESSRAUSCHEN_SIGMA_MM)).toFixed(2)),
      Number((ideal[1] + gaussRandom(MESSRAUSCHEN_SIGMA_MM)).toFixed(2))
    ];
  }

  _evaluateAndPublishCycle() {
    const { breite_mm, hoehe_mm } = this.currentCanvas;
    const p = this.measuredPointsMm;
    if (!p.A || !p.B || !p.C || !p.D) return;

    const dist = (a, b) => Number(Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(2));
    const AB = dist(p.A, p.B);
    const BC = dist(p.B, p.C);
    const CD = dist(p.C, p.D);
    const DA = dist(p.D, p.A);
    const AC = dist(p.A, p.C);
    const BD = dist(p.B, p.D);

    const ok =
      Math.abs(AB - CD) <= TOLERANZ_MM &&
      Math.abs(BC - DA) <= TOLERANZ_MM &&
      Math.abs(AC - BD) <= TOLERANZ_MM &&
      Math.abs(AB - hoehe_mm) <= TOLERANZ_MM &&
      Math.abs(CD - hoehe_mm) <= TOLERANZ_MM &&
      Math.abs(BC - breite_mm) <= TOLERANZ_MM &&
      Math.abs(DA - breite_mm) <= TOLERANZ_MM;

    const dauer_s = Number(((performance.now() - this.zyklusStartTime) / 1000).toFixed(1));

    const payload = {
      zyklus: this.zyklusNr,
      soll: { breite_mm, hoehe_mm },
      punkte_mm: { A: p.A, B: p.B, C: p.C, D: p.D },
      abstaende_mm: { AB, BC, CD, DA, AC, BD },
      ergebnis: ok ? "i.O." : "n.i.O.",
      dauer_s,
      ts: Date.now()
    };

    this.cb.onMeasurementComplete?.(payload);
  }

  /**
   * Haupt-Simulationsschritt (wird in jedem Animationsframe mit `dt` in Sekunden aufgerufen).
   */
  update(dt) {
    const clampedDt = Math.min(0.1, Math.max(0.001, dt));
    this._elapsedTotal += clampedDt;

    let omegas = [0, 0, 0, 0];

    if (this.modus === "alarm_halt") {
      // Bei Alarm fährt der Roboter in die Parkposition und bleibt dort stehen (Abschnitt 9.5)
      if (this.interpolator.moving) {
        const res = this.interpolator.update(clampedDt);
        this.scene3d.applyJointAngles(res.joints);
        omegas = res.omegas;
      }
    } else if (this.modus === "pause") {
      // Pausiert -> keine Bewegung
    } else {
      // Betriebs- oder Warnmodus
      const step = this.currentStep;
      if (!step) {
        this._advanceStep();
      } else if (step.type === "move" || step.type === "park") {
        const res = this.interpolator.update(clampedDt);
        this.scene3d.applyJointAngles(res.joints);
        omegas = res.omegas;
        if (res.done) {
          this._advanceStep();
        }
      } else if (step.type === "measure" || step.type === "pause_cycle") {
        this.waitTimer -= clampedDt;
        if (this.waitTimer <= 0) {
          this._advanceStep();
        }
      }
    }

    // Temperaturmodell aktualisieren (Abschnitt 9.4)
    this._updateTemperatures(clampedDt, omegas);

    // 3D-Gelenkfarben (Gelb bei Warnung, Rot pulsierend bei Alarm) aktualisieren
    this.scene3d.updateJointThermalColors(this.temps, this._elapsedTotal);
  }

  _updateTemperatures(dt, omegas) {
    const isActive = this.modus === "betrieb" || this.modus === "warnung";

    for (let i = 1; i <= 4; i++) {
      // Ist der Pico online, wird Gelenk 4 nicht simuliert (Abschnitt 6 & 9.4)
      if (i === 4 && this.picoOnline) continue;

      const omega = omegas[i - 1] || 0;
      const eqTemp = T_UMGEBUNG_C + (isActive ? this.idleHeatOffset[i] : 0);
      const dT =
        (this.k_heiz[i] * omega - this.k_kuehl * (this.temps[i] - eqTemp)) * dt +
        (Math.random() - 0.5) * 0.04;

      this.temps[i] = Math.max(T_UMGEBUNG_C, Math.min(120, this.temps[i] + dT));
    }

    // Grenzwerte prüfen (< 60 normal, >= 60 Warnung, >= 70 Alarm)
    let alarmJoint = null;
    let alarmTemp = -Infinity;
    let anyWarn = false;

    for (let i = 1; i <= 4; i++) {
      const t = this.temps[i];
      if (t >= ALARM_C && t > alarmTemp) {
        alarmTemp = t;
        alarmJoint = i;
      } else if (t >= WARNUNG_C) {
        anyWarn = true;
      }
    }

    if (alarmJoint !== null && !this.alarmLatched) {
      this.triggerAlarmStop(alarmJoint, alarmTemp);
    } else if (!this.alarmLatched && this.modus !== "pause") {
      const nextMode = anyWarn ? "warnung" : "betrieb";
      if (nextMode !== this.modus) {
        this.modus = nextMode;
        this.cb.onStateChange?.(this.modus);
      }
    }

    // Jede Sekunde Temperaturen melden
    this._tempPublishAccumulator += dt;
    if (this._tempPublishAccumulator >= 1.0) {
      this._tempPublishAccumulator = 0;
      for (let i = 1; i <= 4; i++) {
        if (i === 4 && this.picoOnline) continue;
        this.cb.onTemperatureTick?.(i, {
          wert: Number(this.temps[i].toFixed(1)),
          einheit: "C",
          quelle: "sim",
          ts: Date.now()
        });
      }
    }
  }

  /**
   * Löst den Alarm-Stopp aus: Roboter fährt sofort in Parkposition und stoppt (`alarm_halt`).
   */
  triggerAlarmStop(gelenkNr, tempVal) {
    this.alarmLatched = true;
    this.alarmQuittiert = false;
    this.modus = "alarm_halt";
    this.scene3d.setActiveCorner(null, false);
    this.interpolator.moveTo(PARK_JOINTS, 1.4, 0.55);

    this.cb.onPositionChange?.({ ziel: "Park", phase: "alarm_halt" });
    this.cb.onStateChange?.("alarm_halt");
    this.cb.onAlarmChange?.({
      aktiv: true,
      stufe: "alarm",
      gelenk: gelenkNr,
      temperatur: Number(tempVal.toFixed(1)),
      ts: Date.now()
    });
  }

  /**
   * Manuelles Übersteuern einer Gelenktemperatur (z. B. über Slider oder „Fehler auslösen“).
   */
  setJointTemperature(gelenkNr, value, fromPico = false) {
    const nr = Number(gelenkNr);
    if (!this.temps[nr]) return;
    const val = Math.max(0, Math.min(120, Number(value)));
    this.temps[nr] = val;

    this.cb.onTemperatureTick?.(nr, {
      wert: Number(val.toFixed(1)),
      einheit: "C",
      quelle: fromPico ? "pico" : "sim",
      ts: Date.now()
    });

    if (val >= ALARM_C) {
      this.triggerAlarmStop(nr, val);
    }
  }

  acknowledgeAlarm() {
    this.alarmQuittiert = true;
  }

  start() {
    // Neustart nach Alarm nur, wenn quittiert UND alle Gelenke < 60 °C (Abschnitt 9.5)
    const allCool = [1, 2, 3, 4].every((i) => this.temps[i] < NEUSTART_UNTER_C);
    if (this.alarmLatched && (!this.alarmQuittiert || !allCool)) {
      return false;
    }
    this.alarmLatched = false;
    this.modus = "betrieb";
    this.cb.onStateChange?.("betrieb");
    if (!this.interpolator.moving && (!this.currentStep || this.currentStep.type === "park")) {
      this.rollNewCanvasAndBuildCycle();
    }
    return true;
  }

  pause() {
    if (this.modus === "alarm_halt") return;
    this.modus = "pause";
    this.cb.onStateChange?.("pause");
  }

  setSpeed(val) {
    this.speedMultiplier = Math.max(0.5, Math.min(3.0, Number(val) || 1.0));
  }
}

export default RobotSimulation;
