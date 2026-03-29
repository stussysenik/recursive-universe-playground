// =============================================================================
// Game of Life WASM Engine — "The Decay of Color"
// =============================================================================
//
// Each cell is a u32 packed as:
//   Bit  0       : alive (1) or dead (0)
//   Bits 1-15    : age (0-32767, incremented each tick the cell is alive)
//   Bits 16-23   : death_age (frames since death, 0 if alive, max 255)
//   Bits 24-31   : flags (bit 24 = just_born, bit 25 = just_died)
//
// The engine uses toroidal (wrapping) boundaries and standard B3/S23 rules.
// =============================================================================

const std = @import("std");

// ---------------------------------------------------------------------------
// Module-level state
// ---------------------------------------------------------------------------

/// Current generation grid (flat row-major).
var grid: []u32 = &.{};
/// Scratch buffer used during step() to hold the next generation.
var scratch: []u32 = &.{};

var width: u32 = 0;
var height: u32 = 0;
var generation: u32 = 0;

/// Xoshiro256** PRNG state — seeded by `seed()`.
var prng: std.Random.Xoshiro256 = undefined;

// We use the WASM page allocator which grows linear memory as needed.
const allocator = std.heap.wasm_allocator;

// ---------------------------------------------------------------------------
// Bit-packing helpers
// ---------------------------------------------------------------------------

/// Alive flag is bit 0.
inline fn isAlive(cell: u32) bool {
    return (cell & 1) != 0;
}

/// Pack a full cell value from its components.
inline fn packCell(alive: bool, age: u15, death_age: u8, flags: u8) u32 {
    return (@as(u32, if (alive) 1 else 0)) |
        (@as(u32, age) << 1) |
        (@as(u32, death_age) << 16) |
        (@as(u32, flags) << 24);
}

/// Extract the age field (bits 1-15).
inline fn getAge(cell: u32) u15 {
    return @intCast((cell >> 1) & 0x7FFF);
}

/// Extract the death_age field (bits 16-23).
inline fn getDeathAge(cell: u32) u8 {
    return @intCast((cell >> 16) & 0xFF);
}

// Flag constants (within the flags byte, which occupies bits 24-31).
const FLAG_JUST_BORN: u8 = 0x01; // bit 24 of the full u32
const FLAG_JUST_DIED: u8 = 0x02; // bit 25 of the full u32

// ---------------------------------------------------------------------------
// Exported WASM API
// ---------------------------------------------------------------------------

/// Initialise (or re-initialise) the grid to the given dimensions.
/// All cells start dead with zeroed metadata.
export fn init(w: u32, h: u32) void {
    // Free previous allocations if any.
    freeGrids();

    width = w;
    height = h;
    generation = 0;

    const len = @as(usize, w) * @as(usize, h);

    // Allocate both buffers, rolling back grid if scratch fails.
    grid = allocator.alloc(u32, len) catch return;
    scratch = allocator.alloc(u32, len) catch {
        allocator.free(grid);
        grid = &.{};
        width = 0;
        height = 0;
        return;
    };

    @memset(grid, 0);
    @memset(scratch, 0);
}

/// Seed the PRNG and randomly populate the grid at ~30 % density.
export fn seed(date_value: u32) void {
    // Initialise Xoshiro256 from a simple splitmix expansion of date_value.
    prng = std.Random.Xoshiro256.init(@as(u64, date_value));

    for (grid) |*cell| {
        // ~30 % alive: random u32, check if < 0.3 * 2^32 ≈ 1_288_490_189
        const r = prng.random().int(u32);
        if (r < 1_288_490_189) {
            cell.* = packCell(true, 0, 0, FLAG_JUST_BORN);
        } else {
            cell.* = 0;
        }
    }

    generation = 0;
}

/// Advance the simulation by one generation (B3/S23, toroidal).
/// Returns the new generation count.
export fn step() u32 {
    const w = width;
    const h = height;
    if (w == 0 or h == 0) return 0;

    for (0..h) |y| {
        for (0..w) |x| {
            const neighbours = countNeighbours(x, y, w, h);
            const idx = y * @as(usize, w) + x;
            const current = grid[idx];
            const alive = isAlive(current);

            if (alive) {
                if (neighbours == 2 or neighbours == 3) {
                    // Survive — increment age (saturate at max u15).
                    const age = getAge(current);
                    const new_age: u15 = if (age < std.math.maxInt(u15)) age + 1 else age;
                    scratch[idx] = packCell(true, new_age, 0, 0);
                } else {
                    // Die — record death, preserve age for visual fade.
                    scratch[idx] = packCell(false, getAge(current), 1, FLAG_JUST_DIED);
                }
            } else {
                if (neighbours == 3) {
                    // Birth
                    scratch[idx] = packCell(true, 0, 0, FLAG_JUST_BORN);
                } else {
                    // Stay dead — increment death_age (saturate at 255).
                    const da = getDeathAge(current);
                    const new_da: u8 = if (da < 255) da + 1 else da;
                    scratch[idx] = packCell(false, 0, new_da, 0);
                }
            }
        }
    }

    // Swap buffers.
    const tmp = grid;
    grid = scratch;
    scratch = tmp;

    generation += 1;
    return generation;
}

/// Return a pointer to the grid buffer so JS can read it directly
/// from WASM linear memory.
export fn get_grid_ptr() [*]u32 {
    return grid.ptr;
}

export fn get_width() u32 {
    return width;
}

export fn get_height() u32 {
    return height;
}

export fn get_generation() u32 {
    return generation;
}

/// Manually set a single cell. `alive`: 1 = alive, 0 = dead.
export fn set_cell(x: u32, y: u32, alive: u8) void {
    if (x >= width or y >= height) return;
    const idx = @as(usize, y) * @as(usize, width) + @as(usize, x);
    if (alive != 0) {
        grid[idx] = packCell(true, 0, 0, FLAG_JUST_BORN);
    } else {
        grid[idx] = packCell(false, 0, 1, FLAG_JUST_DIED);
    }
}

/// Reset every cell to dead, zero the generation counter.
export fn reset() void {
    @memset(grid, 0);
    @memset(scratch, 0);
    generation = 0;
}

/// Return the number of currently alive cells.
export fn get_cell_count() u32 {
    var count: u32 = 0;
    for (grid) |cell| {
        if (isAlive(cell)) count += 1;
    }
    return count;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/// Count the eight Moore-neighbourhood neighbours with toroidal wrapping.
inline fn countNeighbours(x: usize, y: usize, w: u32, h: u32) u8 {
    const wu: usize = @as(usize, w);
    const hu: usize = @as(usize, h);

    var count: u8 = 0;

    // Offsets: -1, 0, +1 in both axes (skip 0,0).
    const deltas = [_]usize{ wu - 1, 0, 1 }; // for x: left, center, right (mod w)
    const drows = [_]usize{ hu - 1, 0, 1 }; // for y: up, center, down   (mod h)

    for (drows) |dy| {
        const ny = (y + dy) % hu;
        for (deltas) |dx| {
            if (dy == 0 and dx == 0) continue;
            const nx = (x + dx) % wu;
            if (isAlive(grid[ny * wu + nx])) count += 1;
        }
    }

    return count;
}

/// Free both grid buffers if they have been allocated.
fn freeGrids() void {
    if (grid.len > 0) {
        allocator.free(grid);
        grid = &.{};
    }
    if (scratch.len > 0) {
        allocator.free(scratch);
        scratch = &.{};
    }
}
