import * as THREE from 'three';

export type CrtQualityMode = 'eco' | 'balanced' | 'crisp';

export interface CrtScreenSurfaceOptions {
  logicalWidth: number;
  logicalHeight: number;
  fullScale?: number;
  scanlineCount?: number;
  curvature?: number;
  quality?: CrtQualityMode;
}

const CRT_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

#include <fog_pars_vertex>

void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const CRT_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uScreenTex;
uniform vec2 uTexSize;
uniform float uCurvature;
uniform float uScanlineCount;
uniform float uScanlineStrength;
uniform float uMaskStrength;
uniform float uGlowStrength;
uniform float uGlareStrength;
uniform float uTime;

varying vec2 vUv;

#include <fog_pars_fragment>

vec2 warpCrtUv( vec2 uv, float curv ) {
  vec2 centered = uv * 2.0 - 1.0;
  vec2 offset = centered.yx * centered.yx;
  centered += centered * offset * curv;
  return centered * 0.5 + 0.5;
}

// Sharp-bilinear texel sampling: crisp pixel edges close up, zero shimmer at lobby distance
vec3 sampleCrispPixel( sampler2D tex, vec2 uv, vec2 texSize ) {
  vec2 pix = uv * texSize;
  vec2 fl = floor( pix );
  vec2 fr = pix - fl;
  vec2 fw = max( fwidth( pix ), vec2( 0.001 ) );
  vec2 aa = clamp( ( fr - 0.5 ) / fw + 0.5, 0.0, 1.0 );
  vec2 sampleUv = ( fl + aa ) / texSize;
  return texture2D( tex, sampleUv ).rgb;
}

void main() {
  vec2 uv = warpCrtUv( vUv, uCurvature );

  // Smooth rounded CRT glass tube corner mask
  vec2 edge = abs( uv * 2.0 - 1.0 );
  vec2 corner = max( edge - vec2( 0.965, 0.972 ), 0.0 );
  float cornerDist = length( corner );
  if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || cornerDist > 0.036 ) {
    gl_FragColor = vec4( 0.008, 0.010, 0.018, 1.0 );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
    return;
  }

  vec3 col = sampleCrispPixel( uScreenTex, uv, uTexSize );

  // Subtle bright-pixel phosphor bloom halo (4-tap lightweight cross)
  if ( uGlowStrength > 0.001 ) {
    vec2 px = 1.6 / uTexSize;
    vec3 blur = (
      texture2D( uScreenTex, uv + vec2( px.x, 0.0 ) ).rgb +
      texture2D( uScreenTex, uv - vec2( px.x, 0.0 ) ).rgb +
      texture2D( uScreenTex, uv + vec2( 0.0, px.y ) ).rgb +
      texture2D( uScreenTex, uv - vec2( 0.0, px.y ) ).rgb
    ) * 0.25;
    float blurLuma = dot( blur, vec3( 0.2126, 0.7152, 0.0722 ) );
    col += blur * smoothstep( 0.25, 0.95, blurLuma ) * uGlowStrength;
  }

  // Distance-safe anti-moiré horizontal CRT scanlines
  float scanlineFreq = fwidth( uv.y ) * uScanlineCount;
  float scanlineFade = 1.0 - smoothstep( 0.35, 0.95, scanlineFreq );
  float scanWave = 0.5 + 0.5 * cos( uv.y * uScanlineCount * 6.2831853 );
  float scanFactor = 1.0 - uScanlineStrength * scanlineFade * ( 1.0 - scanWave );
  col *= scanFactor;

  // Subtle vertical RGB aperture grille tint (auto-attenuated at distance)
  if ( uMaskStrength > 0.001 ) {
    float maskFreq = fwidth( uv.x ) * uTexSize.x;
    float maskFade = 1.0 - smoothstep( 0.4, 1.1, maskFreq );
    float sub = fract( uv.x * uTexSize.x );
    vec3 grille = vec3(
      0.92 + 0.14 * smoothstep( 0.0, 0.33, sub ) * ( 1.0 - smoothstep( 0.33, 0.5, sub ) ),
      0.92 + 0.14 * smoothstep( 0.33, 0.66, sub ) * ( 1.0 - smoothstep( 0.66, 0.85, sub ) ),
      0.92 + 0.14 * smoothstep( 0.66, 1.0, sub )
    );
    col *= mix( vec3( 1.0 ), grille, uMaskStrength * maskFade );
  }

  // Gentle CRT tube vignette + subtle diagonal arcade overhead reflection (never washes dark blacks)
  vec2 vig = uv * ( 1.0 - uv );
  float vignette = clamp( pow( vig.x * vig.y * 18.0, 0.16 ), 0.72, 1.0 );
  col *= vignette;

  float diag = smoothstep( 0.18, 0.52, uv.y - uv.x * 0.42 ) * ( 1.0 - smoothstep( 0.55, 0.88, uv.y - uv.x * 0.42 ) );
  float rimSheen = smoothstep( 0.72, 1.0, max( edge.x, edge.y ) ) * 0.45;
  col += vec3( 0.55, 0.76, 1.0 ) * ( diag * 0.028 + rimSheen * 0.032 ) * uGlareStrength;

  // Crisp inner corner falloff
  float tubeEdge = 1.0 - smoothstep( 0.022, 0.036, cornerDist );
  col *= tubeEdge;

  gl_FragColor = vec4( col, 1.0 );

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

