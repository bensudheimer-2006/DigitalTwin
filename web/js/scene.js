/**
 * 3D-Szene, glTF-Modell-Loader, Fallback-Geometrie & Kamera-Steuerung (web/js/scene.js)
 * Gemäß Abschnitt 7 & 8 des Datenblatts sowie den Benutzer-Spezifikationen:
 * - Behält die im Blender-Modell (DigitalTwin.blend / roboterarm.glb) angepassten Farben exakt bei
 * - Fallback-Geometrie falls roboterarm.glb fehlt
 * - 3 Kamera-Modi über Pill-Buttons oben rechts im Viewport:
 *   1. "side"  : Seitlich oben mit Blick auf die Tischplatte – fixiert
 *   2. "probe" : Direkt an der Messspitze montierte Live-Inspektionskamera (sieht die Spitze noch leicht
 *                und bewegt sich starr mit dem Roboterarm mit)
 *   3. "top"   : Top-Down senkrecht auf den Tisch
 */

import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  Group,
  Object3D,
  Mesh,
  Sprite,
  SpriteMaterial,
  BoxGeometry,
  CylinderGeometry,
  MeshStandardMaterial,
  HemisphereLight,
  DirectionalLight,
  Color,
  Vector3
} from "../vendor/three.module.js";
import { GLTFLoader } from "../vendor/GLTFLoader.js";
import { OrbitControls } from "../vendor/OrbitControls.js";
import {
  L1 as DEFAULT_L1,
  L2 as DEFAULT_L2,
  L3 as DEFAULT_L3,
  WARNUNG_C,
  ALARM_C
} from "./config.js";
import { computeCanvasCornersWorld } from "./ik.js";

export class RobotScene3D {
  /**
   * @param {HTMLElement} container - DOM-Container für den 3D-Viewport
   */
  constructor(container) {
    this.container = container;
    this.scene = new Scene();
    this.scene.background = new Color(0xf5f5f7);

    const rect = container.getBoundingClientRect();
    const w = Math.max(300, rect.width || 640);
    const h = Math.max(220, rect.height || 420);

    // Near-Plane auf 0.004 m (4 mm), damit in Kamera 2 (Messspitzen-Nahaufnahme) nichts abgeschnitten wird
    this.camera = new PerspectiveCamera(42, w / h, 0.004, 30);

    this.renderer = new WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.setSize(w, h);
    this.renderer.domElement.style.cssText = "width:100%;height:100%;display:block;";
    this.container.appendChild(this.renderer.domElement);
    this.container.appendChild(this.renderer.overlayCanvas);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enabled = false; // Kamera 1 ist standardmäßig fixiert

    // Referenzen auf die Knoten der Hierarchie (Abschnitt 7.2)
    this.nodes = {
      Tisch: null,
      Leinwand: null,
      Roboter_Sockel: null,
      J1_Basis: null,
      J2_Schulter: null,
      Oberarm: null,
      J3_Ellbogen: null,
      Unterarm: null,
      J4_Handgelenk: null,
      Messtaster: null,
      TCP: null
    };

    // Original-Materialfarben der 4 Gelenke sichern (um nach Warnung/Alarm die Blender-Farben wiederherzustellen)
    this.originalJointMaterials = {};

    // Gemessene Modell-Parameter (werden nach dem Laden aus den Knotenabständen bestimmt)
    this.lengths = {
      L1: DEFAULT_L1,
      L2: DEFAULT_L2,
      L3: DEFAULT_L3
    };
    this.shoulderWorldPos = new Vector3(0, 0.88, -0.48);
    this.canvasCenter = { x: 0, y: 0.77, z: -0.04 };
    this.baseCanvasSizeM = { width: 0.64, height: 0.41 };

    // Aktueller Kamera-Modus: "side" | "probe" | "top"
    this.cameraMode = "side";

    // Eckpunkt-Marker A, B, C, D & Kontakt-Indikator
    this.cornerMarkers = {};
    this.probeContactRing = null;

    this._setupLights();
    this._setupGround();
    this._setupCornerMarkers();
    this.setCameraMode("side");
  }

