/**
 * wasm-bridge.ts — TypeScript bridge to the Zig-compiled Game of Life engine.
 *
 * Teaching note (WASM bridge pattern):
 *   WebAssembly modules export raw functions that operate on linear memory.
 *   This bridge wraps those low-level exports with a typed TypeScript interface.
 *   The grid view is a zero-copy window into WASM linear memory — mutations
 *   on either side are immediately visible to the other.
 */

// ── Raw WASM export signatures ─────────────────────────────────────
// These mirror the symbols exported by the Zig WASM build (snake_case).
interface GolWasmExports {
  memory: WebAssembly.Memory;
  init: (width: number, height: number) => void;
  seed: (dateValue: number) => void;
  step: () => number;
  get_grid_ptr: () => number;
  get_width: () => number;
  get_height: () => number;
  get_generation: () => number;
  set_cell: (x: number, y: number, alive: number) => void;
  reset: () => void;
  get_cell_count: () => number;
}

// ── Public engine interface ────────────────────────────────────────
export interface GolEngine {
  /** Initialize the grid to given dimensions. */
  init: (width: number, height: number) => void;
  /** Seed the PRNG and populate grid at ~30% density from a date value. */
  seed: (dateValue: number) => void;
  /** Advance one generation. Returns new generation count. */
  step: () => number;
  /** Manually set a cell. alive: 1 = alive, 0 = dead. */
  setCell: (x: number, y: number, alive: number) => void;
  /** Clear grid and reset generation counter. */
  reset: () => void;
  /** Current generation count. */
  readonly generation: number;
  /** Number of currently alive cells. */
  readonly cellCount: number;
  /** Grid width in cells. */
  readonly width: number;
  /** Grid height in cells. */
  readonly height: number;
  /**
   * Zero-copy typed view over the live grid data in WASM memory.
   * Always call after step() — WASM memory growth invalidates old views.
   */
  getGridView: () => Uint32Array;
  /** Direct access to WASM linear memory. */
  readonly memory: WebAssembly.Memory;
}

/**
 * Load and instantiate the Game of Life WASM engine.
 */
export async function loadEngine(
  wasmPath: string = "/gol-engine.wasm"
): Promise<GolEngine> {
  const response = fetch(wasmPath);
  const { instance } = await WebAssembly.instantiateStreaming(response, {
    env: {},
  });

  const exports = instance.exports as unknown as GolWasmExports;

  return {
    init: exports.init,
    seed: exports.seed,
    step: exports.step,
    setCell: exports.set_cell,
    reset: exports.reset,

    get generation(): number {
      return exports.get_generation();
    },
    get cellCount(): number {
      return exports.get_cell_count();
    },
    get width(): number {
      return exports.get_width();
    },
    get height(): number {
      return exports.get_height();
    },

    getGridView(): Uint32Array {
      const ptr = exports.get_grid_ptr();
      const length = exports.get_width() * exports.get_height();
      return new Uint32Array(exports.memory.buffer, ptr, length);
    },

    get memory(): WebAssembly.Memory {
      return exports.memory;
    },
  };
}
