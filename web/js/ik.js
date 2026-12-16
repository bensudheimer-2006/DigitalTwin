/**
 * Inverse Kinematik & Gelenkraum-Interpolation (web/js/ik.js)
 * Gemäß Abschnitt 8.3 des Datenblatts:
 * - J1 (Basis): theta1 = atan2(dx, dz) relativ zur Basis
 * - J2 / J3: Planarer Zweigelenk-Arm in der durch theta1 gedrehten Ebene,
 *   gelöst mit dem Kosinussatz in der Konfiguration „Ellbogen oben“
 * - J4 (Handgelenk): Hält den Messtaster (L3) immer exakt senkrecht nach unten
 * - Bewegungen werden im Gelenkraum mit Smoothstep-Easing und Maximalgeschwindigkeit interpoliert.
 */

import { L1 as DEFAULT_L1, L2 as DEFAULT_L2, L3 as DEFAULT_L3 } from "./config.js";

/**
 * Smoothstep-Easing-Funktion: 3t² - 2t³
 */
export function smoothstep(t) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

/**
 * Ableitung von Smoothstep: 6t(1 - t), nützlich für reale Winkelgeschwindigkeit
 */
export function smoothstepDerivative(t) {
  const x = Math.max(0, Math.min(1, t));
  return 6 * x * (1 - x);
}

/**
 * Berechnet die inverse Kinematik für eine gegebene Zielposition der Tasterspitze (TCP).
 *
 * Koordinatenkonvention (glTF / Three.js):
 * - +Y ist senkrecht nach oben
 * - Schulter-Ursprung (J2_Schulter) liegt bei `shoulderPos` (Standard: x=0, y=0.88, z=-0.48)
 * - In der Nullstellung (alle Rotationen = 0) zeigen Oberarm (L1), Unterarm (L2) und Messtaster (L3)
 *   entlang der lokalen +Z-Achse.
 * - Eine Rotation um die lokale +X-Achse um den Winkel `rotX` hebt das Segment um den Höhenwinkel
 *   `phi = -rotX` an (d. h. negatives `rotX` hebt den Arm nach oben, positives `rotX` senkt ihn nach unten).
 *
 * @param {{x:number, y:number, z:number}} targetPos - Zielpunkt der Tasterspitze (TCP) in Weltkoordinaten (m)
 * @param {{x:number, y:number, z:number}} shoulderPos - Weltposition von J2_Schulter (m)
 * @param {{L1:number, L2:number, L3:number}} [lengths] - Armlängen L1, L2, L3 in Metern
 */
