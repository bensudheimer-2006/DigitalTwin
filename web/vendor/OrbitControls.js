/**
 * Lokale OrbitControls (web/vendor/OrbitControls.js)
 * Unterstützt Drehen, Zoomen und Verschieben sowie Deaktivierung (`enabled = false`)
 * für fixierte Kamera-Modi (z. B. Seitlich-Oben fixiert, Messspitzen-Kamera, Top-Down).
 */

import { Vector3 } from "./three.module.js";

export class OrbitControls {
  constructor(camera, domElement) {
    this.camera = camera;
    this.domElement = domElement;
    this.enabled = false; // Standardmäßig fixiert gemäß Kamera-Preset 1
    this.target = new Vector3(0, 0.78, -0.05);

    this._spherical = { radius: 1.85, phi: 1.02, theta: -0.62 };
    this._dragging = false;
    this._panning = false;
    this._lastX = 0;
    this._lastY = 0;

    this._syncFromCamera();
    this._bindEvents();
  }

  _syncFromCamera() {
    const dx = this.camera.position.x - this.target.x;
    const dy = this.camera.position.y - this.target.y;
    const dz = this.camera.position.z - this.target.z;
    const r = Math.max(0.2, Math.hypot(dx, dy, dz));
    this._spherical.radius = r;
    this._spherical.phi = Math.acos(Math.max(-0.999, Math.min(0.999, dy / r)));
    this._spherical.theta = Math.atan2(dx, dz);
  }

  setView(eyePos, targetPos, upVec = new Vector3(0, 1, 0)) {
    this.camera.position.copy(eyePos);
    this.target.copy(targetPos);
    this.camera.up.copy(upVec);
    this.camera.lookAt(this.target);
    this._syncFromCamera();
  }

  _bindEvents() {
    const el = this.domElement;
    if (!el) return;

    el.addEventListener("pointerdown", (e) => {
      if (!this.enabled) return;
      this._dragging = true;
      this._panning = e.button === 2 || e.shiftKey;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      el.setPointerCapture?.(e.pointerId);
    });

    el.addEventListener("pointermove", (e) => {
      if (!this.enabled || !this._dragging) return;
      const dx = e.clientX - this._lastX;
      const dy = e.clientY - this._lastY;
      this._lastX = e.clientX;
      this._lastY = e.clientY;

      if (this._panning) {
        const panScale = this._spherical.radius * 0.0012;
        this.target.x -= dx * panScale;
        this.target.y += dy * panScale;
      } else {
        this._spherical.theta -= dx * 0.0065;
        this._spherical.phi = Math.max(
          0.08,
          Math.min(Math.PI * 0.48, this._spherical.phi - dy * 0.0065)
        );
      }
      this.update();
    });

    const stopDrag = () => {
      this._dragging = false;
    };
    el.addEventListener("pointerup", stopDrag);
    el.addEventListener("pointercancel", stopDrag);

    el.addEventListener(
      "wheel",
      (e) => {
        if (!this.enabled) return;
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.08 : 0.92;
        this._spherical.radius = Math.max(0.35, Math.min(4.5, this._spherical.radius * factor));
        this.update();
      },
      { passive: false }
    );

    el.addEventListener("contextmenu", (e) => {
      if (this.enabled) e.preventDefault();
    });
  }

  update() {
    if (!this.enabled) {
      this.camera.lookAt(this.target);
      return;
    }
    const { radius, phi, theta } = this._spherical;
    const sinPhi = Math.sin(phi);
    this.camera.position.set(
      this.target.x + radius * sinPhi * Math.sin(theta),
      this.target.y + radius * Math.cos(phi),
      this.target.z + radius * sinPhi * Math.cos(theta)
    );
    this.camera.lookAt(this.target);
  }
}

export default OrbitControls;
