/**
 * main.ts — "The Decay of Color" — Isometric Voxel Renderer
 *
 * Teaching note (Isometric voxel rendering with WebGPU):
 *   This renderer draws a 32x48 grid of voxel cubes using instanced rendering.
 *   Each voxel represents one "pixel" of a breakdancer sprite animation.
 *   The Game of Life (GoL) simulation running in WASM provides biological
 *   activity data that drives voxel height, color aging, and emissive glow.
 *
 *   Sprite data is imported from breakdancer.ts as binary Uint8Array frames.
 *   A discrete 5-color palette (outline, shadow, midtone, highlight) replaces
 *   the old continuous ramp, giving a pixel-art aesthetic with richer shading.
 *
 * Pipeline per frame:
 *   1. Step GoL 1x (via WASM)
 *   2. Read GoL grid -> compute per-voxel data (height, activity, color_age, paletteValue)
 *   3. Sort voxels back-to-front (painter's algorithm)
 *   4. Upload instance buffer to GPU
 *   5. Render background (void + hex snowflakes)
 *   6. Render voxels (instanced cubes with palette shading + directional lighting)
 *   7. Bloom post-process (extract -> blur H -> blur V)
 *   8. Final composite -> canvas (scene + bloom, ACES tone mapping)
 */

import { loadEngine, type GolEngine } from "./engine/wasm-bridge";
import {
  TILE_W,
  TILE_H,
  VOXEL_H,
  generateCubeVertices,
  sortVoxelsByDepth,
  type VoxelInstance,
} from "./renderer/isometric";
import {
  voxelVS,
  voxelFS,
  backgroundVS,
  backgroundFS,
  bloomExtractVS,
  bloomExtractFS,
  bloomBlurVS,
  bloomBlurFS,
  compositeVS,
  compositeFS,
  MODE_NAMES,
} from "./shaders/voxel-shader";
import {
  FRAMES,
  SPRITE_W as BD_SPRITE_W,
  SPRITE_H as BD_SPRITE_H,
  FRAME_COUNT,
} from "./sprites/breakdancer";

// ── Constants ─────────────────────────────────────────────────────
const GRID_W = 512;
const GRID_H = 512;
const CANVAS_W = 1080;
const CANVAS_H = 1920;
const SEED_DATE = 3302002;

/** Sprite dimensions in "macro pixels" */
const SPRITE_W = 32;
const SPRITE_H = 48;

/** Each sprite pixel maps to this many GoL cells */
const CELLS_PER_PIXEL_X = 16;
const CELLS_PER_PIXEL_Y = 10;

/** Max voxel instances */
const MAX_VOXELS = 1536;

/**
 * Bytes per voxel instance: 7 floats x 4 bytes = 28
 *   pos(xyz) + height + activity + color_age + paletteValue
 */
const INSTANCE_STRIDE = 28;

/** Total instance buffer size */
const INSTANCE_BUF_SIZE = MAX_VOXELS * INSTANCE_STRIDE;

/** Frames per sprite animation step (~3 sec at 60fps) */
const FRAMES_PER_POSE = 180;

/** Total animation frames */
const TOTAL_FRAMES = FRAME_COUNT;

/** Void color — near-black with warm undertone */
const VOID: GPUColor = { r: 0.02, g: 0.012, b: 0.008, a: 1 };
const ZERO: GPUColor = { r: 0, g: 0, b: 0, a: 1 };

// ── Sprite pixel value lookup ────────────────────────────────────
/**
 * Get the palette value (0-4) for a sprite pixel at (x, y) in the given frame.
 *
 * Teaching note (Palette derivation from binary sprites):
 *   The breakdancer sprite data is binary (0 or 1). We derive a richer
 *   4-level palette by analyzing pixel context:
 *   - 0: empty (no voxel)
 *   - 1: outline — ON pixel with at least one OFF neighbor (silhouette edge)
 *   - 2: shadow — ON pixel in the lower half of the sprite body
 *   - 3: midtone — ON interior pixel (default for most filled pixels)
 *   - 4: highlight — ON pixel in the upper region or high-density area
 *
 *   The source sprite is 16x32 but we map into 32x48 space,
 *   so we sample back into the source coordinate system.
 */
/**
 * Read a pixel from a breakdancer frame's Uint8Array.
 * Returns 0 if out of bounds, otherwise the pixel value (0 or 1).
 */
function readPixel(frameData: Uint8Array, px: number, py: number): number {
  if (px < 0 || px >= BD_SPRITE_W || py < 0 || py >= BD_SPRITE_H) return 0;
  return frameData[py * BD_SPRITE_W + px];
}

