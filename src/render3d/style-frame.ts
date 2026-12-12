import {
  AddEquation,
  CustomBlending,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoBlending,
  OneFactor,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  WebGLRenderTarget,
  type DepthTexture,
  type Matrix4,
  type Texture,
  type WebGLRenderer,
} from 'three';

// Frame effects for the drawn styles (docs/decisions/2026-12-09-model-city-style.md): ambient
// occlusion from the frame's depth, and bloom. Each draws into its own small targets, which the
// style pass's frame shader reads.

const vertex =
  'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** One full-screen quad, drawn with any material. */
class Quad {
  private readonly mesh = new Mesh(new PlaneGeometry(2, 2));
  private readonly scene = new Scene().add(this.mesh);
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  draw(renderer: WebGLRenderer, material: ShaderMaterial, target: WebGLRenderTarget | null) {
    this.mesh.material = material;
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }
  dispose() {
    this.mesh.geometry.dispose();
  }
}

/** Ambient occlusion at half resolution: for each pixel, how much of the hemisphere over its
 * surface the depth buffer closes within `radiusM` (Alchemy AO, McGuire et al. 2011), from 12
 * taps on a spiral turned per pixel. The frame shader blurs it as it reads it. The radius grows
 * with the camera's distance from what it looks at, as living-boston's does: close up it finds a
 * wall's foot and the gap between houses, from the air whole street canyons and courtyards. */
