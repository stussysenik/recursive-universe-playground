# Progress Log

## 2026-03-29

### Done
- [x] Zig WASM Game of Life engine (512x512, B3/S23, toroidal, age tracking)
- [x] WASM bridge (TypeScript typed API, zero-copy grid views)
- [x] WebGPU pipeline (5-pass: background, voxels, bloom extract, blur, composite)
- [x] Isometric voxel renderer (instanced cubes, depth sorting, 3-face shading)
- [x] 5-color discrete palette system (outline, shadow, midtone, highlight, void)
- [x] Breakdancer pixel art sprites (8 frames, 32x48, palette values 0-4)
- [x] GoL-driven voxel height/activity/color
- [x] Bloom post-processing (threshold + 13-tap separable Gaussian blur)
- [x] Keyboard controls (modes 1-4, R reseed, Space pause, Arrow frame advance)
- [x] Memory audit + resource cleanup (device loss, HMR, beforeunload)
- [x] Deterministic seeding from 03302002

### Needs Fixing (Current State: Broken)
- [ ] **Isometric projection maps figure FLAT** — sprite Y-axis goes to isometric depth, making the figure appear as a top-down cross instead of an upright standing character
- [ ] **Figure must stand UPRIGHT** — like FFT characters: sprite should be a billboard or front-facing plane on the isometric ground, not projected as a floor map
- [ ] **Sprite art quality** — needs iteration to match Mario/FFT quality (clear silhouettes, expressive poses)
- [ ] **Overall visual quality** — the rendering doesn't match the "John Maeda meets nixie tubes" vision yet

### Research Completed
- Amanda Ghassaei's Recursive Universe / OTCA Metapixel
- Mario pixel art design principles (Miyamoto's constraint-driven design)
- NES/SNES sprite limitations and why they forced clarity
- Pixel art fundamentals: silhouette, clusters, anti-aliasing, outlines
- Pillow shading vs directional lighting
- Hue shifting in shadows
- Isometric pixel art (FFT, Tactics Ogre)
- Limited palette theory
- Voxel art common mistakes

### Design Decisions
- Zig for simulation engine (WASM, deterministic, fast)
- WebGPU for rendering (instanced, compute-ready)
- 5-value palette (constraint as strength, per pixel art research)
- Directional lighting from top-left
- Hue-shifted shadows (cool) and highlights (warm)
- GoL activity modulates brightness but never overrides palette