  _setupLights() {
    const hemi = new HemisphereLight(0xffffff, 0xd4d4d8, 0.9);
    this.scene.add(hemi);

    const dirLight = new DirectionalLight(0xffffff, 0.95);
    dirLight.position.set(1.6, 2.8, 1.4);
    this.scene.add(dirLight);
  }

  _setupGround() {
    // Dezenter Boden mit weichem Kontaktschatten (wird im Shader berechnet),
    // damit Tisch und Roboter nicht im leeren Raum schweben
    const groundMat = new MeshStandardMaterial({ color: new Color(0xffffff) });
    groundMat.isGround = true;
    const ground = new Mesh(new BoxGeometry(8, 0.002, 8), groundMat);
    ground.name = "Boden";
    ground.position.set(0, -0.001, -0.1);
    this.scene.add(ground);
  }

  _setupCornerMarkers() {
    const markerGroup = new Group();
    markerGroup.name = "Eckpunkt_Marker_Gruppe";
    this.scene.add(markerGroup);

    const pinGeom = new CylinderGeometry(0.008, 0.008, 0.004, 16);
    const pinMat = new MeshStandardMaterial({
      color: new Color(0x1d1d1f),
      roughness: 0.4
    });

    for (const key of ["A", "B", "C", "D"]) {
      const group = new Group();
      const pin = new Mesh(pinGeom, pinMat.clone());
      pin.position.set(0, 0.002, 0);
      group.add(pin);

      const labelSprite = new Sprite(new SpriteMaterial());
      labelSprite.position.set(0, 0.028, 0);
      labelSprite.userData.label = key;
      group.add(labelSprite);

      markerGroup.add(group);
      this.cornerMarkers[key] = { group, pin, labelSprite };
    }

    // Dezenter Messpunkt-Indikator unter der Tasterspitze
    const ringGeom = new CylinderGeometry(0.012, 0.012, 0.002, 20);
    const ringMat = new MeshStandardMaterial({
      color: new Color(0x34c759),
      emissive: new Color(0x34c759),
      emissiveIntensity: 0.35,
      roughness: 0.3
    });
    this.probeContactRing = new Mesh(ringGeom, ringMat);
    this.probeContactRing.visible = false;
    this.scene.add(this.probeContactRing);
  }

  /**
   * Lädt `models/roboterarm.glb` (mit den benutzerdefinierten Blender-Farben).
   * Schlägt das Laden fehl, wird automatisch die Fallback-Geometrie (Abschnitt 7.3) aufgebaut.
   */
  async loadModel(glbUrl = "./models/roboterarm.glb") {
    const loader = new GLTFLoader();
    return new Promise((resolve) => {
      loader.load(
        glbUrl,
        (gltf) => {
          this.scene.add(gltf.scene);
          this._bindHierarchyNodes(gltf.scene);
          this._measureModelParameters();
          resolve({ fromGlb: true });
        },
        undefined,
        (err) => {
          console.warn(
            "[RobotScene3D] roboterarm.glb konnte nicht geladen werden – verwende Fallback-Geometrie:",
            err
          );
          const fallbackRoot = this._buildFallbackGeometry();
          this.scene.add(fallbackRoot);
          this._bindHierarchyNodes(fallbackRoot);
          this._measureModelParameters();
          resolve({ fromGlb: false });
        }
      );
    });
  }

