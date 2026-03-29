# Roadmap

## Phase 1: Fix the Foundation (CRITICAL)

### Fix isometric figure projection
The breakdancer appears as a flat top-down cross because the sprite's Y-axis maps to isometric depth. The figure needs to STAND UPRIGHT:

**Option A: Billboard sprite** — Render the sprite as a 2D billboard plane standing on the isometric ground. Like how FFT renders characters: flat facing camera, standing on tiles. The voxel cubes extrude FROM the billboard face, creating depth from palette values.

**Option B: Front-facing voxel wall** — Arrange voxels as a vertical wall (X maps to screen-X, Y maps to screen-Y, palette value maps to Z-depth). This creates a "3D flat sculpture" mounted on a wall — exactly what the user described.

**Option C: True 3D voxel figure** — Model the breakdancer as actual 3D voxels (width × height × depth) like a MagicaVoxel model. Most complex, most impressive.

### Improve sprite art
- Study actual breakdancer reference photos for poses
- Apply cluster theory more rigorously
- Test silhouette readability at render resolution
- Add sub-pixel animation details (eye position, hand shape)

## Phase 2: Visual Polish

- [ ] Bloom intensity tuning (more phosphorescent glow)
- [ ] Background: visible snowflake/hex crystal patterns in void space
- [ ] Vignette refinement
- [ ] Film grain calibration
- [ ] Color mode 2 (Cold Decay): ice blue palette for dead regions
- [ ] Color mode 3 (Mixed): warm amber life decaying to cold blue death
- [ ] Smooth pose transitions (GoL cells die in old pose, bloom in new)

## Phase 3: The Recursive Layer

- [ ] Zoom capability: click a voxel to zoom in and see the GoL cells inside
- [ ] Each voxel face shows its 16x10 GoL cell region as a tiny grid
- [ ] Smooth zoom transition between macro (figure) and micro (cells)
- [ ] This IS the recursive universe concept — Amanda Ghassaei's vision

## Phase 4: Animation + Export

- [ ] Smoother pose transitions (crossfade via GoL seeding/decay)
- [ ] Configurable loop duration (3s, 15s, 30s, 60s)
- [ ] canvas-record integration for MP4/WebM at 60fps
- [ ] PNG frame sequence export
- [ ] Vertical 1080x1920 output optimized for IG Reels/Stories

## Phase 5: Interaction

- [ ] Touch/click to seed cells at voxel position
- [ ] Scroll to control decay speed
- [ ] Pinch to zoom into recursive detail
- [ ] Swipe to advance poses manually

## Phase 6: Multiple Figures / Scenes

- [ ] Multiple breakdancer figures in a scene
- [ ] Different characters (b-boy, b-girl, DJ, crowd)
- [ ] Scene composition for wallpaper quality
- [ ] Tile-able patterns for actual phone wallpaper use

## Open Questions

1. Should the figure be a billboard (2D standing on ground) or a true 3D voxel model?
2. How much GoL influence should be visible vs pure pixel art clarity?
3. Should the cold/snowflake aesthetic be a separate mode or part of the decay cycle?
4. Target: single figure wallpaper or animated scene?
