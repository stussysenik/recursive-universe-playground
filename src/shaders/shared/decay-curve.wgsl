// ─── The Decay of Color: 7-Stop Amber Ramp ─────────────────────────
// Shared decay color function used by all 4 visual modes.
// Maps cell age → color through hot/prime/copper/rust/brown/ash/void.

fn decay_color(age: u32, is_alive: bool, death_frames: u32) -> vec4<f32> {
  if (!is_alive) {
    // Dead cells: fade out over ~60 frames from ash color
    let fade = 1.0 - clamp(f32(death_frames) / 60.0, 0.0, 1.0);
    let ash = vec3(0.227, 0.125, 0.031); // #3a2008
    return vec4(ash * fade, fade * 0.5);
  }

  // Normalize age to 0..1 over 300 generations
  let t = clamp(f32(age) / 300.0, 0.0, 1.0);

  // 7-stop amber decay ramp
  let hot    = vec3(1.000, 0.722, 0.408);  // #ffb868 — newborn
  let prime  = vec3(1.000, 0.549, 0.157);  // #ff8c28 — prime
  let copper = vec3(0.878, 0.439, 0.125);  // #e07020
  let rust   = vec3(0.753, 0.345, 0.094);  // #c05818
  let brown  = vec3(0.541, 0.290, 0.063);  // #8a4a10
  let ash    = vec3(0.227, 0.125, 0.031);  // #3a2008
  let void_c = vec3(0.020, 0.012, 0.008);  // #050302

  // Piecewise smoothstep interpolation through stops
  var color: vec3<f32>;
  if (t < 0.033) {
    let s = t / 0.033;
    color = mix(hot, prime, s * s * (3.0 - 2.0 * s));
  } else if (t < 0.1) {
    let s = (t - 0.033) / 0.067;
    color = mix(prime, copper, s * s * (3.0 - 2.0 * s));
  } else if (t < 0.2) {
    let s = (t - 0.1) / 0.1;
    color = mix(copper, rust, s * s * (3.0 - 2.0 * s));
  } else if (t < 0.4) {
    let s = (t - 0.2) / 0.2;
    color = mix(rust, brown, s * s * (3.0 - 2.0 * s));
  } else if (t < 0.667) {
    let s = (t - 0.4) / 0.267;
    color = mix(brown, ash, s * s * (3.0 - 2.0 * s));
  } else {
    let s = (t - 0.667) / 0.333;
    color = mix(ash, void_c, s * s * (3.0 - 2.0 * s));
  }

  // Opacity gently decreases with age
  let opacity = mix(1.0, 0.3, t * t);

  return vec4(color, opacity);
}

// Unpack cell state from packed u32
fn cell_alive(cell: u32) -> bool {
  return (cell & 1u) == 1u;
}

fn cell_age(cell: u32) -> u32 {
  return (cell >> 1u) & 0x7FFFu;
}

fn cell_death_age(cell: u32) -> u32 {
  return (cell >> 16u) & 0xFFu;
}

fn cell_just_born(cell: u32) -> bool {
  return (cell & (1u << 24u)) != 0u;
}