  _bindHierarchyNodes(root) {
    for (const key of Object.keys(this.nodes)) {
      this.nodes[key] = root.getObjectByName(key);
    }

    // Original-Materialfarben der 4 Gelenke sichern
    const jointMap = {
      1: this.nodes.J1_Basis,
      2: this.nodes.J2_Schulter,
      3: this.nodes.J3_Ellbogen,
      4: this.nodes.J4_Handgelenk
    };

    for (const [nr, node] of Object.entries(jointMap)) {
      if (node && node.material) {
        node.material = node.material.clone();
        this.originalJointMaterials[nr] = {
          color: node.material.color.clone(),
          roughness: node.material.roughness,
          metalness: node.material.metalness
        };
      }
    }

    // Leinwand leicht Richtung Tischmitte/Roboter zentrieren, damit große Leinwände optimal in Reichweite liegen
    if (this.nodes.Leinwand) {
      this.nodes.Leinwand.position.set(
        this.canvasCenter.x,
        0.75,
        this.canvasCenter.z
      );
    }
  }

  /**
   * Misst die tatsächlichen Armlängen L1, L2, L3 und die Schulterposition zur Laufzeit
   * aus den Knotenabständen des geladenen 3D-Modells (Abschnitt 7.2).
   */
  _measureModelParameters() {
    this.scene.updateMatrixWorld(true);

    if (this.nodes.J2_Schulter) {
      this.nodes.J2_Schulter.getWorldPosition(this.shoulderWorldPos);
    }

    if (this.nodes.J2_Schulter && this.nodes.J3_Ellbogen) {
      const p2 = this.nodes.J2_Schulter.getWorldPosition();
      const p3 = this.nodes.J3_Ellbogen.getWorldPosition();
      const d1 = p2.distanceTo(p3);
      if (d1 > 0.1) this.lengths.L1 = d1;
    }

    if (this.nodes.J3_Ellbogen && this.nodes.J4_Handgelenk) {
      const p3 = this.nodes.J3_Ellbogen.getWorldPosition();
      const p4 = this.nodes.J4_Handgelenk.getWorldPosition();
      const d2 = p3.distanceTo(p4);
      if (d2 > 0.1) this.lengths.L2 = d2;
    }

    if (this.nodes.J4_Handgelenk && this.nodes.TCP) {
      const p4 = this.nodes.J4_Handgelenk.getWorldPosition();
      const pTcp = this.nodes.TCP.getWorldPosition();
      const d3 = p4.distanceTo(pTcp);
      if (d3 > 0.02) this.lengths.L3 = d3;
    }
  }

