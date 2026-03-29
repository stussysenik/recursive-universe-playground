/**
 * voxel-shader.ts — WGSL shaders for the isometric voxel renderer.
 *
 * Teaching note (WebGPU shader architecture):
 *   All shaders are expressed in WGSL (WebGPU Shading Language) and exported
 *   as TypeScript string constants. This keeps shader code co-located with
 *   the renderer while allowing full TypeScript tooling for imports.
 *
 * Pipelines:
 *   1. Background — fullscreen void-black with faint hex snowflake patterns
 *   2. Voxel — instanced isometric cubes with discrete palette + directional lighting
 *   3. Bloom extract — threshold bright pixels for glow
 *   4. Bloom blur — 13-tap separable Gaussian
 *   5. Bloom composite — blend scene + bloom with tone mapping
 */

// ═══════════════════════════════════════════════════════════════════
// Voxel Vertex Shader
// ═══════════════════════════════════════════════════════════════════
export const voxelVS = /* wgsl */ `
  /**
   * Voxel vertex shader — transforms instanced cubes into clip space.
   *
   * Per-vertex attributes come from the unit cube geometry buffer.
   * Per-instance attributes come from the CPU-computed voxel data.
   * The uniform buffer provides the view-projection matrix and time.
   */

  struct Uniforms {
    view_proj: mat4x4<f32>,
    time: f32,
    canvas_w: f32,
    canvas_h: f32,
    _pad: f32,
  };

  @group(0) @binding(0) var<uniform> u: Uniforms;

  struct VertexInput {
    // Per-vertex (from cube geometry buffer)
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) face_id: f32,
    // Per-instance (from instance buffer)
    @location(3) world_pos: vec3<f32>,
    @location(4) height: f32,
    @location(5) activity: f32,
    @location(6) color_age: f32,
    @location(7) palette_value: f32,
  };

  struct VertexOutput {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) face_id: f32,
    @location(1) activity: f32,
    @location(2) color_age: f32,
    @location(3) world_normal: vec3<f32>,
    @location(4) local_pos: vec3<f32>,
    @location(5) palette_value: f32,
  };

  @vertex
  fn vs_main(in: VertexInput) -> VertexOutput {
    var out: VertexOutput;

    // Scale the cube: x and z stay at 1.0, y scales by the instance height.
    // This makes active voxels taller (columns rising from the grid).
    var scaled = in.position;
    scaled.y = scaled.y * in.height;

    // Translate to world position
    let world = scaled + in.world_pos;

    // Apply the isometric view-projection matrix
    out.clip_pos = u.view_proj * vec4<f32>(world, 1.0);

    // Pass interpolated data to fragment shader
    out.face_id = in.face_id;
    out.activity = in.activity;
    out.color_age = in.color_age;
    out.world_normal = in.normal;
    out.local_pos = in.position;
    out.palette_value = in.palette_value;

    return out;
  }
`;