function spritePixelValue(frame: number, x: number, y: number): number {
  // Map 32x48 output coords back to 16x32 source coords
  const srcX = Math.floor(x * BD_SPRITE_W / SPRITE_W);
  const srcY = Math.floor(y * BD_SPRITE_H / SPRITE_H);

  const frameData = FRAMES[frame];
  const pixel = readPixel(frameData, srcX, srcY);
  if (pixel === 0) return 0;

  // Check neighbors for outline detection (in source space)
  const left   = readPixel(frameData, srcX - 1, srcY);
  const right  = readPixel(frameData, srcX + 1, srcY);
  const up     = readPixel(frameData, srcX, srcY - 1);
  const down   = readPixel(frameData, srcX, srcY + 1);

  const neighborCount = left + right + up + down;

  // If any neighbor is empty, this is an outline pixel
  if (neighborCount < 4) return 1;

  // Interior pixel — assign palette based on vertical position within sprite body
  // Find the vertical extent of the sprite by normalizing srcY to [0,1]
  const normalizedY = srcY / BD_SPRITE_H;

  // Upper region (head, shoulders) = highlight
  if (normalizedY < 0.3) return 4;

  // Lower region (legs, feet) = shadow
  if (normalizedY > 0.7) return 2;

  // Middle region = midtone by default, but check for highlight in dense areas
  // Check diagonal neighbors too for density
  const diagTL = readPixel(frameData, srcX - 1, srcY - 1);
  const diagTR = readPixel(frameData, srcX + 1, srcY - 1);
  const diagBL = readPixel(frameData, srcX - 1, srcY + 1);
  const diagBR = readPixel(frameData, srcX + 1, srcY + 1);
  const density = neighborCount + diagTL + diagTR + diagBL + diagBR;

  // High density interior = highlight
  if (density >= 8) return 4;

  return 3;
}

// ── Helpers ───────────────────────────────────────────────────────
function showError(m: string): void {
  const el = document.getElementById("error-overlay");
  const msg = document.getElementById("error-message");
  if (el && msg) {
    msg.textContent = m;
    el.classList.add("visible");
  }
  console.error(`[decay] ${m}`);
}

/**
 * Build the isometric view-projection matrix.
 *
 * Teaching note (Isometric view-projection):
 *   For isometric rendering, we use an orthographic projection combined
 *   with the 2:1 isometric transformation. The matrix converts world-space
 *   voxel positions directly to clip space [-1, 1].
 */
function buildViewProjMatrix(): Float32Array {
  // Figure out the bounding box of all voxels in screen space
  // Voxels span x:[0, SPRITE_W], z:[0, SPRITE_H], y:[0, ~4]
  const maxHeight = 4.0;

  // Screen-space bounds using isometric projection:
  // Min screen X: when x=0, z=SPRITE_H -> (-SPRITE_H) * TILE_W/2
  // Max screen X: when x=SPRITE_W, z=0 -> SPRITE_W * TILE_W/2
  const minSX = -SPRITE_H * TILE_W / 2;
  const maxSX = SPRITE_W * TILE_W / 2;

  // Min screen Y: at the back-top -> (0+0)*TILE_H/2 - maxHeight*VOXEL_H
  // Max screen Y: at the front-bottom -> (SPRITE_W+SPRITE_H)*TILE_H/2 - 0
  const minSY = -maxHeight * VOXEL_H;
  const maxSY = (SPRITE_W + SPRITE_H) * TILE_H / 2;

  // Add padding
  const padX = (maxSX - minSX) * 0.08;
  const padY = (maxSY - minSY) * 0.08;

  const left = minSX - padX;
  const right = maxSX + padX;
  const bottom = maxSY + padY;
  const top = minSY - padY;

  // Scale to fit canvas aspect ratio (1080x1920 = 9:16)
  const screenAspect = CANVAS_W / CANVAS_H;
  const projW = right - left;
  const projH = bottom - top;
  const projAspect = projW / projH;

  let finalLeft = left;
  let finalRight = right;
  let finalTop = top;
  let finalBottom = bottom;

  if (projAspect > screenAspect) {
    // Too wide — expand height
    const newH = projW / screenAspect;
    const expandY = (newH - projH) / 2;
    finalTop -= expandY;
    finalBottom += expandY;
  } else {
    // Too tall — expand width
    const newW = projH * screenAspect;
    const expandX = (newW - projW) / 2;
    finalLeft -= expandX;
    finalRight += expandX;
  }

  // The matrix combines:
  // 1. Isometric projection (world -> screen)
  // 2. Orthographic projection (screen -> clip space)
  //
  // Isometric: screenX = (x - z) * TILE_W/2
  //            screenY = (x + z) * TILE_H/2 - y * VOXEL_H
  //
  // Ortho:    clipX = (screenX - cx) * 2/w
  //           clipY = -(screenY - cy) * 2/h  (flip Y for GPU)
  //
  // Combined into a 4x4 matrix:
  const w = finalRight - finalLeft;
  const h = finalBottom - finalTop;
  const cx = (finalLeft + finalRight) / 2;
  const cy = (finalTop + finalBottom) / 2;

  const sx = 2 / w; // scale screen -> clip X
  const sy = 2 / h; // scale screen -> clip Y

  // Isometric factors
  const tw2 = TILE_W / 2;
  const th2 = TILE_H / 2;

  // Combined matrix: world -> clip
  const mat = new Float32Array(16);

  // Column-major (WebGPU mat4x4 is column-major)
  // Column 0 (x contributions)
  mat[0] = tw2 * sx;          // -> clipX
  mat[1] = -(th2 * sy);       // -> clipY
  mat[2] = 0;
  mat[3] = 0;

  // Column 1 (y contributions)
  mat[4] = 0;
  mat[5] = VOXEL_H * sy;      // y lifts up (negative screen Y -> positive clip Y)
  mat[6] = 0;
  mat[7] = 0;

  // Column 2 (z contributions)
  mat[8] = -(tw2 * sx);       // z goes opposite X in isometric
  mat[9] = -(th2 * sy);       // z goes same as x for depth
  mat[10] = 0;
  mat[11] = 0;

  // Column 3 (translation)
  mat[12] = -cx * sx;
  mat[13] = cy * sy;
  mat[14] = 0;
  mat[15] = 1;

  return mat;
}

