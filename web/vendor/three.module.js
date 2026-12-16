/**
 * Lokale Three.js-kompatible WebGL2-3D-Engine (web/vendor/three.module.js)
 * Komplett offline lauffähig ohne externe Abhängigkeiten.
 * Unterstützt hierarchische Szenengraphen (Object3D, Group, Scene, Mesh, Sprite, LineSegments),
 * PBR-inspirierte MeshStandardMaterial-Schattierung (BaseColor, Roughness, Metalness, Emissive),
 * Multi-Primitiv-Meshes (aus glTF/Blender), Sprites für Marker (A, B, C, D) und PerspectiveCamera.
 */

export class Color {
  constructor(r, g, b) {
    this.r = 1;
    this.g = 1;
    this.b = 1;
    // Wichtig: keine Standardwerte für g/b – sonst würde new Color(0x000000)
    // als RGB (0, 1, 1) = Türkis gelesen statt als Hex-Farbe Schwarz
    if (r !== undefined) this.set(r, g, b);
  }

  set(r, g, b) {
    if (r instanceof Color) {
      this.r = r.r;
      this.g = r.g;
      this.b = r.b;
    } else if (typeof r === "number" && g === undefined) {
      this.setHex(r);
    } else if (typeof r === "string") {
      this.setStyle(r);
    } else if (typeof r === "number") {
      this.r = r;
      this.g = g ?? r;
      this.b = b ?? r;
    }
    return this;
  }

  setHex(hex) {
    hex = Math.floor(hex);
    this.r = ((hex >> 16) & 255) / 255;
    this.g = ((hex >> 8) & 255) / 255;
    this.b = (hex & 255) / 255;
    return this;
  }

  setRGB(r, g, b) {
    this.r = r;
    this.g = g;
    this.b = b;
    return this;
  }

  setStyle(style) {
    const s = String(style).trim();
    if (s.startsWith("#")) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        this.r = parseInt(hex[0] + hex[0], 16) / 255;
        this.g = parseInt(hex[1] + hex[1], 16) / 255;
        this.b = parseInt(hex[2] + hex[2], 16) / 255;
      } else if (hex.length === 6) {
        this.r = parseInt(hex.slice(0, 2), 16) / 255;
        this.g = parseInt(hex.slice(2, 4), 16) / 255;
        this.b = parseInt(hex.slice(4, 6), 16) / 255;
      }
    }
    return this;
  }

  copy(c) {
    this.r = c.r;
    this.g = c.g;
    this.b = c.b;
    return this;
  }

  clone() {
    return new Color(this.r, this.g, this.b);
  }
}

export class Vector3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  copy(v) {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }

  clone() {
    return new Vector3(this.x, this.y, this.z);
  }

  add(v) {
    this.x += v.x;
    this.y += v.y;
    this.z += v.z;
    return this;
  }

  sub(v) {
    this.x -= v.x;
    this.y -= v.y;
    this.z -= v.z;
    return this;
  }

  subVectors(a, b) {
    this.x = a.x - b.x;
    this.y = a.y - b.y;
    this.z = a.z - b.z;
    return this;
  }

  multiplyScalar(s) {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }

  length() {
    return Math.hypot(this.x, this.y, this.z);
  }

  distanceTo(v) {
    return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
  }

  normalize() {
    const len = this.length() || 1;
    return this.multiplyScalar(1 / len);
  }

  lerp(v, alpha) {
    this.x += (v.x - this.x) * alpha;
    this.y += (v.y - this.y) * alpha;
    this.z += (v.z - this.z) * alpha;
    return this;
  }

  applyMatrix4(m) {
    const x = this.x, y = this.y, z = this.z;
    const e = m.elements;
    const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15] || 1);
    this.x = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
    this.y = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
    this.z = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
    return this;
  }
}

export class Euler {
  constructor(x = 0, y = 0, z = 0, order = "XYZ") {
    this._x = x;
    this._y = y;
    this._z = z;
    this.order = order;
    this._onChangeCallback = null;
  }