interface BackingCanvasBundle {
  canvas: HTMLCanvasElement | null;
  ctx: CanvasRenderingContext2D | null;
  texture: THREE.Texture;
  width: number;
  height: number;
}

function createBackingCanvasBundle(width: number, height: number, label: string): BackingCanvasBundle {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas') as Partial<HTMLCanvasElement>;
    if (canvas && typeof canvas.getContext === 'function') {
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        ctx.fillStyle = '#03050c';
        ctx.fillRect(0, 0, width, height);
        const tex = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
        tex.name = label;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        return {
          canvas: canvas as HTMLCanvasElement,
          ctx,
          texture: tex,
          width,
          height,
        };
      }
    }
  }

  // Headless Node/Vitest fallback (zero DOM canvas dependency, real THREE.Texture for leak accounting)
  const data = new Uint8Array(16);
  const fallbackTex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  fallbackTex.name = label;
  fallbackTex.colorSpace = THREE.SRGBColorSpace;
  fallbackTex.generateMipmaps = false;
  fallbackTex.needsUpdate = true;
  return {
    canvas: null,
    ctx: null,
    texture: fallbackTex,
    width,
    height,
  };
}

/**
 * Reusable 1-draw-call CRT display surface for upright arcade cabinets (`arcade-crt` SDK v2):
 * - Boots in lightweight `SHELL` tier (`logicalWidth x logicalHeight`, e.g. `224x288` = 256 KB VRAM)
 *   for live 15 Hz Lobby attract mode.
 * - `upgradeToFull()` allocates a crisp 2x `FULL` canvas (`448x576` = 1 MiB VRAM) and switches to 60 Hz.
 * - `downgradeToShell()` disposes the `FULL` `CanvasTexture` and restores the `SHELL` texture with `0` VRAM leaks.
 * - Dirty-revision upload gating ensures `texture.needsUpdate = true` only when a fresh frame rendered.
 */
export class CrtScreenSurface {
  public readonly material: THREE.ShaderMaterial;
  public readonly logicalWidth: number;
  public readonly logicalHeight: number;
  private readonly fullScale: number;

  private readonly shellBundle: BackingCanvasBundle;
  private fullBundle: BackingCanvasBundle | null = null;
  private activeTier: 'SHELL' | 'FULL' = 'SHELL';
  private quality: CrtQualityMode;
  private lastUploadedRevision = -1;
  private lastShellRenderTimeSec = -1;
  private disposed = false;