export function solveIK(
  targetPos,
  shoulderPos = { x: 0, y: 0.88, z: -0.48 },
  lengths = { L1: DEFAULT_L1, L2: DEFAULT_L2, L3: DEFAULT_L3 }
) {
  const L1 = lengths.L1 || DEFAULT_L1;
  const L2 = lengths.L2 || DEFAULT_L2;
  const L3 = lengths.L3 || DEFAULT_L3;

  // Da der Messtaster (L3) immer senkrecht nach unten (-Y) zeigt,
  // liegt das Handgelenk (J4_Handgelenk) exakt um L3 über der Tasterspitze (TCP):
  const wristX = targetPos.x;
  const wristY = targetPos.y + L3;
  const wristZ = targetPos.z;

  const dx = wristX - shoulderPos.x;
  const dy = wristY - shoulderPos.y;
  const dz = wristZ - shoulderPos.z;

  // 1. J1 (Basis): Drehung um Y-Achse
  const theta1 = Math.atan2(dx, dz);

  // Horizontaler Abstand r in der durch theta1 gedrehten Ebene und Gesamtabstand D Schulter -> Handgelenk
  const r = Math.hypot(dx, dz);
  const D = Math.hypot(r, dy);

  const maxReach = L1 + L2 - 0.0005;
  const minReach = Math.abs(L1 - L2) + 0.0005;

  if (D > maxReach || D < minReach) {
    return {
      reachable: false,
      distance: D,
      maxReach: L1 + L2,
      theta1,
      rotX2: 0,
      rotX3: 0,
      rotX4: 0
    };
  }

  // 2. Kosinussatz für J2 (Schulter) und J3 (Ellbogen) in Konfiguration „Ellbogen oben“
  const gamma = Math.atan2(dy, r); // Höhenwinkel zum Handgelenk
  const cosBeta = Math.max(-1, Math.min(1, (L1 * L1 + D * D - L2 * L2) / (2 * L1 * D)));
  const beta = Math.acos(cosBeta);

  // Höhenwinkel des Oberarms über der Horizontalen („Ellbogen oben“ => gamma + beta)
  const phi2 = gamma + beta;

  // Innenwinkel am Ellbogen zwischen Oberarm und Unterarm
  const cosDelta = Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - D * D) / (2 * L1 * L2)));
  const delta = Math.acos(cosDelta);

  // Relativer Höhenwinkel des Unterarms gegenüber dem Oberarm (nach unten abgewinkelt)
  const phi3 = -(Math.PI - delta);

  // 3. J4 (Handgelenk): Hält den Messtaster exakt senkrecht nach unten (-90° = -PI/2)
  // Formel gemäß Abschnitt 8.3: theta4 = -(theta2 + theta3) - 90°
  const phi4 = -(phi2 + phi3) - Math.PI / 2;

  // Umrechnung auf lokale X-Rotationswinkel in glTF/Three.js (rotX = -phi):
  const rotX2 = -phi2;
  const rotX3 = -phi3;
  const rotX4 = -phi4; // Summe rotX2 + rotX3 + rotX4 ist exakt +PI/2 (senkrecht nach unten)

  return {
    reachable: true,
    distance: D,
    maxReach: L1 + L2,
    theta1,
    rotX2,
    rotX3,
    rotX4,
    phi2,
    phi3,
    phi4
  };
}

/**
 * Berechnet die 4 Eckpunkte A, B, C, D einer Leinwand in Weltkoordinaten (m).
 * Gemäß Abschnitt 8.2:
 * - „Unten“ ist die dem Roboter zugewandte Seite (z < 0, da Roboter bei z = -0.48 m steht).
 * - In der Draufsicht (mit Roboter unten):
 *   A = unten links
 *   B = oben links
 *   C = oben rechts
 *   D = unten rechts
 */
export function computeCanvasCornersWorld(
  breiteMm,
  hoeheMm,
  canvasCenter = { x: 0, y: 0.77, z: -0.04 }
) {
  const halfW = (breiteMm / 1000) / 2;
  const halfH = (hoeheMm / 1000) / 2;
  const ySurface = canvasCenter.y; // 0.75 m Tisch + 0.02 m Leinwand = 0.77 m
  const cz = canvasCenter.z;

  // Wenn man vom Roboter (z = -0.48) auf den Tisch schaut bzw. in der Draufsicht „unten“ = Roboterseite ist:
  // Links = +X (oder -X je nach Orientierung; wir nutzen x = -halfW als links und x = +halfW als rechts,
  // z = cz - halfH als unten [dem Roboter zugewandt] und z = cz + halfH als oben [vom Roboter abgewandt]).
  return {
    A: { x: -halfW, y: ySurface, z: cz - halfH }, // unten links (dem Roboter zugewandt)
    B: { x: -halfW, y: ySurface, z: cz + halfH }, // oben links
    C: { x:  halfW, y: ySurface, z: cz + halfH }, // oben rechts
    D: { x:  halfW, y: ySurface, z: cz - halfH }  // unten rechts (dem Roboter zugewandt)
  };
}

/**
 * Prüft vor dem Start eines Messzyklus, ob alle 4 Ecken (A, B, C, D) sowohl auf Kontakthöhe
 * als auch auf Anfahrhöhe (50 mm darüber) erreichbar sind (Abschnitt 8.3 & 9.1).
 */
export function checkCanvasReachable(
  breiteMm,
  hoeheMm,
  canvasCenter,
  shoulderPos,
  lengths
) {
  const corners = computeCanvasCornersWorld(breiteMm, hoeheMm, canvasCenter);
  for (const key of ["A", "B", "C", "D"]) {
    const pt = corners[key];
    const hoverPt = { x: pt.x, y: pt.y + 0.05, z: pt.z };
    const solContact = solveIK(pt, shoulderPos, lengths);
    const solHover = solveIK(hoverPt, shoulderPos, lengths);
    if (!solContact.reachable || !solHover.reachable) {
      return false;
    }
  }
  return true;
}

