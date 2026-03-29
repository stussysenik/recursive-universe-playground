# The Decay of Color — Design Spec

> A GPU-accelerated Game of Life art piece. Birthday gift + portfolio showcase.
> Theme: cells born as blazing amber, decaying through stages, looping back to rebirth.
> Date encoded: 03/30/2002.

## Context

Inspired by Amanda Ghassaei's "The Recursive Universe" and the OTCA Metapixel concept — Conway's Game of Life operating at multiple recursive scales. The aesthetic draws from nixie tube vacuum displays, John Maeda's computational minimalism, and the amber warmth of precision-engineered interiors (reference: "The world craves amber" thread — automotive nixie tube dashboards with warm amber glow on deep black).

This is both a personal birthday gift for someone born 03/30/2002 and a technical portfolio showpiece. Every pixel is intentional. The recursion is the hook.

## Target Format

- **Primary**: Vertical 9:16 (1080×1920) — Instagram Reels/Stories
- **Frame rate**: 60 FPS
- **Loop duration**: Configurable (3s–60s+, infinite for live mode)
- **Consumption modes**: Interactive browser experience + passive video export

## Tech Stack

| Layer | Technology | Role |
|-------|-----------|------|
| Simulation engine | Zig → wasm32-freestanding | Seeding, grid init, CPU fallback |
| Orchestrator | TypeScript | WASM bridge, WebGPU management, input, export |
| GPU compute | WGSL compute shaders | Per-frame GoL stepping, age tracking, mode prep |
| GPU render | WGSL fragment shaders | 4 visual modes + post-processing |
| Video capture | canvas-record + WebCodecs | MP4/WebM at 60fps, PNG frame sequence |
| Build | Vite | TypeScript bundling + WASM loading |

### Why this split

Zig's mach-gpu WebGPU bindings do NOT support browser WASM targets. Zig handles what it does best (deterministic simulation, memory management, seeding). TypeScript handles browser APIs and WebGPU orchestration. WGSL handles all GPU-side logic.

## Simulation

- **Grid**: 256×256 = 65,536 cells
- **Cell state**: Packed u32 — `alive(1b) | age(15b) | death_age(8b) | flags(8b)`
- **Wrapping**: Toroidal (edges connect)
- **Buffers**: Ping-pong double buffer (GPU storage buffers)
- **Seed**: 03302002 → Xoshiro256 PRNG → ~30% initial density, deterministic
- **Rules**: Standard Conway (B3/S23)
- **Age tracking**: Living cells increment age each generation, dead cells track frames-since-death for fade trails

### Zig WASM Exports

```
init(width, height)     — allocate grid
seed(date_value)        — deterministic seeding from 03302002
step() → generation     — CPU step (fallback path)
get_grid_ptr() → ptr    — pointer to grid in WASM memory
get_age_ptr() → ptr     — pointer to age buffer
get_generation() → u64  — current generation
set_cell(x, y, alive)   — manual cell placement
reset()                 — clear and re-seed
```

The TypeScript bridge reads grid state as a Uint32Array view over WASM linear memory, then uploads to GPU via `device.queue.writeBuffer()`.

## The Decay Ramp — 7 Color Stops

The shared color system across all 4 modes. Cell age maps to color via smoothstep interpolation:

| Stop | Hex | Name | Age (generations) |
|------|-----|------|-------------------|
| 0 | #ffb868 | Hot | 0 (newborn) |
| 1 | #ff8c28 | Prime | ~10 |
| 2 | #e07020 | Copper | ~30 |
| 3 | #c05818 | Rust | ~60 |
| 4 | #8a4a10 | Brown | ~120 |
| 5 | #3a2008 | Ash | ~200 |
| 6 | #050302 | Void | 300+ |

Background: #050302 (near-black, NOT pure black — warm undertone).

Dead cells fade out over ~60 frames using death_age, starting from Ash color.