// ═══════════════════════════════════════════════════════════════════
// Voxel Fragment Shader
// ═══════════════════════════════════════════════════════════════════
export const voxelFS = /* wgsl */ `
  /**
   * Voxel fragment shader — discrete 5-color palette with directional lighting.
   *
   * Teaching note (Discrete palette shading):
   *   Instead of a continuous color ramp, we use a hand-picked 5-stop palette
   *   inspired by pixel art traditions. Each voxel receives a palette index
   *   (1-4) from the CPU, which selects its base color. Directional lighting
   *   (top=full, left=medium, right=dark) provides 3D form, and hue shifting
   *   pushes highlights warm and shadows cool for a rich, painterly look.
   *
   *   Outline voxels (palette 1) are short and dark, defining silhouette edges.
   *   GoL activity modulates brightness but never overrides the palette color.
   */

  struct Uniforms {
    view_proj: mat4x4<f32>,
    time: f32,
    canvas_w: f32,
    canvas_h: f32,
    _pad: f32,
  };

  @group(0) @binding(0) var<uniform> u: Uniforms;

  struct FragInput {
    @location(0) face_id: f32,
    @location(1) activity: f32,
    @location(2) color_age: f32,
    @location(3) world_normal: vec3<f32>,
    @location(4) local_pos: vec3<f32>,
    @location(5) palette_value: f32,
  };

  // ── Discrete 5-color palette ───────────────────────────────────
  //   0 = empty (should not render)
  //   1 = outline near-black
  //   2 = shadow brown-rust
  //   3 = midtone amber
  //   4 = highlight hot amber
  fn palette_color(idx: i32) -> vec3<f32> {
    if (idx == 1) {
      return vec3<f32>(0.08, 0.04, 0.02);   // outline near-black
    } else if (idx == 2) {
      return vec3<f32>(0.45, 0.20, 0.08);   // shadow brown-rust
    } else if (idx == 3) {
      return vec3<f32>(0.90, 0.50, 0.15);   // midtone amber
    } else if (idx == 4) {
      return vec3<f32>(1.00, 0.80, 0.45);   // highlight hot amber
    }
    // Fallback for idx == 0 or invalid
    return vec3<f32>(0.02, 0.01, 0.005);
  }

  // ── Hue shift: warm for highlights, cool for shadows ──────────
  fn hue_shift(color: vec3<f32>, shade: f32) -> vec3<f32> {
    // Warm highlight tint: #ffcc88 → (1.0, 0.8, 0.533)
    let warm = vec3<f32>(1.0, 0.8, 0.533);
    // Cool shadow tint: #2a1818 → (0.165, 0.094, 0.094)
    let cool = vec3<f32>(0.165, 0.094, 0.094);

    // Blend toward warm in highlights (shade > 0.7) and cool in shadows (shade < 0.5)
    let warm_factor = smoothstep(0.7, 1.0, shade) * 0.25;
    let cool_factor = (1.0 - smoothstep(0.3, 0.6, shade)) * 0.2;

    var shifted = mix(color, warm, warm_factor);
    shifted = mix(shifted, cool, cool_factor);
    return shifted;
  }

  @fragment
  fn fs_main(in: FragInput) -> @location(0) vec4<f32> {
    let pv = i32(round(in.palette_value));

    // ── Directional lighting: top=1.0, left=0.85, right=0.45 ──
    var shade: f32;
    let fid = i32(round(in.face_id));
    if (fid == 0) {
      shade = 1.0;    // Top face: full brightness
    } else if (fid == 1) {
      shade = 0.85;   // Left face: medium light
    } else {
      shade = 0.45;   // Right face: dark shadow
    }

    // ── Base color from discrete palette ──
    let base = palette_color(pv);

    // ── Outline voxels (palette 1): no glow, dark and flat ──
    let is_outline = f32(pv == 1);

    // ── Apply hue shifting based on shade direction ──
    let shifted = hue_shift(base, shade);

    // ── Activity-driven brightness modulation ──
    // GoL activity brightens but never overrides the palette
    let activity_boost = in.activity * in.activity * 0.4 * (1.0 - is_outline);

    // ── Subtle edge highlight for cube definition ──
    let lp = in.local_pos;
    let edge_x = min(lp.x, 1.0 - lp.x);
    let edge_y = min(lp.y, 1.0 - lp.y);
    let edge_z = min(lp.z, 1.0 - lp.z);
    let edge_dist = min(min(edge_x, edge_y), edge_z);
    let edge_highlight = smoothstep(0.0, 0.05, edge_dist) * 0.12 + 0.88;

    // ── Combine ──
    var color = shifted * shade * edge_highlight;

    // Add activity-driven emissive glow (additive, bloom-ready, suppressed for outlines)
    color = color + base * activity_boost;

    // Output with alpha; outlines are fully opaque, interior voxels vary with activity
    let alpha = select(0.3 + in.activity * 0.7, 1.0, pv == 1);
    return vec4<f32>(color, alpha);
  }
`;

// ═══════════════════════════════════════════════════════════════════
// Background Shader
// ═══════════════════════════════════════════════════════════════════
export const backgroundVS = /* wgsl */ `
  /**
   * Fullscreen triangle vertex shader.
   *
   * Teaching note (Fullscreen triangle trick):
   *   A single oversized triangle covers the entire screen more efficiently
   *   than a quad (avoids diagonal seam). Vertex ID 0,1,2 generates
   *   clip-space coordinates that cover [-1,1] in both axes.
   */

  struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
  };

  @vertex
  fn vs_main(@builtin(vertex_index) vid: u32) -> VertexOutput {
    var out: VertexOutput;
    // Fullscreen triangle: covers clip space [-1, 1]
    let x = f32(i32(vid & 1u) * 4 - 1);
    let y = f32(i32(vid >> 1u) * 4 - 1);
    out.position = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>(x * 0.5 + 0.5, 1.0 - (y * 0.5 + 0.5));
    return out;
  }
`;