/**
 * Parkposition im Gelenkraum (kompakte, erhöhte Ruhestellung über der Tischkante)
 */
export const PARK_JOINTS = {
  theta1: 0.0,
  rotX2: (-58 * Math.PI) / 180,
  rotX3: (108 * Math.PI) / 180,
  rotX4: (40 * Math.PI) / 180
};

/**
 * Interpolator für sanfte Bewegungen im Gelenkraum mit Smoothstep-Easing
 * und Berechnung der momentanen Winkelgeschwindigkeiten |omega_i|.
 */
export class JointInterpolator {
  constructor(initialJoints = PARK_JOINTS) {
    this.current = { ...initialJoints };
    this.start = { ...initialJoints };
    this.target = { ...initialJoints };
    this.duration = 1.0;
    this.elapsed = 1.0;
    this.moving = false;

    // Maximale Winkelgeschwindigkeiten (rad/s) bei Geschwindigkeit 1.0
    this.maxSpeeds = {
      theta1: 1.5,
      rotX2: 1.3,
      rotX3: 1.6,
      rotX4: 2.0
    };
  }

  /**
   * Startet eine neue Bewegung zu den Ziel-Gelenkwinkeln.
   */
  moveTo(targetJoints, speedMultiplier = 1.0, minDurationS = 0.45) {
    this.start = { ...this.current };
    this.target = {
      theta1: targetJoints.theta1,
      rotX2: targetJoints.rotX2,
      rotX3: targetJoints.rotX3,
      rotX4: targetJoints.rotX4
    };

    const d1 = Math.abs(this.target.theta1 - this.start.theta1) / this.maxSpeeds.theta1;
    const d2 = Math.abs(this.target.rotX2 - this.start.rotX2) / this.maxSpeeds.rotX2;
    const d3 = Math.abs(this.target.rotX3 - this.start.rotX3) / this.maxSpeeds.rotX3;
    const d4 = Math.abs(this.target.rotX4 - this.start.rotX4) / this.maxSpeeds.rotX4;

    // Smoothstep hat maximale Steigung 1.5 -> Faktor 1.45 für natürliche Beschleunigung
    const rawDuration = Math.max(minDurationS, Math.max(d1, d2, d3, d4) * 1.45);
    this.duration = Math.max(0.18, rawDuration / Math.max(0.25, speedMultiplier));
    this.elapsed = 0.0;
    this.moving = true;
  }

  /**
   * Aktualisiert die Gelenkwinkel um den Zeitschritt `dt` (in Sekunden).
   * Gibt die aktuellen Winkel und die Beträge der Winkelgeschwindigkeiten (rad/s) zurück.
   */
  update(dt) {
    if (!this.moving) {
      return {
        joints: this.current,
        omegas: [0, 0, 0, 0],
        done: true
      };
    }

    const prev = { ...this.current };
    this.elapsed += dt;
    const t = Math.min(1.0, this.elapsed / this.duration);
    const s = smoothstep(t);

    this.current.theta1 = this.start.theta1 + (this.target.theta1 - this.start.theta1) * s;
    this.current.rotX2 = this.start.rotX2 + (this.target.rotX2 - this.start.rotX2) * s;
    this.current.rotX3 = this.start.rotX3 + (this.target.rotX3 - this.start.rotX3) * s;
    this.current.rotX4 = this.start.rotX4 + (this.target.rotX4 - this.start.rotX4) * s;

    const invDt = dt > 1e-5 ? 1 / dt : 0;
    const omegas = [
      Math.abs(this.current.theta1 - prev.theta1) * invDt,
      Math.abs(this.current.rotX2 - prev.rotX2) * invDt,
      Math.abs(this.current.rotX3 - prev.rotX3) * invDt,
      Math.abs(this.current.rotX4 - prev.rotX4) * invDt
    ];

    if (t >= 1.0) {
      this.moving = false;
    }

    return {
      joints: this.current,
      omegas,
      done: !this.moving
    };
  }
}