The decay function is defined once in `shared/decay-curve.wgsl` and imported by all shaders.

## Visual Modes

All 4 modes are toggleable. Each is a separate pre-compiled render pipeline. Mode switching uses crossfade transition (0.8–1.2s smoothstep blend between two simultaneously-rendered scenes).

### Mode 1: ASCII / Dither

- **Rendering**: SDF font atlas (512×512 texture), instanced quads
- **Characters**: Block chars ░▒▓█ mapped to cell density (young = dense, old = sparse)
- **Dithering**: Ordered Bayer matrix (4×4 or 8×8) — GPU-friendly alternative to Floyd-Steinberg
- **Glow**: SDF distance field naturally produces nixie-tube text glow (wider threshold = halo)
- **Color**: Amber from decay ramp, fading with age
- **HUD**: Generation counter, seed, alive count in small monospace

### Mode 2: Nixie Ember (Signature Mode)

- **Rendering**: Instanced quads per cell, 0.85 size factor for inter-cell gap
- **Effect**: Soft radial falloff from cell center, white-hot core for newborns (exponential decay)
- **Bloom**: 3-pass separable Gaussian blur at half-res (540×960), compute shaders with shared memory
- **Activity heatmap**: 16×16 low-res density map → radial area glow in composite
- **Post-processing**: Vignette (darkens edges), subtle film grain (analog warmth)

### Mode 3: Editorial / Print

- **Rendering**: Thin 1px amber borders (hollow cells), subtle grid at 3% opacity
- **Aesthetic**: John Maeda "Simplicity" — generous negative space, typography-forward
- **Typography**: SDF-rendered overlays — title, gen count, seed, mode, cell count
- **Optional**: Halftone dithering for density visualization areas

### Mode 4: Recursive Zoom (Showstopper)

- **Technique**: Metapixel reduction pyramid (NOT true nested simulation)
- **Scales**: 256×256 → 64×64 → 16×16 → 4×4 (4 levels)
- **Each level**: Area-averaging to determine macro-cell alive state (>40% threshold)
- **Camera**: Smooth zoom through scales on sine/sawtooth cycle (configurable period)
- **Transition**: Crossfade dissolve between LOD levels using `mix()` with fractional zoom
- **Border**: Subtle cell borders at each scale for grid definition

## Per-Frame Pipeline

Total estimated GPU time: **~0.93ms** (of 16.67ms budget at 60fps = 94% headroom)

```
1. COMPUTE: GoL step          — ping-pong buffers, Conway rules + age   (~0.05ms)
2. COMPUTE: Decay color        — age → 7-stop ramp, writes shared buf   (~0.03ms)
3. COMPUTE: Mode prep          — ASCII data / metapixel reduce / heatmap (~0.05ms)
4. RENDER:  Mode scene         — active mode to 1080×1920 RGBA16Float    (~0.30ms)
5. POST:    Bloom pipeline     — threshold → 3× blur H/V → composite    (~0.45ms)
6. PRESENT: Tonemap            — final output to canvas swapchain        (~0.05ms)
```

During mode transitions, step 4 renders both modes to separate textures, blended in step 5.

## GPU Resources

| Resource | Format | Size | Purpose |
|----------|--------|------|---------|
| cellStateA/B | storage<u32> | 256×256 | Ping-pong simulation |
| decayColors | storage<vec4f> | 256×256 | Shared color output |
| metapixels (3 levels) | storage<vec2f> | 64² + 16² + 4² | Mode 4 LODs |
| asciiData | storage<AsciiCell> | 256×256 | Mode 1 char data |
| sdfAtlas | texture_2d | 512×512 | Font atlas |
| sceneTexture | rgba16float | 1080×1920 | Main render target |
| bloomTextures (3) | rgba16float | 540×960 | Bloom pipeline |
| activityHeatmap | rgba8unorm | 16×16 | Mode 2 glow |

**Total GPU memory**: ~32MB

## Interaction (Browser Mode)

