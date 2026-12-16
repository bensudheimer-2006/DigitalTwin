/**
 * Lokaler glTF 2.0 Binary (.glb) Loader (web/vendor/GLTFLoader.js)
 * Liest die aus Blender exportierte Datei `models/roboterarm.glb` inklusive:
 * - Kompletter Objekt-Hierarchie (Tisch, Leinwand, Roboter_Sockel, J1_Basis..J4_Handgelenk, TCP)
 * - Exakter Blender-Materialien (Principled BSDF BaseColor, Roughness, Metallic)
 * - Multi-Material-Meshes (mehrere Primitives pro Mesh)
 * - Custom Properties (extras -> userData)
 */

import {
  Group,
  Object3D,
  Mesh,
  BufferGeometry,
  MeshStandardMaterial,
  Color
} from "./three.module.js";

const COMPONENT_TYPES = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array
};

const TYPE_COUNTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16
};

export class GLTFLoader {
  load(url, onLoad, onProgress, onError) {
    fetch(url)
      .then((res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} beim Laden von ${url}`);
        }
        return res.arrayBuffer();
      })
      .then((buffer) => {
        const result = this.parseGLB(buffer);
        if (typeof onLoad === "function") {
          onLoad(result);
        }
      })
      .catch((err) => {
        if (typeof onError === "function") {
          onError(err);
        } else {
          console.error("[GLTFLoader]", err);
        }
      });
  }

  parseGLB(arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x46546c67) {
      throw new Error("Ungültige GLB-Datei (Magic Header stimmt nicht)");
    }

    let offset = 12;
    let jsonChunk = null;
    let binChunk = null;

    while (offset < arrayBuffer.byteLength) {
      const chunkLength = dv.getUint32(offset, true);
      const chunkType = dv.getUint32(offset + 4, true);
      const chunkStart = offset + 8;

      if (chunkType === 0x4e4f534a) {
        // JSON
        const jsonBytes = new Uint8Array(arrayBuffer, chunkStart, chunkLength);
        const jsonStr = new TextDecoder("utf-8").decode(jsonBytes);
        jsonChunk = JSON.parse(jsonStr);
      } else if (chunkType === 0x004e4942) {
        // BIN
        binChunk = arrayBuffer.slice(chunkStart, chunkStart + chunkLength);
      }

      offset = chunkStart + chunkLength;
    }

    if (!jsonChunk) {
      throw new Error("GLB enthält keinen JSON-Chunk");
    }

    return this._buildSceneGraph(jsonChunk, binChunk);
  }

  _getAccessorTypedArray(gltf, binBuffer, accessorIdx) {
    if (accessorIdx === undefined || accessorIdx === null) return null;
    const accessor = gltf.accessors[accessorIdx];
    const bufferView = gltf.bufferViews[accessor.bufferView];
    const TypedArrayCtor = COMPONENT_TYPES[accessor.componentType];
    const numComponents = TYPE_COUNTS[accessor.type] || 1;
    const byteOffset = (bufferView.byteOffset || 0) + (accessor.byteOffset || 0);
    const length = accessor.count * numComponents;
    return new TypedArrayCtor(binBuffer, byteOffset, length);
  }

  _buildSceneGraph(gltf, binBuffer) {
    // 1. Materialien exakt aus Blender-Export übernehmen
    const materials = (gltf.materials || []).map((m) => {
      const pbr = m.pbrMetallicRoughness || {};
      const factor = pbr.baseColorFactor || [0.8, 0.8, 0.8, 1.0];
      return new MeshStandardMaterial({
        name: m.name || "",
        color: new Color(factor[0], factor[1], factor[2]),
        roughness: pbr.roughnessFactor !== undefined ? pbr.roughnessFactor : 0.68,
        metalness: pbr.metallicFactor !== undefined ? pbr.metallicFactor : 0.0,
        opacity: factor[3] !== undefined ? factor[3] : 1.0
      });
    });

    const defaultMat = new MeshStandardMaterial({ color: 0xcccccc, roughness: 0.7 });

    // 2. Meshes und ihre Primitives dekodieren
    const decodedMeshes = (gltf.meshes || []).map((m) => {
      const primitives = (m.primitives || []).map((prim) => {
        const geom = new BufferGeometry();
        geom.positions = this._getAccessorTypedArray(
          gltf,
          binBuffer,
          prim.attributes.POSITION
        );
        geom.normals = this._getAccessorTypedArray(
          gltf,
          binBuffer,
          prim.attributes.NORMAL
        );
        geom.indices = this._getAccessorTypedArray(gltf, binBuffer, prim.indices);
        const mat =
          prim.material !== undefined && materials[prim.material]
            ? materials[prim.material].clone()
            : defaultMat.clone();
        return { geom, mat };
      });
      return { name: m.name || "", primitives };
    });

    // 3. Nodes erstellen
    const nodes = (gltf.nodes || []).map((n) => {
      let obj;
      if (n.mesh !== undefined && decodedMeshes[n.mesh]) {
        const meshDef = decodedMeshes[n.mesh];
        if (meshDef.primitives.length === 1) {
          const p0 = meshDef.primitives[0];
          obj = new Mesh(p0.geom, p0.mat);
        } else if (meshDef.primitives.length > 1) {
          const p0 = meshDef.primitives[0];
          obj = new Mesh(p0.geom, p0.mat);
          for (let i = 1; i < meshDef.primitives.length; i++) {
            const pi = meshDef.primitives[i];
            const subMesh = new Mesh(pi.geom, pi.mat);
            subMesh.name = `${n.name || "Mesh"}_prim_${i}`;
            obj.add(subMesh);
          }
        } else {
          obj = new Object3D();
        }
      } else {
        obj = new Object3D();
      }

      obj.name = n.name || "";
      if (n.extras && typeof n.extras === "object") {
        obj.userData = { ...n.extras };
      }

      if (Array.isArray(n.translation)) {
        obj.position.set(n.translation[0], n.translation[1], n.translation[2]);
      }
      if (Array.isArray(n.rotation)) {
        obj.quaternion.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
      }
      if (Array.isArray(n.scale)) {
        obj.scale.set(n.scale[0], n.scale[1], n.scale[2]);
      }

      return obj;
    });

    // 4. Eltern-Kind-Beziehungen verknüpfen
    (gltf.nodes || []).forEach((n, idx) => {
      if (Array.isArray(n.children)) {
        for (const childIdx of n.children) {
          if (nodes[childIdx]) {
            nodes[idx].add(nodes[childIdx]);
          }
        }
      }
    });

    // 5. Wurzel-Szene zusammensetzen
    const rootGroup = new Group();
    rootGroup.name = "GLTF_Scene";
    const sceneIdx = gltf.scene !== undefined ? gltf.scene : 0;
    const sceneDef = (gltf.scenes || [])[sceneIdx];
    if (sceneDef && Array.isArray(sceneDef.nodes)) {
      for (const rootNodeIdx of sceneDef.nodes) {
        if (nodes[rootNodeIdx]) {
          rootGroup.add(nodes[rootNodeIdx]);
        }
      }
    } else {
      nodes.forEach((node) => {
        if (!node.parent) rootGroup.add(node);
      });
    }

    return { scene: rootGroup, nodes, materials };
  }
}

export default GLTFLoader;