  constructor(options: CrtScreenSurfaceOptions) {
    this.logicalWidth = Math.max(64, Math.round(options.logicalWidth));
    this.logicalHeight = Math.max(64, Math.round(options.logicalHeight));
    this.fullScale = Math.max(1, Math.round(options.fullScale ?? 2));
    this.quality = options.quality ?? 'balanced';

    this.shellBundle = createBackingCanvasBundle(
      this.logicalWidth,
      this.logicalHeight,
      `CrtShell_${this.logicalWidth}x${this.logicalHeight}`,
    );

    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uScreenTex: { value: null as THREE.Texture | null },
        uTexSize: { value: new THREE.Vector2(this.logicalWidth, this.logicalHeight) },
        uCurvature: { value: options.curvature ?? 0.022 },
        uScanlineCount: { value: options.scanlineCount ?? this.logicalHeight },
        uScanlineStrength: { value: 0.16 },
        uMaskStrength: { value: 0.22 },
        uGlowStrength: { value: 0.14 },
        uGlareStrength: { value: 1.0 },
        uTime: { value: 0.0 },
      },
    ]);
    // Assign texture identity AFTER UniformsUtils.merge so THREE never clones it!
    uniforms.uScreenTex.value = this.shellBundle.texture;

    this.material = new THREE.ShaderMaterial({
      name: 'CrtScreenMaterial',
      uniforms,
      vertexShader: CRT_VERTEX_SHADER,
      fragmentShader: CRT_FRAGMENT_SHADER,
      fog: true,
      toneMapped: true,
    });
    this.applyQualityUniforms();
  }

  public getTier(): 'SHELL' | 'FULL' {
    return this.activeTier;
  }

  public getActiveTexture(): THREE.Texture {
    return this.activeTier === 'FULL' && this.fullBundle
      ? this.fullBundle.texture
      : this.shellBundle.texture;
  }

  public getShellTexture(): THREE.Texture {
    return this.shellBundle.texture;
  }

  public getFullTexture(): THREE.Texture | null {
    return this.fullBundle?.texture ?? null;
  }

  public setQualityPreset(quality: CrtQualityMode): void {
    if (this.disposed || quality === this.quality) return;
    this.quality = quality;
    this.applyQualityUniforms();
  }

  private applyQualityUniforms(): void {
    const u = this.material.uniforms;
    if (this.quality === 'eco') {
      u.uScanlineStrength.value = 0.11;
      u.uMaskStrength.value = 0.0;
      u.uGlowStrength.value = 0.0;
      u.uGlareStrength.value = 0.7;
    } else if (this.quality === 'crisp') {
      u.uScanlineStrength.value = 0.18;
      u.uMaskStrength.value = 0.28;
      u.uGlowStrength.value = 0.18;
      u.uGlareStrength.value = 1.0;
    } else {
      u.uScanlineStrength.value = 0.15;
      u.uMaskStrength.value = 0.20;
      u.uGlowStrength.value = 0.12;
      u.uGlareStrength.value = 0.9;
    }
  }

  /** Allocates the 2x crisp gameplay `CanvasTexture` and binds it to `CrtScreenMaterial`. */
  public upgradeToFull(): void {
    if (this.disposed || this.activeTier === 'FULL') return;
    const fw = this.logicalWidth * this.fullScale;
    const fh = this.logicalHeight * this.fullScale;
    this.fullBundle = createBackingCanvasBundle(fw, fh, `CrtFull_${fw}x${fh}`);
    this.activeTier = 'FULL';
    this.lastUploadedRevision = -1;
    this.material.uniforms.uScreenTex.value = this.fullBundle.texture;
    this.material.uniforms.uTexSize.value.set(fw, fh);
  }

  /** Disposes the `FULL` `CanvasTexture` cleanly and restores the lightweight `SHELL` texture (`0` leaks). */
  public downgradeToShell(): boolean {
    if (this.disposed || this.activeTier !== 'FULL') return false;
    this.activeTier = 'SHELL';
    this.lastUploadedRevision = -1;
    this.lastShellRenderTimeSec = -1;
    this.material.uniforms.uScreenTex.value = this.shellBundle.texture;
    this.material.uniforms.uTexSize.value.set(this.logicalWidth, this.logicalHeight);
    if (this.fullBundle) {
      this.fullBundle.texture.dispose();
      this.fullBundle = null;
    }
    return true;
  }

  /**
   * Renders onto the active offscreen canvas and marks `texture.needsUpdate = true` only when dirty:
   * - In `SHELL`: throttled to ~15 Hz (`1 / 15` s) to keep Lobby attract mode silky & ultra-cheap.
   * - In `FULL`: uploads whenever `frameRevision` changes (locked to 60 Hz sim ticks).
   */
  public syncFrame(
    timeSec: number,
    frameRevision: number,
    renderFn: (
      ctx: CanvasRenderingContext2D,
      width: number,
      height: number,
      tier: 'SHELL' | 'FULL',
    ) => void,
  ): boolean {
    if (this.disposed) return false;
    this.material.uniforms.uTime.value = timeSec;

    const bundle =
      this.activeTier === 'FULL' && this.fullBundle ? this.fullBundle : this.shellBundle;

    if (this.activeTier === 'SHELL') {
      const elapsed = timeSec - this.lastShellRenderTimeSec;
      if (this.lastShellRenderTimeSec >= 0 && elapsed >= 0 && elapsed < 1 / 15) {
        return false;
      }
      this.lastShellRenderTimeSec = timeSec;
    } else if (frameRevision === this.lastUploadedRevision) {
      return false;
    }

    this.lastUploadedRevision = frameRevision;

    if (bundle.ctx) {
      bundle.ctx.imageSmoothingEnabled = false;
      renderFn(bundle.ctx, bundle.width, bundle.height, this.activeTier);
    }
    bundle.texture.needsUpdate = true;
    return true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.material.uniforms.uScreenTex.value = null;
    if (this.fullBundle) {
      this.fullBundle.texture.dispose();
      this.fullBundle = null;
    }
    this.shellBundle.texture.dispose();
    this.material.dispose();
  }
}