- **Scroll / Touch Y-axis**: Controls decay rate uniform (0.0 = no aging, 1.0 = max aging)
- **Scroll also**: Controls simulation speed (1–16 steps per frame)
- **Keyboard 1–4**: Mode switching with crossfade
- **Click / Touch**: Seeds new cells at touch position
- **Pinch / Scroll X**: Mode 4 zoom level override

## Export

- **MP4/WebM**: canvas-record with WebCodecs encoder (H.264 High 5.1). Frame-accurate capture via explicit `step()` API.
- **PNG sequence**: canvas-record FrameEncoder at quality 1.0
- **Resolution**: 1080×1920 (native render resolution)
- **Loop point**: Configurable, marked by simulation reset or seamless loop detection

## File Structure

```
recursive-universe-playground/
  zig/
    build.zig                     # wasm32-freestanding target
    src/
      main.zig                    # WASM exports, memory management
      game_of_life.zig            # Conway rules, grid state
      seed.zig                    # Deterministic seeding from date

  src/
    main.ts                       # Entry point, WebGPU init, render loop
    engine/
      wasm-bridge.ts              # Loads WASM, typed API wrapper
      gpu-compute.ts              # Compute pipeline setup
      gpu-renderer.ts             # Render pipeline management
    shaders/
      compute/
        gol-step.wgsl             # GoL compute + age tracking
        decay-color.wgsl          # Shared color calculation
        ascii-prep.wgsl           # Mode 1 data prep
        metapixel-reduce.wgsl     # Mode 4 LOD pyramid
        blur-h.wgsl               # Bloom horizontal blur
        blur-v.wgsl               # Bloom vertical blur
        activity-heatmap.wgsl     # Mode 2 density heatmap
      render/
        ascii-mode.wgsl           # Mode 1 vertex + fragment
        ember-mode.wgsl           # Mode 2 vertex + fragment
        editorial-mode.wgsl       # Mode 3 vertex + fragment
        recursive-mode.wgsl       # Mode 4 vertex + fragment
        bloom-threshold.wgsl      # Post: brightness extract
        composite.wgsl            # Post: scene + bloom + effects
        tonemap.wgsl              # Final output
      shared/
        decay-curve.wgsl          # 7-stop color ramp function
        sdf-text.wgsl             # SDF font rendering helpers
        fullscreen.wgsl           # Fullscreen triangle vertex
    capture/
      recorder.ts                 # canvas-record integration
      frame-export.ts             # PNG sequence export
    input/
      controls.ts                 # Scroll/touch → decay/speed
      mode-switcher.ts            # Mode transitions
    assets/
      sdf-atlas.png              # Pre-generated SDF font atlas
      sdf-atlas.json             # Glyph metrics

  index.html
  package.json
  tsconfig.json
  vite.config.ts
```

## Build & Run

```bash
# Build Zig WASM module
cd zig && zig build -Doptimize=ReleaseFast

# Install TS dependencies
npm install

# Dev server
npm run dev
# → opens http://localhost:5173 with hot reload

# Production build
npm run build
```

## Verification Plan

1. **Zig WASM**: Seed with 03302002, step 100 generations on CPU, verify deterministic output
2. **GPU compute**: Compare GPU-stepped grid against CPU reference for 100 generations
3. **Decay ramp**: Visual inspection of color stops against hex values in spec
4. **Mode rendering**: Each mode renders at 1080×1920, visual inspection against mockups
5. **Bloom**: Verify glow effect on Nixie Ember mode, check half-res blur quality
6. **Mode switching**: Crossfade between all 4 modes, verify no visual glitches
7. **Performance**: Measure frame time with `performance.now()`, verify <16.67ms consistently
8. **Export**: Capture 5-second MP4, verify 60fps and correct resolution
9. **Interaction**: Scroll decay control responds smoothly, mode keys work
10. **Loop**: Verify configurable loop duration and seamless restart