  /**
   * Fallback-Geometrie (Abschnitt 7.3), falls `roboterarm.glb` fehlt.
   * Nutzt dieselben Objektnamen, Drehpunkte und die vom Benutzer gewählten Blender-Farben.
   */
  _buildFallbackGeometry() {
    const root = new Group();
    root.name = "Fallback_Scene";

    const matTableTop = new MeshStandardMaterial({ color: new Color(0.435, 0.38, 0.552), roughness: 0.7 });
    const matCanvas = new MeshStandardMaterial({ color: new Color(0.791, 0.791, 0.791), roughness: 0.65 });
    const matSockel = new MeshStandardMaterial({ color: new Color(0.156, 0.156, 0.156), roughness: 0.75 });
    const matJ1 = new MeshStandardMaterial({ color: new Color(0.27, 0.27, 0.27), roughness: 0.65 });
    const matJ2 = new MeshStandardMaterial({ color: new Color(1.0, 0.916, 0.916), roughness: 0.65, metalness: 0.5 });
    const matOberarm = new MeshStandardMaterial({ color: new Color(0.604, 0.205, 0.012), roughness: 0.65 });
    const matJ3 = new MeshStandardMaterial({ color: new Color(1.0, 0.819, 0.604), roughness: 0.65 });
    const matUnterarm = new MeshStandardMaterial({ color: new Color(0.687, 0.204, 0.019), roughness: 0.65 });
    const matJ4 = new MeshStandardMaterial({ color: new Color(0.305, 0.305, 0.305), roughness: 0.65 });
    const matProbe = new MeshStandardMaterial({ color: new Color(0.178, 0.178, 0.178), roughness: 0.6 });

    const tisch = new Mesh(new BoxGeometry(1.2, 0.04, 0.8), matTableTop);
    tisch.name = "Tisch";
    tisch.position.set(0, 0.73, 0);
    root.add(tisch);

    const leinwand = new Mesh(new BoxGeometry(0.64, 0.02, 0.41), matCanvas);
    leinwand.name = "Leinwand";
    leinwand.position.set(0, 0.76, -0.04);
    root.add(leinwand);

    const sockel = new Mesh(new CylinderGeometry(0.07, 0.08, 0.75, 24), matSockel);
    sockel.name = "Roboter_Sockel";
    sockel.position.set(0, 0.375, -0.48);
    root.add(sockel);

    const j1 = new Mesh(new CylinderGeometry(0.075, 0.075, 0.13, 24), matJ1);
    j1.name = "J1_Basis";
    j1.position.set(0, 0.375, 0);
    sockel.add(j1);

    const j2 = new Mesh(new CylinderGeometry(0.04, 0.04, 0.12, 20), matJ2);
    j2.name = "J2_Schulter";
    j2.position.set(0, 0.13, 0);
    j1.add(j2);

    const oberarm = new Mesh(new BoxGeometry(0.06, 0.06, DEFAULT_L1), matOberarm);
    oberarm.name = "Oberarm";
    oberarm.position.set(0, 0, DEFAULT_L1 / 2);
    j2.add(oberarm);

    const j3 = new Mesh(new CylinderGeometry(0.032, 0.032, 0.09, 20), matJ3);
    j3.name = "J3_Ellbogen";
    j3.position.set(0, 0, DEFAULT_L1 / 2);
    oberarm.add(j3);

    const unterarm = new Mesh(new BoxGeometry(0.045, 0.045, DEFAULT_L2), matUnterarm);
    unterarm.name = "Unterarm";
    unterarm.position.set(0, 0, DEFAULT_L2 / 2);
    j3.add(unterarm);

    const j4 = new Mesh(new CylinderGeometry(0.024, 0.024, 0.06, 20), matJ4);
    j4.name = "J4_Handgelenk";
    j4.position.set(0, 0, DEFAULT_L2 / 2);
    unterarm.add(j4);

    const messtaster = new Mesh(new CylinderGeometry(0.008, 0.002, DEFAULT_L3, 16), matProbe);
    messtaster.name = "Messtaster";
    messtaster.position.set(0, 0, DEFAULT_L3 / 2);
    j4.add(messtaster);

    const tcp = new Object3D();
    tcp.name = "TCP";
    tcp.position.set(0, 0, DEFAULT_L3 / 2);
    messtaster.add(tcp);

    return root;
  }

  /**
   * Skaliert die Leinwand auf `(breiteMm, hoeheMm)` und aktualisiert die Eckpunkt-Marker A, B, C, D.
   */
  setCanvasDimensions(breiteMm, hoeheMm) {
    const wM = breiteMm / 1000;
    const hM = hoeheMm / 1000;

    if (this.nodes.Leinwand) {
      this.nodes.Leinwand.scale.set(
        wM / this.baseCanvasSizeM.width,
        1.0,
        hM / this.baseCanvasSizeM.height
      );
      this.nodes.Leinwand.position.set(
        this.canvasCenter.x,
        0.75,
        this.canvasCenter.z
      );
    }

    const corners = computeCanvasCornersWorld(breiteMm, hoeheMm, this.canvasCenter);
    for (const [key, pos] of Object.entries(corners)) {
      const m = this.cornerMarkers[key];
      if (m) {
        m.group.position.set(pos.x, pos.y, pos.z);
      }
    }
    return corners;
  }