export class Occlusion {
  readonly target = new WebGLRenderTarget(1, 1, {
    format: RedFormat,
    type: UnsignedByteType,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
    depthBuffer: false,
  });
  private readonly material = new ShaderMaterial({
    uniforms: {
      tDepth: { value: null },
      projectionInverse: { value: null },
      resolution: { value: new Vector2() },
      pixelAngle: { value: 0.001 },
      radiusM: { value: 2.5 },
      fadeM: { value: 1500 },
    },
    vertexShader: vertex,
    fragmentShader: `
      uniform sampler2D tDepth;
      uniform mat4 projectionInverse;
      uniform vec2 resolution;
      uniform float pixelAngle, radiusM, fadeM;
      varying vec2 vUv;
      vec3 viewAt(vec2 uv) {
        vec4 v = projectionInverse * vec4(uv * 2.0 - 1.0, texture2D(tDepth, uv).x * 2.0 - 1.0, 1.0);
        return v.xyz / v.w;
      }
      void main() {
        float depth = texture2D(tDepth, vUv).x;
        if (depth >= 0.9999999) { gl_FragColor = vec4(1.0); return; }
        vec3 p = viewAt(vUv);
        vec2 one = 1.0 / resolution;
        vec3 n = normalize(cross(viewAt(vUv + vec2(one.x, 0.0)) - p, viewAt(vUv + vec2(0.0, one.y)) - p));
        float metres = -p.z;
        // The radius in pixels shrinks with distance; too small to sample, no occlusion.
        float rpx = radiusM / max(metres * pixelAngle, 1e-6) * 0.5;
        if (rpx < 1.5) { gl_FragColor = vec4(1.0); return; }
        rpx = min(rpx, 60.0);
        float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
        float occ = 0.0;
        for (int i = 0; i < 12; i++) {
          float f = (float(i) + 0.5) / 12.0;
          float a = turn + float(i) * 2.399963;
          vec2 uv = vUv + vec2(cos(a), sin(a)) * f * rpx * one;
          vec3 v = viewAt(uv) - p;
          float vv = dot(v, v);
          float reach = 1.0 - smoothstep(radiusM, 2.0 * radiusM, sqrt(vv));
          occ += max(0.0, dot(v, n) - 0.02 * metres * 0.01) / (vv + 0.01 * radiusM * radiusM) * reach;
        }
        float ao = max(0.0, 1.0 - 2.2 * radiusM * occ / 12.0);
        ao = mix(ao, 1.0, smoothstep(0.6 * fadeM, fadeM, metres));
        gl_FragColor = vec4(ao, ao, ao, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
  });

  draw(
    renderer: WebGLRenderer,
    quad: Quad,
    depth: DepthTexture,
    projectionInverse: Matrix4,
    size: Vector2,
    pixelAngle: number,
    subject: number,
  ) {
    const w = Math.max(1, Math.floor(size.x / 2)),
      h = Math.max(1, Math.floor(size.y / 2));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    const u = this.material.uniforms;
    u.tDepth!.value = depth;
    u.projectionInverse!.value = projectionInverse;
    (u.resolution!.value as Vector2).set(w, h);
    u.pixelAngle!.value = pixelAngle * 2;
    u.radiusM!.value = Math.min(48, 2.5 + subject * 0.008);
    u.fadeM!.value = Math.max(1500, subject * 4);
    quad.draw(renderer, this.material, this.target);
  }

  dispose() {
    this.target.dispose();
    this.material.dispose();
  }
}

/** Bloom by a dual-filter blur (Bjørge 2015): the light above a threshold at half resolution,
 * halved four more times, then added back up level by level. `texture` is the result. */
export class Bloom {
  private readonly levels: WebGLRenderTarget[] = [];
  private readonly prefilter = new ShaderMaterial({
    uniforms: {
      tColour: { value: null },
      threshold: { value: 1 },
      texel: { value: new Vector2() },
    },
    vertexShader: vertex,
    fragmentShader: `
      uniform sampler2D tColour;
      uniform float threshold;
      uniform vec2 texel;
      varying vec2 vUv;
      vec3 bright(vec2 uv) {
        vec3 c = texture2D(tColour, uv).rgb;
        float l = max(c.r, max(c.g, c.b));
        // A soft knee half the threshold wide.
        float knee = 0.5 * threshold;
        float soft = clamp(l - threshold + knee, 0.0, 2.0 * knee);
        soft = soft * soft / (4.0 * knee + 1e-4);
        return c * max(soft, l - threshold) / max(l, 1e-4);
      }
      void main() {
        vec3 c = bright(vUv + texel * vec2(-0.5, -0.5)) + bright(vUv + texel * vec2(0.5, -0.5))
          + bright(vUv + texel * vec2(-0.5, 0.5)) + bright(vUv + texel * vec2(0.5, 0.5));
        gl_FragColor = vec4(min(c * 0.25, vec3(16.0)), 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
  });
  private readonly down = new ShaderMaterial({
    uniforms: { tColour: { value: null }, texel: { value: new Vector2() } },
    vertexShader: vertex,
    fragmentShader: `
      uniform sampler2D tColour;
      uniform vec2 texel;
      varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tColour, vUv).rgb * 4.0;
        c += texture2D(tColour, vUv + texel * vec2(-1.0, -1.0)).rgb;
        c += texture2D(tColour, vUv + texel * vec2(1.0, -1.0)).rgb;
        c += texture2D(tColour, vUv + texel * vec2(-1.0, 1.0)).rgb;
        c += texture2D(tColour, vUv + texel * vec2(1.0, 1.0)).rgb;
        gl_FragColor = vec4(c / 8.0, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
  });
  private readonly up = new ShaderMaterial({
    uniforms: { tColour: { value: null }, texel: { value: new Vector2() } },
    vertexShader: vertex,
    fragmentShader: `
      uniform sampler2D tColour;
      uniform vec2 texel;
      varying vec2 vUv;
      void main() {
        vec3 c = vec3(0.0);
        c += texture2D(tColour, vUv + texel * vec2(-2.0, 0.0)).rgb;
        c += texture2D(tColour, vUv + texel * vec2(2.0, 0.0)).rgb;
        c += texture2D(tColour, vUv + texel * vec2(0.0, -2.0)).rgb;
        c += texture2D(tColour, vUv + texel * vec2(0.0, 2.0)).rgb;
        c += texture2D(tColour, vUv + texel * vec2(-1.0, -1.0)).rgb * 2.0;
        c += texture2D(tColour, vUv + texel * vec2(1.0, -1.0)).rgb * 2.0;
        c += texture2D(tColour, vUv + texel * vec2(-1.0, 1.0)).rgb * 2.0;
        c += texture2D(tColour, vUv + texel * vec2(1.0, 1.0)).rgb * 2.0;
        gl_FragColor = vec4(c / 12.0, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
    // Each level adds onto the one above it.
    blending: CustomBlending,
    blendEquation: AddEquation,
    blendSrc: OneFactor,
    blendDst: OneFactor,
  });

  /** The bloom, at half resolution, after `draw`. */
  get texture(): Texture | null {
    return this.levels[0]?.texture ?? null;
  }

  draw(renderer: WebGLRenderer, quad: Quad, colour: Texture, size: Vector2, threshold: number) {
    let w = Math.max(1, Math.floor(size.x / 2)),
      h = Math.max(1, Math.floor(size.y / 2));
    for (let i = 0; i < 5; i++) {
      const level = (this.levels[i] ??= new WebGLRenderTarget(1, 1, {
        type: HalfFloatType,
        magFilter: LinearFilter,
        minFilter: LinearFilter,
        depthBuffer: false,
      }));
      if (level.width !== w || level.height !== h) level.setSize(w, h);
      w = Math.max(1, Math.floor(w / 2));
      h = Math.max(1, Math.floor(h / 2));
    }
    const p = this.prefilter.uniforms;
    p.tColour!.value = colour;
    p.threshold!.value = threshold;
    (p.texel!.value as Vector2).set(1 / size.x, 1 / size.y);
    quad.draw(renderer, this.prefilter, this.levels[0]!);
    for (let i = 1; i < 5; i++) {
      const from = this.levels[i - 1]!;
      this.down.uniforms.tColour!.value = from.texture;
      (this.down.uniforms.texel!.value as Vector2).set(1 / from.width, 1 / from.height);
      quad.draw(renderer, this.down, this.levels[i]!);
    }
    for (let i = 4; i > 0; i--) {
      const from = this.levels[i]!;
      this.up.uniforms.tColour!.value = from.texture;
      (this.up.uniforms.texel!.value as Vector2).set(0.5 / from.width, 0.5 / from.height);
      quad.draw(renderer, this.up, this.levels[i - 1]!);
    }
  }

  dispose() {
    for (const level of this.levels) level.dispose();
    for (const m of [this.prefilter, this.down, this.up]) m.dispose();
  }
}

/** The quad the frame effects draw with. */
export function frameQuad() {
  return new Quad();
}
export type { Quad };