export const backgroundFS = /* wgsl */ `
  /**
   * Background fragment shader — void-black with faint hexagonal patterns.
   *
   * The void isn't pure black: subtle hex snowflake geometry emerges
   * from the darkness, hinting at the crystalline structure beneath.
   * A vignette darkens the edges for a cinematic frame effect.
   */

  struct Uniforms {
    view_proj: mat4x4<f32>,
    time: f32,
    canvas_w: f32,
    canvas_h: f32,
    _pad: f32,
  };

  @group(0) @binding(0) var<uniform> u: Uniforms;

  struct FragInput {
    @location(0) uv: vec2<f32>,
  };

  // Hex distance function for snowflake patterns
  fn hex_dist(p: vec2<f32>) -> f32 {
    let q = abs(p);
    return max(q.x * 0.866025 + q.y * 0.5, q.y);
  }

  @fragment
  fn fs_main(in: FragInput) -> @location(0) vec4<f32> {
    let void_color = vec3<f32>(0.020, 0.012, 0.008); // #050302

    // ── Hexagonal snowflake pattern ──
    // Scale UV to create a repeating hex grid
    let scale = 30.0;
    var p = in.uv * vec2<f32>(u.canvas_w / u.canvas_h, 1.0) * scale;

    // Hex grid tiling
    let hex_size = 1.0;
    let col = floor(p.x / (hex_size * 1.732));
    let row = floor(p.y / (hex_size * 1.5));
    var cx = col * hex_size * 1.732;
    var cy = row * hex_size * 1.5;

    // Offset every other row
    if (i32(row) % 2 != 0) {
      cx = cx + hex_size * 0.866;
    }

    let local = p - vec2<f32>(cx, cy);
    let d = hex_dist(local);

    // Snowflake lines: thin edges of hex cells
    let line = 1.0 - smoothstep(0.42, 0.48, d / hex_size);
    let pattern = line * 0.012; // Very faint

    // Subtle time-based shimmer
    let shimmer = sin(u.time * 0.3 + col * 1.7 + row * 2.3) * 0.003 + 0.003;

    // ── Vignette ──
    let center = in.uv - 0.5;
    let vignette = 1.0 - dot(center, center) * 1.5;
    let vig = clamp(vignette, 0.0, 1.0);

    // Combine: void base + hex pattern + shimmer, darkened at edges
    let color = void_color + vec3<f32>(pattern + shimmer) * vig;

    return vec4<f32>(color, 1.0);
  }
`;

// ═══════════════════════════════════════════════════════════════════
// Bloom Extract Shader
// ═══════════════════════════════════════════════════════════════════
export const bloomExtractVS = /* wgsl */ `
  struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
  };

  @vertex
  fn vs_main(@builtin(vertex_index) vid: u32) -> VertexOutput {
    var out: VertexOutput;
    let x = f32(i32(vid & 1u) * 4 - 1);
    let y = f32(i32(vid >> 1u) * 4 - 1);
    out.position = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>(x * 0.5 + 0.5, 1.0 - (y * 0.5 + 0.5));
    return out;
  }
`;

export const bloomExtractFS = /* wgsl */ `
  /**
   * Bloom extract — threshold bright pixels for the glow pass.
   *
   * Teaching note (HDR bloom):
   *   Bloom simulates camera lens scattering of bright light.
   *   We extract pixels above a luminance threshold, then blur them
   *   and add back to the scene. Using rgba16float textures gives us
   *   HDR headroom so bright emissive voxels bloom convincingly.
   */

  @group(0) @binding(0) var scene_tex: texture_2d<f32>;
  @group(0) @binding(1) var scene_samp: sampler;

  struct FragInput {
    @location(0) uv: vec2<f32>,
  };

  @fragment
  fn fs_main(in: FragInput) -> @location(0) vec4<f32> {
    let color = textureSample(scene_tex, scene_samp, in.uv);

    // Luminance-based threshold
    let lum = dot(color.rgb, vec3<f32>(0.299, 0.587, 0.114));
    let threshold = 0.35;
    let soft_knee = 0.2;

    // Soft threshold curve — avoids harsh bloom edges
    let knee = max(0.0, lum - threshold + soft_knee);
    let bloom_weight = clamp(knee * knee / (4.0 * soft_knee + 0.0001), 0.0, 1.0);

    return vec4<f32>(color.rgb * bloom_weight, 1.0);
  }
`;

// ═══════════════════════════════════════════════════════════════════
// Bloom Blur Shader (13-tap separable Gaussian)
// ═══════════════════════════════════════════════════════════════════
export const bloomBlurVS = /* wgsl */ `
  struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
  };

  @vertex
  fn vs_main(@builtin(vertex_index) vid: u32) -> VertexOutput {
    var out: VertexOutput;
    let x = f32(i32(vid & 1u) * 4 - 1);
    let y = f32(i32(vid >> 1u) * 4 - 1);
    out.position = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>(x * 0.5 + 0.5, 1.0 - (y * 0.5 + 0.5));
    return out;
  }
`;

