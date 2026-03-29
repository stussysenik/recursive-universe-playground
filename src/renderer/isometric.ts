/**
 * isometric.ts — Isometric math and voxel geometry for "The Decay of Color"
 *
 * Teaching note (Isometric projection):
 *   Classic 2:1 isometric maps 3D world coordinates to 2D screen space
 *   using a diamond-shaped tile grid. The X axis goes right-down,
 *   the Z axis goes left-down, and Y goes straight up.
 *   Each tile is TILE_W wide and TILE_H tall on screen.
 */

// ── Isometric constants ───────────────────────────────────────────
/** Width of one isometric tile in screen pixels */
export const TILE_W = 28;
/** Height of one isometric tile in screen pixels (half of TILE_W for 2:1 ratio) */
export const TILE_H = 14;
/** Vertical extent of one voxel cube in screen pixels */
export const VOXEL_H = 14;

// ── Voxel instance type ───────────────────────────────────────────
export interface VoxelInstance {
  /** World X coordinate (sprite column) */
  x: number;
  /** World Y coordinate (height axis — NOT the sprite row) */
  y: number;
  /** World Z coordinate (sprite row) */
  z: number;
  /** Voxel height scale: 0.2 (dead) to 3.2 (fully alive) */
  height: number;
  /** GoL activity in this region: 0.0 to 1.0 */
  activity: number;
  /** Average cell age normalized: 0.0 (newborn) to 1.0 (void) */
  colorAge: number;
  /** Discrete palette value: 0=empty, 1=outline, 2=shadow, 3=midtone, 4=highlight */
  paletteValue: number;
}

/**
 * Project a 3D world position to 2D screen coordinates.
 *
 * Teaching note (2:1 Isometric formula):
 *   screenX = (x - z) * TILE_W / 2
 *   screenY = (x + z) * TILE_H / 2 - y * VOXEL_H
 *
 * X axis runs to the right-down, Z axis runs to the left-down,
 * Y lifts upward on screen (negative screen-Y direction).
 */
export function worldToScreen(
  x: number,
  y: number,
  z: number
): [number, number] {
  const sx = (x - z) * TILE_W / 2;
  const sy = (x + z) * TILE_H / 2 - y * VOXEL_H;
  return [sx, sy];
}

/**
 * Generate unit cube vertices for isometric rendering.
 *
 * Teaching note (Isometric cube faces):
 *   An isometric cube has 3 visible faces: top, left, and right.
 *   Each face is rendered as 2 triangles (6 vertices).
 *   3 faces x 6 vertices = 18 vertices total.
 *
 *   Per vertex layout (7 floats):
 *     position.x, position.y, position.z  — local-space coords
 *     normal.x, normal.y, normal.z        — face normal for lighting
 *     face_id                             — 0=top, 1=left, 2=right
 *
 * The cube spans [0,1] in each axis. The top face is a diamond at y=1,
 * the left face slants to the left-down, the right face slants right-down.
 */
export function generateCubeVertices(): Float32Array {
  // 18 vertices x 7 floats = 126 floats
  const data = new Float32Array(18 * 7);
  let i = 0;

  function vertex(
    px: number, py: number, pz: number,
    nx: number, ny: number, nz: number,
    faceId: number
  ): void {
    data[i++] = px;
    data[i++] = py;
    data[i++] = pz;
    data[i++] = nx;
    data[i++] = ny;
    data[i++] = nz;
    data[i++] = faceId;
  }

  // ── Top face (y = 1 plane, face_id = 0) ──
  // Normal pointing up: (0, 1, 0)
  // Quad corners: (0,1,0), (1,1,0), (1,1,1), (0,1,1)
  // Triangle 1
  vertex(0, 1, 0, 0, 1, 0, 0);
  vertex(1, 1, 0, 0, 1, 0, 0);
  vertex(1, 1, 1, 0, 1, 0, 0);
  // Triangle 2
  vertex(0, 1, 0, 0, 1, 0, 0);
  vertex(1, 1, 1, 0, 1, 0, 0);
  vertex(0, 1, 1, 0, 1, 0, 0);

  // ── Left face (x = 0 plane, face_id = 1) ──
  // Normal pointing left: (-1, 0, 0)
  // Quad corners: (0,1,0), (0,1,1), (0,0,1), (0,0,0)
  // Triangle 1
  vertex(0, 1, 0, -1, 0, 0, 1);
  vertex(0, 1, 1, -1, 0, 0, 1);
  vertex(0, 0, 1, -1, 0, 0, 1);
  // Triangle 2
  vertex(0, 1, 0, -1, 0, 0, 1);
  vertex(0, 0, 1, -1, 0, 0, 1);
  vertex(0, 0, 0, -1, 0, 0, 1);

  // ── Right face (z = 1 plane, face_id = 2) ──
  // Normal pointing toward viewer: (0, 0, 1)
  // Quad corners: (0,1,1), (1,1,1), (1,0,1), (0,0,1)
  // Triangle 1
  vertex(0, 1, 1, 0, 0, 1, 2);
  vertex(1, 1, 1, 0, 0, 1, 2);
  vertex(1, 0, 1, 0, 0, 1, 2);
  // Triangle 2
  vertex(0, 1, 1, 0, 0, 1, 2);
  vertex(1, 0, 1, 0, 0, 1, 2);
  vertex(0, 0, 1, 0, 0, 1, 2);

  return data;
}

/**
 * Sort voxels back-to-front for the painter's algorithm.
 *
 * Teaching note (Depth sorting for isometric):
 *   In isometric view, objects further from the camera are drawn first.
 *   "Depth" is (x + z) — higher values are closer to the viewer.
 *   Within the same depth, lower Y (shorter voxels) should draw first
 *   so taller voxels occlude them.
 *
 * Sort key: (x + z) descending, then y ascending.
 * Returns a new sorted array (does not mutate the input).
 */
export function sortVoxelsByDepth(voxels: VoxelInstance[]): VoxelInstance[] {
  return voxels.slice().sort((a, b) => {
    const depthA = a.x + a.z;
    const depthB = b.x + b.z;
    if (depthA !== depthB) return depthA - depthB; // ascending = back first
    return a.y - b.y; // lower y first
  });
}