  get x() { return this._x; }
  set x(v) { this._x = v; if (this._onChangeCallback) this._onChangeCallback(); }

  get y() { return this._y; }
  set y(v) { this._y = v; if (this._onChangeCallback) this._onChangeCallback(); }

  get z() { return this._z; }
  set z(v) { this._z = v; if (this._onChangeCallback) this._onChangeCallback(); }

  set(x, y, z, order = this.order) {
    this._x = x;
    this._y = y;
    this._z = z;
    this.order = order;
    if (this._onChangeCallback) this._onChangeCallback();
    return this;
  }

  setFromQuaternion(q) {
    const x = q._x, y = q._y, z = q._z, w = q._w;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;

    const m11 = 1 - (yy + zz);
    const m12 = xy - wz;
    const m13 = xz + wy;
    const m22 = 1 - (xx + zz);
    const m23 = yz - wx;
    const m32 = yz + wx;
    const m33 = 1 - (xx + yy);

    this._y = Math.asin(Math.max(-1, Math.min(1, m13)));
    if (Math.abs(m13) < 0.9999999) {
      this._x = Math.atan2(-m23, m33);
      this._z = Math.atan2(-m12, m11);
    } else {
      this._x = Math.atan2(m32, m22);
      this._z = 0;
    }
    return this;
  }
}

export class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) {
    this._x = x;
    this._y = y;
    this._z = z;
    this._w = w;
    this._onChangeCallback = null;
  }

  get x() { return this._x; }
  set x(v) { this._x = v; if (this._onChangeCallback) this._onChangeCallback(); }
  get y() { return this._y; }
  set y(v) { this._y = v; if (this._onChangeCallback) this._onChangeCallback(); }
  get z() { return this._z; }
  set z(v) { this._z = v; if (this._onChangeCallback) this._onChangeCallback(); }
  get w() { return this._w; }
  set w(v) { this._w = v; if (this._onChangeCallback) this._onChangeCallback(); }

  set(x, y, z, w) {
    this._x = x;
    this._y = y;
    this._z = z;
    this._w = w;
    if (this._onChangeCallback) this._onChangeCallback();
    return this;
  }

  setFromEuler(euler, update = true) {
    const x = euler._x, y = euler._y, z = euler._z;
    const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
    const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);

    // XYZ order
    this._x = s1 * c2 * c3 + c1 * s2 * s3;
    this._y = c1 * s2 * c3 - s1 * c2 * s3;
    this._z = c1 * c2 * s3 + s1 * s2 * c3;
    this._w = c1 * c2 * c3 - s1 * s2 * s3;
    if (update && this._onChangeCallback) this._onChangeCallback();
    return this;
  }
}