  /**
   * Setzt die Gelenkwinkel aus der inversen Kinematik auf die 3D-Knoten.
   */
  applyJointAngles({ theta1, rotX2, rotX3, rotX4 }) {
    if (this.nodes.J1_Basis) {
      this.nodes.J1_Basis.rotation.set(0, theta1, 0);
    }
    if (this.nodes.J2_Schulter) {
      this.nodes.J2_Schulter.rotation.set(rotX2, 0, 0);
    }
    if (this.nodes.J3_Ellbogen) {
      this.nodes.J3_Ellbogen.rotation.set(rotX3, 0, 0);
    }
    if (this.nodes.J4_Handgelenk) {
      this.nodes.J4_Handgelenk.rotation.set(rotX4, 0, 0);
    }
  }

  /**
   * Aktualisiert die Warn-/Alarm-Einfärbung der Gelenke 1–4 (Abschnitt 8.2):
   * - < 60 °C: Originalfarbe aus dem Blender-Modell
   * - >= 60 °C (Warnung): Gelb (#FF9F0A)
   * - >= 70 °C (Alarm): Rot (#FF3B30) und pulsierend
   */
  updateJointThermalColors(jointTemps, timeSeconds = 0) {
    const jointNodes = {
      1: this.nodes.J1_Basis,
      2: this.nodes.J2_Schulter,
      3: this.nodes.J3_Ellbogen,
      4: this.nodes.J4_Handgelenk
    };

    const pulse = 0.5 + 0.5 * Math.sin(timeSeconds * 7.5);

    for (const [nrStr, node] of Object.entries(jointNodes)) {
      if (!node || !node.material) continue;
      const nr = Number(nrStr);
      const temp = Number(jointTemps[nr]?.wert ?? jointTemps[nr] ?? 22);
      const orig = this.originalJointMaterials[nr];

      if (temp >= ALARM_C) {
        // Rot + Pulsieren
        node.material.color.setRGB(0.95, 0.12, 0.10);
        node.material.emissive.setRGB(0.65 * pulse, 0.04 * pulse, 0.02 * pulse);
        node.material.emissiveIntensity = 1.0;
      } else if (temp >= WARNUNG_C) {
        // Gelb/Orange bei Warnung
        node.material.color.setRGB(0.96, 0.62, 0.05);
        node.material.emissive.setRGB(0.22, 0.12, 0.0);
        node.material.emissiveIntensity = 0.8;
      } else if (orig) {
        // Exakte Originalfarbe aus dem Blender-Modell wiederherstellen
        node.material.color.copy(orig.color);
        node.material.emissive.setRGB(0, 0, 0);
        node.material.emissiveIntensity = 0.0;
      }
    }
  }

  /**
   * Hebt die aktuell angefahrene Ecke (A, B, C oder D) optisch hervor.
   */
  setActiveCorner(activeCorner, isContact = false) {
    for (const [key, m] of Object.entries(this.cornerMarkers)) {
      const isTarget = key === activeCorner;
      if (isTarget) {
        m.pin.material.color.setHex(isContact ? 0x34c759 : 0xff9f0a);
        m.pin.material.emissive.setHex(isContact ? 0x34c759 : 0xff9f0a);
        m.pin.material.emissiveIntensity = 0.45;
      } else {
        m.pin.material.color.setHex(0x1d1d1f);
        m.pin.material.emissive.setHex(0x000000);
        m.pin.material.emissiveIntensity = 0.0;
      }
    }

    if (this.probeContactRing && this.nodes.TCP) {
      if (isContact) {
        const tcpPos = this.nodes.TCP.getWorldPosition();
        this.probeContactRing.position.set(tcpPos.x, 0.771, tcpPos.z);
        this.probeContactRing.visible = true;
      } else {
        this.probeContactRing.visible = false;
      }
    }
  }

