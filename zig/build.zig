const std = @import("std");

pub fn build(b: *std.Build) void {
    // Target wasm32-freestanding for browser execution.
    const target = b.resolveTargetQuery(.{
        .cpu_arch = .wasm32,
        .os_tag = .freestanding,
    });

    // Allow override but default to ReleaseFast — smallest, fastest WASM.
    const optimize = b.standardOptimizeOption(.{});

    const exe = b.addExecutable(.{
        .name = "gol-engine",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });

    // WASM-specific settings:
    // - No _start entry point (we export functions instead).
    // - rdynamic so `export fn` symbols survive stripping.
    exe.entry = .disabled;
    exe.rdynamic = true;

    // Install to zig-out/bin/gol-engine.wasm
    b.installArtifact(exe);
}