export class Matrix4 {
  constructor() {
    this.elements = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ]);
  }

  identity() {
    this.elements.set([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ]);
    return this;
  }

  copy(m) {
    this.elements.set(m.elements);
    return this;
  }

  compose(position, quaternion, scale) {
    const te = this.elements;
    const x = quaternion._x, y = quaternion._y, z = quaternion._z, w = quaternion._w;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;

    const sx = scale.x, sy = scale.y, sz = scale.z;

    te[0] = (1 - (yy + zz)) * sx;
    te[1] = (xy + wz) * sx;
    te[2] = (xz - wy) * sx;
    te[3] = 0;

    te[4] = (xy - wz) * sy;
    te[5] = (1 - (xx + zz)) * sy;
    te[6] = (yz + wx) * sy;
    te[7] = 0;

    te[8] = (xz + wy) * sz;
    te[9] = (yz - wx) * sz;
    te[10] = (1 - (xx + yy)) * sz;
    te[11] = 0;

    te[12] = position.x;
    te[13] = position.y;
    te[14] = position.z;
    te[15] = 1;
    return this;
  }

  multiplyMatrices(a, b) {
    const ae = a.elements;
    const be = b.elements;
    const te = this.elements;

    const a11 = ae[0], a12 = ae[4], a13 = ae[8], a14 = ae[12];
    const a21 = ae[1], a22 = ae[5], a23 = ae[9], a24 = ae[13];
    const a31 = ae[2], a32 = ae[6], a33 = ae[10], a34 = ae[14];
    const a41 = ae[3], a42 = ae[7], a43 = ae[11], a44 = ae[15];

    const b11 = be[0], b12 = be[4], b13 = be[8], b14 = be[12];
    const b21 = be[1], b22 = be[5], b23 = be[9], b24 = be[13];
    const b31 = be[2], b32 = be[6], b33 = be[10], b34 = be[14];
    const b41 = be[3], b42 = be[7], b43 = be[11], b44 = be[15];

    te[0] = a11 * b11 + a12 * b21 + a13 * b31 + a14 * b41;
    te[4] = a11 * b12 + a12 * b22 + a13 * b32 + a14 * b42;
    te[8] = a11 * b13 + a12 * b23 + a13 * b33 + a14 * b43;
    te[12] = a11 * b14 + a12 * b24 + a13 * b34 + a14 * b44;

    te[1] = a21 * b11 + a22 * b21 + a23 * b31 + a24 * b41;
    te[5] = a21 * b12 + a22 * b22 + a23 * b32 + a24 * b42;
    te[9] = a21 * b13 + a22 * b23 + a23 * b33 + a24 * b43;
    te[13] = a21 * b14 + a22 * b24 + a23 * b34 + a24 * b44;

    te[2] = a31 * b11 + a32 * b21 + a33 * b31 + a34 * b41;
    te[6] = a31 * b12 + a32 * b22 + a33 * b32 + a34 * b42;
    te[10] = a31 * b13 + a32 * b23 + a33 * b33 + a34 * b43;
    te[14] = a31 * b14 + a32 * b24 + a33 * b34 + a34 * b44;

    te[3] = a41 * b11 + a42 * b21 + a43 * b31 + a44 * b41;
    te[7] = a41 * b12 + a42 * b22 + a43 * b32 + a44 * b42;
    te[11] = a41 * b13 + a42 * b23 + a43 * b33 + a44 * b43;
    te[15] = a41 * b14 + a42 * b24 + a43 * b34 + a44 * b44;
    return this;
  }

  makePerspective(fovDeg, aspect, near, far) {
    const f = 1.0 / Math.tan((fovDeg * Math.PI) / 360.0);
    const nf = 1 / (near - far);
    const te = this.elements;
    te[0] = f / aspect; te[4] = 0; te[8] = 0; te[12] = 0;
    te[1] = 0; te[5] = f; te[9] = 0; te[13] = 0;
    te[2] = 0; te[6] = 0; te[10] = (far + near) * nf; te[14] = 2 * far * near * nf;
    te[3] = 0; te[7] = 0; te[11] = -1; te[15] = 0;
    return this;
  }

  makeLookAtView(eye, target, up) {
    let zx = eye.x - target.x;
    let zy = eye.y - target.y;
    let zz = eye.z - target.z;
    let len = Math.hypot(zx, zy, zz);
    if (len === 0) {
      zz = 1;
    } else {
      zx /= len; zy /= len; zz /= len;
    }

    let xx = up.y * zz - up.z * zy;
    let xy = up.z * zx - up.x * zz;
    let xz = up.x * zy - up.y * zx;
    len = Math.hypot(xx, xy, xz);
    if (len === 0) {
      xx = 1; xy = 0; xz = 0;
    } else {
      xx /= len; xy /= len; xz /= len;
    }

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    const te = this.elements;
    te[0] = xx; te[4] = xy; te[8] = xz; te[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
    te[1] = yx; te[5] = yy; te[9] = yz; te[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
    te[2] = zx; te[6] = zy; te[10] = zz; te[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
    te[3] = 0;  te[7] = 0;  te[11] = 0;  te[15] = 1;
    return this;
  }
}

export class Object3D {
  constructor() {
    this.name = "";
    this.parent = null;
    this.children = [];
    this.visible = true;
    this.userData = {};
    this.position = new Vector3();
    this.rotation = new Euler();
    this.quaternion = new Quaternion();
    this.scale = new Vector3(1, 1, 1);

    this.rotation._onChangeCallback = () => {
      this.quaternion.setFromEuler(this.rotation, false);
    };
    this.quaternion._onChangeCallback = () => {
      this.rotation.setFromQuaternion(this.quaternion);
    };

    this.matrix = new Matrix4();
    this.matrixWorld = new Matrix4();
  }

  add(...objs) {
    for (const obj of objs) {
      if (!obj || obj === this) continue;
      if (obj.parent) {
        obj.parent.remove(obj);
      }
      obj.parent = this;
      this.children.push(obj);
    }
    return this;
  }

  remove(...objs) {
    for (const obj of objs) {
      const idx = this.children.indexOf(obj);
      if (idx !== -1) {
        obj.parent = null;
        this.children.splice(idx, 1);
      }
    }
    return this;
  }

  updateMatrix() {
    this.matrix.compose(this.position, this.quaternion, this.scale);
  }

  updateMatrixWorld(force = false) {
    this.updateMatrix();
    if (!this.parent) {
      this.matrixWorld.copy(this.matrix);
    } else {
      this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    }
    for (const child of this.children) {
      child.updateMatrixWorld(force);
    }
  }

  getWorldPosition(target = new Vector3()) {
    this.updateMatrixWorld();
    const e = this.matrixWorld.elements;
    return target.set(e[12], e[13], e[14]);
  }

  getObjectByName(name) {
    if (this.name === name) return this;
    for (const child of this.children) {
      const found = child.getObjectByName(name);
      if (found) return found;
    }
    return null;
  }

  traverse(callback) {
    callback(this);
    for (const child of this.children) {
      child.traverse(callback);
    }
  }
}

export class Group extends Object3D {}

export class Scene extends Object3D {
  constructor() {
    super();
    this.background = new Color(0xf5f5f7);
  }
}

export class PerspectiveCamera extends Object3D {
  constructor(fov = 45, aspect = 1, near = 0.01, far = 100) {
    super();
    this.fov = fov;
    this.aspect = aspect;
    this.near = near;
    this.far = far;
    this.up = new Vector3(0, 1, 0);
    this._target = new Vector3(0, 0, 0);
    this.projectionMatrix = new Matrix4();
    this.viewMatrix = new Matrix4();
    this.updateProjectionMatrix();
  }

  lookAt(x, y, z) {
    if (x instanceof Vector3) {
      this._target.copy(x);
    } else {
      this._target.set(x, y, z);
    }
  }

  updateProjectionMatrix() {
    this.projectionMatrix.makePerspective(this.fov, this.aspect, this.near, this.far);
  }

  updateViewMatrix() {
    this.viewMatrix.makeLookAtView(this.position, this._target, this.up);
  }
}

export class MeshStandardMaterial {
  constructor(params = {}) {
    this.name = params.name || "";
    this.color = params.color instanceof Color ? params.color.clone() : new Color(params.color ?? 0xcccccc);
    this.roughness = params.roughness ?? 0.68;
    this.metalness = params.metalness ?? 0.0;
    this.emissive = params.emissive instanceof Color ? params.emissive.clone() : new Color(params.emissive ?? 0x000000);
    this.emissiveIntensity = params.emissiveIntensity ?? 1.0;
    this.transparent = Boolean(params.transparent);
    this.opacity = params.opacity ?? 1.0;
  }

  clone() {
    return new MeshStandardMaterial({
      name: this.name,
      color: this.color.clone(),
      roughness: this.roughness,
      metalness: this.metalness,
      emissive: this.emissive.clone(),
      emissiveIntensity: this.emissiveIntensity,
      transparent: this.transparent,
      opacity: this.opacity
    });
  }
}

export class LineBasicMaterial {
  constructor(params = {}) {
    this.color = params.color instanceof Color ? params.color.clone() : new Color(params.color ?? 0x555555);
    this.opacity = params.opacity ?? 1.0;
    this.transparent = Boolean(params.transparent);
  }
}

export class CanvasTexture {
  constructor(canvas) {
    this.image = canvas;
    this.needsUpdate = true;
  }
}

export class SpriteMaterial {
  constructor(params = {}) {
    this.map = params.map || null;
    this.transparent = true;
    this.depthTest = params.depthTest !== undefined ? params.depthTest : false;
  }
}

export class BufferGeometry {
  constructor() {
    this.positions = null; // Float32Array
    this.normals = null;   // Float32Array
    this.indices = null;   // Uint16Array | Uint32Array | null
    this.mode = "TRIANGLES";
    this._gpu = null;
  }
}

export class BoxGeometry extends BufferGeometry {
  constructor(width = 1, height = 1, depth = 1) {
    super();
    const hx = width / 2, hy = height / 2, hz = depth / 2;
    const faces = [
      // +Z
      { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
      // -Z
      { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
      // +Y
      { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
      // -Y
      { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
      // +X
      { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
      // -X
      { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] }
    ];
    const pos = [];
    const norm = [];
    const idx = [];
    let offset = 0;
    for (const f of faces) {
      for (const p of f.v) {
        pos.push(p[0], p[1], p[2]);
        norm.push(f.n[0], f.n[1], f.n[2]);
      }
      idx.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3);
      offset += 4;
    }
    this.positions = new Float32Array(pos);
    this.normals = new Float32Array(norm);
    this.indices = new Uint16Array(idx);
  }
}

export class CylinderGeometry extends BufferGeometry {
  constructor(radiusTop = 0.5, radiusBottom = 0.5, height = 1, radialSegments = 24) {
    super();
    const halfH = height / 2;
    const pos = [];
    const norm = [];
    const idx = [];

    for (let i = 0; i <= radialSegments; i++) {
      const u = i / radialSegments;
      const theta = u * Math.PI * 2;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);

      pos.push(radiusTop * sinT, halfH, radiusTop * cosT);
      norm.push(sinT, 0, cosT);

      pos.push(radiusBottom * sinT, -halfH, radiusBottom * cosT);
      norm.push(sinT, 0, cosT);
    }

    for (let i = 0; i < radialSegments; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      idx.push(a, b, d, a, d, c);
    }

    // Top cap
    const topCenterIdx = pos.length / 3;
    pos.push(0, halfH, 0);
    norm.push(0, 1, 0);
    for (let i = 0; i <= radialSegments; i++) {
      const theta = (i / radialSegments) * Math.PI * 2;
      pos.push(radiusTop * Math.sin(theta), halfH, radiusTop * Math.cos(theta));
      norm.push(0, 1, 0);
    }
    for (let i = 0; i < radialSegments; i++) {
      idx.push(topCenterIdx, topCenterIdx + 1 + i, topCenterIdx + 2 + i);
    }

    // Bottom cap
    const botCenterIdx = pos.length / 3;
    pos.push(0, -halfH, 0);
    norm.push(0, -1, 0);
    for (let i = 0; i <= radialSegments; i++) {
      const theta = (i / radialSegments) * Math.PI * 2;
      pos.push(radiusBottom * Math.sin(theta), -halfH, radiusBottom * Math.cos(theta));
      norm.push(0, -1, 0);
    }
    for (let i = 0; i < radialSegments; i++) {
      idx.push(botCenterIdx, botCenterIdx + 2 + i, botCenterIdx + 1 + i);
    }

    this.positions = new Float32Array(pos);
    this.normals = new Float32Array(norm);
    this.indices = new Uint16Array(idx);
  }
}

export class Mesh extends Object3D {
  constructor(geometry = new BufferGeometry(), material = new MeshStandardMaterial()) {
    super();
    this.isMesh = true;
    this.geometry = geometry;
    this.material = material;
    this.castShadow = false;
    this.receiveShadow = false;
  }
}

export class Sprite extends Object3D {
  constructor(material = new SpriteMaterial()) {
    super();
    this.isSprite = true;
    this.material = material;
  }
}

export class HemisphereLight extends Object3D {
  constructor(skyColor = 0xffffff, groundColor = 0xd4d4d8, intensity = 0.85) {
    super();
    this.isLight = true;
    this.skyColor = new Color(skyColor);
    this.groundColor = new Color(groundColor);
    this.intensity = intensity;
  }
}

export class DirectionalLight extends Object3D {
  constructor(color = 0xffffff, intensity = 0.9) {
    super();
    this.isLight = true;
    this.color = new Color(color);
    this.intensity = intensity;
    this.castShadow = false;
  }
}

// ============================================================================
// WebGL2 Renderer
// ============================================================================

const VERT_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;

uniform mat4 u_modelWorld;
uniform mat4 u_view;
uniform mat4 u_proj;

out vec3 v_worldPos;
out vec3 v_worldNormal;

void main() {
  vec4 worldPos = u_modelWorld * vec4(a_position, 1.0);
  v_worldPos = worldPos.xyz;
  mat3 normalMat = transpose(inverse(mat3(u_modelWorld)));
  v_worldNormal = normalize(normalMat * a_normal);
  gl_Position = u_proj * u_view * worldPos;
}
`;

const FRAG_SHADER_SRC = `#version 300 es
precision highp float;

in vec3 v_worldPos;
in vec3 v_worldNormal;

uniform vec3 u_baseColor;
uniform float u_roughness;
uniform float u_metalness;
uniform vec3 u_emissive;
uniform float u_opacity;
uniform vec3 u_cameraPos;
uniform float u_ground;     // 1.0 = Bodenfläche (weicher Schatten, läuft in den Hintergrund aus)
uniform vec3 u_background;  // Hintergrundfarbe (bereits in Bildschirmfarben)

out vec4 outColor;

// ACES-Filmic-Näherung (Narkowicz): helle Flächen laufen weich aus statt hart zu überstrahlen
vec3 tonemapAces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  if (u_ground > 0.5) {
    // Weicher Kontaktschatten unter Tisch und Roboter-Sockel, Rand blendet in den Hintergrund
    vec2 dTable = (v_worldPos.xz - vec2(0.0, 0.0)) / vec2(0.78, 0.55);
    vec2 dRobot = (v_worldPos.xz - vec2(0.0, -0.48)) / vec2(0.22, 0.22);
    float shade = 1.0 - 0.24 * exp(-dot(dTable, dTable) * 1.3) - 0.18 * exp(-dot(dRobot, dRobot) * 1.8);
    float fade = smoothstep(1.3, 3.0, length(v_worldPos.xz * vec2(0.9, 1.1)));
    vec3 floorCol = u_background * vec3(0.955, 0.955, 0.965) * shade;
    outColor = vec4(mix(floorCol, u_background, fade), 1.0);
    return;
  }

  vec3 N = normalize(v_worldNormal);
  vec3 V = normalize(u_cameraPos - v_worldPos);

  // Studio-Drei-Punkt-Beleuchtung + Hemisphere Ambient
  vec3 L1 = normalize(vec3(0.55, 0.85, 0.45));
  vec3 L2 = normalize(vec3(-0.65, 0.55, -0.45));
  vec3 L3 = normalize(vec3(0.0, 0.35, 0.9));

  float diff1 = max(dot(N, L1), 0.0);
  float diff2 = max(dot(N, L2), 0.0) * 0.45;
  float diff3 = max(dot(N, L3), 0.0) * 0.25;

  // Hemisphere Sky/Ground Blend
  float hemiFactor = N.y * 0.5 + 0.5;
  vec3 ambient = mix(vec3(0.30, 0.31, 0.34), vec3(0.88, 0.90, 0.94), hemiFactor) * 0.42;

  // Specular (Blinn-Phong skaliert über Roughness & Metalness)
  vec3 H1 = normalize(L1 + V);
  float shininess = mix(96.0, 12.0, clamp(u_roughness, 0.05, 1.0));
  float specStrength = mix(0.28, 0.04, clamp(u_roughness, 0.0, 1.0)) + u_metalness * 0.35;
  float spec = pow(max(dot(N, H1), 0.0), shininess) * specStrength;

  // Dezente Fresnel-Kantenaufhellung für modernen Apple-Studio-Look
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.5) * 0.07;

  // Hauptlicht leicht warm, Fülllichter neutral
  vec3 keyLight = vec3(1.0, 0.97, 0.92) * diff1 * 0.78;
  vec3 litColor = u_baseColor * (ambient + keyLight + diff2 * 0.8 + diff3) + vec3(spec + fresnel) + u_emissive;

  // Tonwert-Mapping + Linear -> sRGB (Blender-Farbwerte sind linear)
  vec3 srgb = pow(tonemapAces(litColor * 0.95), vec3(1.0 / 2.2));
  outColor = vec4(srgb, u_opacity);
}
`;

export class WebGLRenderer {
  constructor(params = {}) {
    this.domElement = params.canvas || document.createElement("canvas");
    this.overlayCanvas = document.createElement("canvas");
    this.overlayCanvas.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";

    this.gl = this.domElement.getContext("webgl2", {
      antialias: params.antialias !== false,
      alpha: false,
      depth: true
    });
    this._pixelRatio = 1;
    this._width = 640;
    this._height = 400;
    this._program = null;
    this._uniforms = {};
    this._initGL();
  }

  _initGL() {
    const gl = this.gl;
    if (!gl) return;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error("Shader Error:", gl.getShaderInfoLog(s));
      }
      return s;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SHADER_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SHADER_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    this._program = prog;

    const names = [
      "u_modelWorld",
      "u_view",
      "u_proj",
      "u_baseColor",
      "u_roughness",
      "u_metalness",
      "u_emissive",
      "u_opacity",
      "u_cameraPos",
      "u_ground",
      "u_background"
    ];
    for (const n of names) {
      this._uniforms[n] = gl.getUniformLocation(prog, n);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }

  setPixelRatio(dpr) {
    this._pixelRatio = Math.min(2, dpr || 1);
  }

  setSize(width, height) {
    this._width = Math.max(1, Math.floor(width));
    this._height = Math.max(1, Math.floor(height));
    const bw = Math.floor(this._width * this._pixelRatio);
    const bh = Math.floor(this._height * this._pixelRatio);
    if (this.domElement.width !== bw || this.domElement.height !== bh) {
      this.domElement.width = bw;
      this.domElement.height = bh;
    }
    if (this.overlayCanvas.width !== bw || this.overlayCanvas.height !== bh) {
      this.overlayCanvas.width = bw;
      this.overlayCanvas.height = bh;
    }
    if (this.gl) {
      this.gl.viewport(0, 0, bw, bh);
    }
  }

  _uploadGeometry(geom) {
    const gl = this.gl;
    if (geom._gpu) return geom._gpu;

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    const normals =
      geom.normals && geom.normals.length === geom.positions.length
        ? geom.normals
        : new Float32Array(geom.positions.length);
    gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    let indexBuf = null;
    let indexType = gl.UNSIGNED_SHORT;
    let count = geom.positions.length / 3;

    if (geom.indices) {
      indexBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geom.indices, gl.STATIC_DRAW);
      indexType =
        geom.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      count = geom.indices.length;
    }

    gl.bindVertexArray(null);
    geom._gpu = { vao, indexBuf, indexType, count };
    return geom._gpu;
  }

  render(scene, camera) {
    const gl = this.gl;
    if (!gl || !this._program) return;

    scene.updateMatrixWorld();
    camera.updateProjectionMatrix();
    camera.updateViewMatrix();

    const bg = scene.background || { r: 0.96, g: 0.96, b: 0.97 };
    gl.clearColor(bg.r, bg.g, bg.b, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this._program);
    gl.uniformMatrix4fv(this._uniforms.u_view, false, camera.viewMatrix.elements);
    gl.uniformMatrix4fv(this._uniforms.u_proj, false, camera.projectionMatrix.elements);
    gl.uniform3f(
      this._uniforms.u_cameraPos,
      camera.position.x,
      camera.position.y,
      camera.position.z
    );
    gl.uniform3f(this._uniforms.u_background, bg.r, bg.g, bg.b);

    const sprites = [];

    scene.traverse((obj) => {
      if (!obj.visible) return;
      if (obj.isSprite) {
        sprites.push(obj);
        return;
      }
      if (!obj.isMesh || !obj.geometry || !obj.geometry.positions) return;

      const gpu = this._uploadGeometry(obj.geometry);
      const mat = obj.material || new MeshStandardMaterial();

      gl.uniformMatrix4fv(this._uniforms.u_modelWorld, false, obj.matrixWorld.elements);
      gl.uniform3f(this._uniforms.u_baseColor, mat.color.r, mat.color.g, mat.color.b);
      gl.uniform1f(this._uniforms.u_roughness, mat.roughness ?? 0.68);
      gl.uniform1f(this._uniforms.u_metalness, mat.metalness ?? 0.0);

      const emIntensity = mat.emissiveIntensity ?? 1.0;
      gl.uniform3f(
        this._uniforms.u_emissive,
        (mat.emissive?.r || 0) * emIntensity,
        (mat.emissive?.g || 0) * emIntensity,
        (mat.emissive?.b || 0) * emIntensity
      );
      gl.uniform1f(this._uniforms.u_opacity, mat.opacity ?? 1.0);
      gl.uniform1f(this._uniforms.u_ground, mat.isGround ? 1.0 : 0.0);

      gl.bindVertexArray(gpu.vao);
      if (gpu.indexBuf) {
        gl.drawElements(gl.TRIANGLES, gpu.count, gpu.indexType, 0);
      } else {
        gl.drawArrays(gl.TRIANGLES, 0, gpu.count);
      }
    });

    gl.bindVertexArray(null);
    this._renderSprites2D(sprites, camera);
  }

  _renderSprites2D(sprites, camera) {
    if (!this.overlayCanvas.parentElement && this.domElement.parentElement) {
      this.domElement.parentElement.appendChild(this.overlayCanvas);
    }
    const ctx = this.overlayCanvas.getContext("2d");
    if (!ctx) return;

    const dpr = this._pixelRatio;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    ctx.scale(dpr, dpr);

    const vp = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.viewMatrix);
    const e = vp.elements;

    for (const sp of sprites) {
      const worldPos = sp.getWorldPosition();
      const x = worldPos.x, y = worldPos.y, z = worldPos.z;
      const clipW = e[3] * x + e[7] * y + e[11] * z + e[15];
      if (clipW <= 0.05) continue;

      const ndcX = (e[0] * x + e[4] * y + e[8] * z + e[12]) / clipW;
      const ndcY = (e[1] * x + e[5] * y + e[9] * z + e[13]) / clipW;
      if (ndcX < -1.1 || ndcX > 1.1 || ndcY < -1.1 || ndcY > 1.1) continue;

      const sx = (ndcX * 0.5 + 0.5) * this._width;
      const sy = (-ndcY * 0.5 + 0.5) * this._height;

      const label = sp.userData.label;
      if (label) {
        ctx.font = "600 11px -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif";
        const padX = 7;
        const textW = ctx.measureText(label).width;
        const pillW = Math.max(22, textW + padX * 2);
        const pillH = 20;

        ctx.fillStyle = "rgba(29, 29, 31, 0.82)";
        ctx.beginPath();
        ctx.roundRect(sx - pillW / 2, sy - pillH / 2, pillW, pillH, 10);
        ctx.fill();

        ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, sx, sy + 0.5);
      }
    }

    ctx.restore();
  }
}