  /**
   * Wechselt zwischen den 3 spezifizierten Kamerapositionen:
   * 1. "side"  : Seitlich oben mit Blick auf die Tischplatte – fixiert
   * 2. "probe" : Direkt ansetzend an der Messspitze (sieht die Spitze noch leicht und bewegt sich mit)
   * 3. "top"   : Top-Down senkrecht auf den Tisch
   */
  setCameraMode(mode) {
    this.cameraMode = mode;
    this.controls.enabled = false; // Alle 3 Kamera-Modi sind wie gewünscht fixiert

    if (mode === "side") {
      // 1. Seitlich oben mit Blick auf die Tischplatte – fixiert
      this.camera.fov = 40;
      this.camera.updateProjectionMatrix();
      this.controls.setView(
        new Vector3(1.12, 1.48, 0.92),
        new Vector3(0.0, 0.79, -0.06),
        new Vector3(0, 1, 0)
      );
    } else if (mode === "top") {
      // 3. Top-Down senkrecht auf den Tisch (Roboter unten, Leinwand mittig)
      this.camera.fov = 42;
      this.camera.updateProjectionMatrix();
      this.controls.setView(
        new Vector3(0.0, 2.08, -0.04),
        new Vector3(0.0, 0.75, -0.04),
        new Vector3(0, 0, 1)
      );
    } else if (mode === "probe") {
      // 2. Inspektionskamera an der Messspitze (Wird in jedem Frame über _updateProbeCamera() mitbewegt)
      this.camera.fov = 52;
      this.camera.updateProjectionMatrix();
      this._updateProbeCamera();
    }
  }

  /**
   * Aktualisiert die Position und Blickrichtung der mitbewegten Messspitzen-Kamera (Kamera 2).
   * Die Kamera sitzt direkt seitlich-vorn am Messtaster-Schaft, sodass die Tasterspitze (TCP)
   * im unteren/mittleren Bildbereich sichtbar bleibt und der Blick entlang der Messspitze
   * auf die Leinwand-Ecke fällt.
   */
  _updateProbeCamera() {
    const messtaster = this.nodes.Messtaster;
    const tcp = this.nodes.TCP;
    if (!messtaster || !tcp) return;

    this.scene.updateMatrixWorld();

    // Im lokalen Koordinatensystem des Messtasters:
    // - Der Taster verläuft entlang lokaler +Z von z = 0.00 m (Handgelenk) bis z = 0.10 m (TCP-Spitze).
    // - Lokales +Y zeigt in Arm-Auslegerichtung (radial nach vorn), lokales +X nach rechts.
    // Wir montieren die kleine Inspektionskamera bei lokal (x = 0.026 m, y = 0.032 m, z = 0.042 m),
    // also ca. 5,8 cm oberhalb der Tasterspitze und 4 cm seitlich-vorn versetzt,
    // mit Blickpunkt direkt durch die Tasterspitze (z = 0.10 m) auf die Oberfläche darunter (z = 0.118 m):
    const camLocalPos = new Vector3(0.026, 0.032, 0.042);
    const lookLocalPos = new Vector3(0.0, -0.003, 0.115);

    const camWorldPos = camLocalPos.applyMatrix4(messtaster.matrixWorld);
    const lookWorldPos = lookLocalPos.applyMatrix4(messtaster.matrixWorld);

    // Up-Vektor der Kamera stabil in Richtung des Messtaster-Schafts (nach oben) halten
    const shaftTopWorld = new Vector3(0, 0, 0).applyMatrix4(messtaster.matrixWorld);
    const tcpWorld = tcp.getWorldPosition();
    const upDir = new Vector3().subVectors(shaftTopWorld, tcpWorld).normalize();
    if (upDir.length() < 0.1) {
      upDir.set(0, 1, 0);
    }

    this.camera.position.copy(camWorldPos);
    this.camera.up.copy(upDir);
    this.camera.lookAt(lookWorldPos);
  }

  resize() {
    if (!this.container) return;
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(160, Math.floor(rect.height));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  render() {
    if (this.cameraMode === "probe") {
      this._updateProbeCamera();
    } else {
      this.controls.update();
    }
    this.renderer.render(this.scene, this.camera);
  }
}

export default RobotScene3D;