export const bloomBlurFS = /* wgsl */ `
  /**
   * 13-tap separable Gaussian blur.
   *
   * Teaching note (Separable blur):
   *   A 2D Gaussian blur can be decomposed into two 1D passes
   *   (horizontal + vertical). This reduces the tap count from N^2 to 2N.
   *   The direction uniform controls which axis each pass blurs along.
   */

  @group(0) @binding(0) var src_tex: texture_2d<f32>;
  @group(0) @binding(1) var src_samp: sampler;
  @group(0) @binding(2) var<uniform> direction: vec2<f32>;

  struct FragInput {
    @location(0) uv: vec2<f32>,
  };

  @fragment
  fn fs_main(in: FragInput) -> @location(0) vec4<f32> {
    let tex_size = vec2<f32>(textureDimensions(src_tex, 0));
    let pixel = direction / tex_size;

    // 13-tap Gaussian kernel (sigma ~ 4.0)
    // Weights are symmetric, normalized to sum to 1.0
    let w0 = 0.1974;
    let w1 = 0.1747;
    let w2 = 0.1210;
    let w3 = 0.0656;
    let w4 = 0.0278;
    let w5 = 0.0092;
    let w6 = 0.0024;

    var color = textureSample(src_tex, src_samp, in.uv) * w0;
    color += textureSample(src_tex, src_samp, in.uv + pixel * 1.0) * w1;
    color += textureSample(src_tex, src_samp, in.uv - pixel * 1.0) * w1;
    color += textureSample(src_tex, src_samp, in.uv + pixel * 2.0) * w2;
    color += textureSample(src_tex, src_samp, in.uv - pixel * 2.0) * w2;
    color += textureSample(src_tex, src_samp, in.uv + pixel * 3.0) * w3;
    color += textureSample(src_tex, src_samp, in.uv - pixel * 3.0) * w3;
    color += textureSample(src_tex, src_samp, in.uv + pixel * 4.0) * w4;
    color += textureSample(src_tex, src_samp, in.uv - pixel * 4.0) * w4;
    color += textureSample(src_tex, src_samp, in.uv + pixel * 5.0) * w5;
    color += textureSample(src_tex, src_samp, in.uv - pixel * 5.0) * w5;
    color += textureSample(src_tex, src_samp, in.uv + pixel * 6.0) * w6;
    color += textureSample(src_tex, src_samp, in.uv - pixel * 6.0) * w6;

    return color;
  }
`;

// ═══════════════════════════════════════════════════════════════════
// Final Composite Shader (scene + bloom → output with tone mapping)
// ═══════════════════════════════════════════════════════════════════
export const compositeVS = /* wgsl */ `
  struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
  };

  @vertex
  fn vs_main(@builtin(vertex_index) vid: u32) -> VertexOutput {
    var out: VertexOutput;
    let x = f32(i32(vid & 1u) * 4 - 1);
    let y = f32(i32(vid >> 1u) * 4 - 1);
    out.position = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>(x * 0.5 + 0.5, 1.0 - (y * 0.5 + 0.5));
    return out;
  }
`;

export const compositeFS = /* wgsl */ `
  /**
   * Final composite — blend scene + bloom with tone mapping.
   *
   * Teaching note (Tone mapping):
   *   Since we render in HDR (rgba16float), we need to map the result
   *   back to displayable SDR range. ACES filmic tone mapping provides
   *   a cinematic look with nice highlight rolloff and rich shadows.
   */

  @group(0) @binding(0) var scene_tex: texture_2d<f32>;
  @group(0) @binding(1) var bloom_tex: texture_2d<f32>;
  @group(0) @binding(2) var tex_samp: sampler;

  struct FragInput {
    @location(0) uv: vec2<f32>,
  };

  // ACES filmic tone mapping curve
  fn aces(x: vec3<f32>) -> vec3<f32> {
    let a = 2.51;
    let b = 0.03;
    let c = 2.43;
    let d = 0.59;
    let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
  }

  @fragment
  fn fs_main(in: FragInput) -> @location(0) vec4<f32> {
    let scene = textureSample(scene_tex, tex_samp, in.uv).rgb;
    let bloom = textureSample(bloom_tex, tex_samp, in.uv).rgb;

    // Additive bloom with controlled intensity
    let combined = scene + bloom * 0.6;

    // ACES tone mapping
    let mapped = aces(combined);

    // Slight contrast boost in shadows
    let final_color = pow(mapped, vec3<f32>(1.05));

    return vec4<f32>(final_color, 1.0);
  }
`;

// ── Shader mode names for HUD ─────────────────────────────────────
export const MODE_NAMES = [
  "AMBER DECAY",
  "COLD STEEL",
  "MIXED SPECTRUM",
  "MONOCHROME",
];
