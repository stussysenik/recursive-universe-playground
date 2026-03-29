# The Decay of Color

> A recursive universe where Game of Life cells compose living voxel sculptures that dance, breathe, and decay through amber to ice.

Birthday gift (03/30/2002) + portfolio showcase. Vertical IG format (1080x1920).

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Simulation | Zig -> WASM (wasm32-freestanding) |
| Orchestration | TypeScript + Vite |
| Rendering | WebGPU (WGSL shaders) |
| Format | 1080x1920 @ 60fps, vertical IG |

## Architecture

```
Zig WASM Engine (512x512 GoL grid, B3/S23, deterministic seed)
       |
       v
TypeScript Orchestrator (WASM bridge, frame loop, input)
       |
       v
WebGPU Pipeline
  ├── Background pass (void-black + hex snowflakes)
  ├── Voxel pass (instanced isometric cubes, 5-color palette)
  ├── Bloom pass (extract -> blur H -> blur V)
  └── Composite pass (scene + bloom -> canvas, ACES tonemap)
```

## The Recursive Concept

Each "pixel" of a breakdancer sprite is a voxel cube. Each voxel is driven by a region of Conway's Game of Life cells underneath. The cells live and die by B3/S23 rules. The figure breathes, glows, and decays through the amber color ramp — then transitions to the next dance pose, seeding new life.

## Quick Start

```bash
# Build Zig WASM engine
cd zig && zig build -Doptimize=ReleaseFast && cd ..

# Install + run
npm install
npm run dev
```

Open in Chrome (WebGPU required).

## Controls

| Key | Action |
|-----|--------|
| 1-4 | Color modes (Amber Decay, Cold Decay, Mixed, Monochrome) |
| R | Reseed simulation |
| Space | Pause / resume |
| Arrow L/R | Manual frame advance |

## Color Palette

| Value | Name | Hex | Use |
|-------|------|-----|-----|
| 0 | Void | #050302 | Background |
| 1 | Outline | #140a05 | Dark edges |
| 2 | Shadow | #733319 | Shaded surfaces |
| 3 | Midtone | #e68026 | Main body |
| 4 | Highlight | #ffcc73 | Lit surfaces |

## Seed

`03302002` — deterministic. Same seed always produces the same initial pattern. The date IS the DNA of the simulation.

## License

Private.
