import {
  AdditiveBlending,
  Color,
  DataTexture,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  MeshBasicMaterial,
  Object3D,
  PlaneGeometry,
  RGBAFormat,
  ShaderMaterial,
} from 'three';

/** TASK-163: artificial light as cheap additive decals and sprites, never real lights. */
export interface LightPoint {
  x: number;
  /** Height of the lit surface (pools) or of the lamp (halos), metres up. */
  z: number;
  y: number;
  radiusM: number;
  color: number;
}

/** A soft radial falloff in the alpha channel: 1 at the centre, 0 at the rim. */
function radialTexture(size = 64) {
  const pixels = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const d = Math.hypot((i + 0.5) / size - 0.5, (j + 0.5) / size - 0.5) * 2;
      const a = Math.max(0, 1 - d) ** 2 * (3 - 2 * Math.max(0, 1 - d));
      pixels.set([255, 255, 255, Math.round(255 * a)], (j * size + i) * 4);
    }
  const texture = new DataTexture(pixels, size, size, RGBAFormat);
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Warm pools on the ground under street lamps and along platforms: one instanced, additive
 * quad each. The material colour scales them all with the scene's artificial light. */
export function buildPools(points: readonly LightPoint[]) {
  const material = new MeshBasicMaterial({
    map: radialTexture(),
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  material.userData.lit = true;
  // A style may draw the pools larger round their centres (the model city's lamps).
  const poolScale = { value: 1 };
  material.userData.poolScale = poolScale;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.poolScale = poolScale;
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform float poolScale;\nvoid main() {')
      .replace(
        '#include <begin_vertex>',
        'vec3 transformed = vec3(position.x * poolScale, position.y, position.z * poolScale);',
      );
  };
  const mesh = new InstancedMesh(
    new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    material,
    Math.max(1, points.length),
  );
  const transform = new Object3D(),
    color = new Color();
  points.forEach((p, i) => {
    transform.position.set(p.x, p.z, p.y);
    transform.scale.set(2 * p.radiusM, 1, 2 * p.radiusM);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    mesh.setColorAt(i, color.setHex(p.color));
  });
  mesh.count = points.length;
  mesh.renderOrder = 5;
  mesh.visible = false;
  mesh.computeBoundingSphere();
  mesh.name = 'light-pools';
  return mesh;
}

/** Camera-facing glows at lamp heads and signal lights, sized in metres. */
export function buildHalos(points: readonly LightPoint[]) {
  const material = new ShaderMaterial({
    // `boost`: a style's brighter halos (the model city's), over the light's own intensity.
    // `spread`: the quad is that many times larger, for `mist`, a wide glow of the light the air
    // scatters round the head (the model city's night in fog); the halo itself keeps its size.
    uniforms: {
      intensity: { value: 0 },
      boost: { value: 1 },
      spread: { value: 1 },
      mist: { value: 0 },
    },
    vertexShader: `
      uniform float spread;
      varying vec2 vUv;
      varying vec3 vTint;
      void main() {
        vUv = uv;
        // TASK-336: three declares instanceColor only while the mesh has one.
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif
        vec4 centre = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        centre.xy += position.xy * length(instanceMatrix[0].xyz) * spread;
        gl_Position = projectionMatrix * centre;
      }`,
    fragmentShader: `
      uniform float intensity, boost, spread, mist;
      varying vec2 vUv;
      varying vec3 vTint;
      void main() {
        float r = length(vUv - 0.5) * 2.0, d = r * spread;
        float glow = pow(max(0.0, 1.0 - d), 2.5) + 0.6 * pow(max(0.0, 1.0 - d * 2.5), 2.0)
          + mist * pow(max(0.0, 1.0 - r), 3.0);
        gl_FragColor = vec4(vTint * glow * intensity * boost, 1.0);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.userData.lit = true;
  const capacity = Math.max(1, points.length);
  const mesh = new InstancedMesh(new PlaneGeometry(1, 1), material, capacity);
  // TASK-336: a city without halos (no lamps or signals) still compiles the shader, which reads
  // instanceColor; setColorAt never runs then, so give the mesh its colour buffer up front.
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
  const transform = new Object3D(),
    color = new Color();
  points.forEach((p, i) => {
    transform.position.set(p.x, p.z, p.y);
    transform.scale.setScalar(2 * p.radiusM);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    mesh.setColorAt(i, color.setHex(p.color));
  });
  mesh.count = points.length;
  mesh.renderOrder = 6;
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.name = 'light-halos';
  return mesh;
}

/** The headlight beam: a soft cone on the road ahead, bright at the bumper and fading out. */
export function beamTexture(width = 64, height = 32) {
  const pixels = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const u = (i + 0.5) / width,
        v = ((j + 0.5) / height - 0.5) * 2;
      // The cone widens ahead: half width 0.45 at the bumper, 1 at the far end.
      const spread = Math.abs(v) / (0.45 + 0.55 * u);
      const across = Math.max(0, 1 - spread * spread);
      const along = Math.min(1, u * 12) * (1 - u) ** 1.6;
      pixels.set([255, 255, 255, Math.round(255 * across * along)], (j * width + i) * 4);
    }
  const texture = new DataTexture(pixels, width, height, RGBAFormat);
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