// ── Main ──────────────────────────────────────────────────────────
async function main(): Promise<void> {
  // ── WebGPU init ──
  if (!navigator.gpu) {
    showError("WebGPU not supported.");
    return;
  }
  const adapter = await navigator.gpu.requestAdapter({
    powerPreference: "high-performance",
  });
  if (!adapter) {
    showError("No GPU adapter found.");
    return;
  }
  const device = await adapter.requestDevice();
  let dead = false;
  device.lost.then((info) => {
    dead = true;
    if (info.reason !== "destroyed") showError("GPU device lost.");
  });

  // ── WASM engine ──
  let engine: GolEngine;
  try {
    engine = await loadEngine();
    engine.init(GRID_W, GRID_H);
    engine.seed(SEED_DATE);
    console.log(
      `[decay] Grid ${GRID_W}x${GRID_H}, ${engine.cellCount} alive ` +
        `(${((engine.cellCount / (GRID_W * GRID_H)) * 100).toFixed(1)}%)`
    );
  } catch (e) {
    showError(`WASM init failed: ${e}`);
    return;
  }

  // ── Canvas ──
  const canvas = document.getElementById("gpuCanvas") as HTMLCanvasElement;
  if (!canvas) {
    showError("No canvas element found.");
    return;
  }
  const ctx = canvas.getContext("webgpu")!;
  const presentFmt = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format: presentFmt, alphaMode: "opaque" });

  // ── Sampler ──
  const linearSampler = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });

  // ═══════════════════════════════════════════════════════════════
  // GPU Resources
  // ═══════════════════════════════════════════════════════════════

  // Vertex buffer: unit cube geometry (18 vertices x 7 floats x 4 bytes = 504 bytes)
  const cubeVerts = generateCubeVertices();
  const vertexBuffer = device.createBuffer({
    label: "Cube vertices",
    size: cubeVerts.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(vertexBuffer, 0, cubeVerts);

  // Instance buffer: up to MAX_VOXELS voxels x INSTANCE_STRIDE bytes each
  const instanceBuffer = device.createBuffer({
    label: "Voxel instances",
    size: INSTANCE_BUF_SIZE,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });

  // CPU-side instance data staging buffer (7 floats per instance)
  const instanceData = new Float32Array(MAX_VOXELS * 7);

  // Uniform buffer: mat4(64) + time(4) + canvas_w(4) + canvas_h(4) + pad(4) = 80 bytes
  const UNIFORM_SIZE = 80;
  const uniformBuffer = device.createBuffer({
    label: "Uniforms",
    size: UNIFORM_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const uniformData = new ArrayBuffer(UNIFORM_SIZE);
  const uniformF32 = new Float32Array(uniformData);

  // Pre-compute view-projection matrix (static — no camera rotation)
  const viewProjMatrix = buildViewProjMatrix();

  // Scene texture: rgba16float 1080x1920
  const sceneTexture = device.createTexture({
    label: "Scene",
    size: [CANVAS_W, CANVAS_H],
    format: "rgba16float",
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING,
  });

  // Bloom textures: rgba16float at half resolution (540x960), ping-pong
  const BLOOM_W = CANVAS_W >> 1;
  const BLOOM_H = CANVAS_H >> 1;
  const bloomTexA = device.createTexture({
    label: "Bloom A",
    size: [BLOOM_W, BLOOM_H],
    format: "rgba16float",
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING,
  });
  const bloomTexB = device.createTexture({
    label: "Bloom B",
    size: [BLOOM_W, BLOOM_H],
    format: "rgba16float",
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING,
  });

  // Depth texture for voxel rendering (needed for proper overlap)
  const depthTexture = device.createTexture({
    label: "Depth",
    size: [CANVAS_W, CANVAS_H],
    format: "depth24plus",
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });

  // ═══════════════════════════════════════════════════════════════
  // Pipeline 1: Background
  // ═══════════════════════════════════════════════════════════════
  const bgVertModule = device.createShaderModule({
    label: "BG vert",
    code: backgroundVS,
  });
  const bgFragModule = device.createShaderModule({
    label: "BG frag",
    code: backgroundFS,
  });

  const bgBGL = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform" },
      },
    ],
  });

  const bgPipeline = device.createRenderPipeline({
    label: "Background",
    layout: device.createPipelineLayout({ bindGroupLayouts: [bgBGL] }),
    vertex: { module: bgVertModule, entryPoint: "vs_main" },
    fragment: {
      module: bgFragModule,
      entryPoint: "fs_main",
      targets: [{ format: "rgba16float" }],
    },
    primitive: { topology: "triangle-list" },
  });

  const bgBindGroup = device.createBindGroup({
    layout: bgBGL,
    entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
  });

  // ═══════════════════════════════════════════════════════════════
  // Pipeline 2: Voxel rendering (instanced)
  // ═══════════════════════════════════════════════════════════════
  const voxVertModule = device.createShaderModule({
    label: "Voxel vert",
    code: voxelVS,
  });
  const voxFragModule = device.createShaderModule({
    label: "Voxel frag",
    code: voxelFS,
  });

  const voxBGL = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform" },
      },
    ],
  });

  const voxPipeline = device.createRenderPipeline({
    label: "Voxel",
    layout: device.createPipelineLayout({ bindGroupLayouts: [voxBGL] }),
    vertex: {
      module: voxVertModule,
      entryPoint: "vs_main",
      buffers: [
        // Per-vertex attributes (from cube geometry)
        {
          arrayStride: 7 * 4, // 7 floats x 4 bytes
          stepMode: "vertex",
          attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x3" },  // position
            { shaderLocation: 1, offset: 12, format: "float32x3" }, // normal
            { shaderLocation: 2, offset: 24, format: "float32" },   // face_id
          ],
        },
        // Per-instance attributes (from instance buffer)
        {
          arrayStride: INSTANCE_STRIDE, // 7 floats x 4 bytes = 28
          stepMode: "instance",
          attributes: [
            { shaderLocation: 3, offset: 0, format: "float32x3" },  // world_pos
            { shaderLocation: 4, offset: 12, format: "float32" },   // height
            { shaderLocation: 5, offset: 16, format: "float32" },   // activity
            { shaderLocation: 6, offset: 20, format: "float32" },   // color_age
            { shaderLocation: 7, offset: 24, format: "float32" },   // palette_value
          ],
        },
      ],
    },
    fragment: {
      module: voxFragModule,
      entryPoint: "fs_main",
      targets: [
        {
          format: "rgba16float",
          blend: {
            color: {
              srcFactor: "src-alpha",
              dstFactor: "one-minus-src-alpha",
              operation: "add",
            },
            alpha: {
              srcFactor: "one",
              dstFactor: "one-minus-src-alpha",
              operation: "add",
            },
          },
        },
      ],
    },
    primitive: {
      topology: "triangle-list",
      cullMode: "back",
      frontFace: "ccw",
    },
    depthStencil: {
      format: "depth24plus",
      depthWriteEnabled: true,
      depthCompare: "less",
    },
  });

  const voxBindGroup = device.createBindGroup({
    layout: voxBGL,
    entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
  });

  // ═══════════════════════════════════════════════════════════════
  // Pipeline 3: Bloom extract
  // ═══════════════════════════════════════════════════════════════
  const extVertModule = device.createShaderModule({
    label: "Bloom extract vert",
    code: bloomExtractVS,
  });
  const extFragModule = device.createShaderModule({
    label: "Bloom extract frag",
    code: bloomExtractFS,
  });

  const extBGL = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: "float" },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: {},
      },
    ],
  });

  const extPipeline = device.createRenderPipeline({
    label: "Bloom extract",
    layout: device.createPipelineLayout({ bindGroupLayouts: [extBGL] }),
    vertex: { module: extVertModule, entryPoint: "vs_main" },
    fragment: {
      module: extFragModule,
      entryPoint: "fs_main",
      targets: [{ format: "rgba16float" }],
    },
    primitive: { topology: "triangle-list" },
  });

  const extBindGroup = device.createBindGroup({
    layout: extBGL,
    entries: [
      { binding: 0, resource: sceneTexture.createView() },
      { binding: 1, resource: linearSampler },
    ],
  });

  // ═══════════════════════════════════════════════════════════════
  // Pipeline 4: Bloom blur (13-tap separable Gaussian)
  // ═══════════════════════════════════════════════════════════════
  const blurVertModule = device.createShaderModule({
    label: "Bloom blur vert",
    code: bloomBlurVS,
  });
  const blurFragModule = device.createShaderModule({
    label: "Bloom blur frag",
    code: bloomBlurFS,
  });

  const blurBGL = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: "float" },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: {},
      },
      {
        binding: 2,
        visibility: GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform" },
      },
    ],
  });

  const blurPipeline = device.createRenderPipeline({
    label: "Bloom blur",
    layout: device.createPipelineLayout({ bindGroupLayouts: [blurBGL] }),
    vertex: { module: blurVertModule, entryPoint: "vs_main" },
    fragment: {
      module: blurFragModule,
      entryPoint: "fs_main",
      targets: [{ format: "rgba16float" }],
    },
    primitive: { topology: "triangle-list" },
  });

  // Direction uniform buffers for H and V blur passes
  const dirHBuffer = device.createBuffer({
    label: "Blur dir H",
    size: 8,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const dirVBuffer = device.createBuffer({
    label: "Blur dir V",
    size: 8,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(dirHBuffer, 0, new Float32Array([2.0, 0.0]));
  device.queue.writeBuffer(dirVBuffer, 0, new Float32Array([0.0, 2.0]));

  // Blur H: reads bloomA -> writes bloomB
  const blurHBindGroup = device.createBindGroup({
    layout: blurBGL,
    entries: [
      { binding: 0, resource: bloomTexA.createView() },
      { binding: 1, resource: linearSampler },
      { binding: 2, resource: { buffer: dirHBuffer } },
    ],
  });

  // Blur V: reads bloomB -> writes bloomA
  const blurVBindGroup = device.createBindGroup({
    layout: blurBGL,
    entries: [
      { binding: 0, resource: bloomTexB.createView() },
      { binding: 1, resource: linearSampler },
      { binding: 2, resource: { buffer: dirVBuffer } },
    ],
  });

  // ═══════════════════════════════════════════════════════════════
  // Pipeline 5: Final composite (scene + bloom -> canvas)
  // ═══════════════════════════════════════════════════════════════
  const compVertModule = device.createShaderModule({
    label: "Composite vert",
    code: compositeVS,
  });
  const compFragModule = device.createShaderModule({
    label: "Composite frag",
    code: compositeFS,
  });

  const compBGL = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: "float" },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: "float" },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: {},
      },
    ],
  });

  const compPipeline = device.createRenderPipeline({
    label: "Composite",
    layout: device.createPipelineLayout({ bindGroupLayouts: [compBGL] }),
    vertex: { module: compVertModule, entryPoint: "vs_main" },
    fragment: {
      module: compFragModule,
      entryPoint: "fs_main",
      targets: [{ format: presentFmt }],
    },
    primitive: { topology: "triangle-list" },
  });

  const compBindGroup = device.createBindGroup({
    layout: compBGL,
    entries: [
      { binding: 0, resource: sceneTexture.createView() },
      { binding: 1, resource: bloomTexA.createView() },
      { binding: 2, resource: linearSampler },
    ],
  });

  // ═══════════════════════════════════════════════════════════════
  // Input handling
  // ═══════════════════════════════════════════════════════════════
  let colorMode = 0;
  let paused = false;
  let manualFrameOffset = 0;

  const onKey = (e: KeyboardEvent): void => {
    switch (e.key) {
      case "1":
      case "2":
      case "3":
      case "4":
        colorMode = parseInt(e.key) - 1;
        updateHUD();
        break;
      case "r":
      case "R":
        engine.reset();
        engine.seed(SEED_DATE);
        break;
      case " ":
        paused = !paused;
        break;
      case "ArrowLeft":
        manualFrameOffset = (manualFrameOffset - 1 + TOTAL_FRAMES) % TOTAL_FRAMES;
        break;
      case "ArrowRight":
        manualFrameOffset = (manualFrameOffset + 1) % TOTAL_FRAMES;
        break;
    }
  };
  document.addEventListener("keydown", onKey);

  // ── HUD ──
  const hud = document.createElement("div");
  hud.style.cssText =
    "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);" +
    "font:11px/1 'Courier New',monospace;letter-spacing:4px;" +
    "color:rgba(255,140,40,0.4);text-align:center;pointer-events:none;z-index:10;" +
    "text-transform:uppercase";
  document.body.appendChild(hud);

  const modeIndicator = document.createElement("div");
  modeIndicator.style.cssText =
    "position:fixed;top:20px;right:20px;" +
    "font:9px/1.4 'Courier New',monospace;letter-spacing:3px;" +
    "color:rgba(255,140,40,0.25);text-align:right;pointer-events:none;z-index:10";
  document.body.appendChild(modeIndicator);

  function updateHUD(): void {
    hud.textContent = MODE_NAMES[colorMode];
    modeIndicator.innerHTML = MODE_NAMES.map(
      (n, i) =>
        `<div style="opacity:${i === colorMode ? 1 : 0.3};margin-bottom:4px">${i + 1}  ${n}</div>`
    ).join("");
  }
  updateHUD();

  // ═══════════════════════════════════════════════════════════════
  // Cleanup for HMR and page unload
  // ═══════════════════════════════════════════════════════════════
  function cleanup(): void {
    document.removeEventListener("keydown", onKey);
    hud.remove();
    modeIndicator.remove();
    [
      vertexBuffer,
      instanceBuffer,
      uniformBuffer,
      dirHBuffer,
      dirVBuffer,
    ].forEach((b) => b.destroy());
    [sceneTexture, bloomTexA, bloomTexB, depthTexture].forEach((t) =>
      t.destroy()
    );
    ctx.unconfigure();
    device.destroy();
  }
  window.addEventListener("beforeunload", cleanup, { once: true });
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      dead = true;
      cleanup();
    });
  }

  // ═══════════════════════════════════════════════════════════════
  // Voxel instance computation (CPU, each frame)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Compute voxel instances from the GoL grid and current sprite frame.
   *
   * Teaching note (CPU-side voxel data with palette):
   *   Each frame, we scan the 32x48 sprite grid and for each pixel,
   *   look up its palette value (0-4) from the breakdancer frame data.
   *   For ON pixels (palette >= 1), we sample the corresponding GoL
   *   cell region to compute activity and colorAge.
   *
   *   Palette value drives the base color in the shader:
   *   - Outline voxels (palette 1) get short height (0.5) and no glow
   *   - Shadow/midtone/highlight voxels scale height with activity
   *
   *   OFF pixels with residual GoL activity still render as faint ghosts.
   */
  function computeVoxelInstances(
    frameIdx: number,
    gridView: Uint32Array
  ): number {
    const voxels: VoxelInstance[] = [];

    for (let sy = 0; sy < SPRITE_H; sy++) {
      for (let sx = 0; sx < SPRITE_W; sx++) {
        const pv = spritePixelValue(frameIdx, sx, sy);

        // Sample the GoL region for this sprite pixel
        const cellBaseX = sx * CELLS_PER_PIXEL_X;
        const cellBaseY = sy * CELLS_PER_PIXEL_Y;
        let aliveCount = 0;
        let totalAge = 0;
        let cellsChecked = 0;

        for (let cy = 0; cy < CELLS_PER_PIXEL_Y; cy++) {
          for (let cx = 0; cx < CELLS_PER_PIXEL_X; cx++) {
            const gx = cellBaseX + cx;
            const gy = cellBaseY + cy;
            if (gx >= GRID_W || gy >= GRID_H) continue;
            const cellIdx = gy * GRID_W + gx;
            const cell = gridView[cellIdx];

            // Unpack cell: bit 0 = alive, bits 1-15 = age
            const alive = (cell & 1) === 1;
            const age = (cell >> 1) & 0x7fff;

            if (alive) {
              aliveCount++;
              totalAge += age;
            }
            cellsChecked++;
          }
        }

        if (cellsChecked === 0) continue;

        const activity = aliveCount / cellsChecked;
        const avgAge =
          aliveCount > 0 ? totalAge / aliveCount : 0;
        const colorAge = Math.min(avgAge / 100, 1.0);

        const pixelOn = pv > 0;

        // ON pixels always render; OFF pixels only render if they have residual GoL activity
        if (!pixelOn && activity < 0.001) continue;

        // ON pixels get a guaranteed minimum brightness and height
        const effectiveActivity = pixelOn
          ? Math.max(0.4, activity)  // ON pixels always at least 40% active
          : activity * 0.5;          // OFF pixels fade faster

        // Height based on palette value:
        // Outline voxels (palette 1) are short and flat
        // Other palette values scale with activity
        let height: number;
        if (pv === 1) {
          // Outline: short, fixed height
          height = 0.5;
        } else if (pixelOn) {
          // Interior pixels: height scales with activity and palette
          height = 1.0 + effectiveActivity * 3.0;
        } else {
          // OFF pixels: small residual
          height = 0.1 + activity * 1.0;
        }

        voxels.push({
          x: sx,
          y: 0,
          z: sy,
          height,
          activity: effectiveActivity,
          colorAge: pixelOn ? colorAge * 0.6 : colorAge,
          paletteValue: pixelOn ? pv : 2, // OFF ghost pixels use shadow palette
        });
      }
    }

    // Sort back-to-front for proper rendering
    const sorted = sortVoxelsByDepth(voxels);

    // Write to instance data buffer (7 floats per voxel)
    let offset = 0;
    const count = Math.min(sorted.length, MAX_VOXELS);
    for (let i = 0; i < count; i++) {
      const v = sorted[i];
      instanceData[offset++] = v.x;
      instanceData[offset++] = v.y;
      instanceData[offset++] = v.z;
      instanceData[offset++] = v.height;
      instanceData[offset++] = v.activity;
      instanceData[offset++] = v.colorAge;
      instanceData[offset++] = v.paletteValue;
    }

    return count;
  }

  // ═══════════════════════════════════════════════════════════════
  // Animation state
  // ═══════════════════════════════════════════════════════════════
  let currentFrame = 0;
  let prevFrame = -1;

  /**
   * Test if a sprite pixel is ON at (x, y) in the given frame.
   * Uses the breakdancer FRAMES data (mapped from 32x48 to 16x32 source).
   */
  function spritePixelOn(frame: number, x: number, y: number): boolean {
    return spritePixelValue(frame, x, y) > 0;
  }

  /**
   * Seed GoL cells in newly-ON pixels when the sprite frame changes.
   *
   * Teaching note (Frame transition seeding):
   *   When the breakdancer changes pose, newly-ON pixels need GoL cells
   *   seeded to create activity. We use the date seed + frame offset
   *   to get deterministic but varied seeding per frame transition.
   */
  function seedNewPixels(newFrame: number, oldFrame: number): void {
    for (let sy = 0; sy < SPRITE_H; sy++) {
      for (let sx = 0; sx < SPRITE_W; sx++) {
        const wasOn = oldFrame >= 0 && spritePixelOn(oldFrame, sx, sy);
        const isOn = spritePixelOn(newFrame, sx, sy);

        if (isOn && !wasOn) {
          // Seed the GoL region for this newly-ON pixel
          const cellBaseX = sx * CELLS_PER_PIXEL_X;
          const cellBaseY = sy * CELLS_PER_PIXEL_Y;

          for (let cy = 0; cy < CELLS_PER_PIXEL_Y; cy++) {
            for (let cx = 0; cx < CELLS_PER_PIXEL_X; cx++) {
              const gx = cellBaseX + cx;
              const gy = cellBaseY + cy;
              if (gx >= GRID_W || gy >= GRID_H) continue;
              // ~30% density seeding with pseudo-random pattern
              const hash =
                ((cx * 7 + cy * 13 + newFrame * 37 + sx * 53 + sy * 97) *
                  2654435761) >>>
                0;
              if (hash % 100 < 30) {
                engine.setCell(gx, gy, 1);
              }
            }
          }
        }
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // Render loop
  // ═══════════════════════════════════════════════════════════════
  const t0 = performance.now();
  let frameCount = 0;

  function frame(): void {
    if (dead) return;
    const t = (performance.now() - t0) / 1000;
    frameCount++;

    // ── Advance animation ──
    if (!paused) {
      currentFrame =
        (Math.floor(frameCount / FRAMES_PER_POSE) + manualFrameOffset) %
        TOTAL_FRAMES;
    } else {
      currentFrame = manualFrameOffset % TOTAL_FRAMES;
    }

    // Seed newly-ON pixels on frame transition
    if (currentFrame !== prevFrame) {
      seedNewPixels(currentFrame, prevFrame);
      prevFrame = currentFrame;
    }

    // ── Step GoL (1x per frame — slower decay, longer visual persistence) ──
    if (!paused) {
      engine.step();

      // Re-seed alive sprite pixels every 30 frames to keep them glowing
      if (frameCount % 30 === 0) {
        seedNewPixels(currentFrame, -1); // -1 = treat all ON pixels as "new"
      }
    }

    // ── Read grid and compute voxel instances ──
    const gridView = engine.getGridView();
    const voxelCount = computeVoxelInstances(currentFrame, gridView);

    // ── Upload instance data ──
    if (voxelCount > 0) {
      device.queue.writeBuffer(
        instanceBuffer,
        0,
        instanceData.buffer,
        0,
        voxelCount * INSTANCE_STRIDE
      );
    }

    // ── Upload uniforms ──
    uniformF32.set(viewProjMatrix, 0); // mat4 at offset 0 (16 floats)
    uniformF32[16] = t;                // time
    uniformF32[17] = CANVAS_W;         // canvas_w
    uniformF32[18] = CANVAS_H;         // canvas_h
    uniformF32[19] = 0;                // padding
    device.queue.writeBuffer(uniformBuffer, 0, uniformData);

    // ── Encode render passes ──
    const encoder = device.createCommandEncoder();

    // Pass 1: Background -> scene texture
    const bgPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: sceneTexture.createView(),
          clearValue: VOID,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    bgPass.setPipeline(bgPipeline);
    bgPass.setBindGroup(0, bgBindGroup);
    bgPass.draw(3);
    bgPass.end();

    // Pass 2: Voxels -> scene texture (on top of background, with depth)
    if (voxelCount > 0) {
      const voxPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: sceneTexture.createView(),
            loadOp: "load", // Preserve background
            storeOp: "store",
          },
        ],
        depthStencilAttachment: {
          view: depthTexture.createView(),
          depthClearValue: 1.0,
          depthLoadOp: "clear",
          depthStoreOp: "store",
        },
      });
      voxPass.setPipeline(voxPipeline);
      voxPass.setBindGroup(0, voxBindGroup);
      voxPass.setVertexBuffer(0, vertexBuffer);
      voxPass.setVertexBuffer(1, instanceBuffer);
      voxPass.draw(18, voxelCount); // 18 vertices per cube, N instances
      voxPass.end();
    }

    // Pass 3: Bloom extract (scene -> bloomA at half-res)
    const extPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: bloomTexA.createView(),
          clearValue: ZERO,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    extPass.setPipeline(extPipeline);
    extPass.setBindGroup(0, extBindGroup);
    extPass.draw(3);
    extPass.end();

    // Pass 4: Blur horizontal (bloomA -> bloomB)
    const blurHPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: bloomTexB.createView(),
          clearValue: ZERO,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    blurHPass.setPipeline(blurPipeline);
    blurHPass.setBindGroup(0, blurHBindGroup);
    blurHPass.draw(3);
    blurHPass.end();

    // Pass 5: Blur vertical (bloomB -> bloomA)
    const blurVPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: bloomTexA.createView(),
          clearValue: ZERO,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    blurVPass.setPipeline(blurPipeline);
    blurVPass.setBindGroup(0, blurVBindGroup);
    blurVPass.draw(3);
    blurVPass.end();

    // Pass 6: Final composite (scene + bloom -> canvas)
    const compPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: ctx.getCurrentTexture().createView(),
          clearValue: VOID,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    compPass.setPipeline(compPipeline);
    compPass.setBindGroup(0, compBindGroup);
    compPass.draw(3);
    compPass.end();

    device.queue.submit([encoder.finish()]);

    // ── Periodic status log ──
    if (frameCount % 120 === 0) {
      console.log(
        `[decay] gen=${engine.generation} alive=${engine.cellCount} ` +
          `voxels=${voxelCount} fps=${(frameCount / t).toFixed(1)} ` +
          `frame=${currentFrame}/${TOTAL_FRAMES}`
      );
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
  console.log(
    "[decay] Isometric voxel renderer ready — " +
      `${SPRITE_W}x${SPRITE_H} sprite, ${TOTAL_FRAMES} frames, ` +
      "bloom, palette shading"
  );
}

main();
