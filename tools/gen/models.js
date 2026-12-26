// Procedural voxel models. Every model is one glTF in assets/models/<id>.gltf.
// Conventions (must match the Lua side):
//   beams      unit length along x (-0.5..0.5); the game scales x by the beam length
//   decks      thickness 0.3 (2 * DECK_HALF), width along z 2.6
//   trusses    two parallel members at z = +-1.38 (both sides of the deck)
//   vehicles   origin = physics body center, wheels are separate models
//   terrain    unit cubes / slabs, tinted per theme at runtime (base colors are near white)
const { Mesh } = require("./mesh");
const { COLORS } = require("./palette");
const { voxelsToMesh } = require("../vox/gltf");

const M = {};
const T = 0.15; // DECK_HALF
const DZ = 1.3; // deck half width
const TZ = 1.38; // truss member z (outside the deck so vehicles never clip them)

// ------------------------------------------------------------------ voxel authoring
// The detailed models are written straight on their voxel grid: a voxel is filled when its centre
// lies inside a primitive, and tools/vox/pipeline.js takes the grid as is (mesh.volume) instead of
// re-voxelising the mesh, so edges stay crisp and the outer box is exactly the one given here.
// `c` = palette name, null (carve) or function(x, y, z) returning either (undefined = keep).
const COLOR_NAMES = Object.keys(COLORS);
const E = 1e-6;

class Grid {
  // cell = voxel size (number or [x, y, z]); min / max = outer box of the model in metres
  constructor(cell, min, max) {
    const size = Array.isArray(cell) ? cell : [cell, cell, cell];
    this.origin = min.slice();
    this.dims = size.map((s, k) => Math.max(1, Math.round((max[k] - min[k]) / s)));
    this.step = this.dims.map((n, k) => (max[k] - min[k]) / n);
    this.data = new Int16Array(this.dims[0] * this.dims[1] * this.dims[2]).fill(-1);
  }

  center(i, k) {
    return this.origin[k] + (i + 0.5) * this.step[k];
  }

  // index range of the voxels whose centres lie in [a, b]; never empty, so thin details survive
  range(a, b, k) {
    const o = this.origin[k], s = this.step[k], n = this.dims[k];
    let i0 = Math.ceil((a - o) / s - 0.5 - E), i1 = Math.floor((b - o) / s - 0.5 + E);
    if (i1 < i0) i0 = i1 = Math.floor(((a + b) / 2 - o) / s);
    return [Math.max(0, i0), Math.min(n - 1, i1)];
  }

  set(i, j, k, color) {
    const [nx, ny, nz] = this.dims;
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return this;
    let v = -1;
    if (color !== null) {
      v = COLOR_NAMES.indexOf(color);
      if (v < 0) throw new Error("unknown color " + color);
    }
    this.data[i + nx * (j + ny * k)] = v;
    return this;
  }

  has(i, j, k) {
    const [nx, ny, nz] = this.dims;
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && this.data[i + nx * (j + ny * k)] >= 0;
  }

  box(x0, y0, z0, x1, y1, z1, c, onlyFilled) {
    const ri = this.range(x0, x1, 0), rj = this.range(y0, y1, 1), rk = this.range(z0, z1, 2);
    for (let k = rk[0]; k <= rk[1]; k++) {
      for (let j = rj[0]; j <= rj[1]; j++) {
        for (let i = ri[0]; i <= ri[1]; i++) {
          if (onlyFilled && !this.has(i, j, k)) continue;
          const v = typeof c === "function" ? c(this.center(i, 0), this.center(j, 1), this.center(k, 2)) : c;
          if (v !== undefined) this.set(i, j, k, v);
        }
      }
    }
    return this;
  }

  // recolour (never adds voxels)
  paint(x0, y0, z0, x1, y1, z1, c) {
    return this.box(x0, y0, z0, x1, y1, z1, c, true);
  }

  // polygon in the xy plane, extruded from z0 to z1
  poly(pts, z0, z1, c) {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const inside = (x, y) => {
      let hit = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i], b = pts[j];
        if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
      }
      return hit;
    };
    return this.box(Math.min(...xs), Math.min(...ys), z0, Math.max(...xs), Math.max(...ys), z1,
      (x, y, z) => (inside(x, y) ? (typeof c === "function" ? c(x, y, z) : c) : undefined));
  }

  // thick segment in the xy plane (limbs, forks, braces)
  line(ax, ay, bx, by, w, z0, z1, c) {
    const h = w / 2, dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
    return this.box(Math.min(ax, bx) - h, Math.min(ay, by) - h, z0, Math.max(ax, bx) + h, Math.max(ay, by) + h, z1, (x, y, z) => {
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
      if (Math.hypot(x - ax - dx * t, y - ay - dy * t) > h + E) return undefined;
      return typeof c === "function" ? c(x, y, z) : c;
    });
  }

  ball(cx, cy, cz, rx, ry, rz, c) {
    return this.box(cx - rx, cy - ry, cz - rz, cx + rx, cy + ry, cz + rz, (x, y, z) => {
      if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2 > 1.02) return undefined;
      return typeof c === "function" ? c(x, y, z) : c;
    });
  }

  // box with its 12 edges taken off (one voxel): reads as a rounded clump
  rbox(x0, y0, z0, x1, y1, z1, c) {
    const r = [this.range(x0, x1, 0), this.range(y0, y1, 1), this.range(z0, z1, 2)];
    for (let k = r[2][0]; k <= r[2][1]; k++) {
      for (let j = r[1][0]; j <= r[1][1]; j++) {
        for (let i = r[0][0]; i <= r[0][1]; i++) {
          const edges = [i, j, k].filter((v, a) => v === r[a][0] || v === r[a][1]).length;
          if (edges >= 2) continue;
          const v = typeof c === "function" ? c(this.center(i, 0), this.center(j, 1), this.center(k, 2)) : c;
          if (v !== undefined) this.set(i, j, k, v);
        }
      }
    }
    return this;
  }

  // ASCII art in xy, top row first, in the z layer k (keys: char -> palette name)
  art(rows, k, keys) {
    rows.forEach((row, r) => {
      for (let i = 0; i < row.length; i++) if (keys[row[i]]) this.set(i, rows.length - 1 - r, k, keys[row[i]]);
    });
    return this;
  }

  mesh() {
    const volume = { dims: this.dims, step: this.step, cell: this.step[0], origin: this.origin, grid: this.data };
    const m = voxelsToMesh(volume);
    m.volume = volume;
    return m;
  }
}

// z range of a mirrored part: side(s, a, b) = [s*a, s*b] in ascending order
const side = (s, a, b) => (s > 0 ? [a, b] : [-b, -a]);
// deterministic 0..1 noise for irregular edges and speckles
const noise = (x, y, z) => {
  const v = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return v - Math.floor(v);
};

// ------------------------------------------------------------------ helpers
function deck(top, side, under, opts) {
  opts = opts || {};
  const m = new Mesh();
  const w = opts.w || DZ;
  m.boxMM(-0.5, -T, -w, 0.5, T, w, { top, side, front: side, back: side, bottom: under || side });
  // side fascia panel
  m.boxMM(-0.5, -T + 0.02, -w - 0.02, 0.5, T - 0.02, -w, side);
  m.boxMM(-0.5, -T + 0.02, w, 0.5, T - 0.02, w + 0.02, side);
  // two main girders under the slab
  for (const z of [-w + 0.22, w - 0.22]) {
    m.boxMM(-0.5, -T - 0.18, z - 0.07, 0.5, -T, z + 0.07, under || side);
  }
  // cross braces
  for (const x of [-0.37, 0, 0.37]) {
    m.boxMM(x - 0.05, -T - 0.16, -w + 0.3, x + 0.05, -T - 0.02, w - 0.3, under || side);
  }
  return m;
}

function endPlates(m, mat, halfY) {
  halfY = halfY || 0.16;
  for (const s of [1, -1]) {
    const x0 = s > 0 ? 0.46 : -0.5, x1 = s > 0 ? 0.5 : -0.46;
    m.boxMM(x0, -halfY, -1.18, x1, halfY, 1.18, mat);
    for (const z of [-0.72, 0.72]) {
      const zx = z - 0.035, zz = z + 0.035;
      m.boxMM(s > 0 ? 0.5 : -0.5, -0.05, zx, s > 0 ? 0.505 : -0.505, 0.03, zz, "bolt_lt");
    }
  }
}

function pair(fn) {
  const m = new Mesh();
  fn(m, TZ);
  fn(m, -TZ);
  return m;
}

// ------------------------------------------------------------------ beams
M.beam_road = () => {
  const m = deck("asphalt", "asphalt_dk");
  // worn wheel tracks
  for (const z of [-0.66, 0.66]) m.boxMM(-0.5, T, z - 0.26, 0.5, T + 0.006, z + 0.26, "asphalt_lt");
  // one centre dash per metre (the model repeats along the whole span)
  m.boxMM(-0.3, T + 0.008, -0.055, 0.06, T + 0.02, 0.055, "lane");
  // two short edge dashes
  for (const z of [-0.97, 0.97]) {
    m.boxMM(-0.3, T + 0.007, z - 0.035, 0.02, T + 0.018, z + 0.035, "lane_w");
  }
  // curbs: white base with red stripes and a raised outer lip
  for (const s of [1, -1]) {
    const za = s > 0 ? DZ : -DZ, zb = s > 0 ? DZ - 0.19 : -DZ + 0.19;
    const z0 = Math.min(za, zb), z1 = Math.max(za, zb);
    m.boxMM(-0.5, T, z0, 0.5, T + 0.095, z1, "curb");
    for (let i = 1; i < 2; i++) {
      m.boxMM(-0.5 + i * 0.5, T + 0.095, z0, -0.5 + (i + 1) * 0.5, T + 0.1, z1, "curb_red");
    }
    for (const x of [-0.38, 0.38]) {
      m.boxMM(x - 0.03, T + 0.1, s > 0 ? DZ - 0.14 : -DZ + 0.055, x + 0.03, T + 0.125, s > 0 ? DZ - 0.055 : -DZ + 0.14, "reflect");
    }
  }
  endPlates(m, "steel_dk", 0.2);
  return m;
};

M.beam_steel_road = () => {
  const m = deck("steelroad", "steelroad_dk");
  // plate seams
  for (const x of [-0.25, 0, 0.25]) {
    m.boxMM(x - 0.012, T + 0.002, -DZ, x + 0.012, T + 0.012, DZ, "steelroad_dk");
  }
  // diamond anti-slip studs
  for (let i = 0; i < 4; i++) {
    for (let k = 0; k < 4; k++) {
      const x = -0.36 + i * 0.24, z = -0.76 + k * 0.5 + (i % 2) * 0.12;
      m.boxMM(x - 0.035, T + 0.012, z - 0.035, x + 0.035, T + 0.03, z + 0.035, "steelroad_lt");
    }
  }
  // guard rails
  for (const s of [1, -1]) {
    const z = s * (DZ - 0.08);
    m.boxMM(-0.5, T, z - 0.03, 0.5, T + 0.3, z + 0.03, "steelroad_dk");
    for (const x of [-0.42, 0, 0.42]) {
      m.boxMM(x - 0.035, T, z - 0.06, x + 0.035, T + 0.36, z + 0.06, "steelroad_dk");
      m.boxMM(x - 0.045, T + 0.34, z - 0.07, x + 0.045, T + 0.38, z + 0.07, "steelroad_lt");
    }
  }
  endPlates(m, "steelroad_dk", 0.2);
  return m;
};

M.beam_boost = () => {
  const m = deck("boost_dk", "boost_dk");
  // glowing surface plates
  m.boxMM(-0.48, T, -DZ + 0.12, 0.48, T + 0.025, DZ - 0.12, "boost");
  for (const z of [-0.62, 0.62]) m.boxMM(-0.48, T + 0.025, z - 0.16, 0.48, T + 0.035, z + 0.16, "boost_lt");
  // three forward chevrons
  for (const x of [-0.3, 0.02, 0.34]) {
    const pts = [
      [x - 0.16, -0.66], [x - 0.02, -0.66], [x + 0.2, 0],
      [x - 0.02, 0.66], [x - 0.16, 0.66], [x + 0.04, 0],
    ];
    m.prismY(pts, T + 0.03, T + 0.06, { top: "boost_arrow", side: "boost_dk", bottom: "boost_dk" });
  }
  // hazard side rails
  for (const s of [1, -1]) {
    const z0 = s > 0 ? DZ - 0.14 : -DZ, z1 = s > 0 ? DZ : -DZ + 0.14;
    for (let i = 0; i < 4; i++) {
      const x = -0.5 + i * 0.25;
      m.boxMM(x, T + 0.02, z0, x + 0.125, T + 0.12, z1, "boost_arrow");
      m.boxMM(x + 0.125, T + 0.02, z0, x + 0.25, T + 0.12, z1, "hazard");
    }
  }
  return m;
};

M.beam_bounce = () => {
  const m = deck("bounce_dk", "bounce_dk");
  // cushion (low enough that the wheels only sink a little into it)
  m.bevelBox(0, T + 0.045, 0, 0.96, 0.14, 2.46, 0.028, {
    top: "bounce_lt", side: "bounce", bottom: "bounce_dk", layer: "bounce_dk",
  });
  for (const x of [-0.3, -0.1, 0.1, 0.3]) {
    m.boxMM(x - 0.035, T + 0.105, -1.15, x + 0.035, T + 0.115, 1.15, "white");
  }
  // springs underneath
  for (const x of [-0.32, 0, 0.32]) {
    for (const s of [1, -1]) {
      const z = s * (DZ - 0.22);
      for (let i = 0; i < 4; i++) {
        m.boxMM(x - 0.07, -T - 0.07 - i * 0.075, z - 0.07, x + 0.07, -T - i * 0.075, z + 0.07, i % 2 ? "spring_dk" : "spring");
      }
      m.boxMM(x - 0.1, -T - 0.34, z - 0.1, x + 0.1, -T - 0.29, z + 0.1, "steel_dk");
    }
  }
  return m;
};

M.beam_wood = () => pair((m, z) => {
  m.bevelBox(0, 0, z, 1.0, 0.28, 0.28, 0.035, {
    top: "wood_lt", side: "wood", front: "wood", back: "wood", bottom: "wood_dk", layer: "wood_dk",
  });
  // grain
  for (const y of [-0.065, 0.015]) m.boxMM(-0.36, y, z + 0.14, 0.36, y + 0.012, z + 0.142, "wood_grain");
  // iron end bands + bolts
  for (const s of [1, -1]) {
    const x0 = s > 0 ? 0.42 : -0.5, x1 = s > 0 ? 0.5 : -0.42;
    m.boxMM(x0, -0.15, z - 0.15, x1, 0.15, z + 0.15, "bolt_dk");
    for (const y of [-0.08, 0.08]) {
      m.boxMM(s > 0 ? 0.5 : -0.505, y - 0.028, z - 0.028, s > 0 ? 0.505 : -0.5, y + 0.028, z + 0.028, "bolt_lt");
    }
  }
});

M.beam_steel = () => pair((m, z) => {
  m.boxMM(-0.5, 0.095, z - 0.13, 0.5, 0.17, z + 0.13, { top: "steel_lt", side: "steel" });
  m.boxMM(-0.5, -0.17, z - 0.13, 0.5, -0.095, z + 0.13, { top: "steel", side: "steel_dk" });
  m.boxMM(-0.5, -0.095, z - 0.045, 0.5, 0.095, z + 0.045, "steel_dk");
  // rivets on the web
  for (const x of [-0.36, -0.12, 0.12, 0.36]) {
    m.boxMM(x - 0.022, -0.022, z + 0.045, x + 0.022, 0.022, z + 0.062, "rivet");
  }
  // end plates
  for (const s of [1, -1]) {
    const x0 = s > 0 ? 0.455 : -0.5, x1 = s > 0 ? 0.5 : -0.455;
    m.boxMM(x0, -0.18, z - 0.15, x1, 0.18, z + 0.15, "steel_dk");
  }
});

M.beam_rope = () => pair((m, z) => {
  m.boxMM(-0.5, -0.045, z - 0.045, 0.5, 0.045, z + 0.045, { top: "rope_lt", side: "rope", front: "rope", back: "rope_dk" });
  // braided wraps
  for (let i = 0; i < 7; i++) {
    const x = -0.38 + i * 0.126;
    m.boxRotZ(x, 0, z, 0.13, 0.105, 0.105, i % 2 ? 0.32 : -0.32, "rope_dk");
  }
  // thimbles and end knots
  for (const s of [1, -1]) {
    const x0 = s > 0 ? 0.4 : -0.5, x1 = s > 0 ? 0.5 : -0.4;
    m.boxMM(x0, -0.12, z - 0.12, x1, 0.12, z + 0.12, "bolt_dk");
    m.boxMM(s > 0 ? 0.5 : -0.51, -0.028, z - 0.028, s > 0 ? 0.51 : -0.5, 0.028, z + 0.028, "bolt_lt");
  }
});

M.beam_cable = () => pair((m, z) => {
  // three bright strands wrapped into one cable
  m.boxMM(-0.5, -0.02, z - 0.06, 0.5, 0.02, z + 0.06, { top: "cable_lt", side: "cable", front: "cable", back: "cable_dk" });
  m.boxMM(-0.5, 0.02, z - 0.03, 0.5, 0.06, z + 0.015, "cable");
  m.boxMM(-0.5, -0.06, z - 0.015, 0.5, -0.02, z + 0.03, "cable_dk");
  // clamps
  for (const x of [-0.3, 0, 0.3]) {
    m.boxMM(x - 0.025, -0.085, z - 0.085, x + 0.025, 0.085, z + 0.085, "bolt_dk");
    m.boxMM(x - 0.012, -0.028, z + 0.085, x + 0.012, 0.028, z + 0.095, "bolt_lt");
  }
  for (const s of [1, -1]) {
    m.boxMM(s > 0 ? 0.42 : -0.5, -0.1, z - 0.1, s > 0 ? 0.5 : -0.42, 0.1, z + 0.1, "bolt_dk");
  }
});

// ------------------------------------------------------------------ joints
M.node_joint = () => {
  const m = new Mesh();
  m.boxMM(-0.055, -0.055, -1.46, 0.055, 0.055, 1.46, "bolt_dk");
  for (const s of [1, -1]) {
    const z = s * TZ;
    m.cylinder(0, 0, 0.19, z - 0.1, z + 0.1, 8, { cap: "bolt", side: "bolt_dk" });
    m.cylinder(0, 0, 0.125, z + s * 0.1, z + s * 0.13, 8, { cap: "bolt_lt", side: "bolt" });
    m.cylinder(0, 0, 0.06, z + s * 0.13, z + s * 0.17, 6, { cap: "chrome", side: "chrome_dk" });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const x = Math.cos(a) * 0.135, y = Math.sin(a) * 0.135;
      m.boxMM(x - 0.022, y - 0.022, z + s * 0.1, x + 0.022, y + 0.022, z + s * 0.135, "bolt_dk");
    }
  }
  return m;
};

M.node_anchor = () => {
  const m = new Mesh();
  m.boxMM(-0.07, -0.07, -1.48, 0.07, 0.07, 1.48, "anchor_dk");
  for (const s of [1, -1]) {
    const z = s * TZ;
    // red mounting plate with four corner bolts
    m.bevelBox(0, 0, z, 0.56, 0.56, 0.24, 0.05, {
      top: "anchor_lt", side: "anchor", front: "anchor", back: "anchor_dk", bottom: "anchor_dk", layer: "anchor_dk",
    });
    for (const dx of [-0.19, 0.19]) {
      for (const dy of [-0.19, 0.19]) {
        m.boxMM(dx - 0.04, dy - 0.04, z + s * 0.12, dx + 0.04, dy + 0.04, z + s * 0.15, "bolt_dk");
      }
    }
    // a big round pin, the same family as node_joint but heavier
    m.cylinder(0, 0, 0.2, z + s * 0.1, z + s * 0.15, 10, { cap: "anchor_dk", side: "anchor_dk" });
    m.cylinder(0, 0, 0.14, z + s * 0.15, z + s * 0.19, 10, { cap: "bolt", side: "bolt_dk" });
    m.cylinder(0, 0, 0.065, z + s * 0.19, z + s * 0.22, 8, { cap: "chrome", side: "chrome_dk" });
  }
  return m;
};

// ------------------------------------------------------------------ vehicles
// Painted panels use the three paint tones of the vehicle (moto / car / truck, _lt, _dk):
// tools/vox/pipeline.js moves them to <id>_paint. Everything else keeps its own colour.
M.veh_moto = () => {
  const g = new Grid(0.045, [-0.82, -0.36, -0.36], [0.84, 0.96, 0.36]);
  // engine block with cooling fins
  g.box(-0.2, -0.34, -0.14, 0.2, -0.02, 0.14, "grille");
  for (const y of [-0.25, -0.16]) g.box(-0.16, y, -0.18, 0.18, y + 0.035, 0.18, "chrome_dk");
  g.ball(-0.02, -0.19, 0, 0.1, 0.1, 0.2, "chrome");
  for (const s of [1, -1]) {
    // swingarm and fork
    g.line(-0.62, -0.34, -0.14, -0.13, 0.08, ...side(s, 0.1, 0.14), "chrome_dk");
    g.line(0.64, -0.34, 0.4, 0.38, 0.07, ...side(s, 0.09, 0.14), "chrome");
  }
  // exhaust with a fat muffler on the camera side
  g.line(0.14, -0.28, -0.5, -0.25, 0.06, 0.15, 0.22, "chrome_dk");
  g.line(-0.42, -0.23, -0.72, -0.19, 0.1, 0.14, 0.23, "chrome");
  g.box(-0.77, -0.23, 0.14, -0.73, -0.14, 0.23, "black");
  // frame, tank, tail (painted)
  g.line(-0.34, 0.1, 0.3, 0.06, 0.09, -0.09, 0.09, "moto_dk");
  g.poly([[-0.1, 0.02], [0.34, 0.03], [0.38, 0.24], [0.2, 0.36], [-0.04, 0.28]], -0.18, 0.18,
    (x, y) => (y > 0.27 ? "moto_lt" : y < 0.08 ? "moto_dk" : "moto"));
  g.paint(0.02, 0.2, 0.14, 0.26, 0.24, 0.18, "moto_lt");
  g.poly([[-0.76, 0.18], [-0.3, 0.06], [-0.1, 0.14], [-0.12, 0.24], [-0.72, 0.3]], -0.14, 0.14,
    (x, y) => (y > 0.22 ? "moto_lt" : "moto"));
  g.box(-0.5, 0.23, -0.14, -0.08, 0.31, 0.14, "black"); // seat
  g.box(-0.82, 0.18, -0.09, -0.74, 0.28, 0.09, "tail");
  // fenders that follow the wheels (wheel radius 0.39)
  for (const [wx, a0, a1] of [[-0.62, 55, 145], [0.64, 40, 125]]) {
    g.box(wx - 0.5, -0.34, -0.09, wx + 0.5, 0.2, 0.09, (x, y) => {
      const d = Math.hypot(x - wx, y + 0.34), a = (Math.atan2(y + 0.34, x - wx) * 180) / Math.PI;
      return d >= 0.41 && d <= 0.47 && a >= a0 && a <= a1 ? "moto" : undefined;
    });
  }
  // headlight nacelle, handlebar, mirrors
  g.rbox(0.44, 0.22, -0.11, 0.62, 0.42, 0.11, "moto");
  g.box(0.59, 0.27, -0.07, 0.63, 0.37, 0.07, "light");
  g.box(0.36, 0.4, -0.36, 0.45, 0.47, 0.36, "black");
  for (const s of [1, -1]) {
    g.line(0.45, 0.45, 0.52, 0.56, 0.045, ...side(s, 0.27, 0.32), "chrome_dk");
    const z = side(s, 0.27, 0.34);
    g.box(0.5, 0.55, z[0], 0.54, 0.59, z[1], "chrome");
  }
  // rider: boots, legs, leaning torso, arms, gloves
  for (const s of [1, -1]) {
    g.line(-0.32, 0.36, 0.1, 0.23, 0.16, ...side(s, 0.09, 0.24), "rider_dk");
    g.line(0.1, 0.22, 0.0, -0.12, 0.13, ...side(s, 0.18, 0.27), "rider_dk");
    g.poly([[-0.06, -0.21], [0.17, -0.21], [0.17, -0.15], [0.04, -0.08], [-0.06, -0.09]], ...side(s, 0.18, 0.27), "black");
  }
  g.line(-0.26, 0.44, 0.02, 0.64, 0.27, -0.18, 0.18, (x, y) => (y > 0.68 ? "rider_lt" : "rider"));
  g.line(-0.24, 0.45, -0.02, 0.6, 0.08, -0.18, 0.18, "white");
  g.line(-0.3, 0.36, -0.22, 0.38, 0.1, -0.17, 0.17, "black"); // belt
  for (const s of [1, -1]) {
    g.line(0.0, 0.66, 0.18, 0.5, 0.11, ...side(s, 0.18, 0.27), "rider_lt");
    g.line(0.18, 0.5, 0.38, 0.47, 0.09, ...side(s, 0.18, 0.27), "rider");
    const z = side(s, 0.18, 0.31);
    g.box(0.36, 0.42, z[0], 0.46, 0.5, z[1], "black");
  }
  g.box(-0.02, 0.66, -0.07, 0.12, 0.72, 0.07, "skin"); // neck
  // helmet with a dark visor and a shine
  g.ball(0.1, 0.82, 0, 0.18, 0.15, 0.17, (x, y) => (y < 0.73 ? "helmet_dk" : "helmet"));
  g.paint(0.13, 0.77, -0.17, 0.3, 0.86, 0.17, "black");
  g.paint(0.22, 0.82, -0.05, 0.3, 0.86, 0.17, "glass");
  g.paint(-0.1, 0.92, -0.04, 0.22, 0.97, 0.04, "flower_r");
  return g.mesh();
};

M.veh_car = () => {
  const g = new Grid(0.06, [-1.38, -0.33, -0.965], [1.36, 0.87, 0.965]);
  // lower body with rounded nose and tail (painted)
  g.poly([[-1.33, -0.21], [1.31, -0.21], [1.31, 0.15], [1.18, 0.27], [0.5, 0.33], [-1.2, 0.27], [-1.33, 0.18]], -0.9, 0.9,
    (x, y) => (y < -0.14 ? "car_dk" : "car"));
  g.paint(0.55, 0.22, -0.6, 1.3, 0.36, 0.6, "car_lt"); // bonnet shine
  for (const s of [1, -1]) {
    const z = side(s, 0.84, 0.9);
    g.paint(-1.33, 0.09, z[0], 1.31, 0.14, z[1], "car_lt"); // shoulder line
  }
  // greenhouse: glass with painted pillars
  g.poly([[-0.88, 0.3], [0.62, 0.3], [0.3, 0.75], [-0.68, 0.75]], -0.8, 0.8, "glass");
  for (const s of [1, -1]) {
    const z = side(s, 0.72, 0.8);
    g.line(0.59, 0.31, 0.29, 0.73, 0.08, ...z, "car");
    g.line(-0.85, 0.31, -0.68, 0.73, 0.14, ...z, "car");
    g.box(-0.15, 0.3, z[0], -0.04, 0.75, z[1], "car");
    g.line(0.18, 0.68, 0.36, 0.42, 0.06, ...z, "glass_lt"); // highlights
    g.line(-0.42, 0.68, -0.27, 0.46, 0.06, ...z, "glass_lt");
  }
  g.paint(0.2, 0.34, -0.55, 0.7, 0.7, -0.3, "glass_lt");
  // roof and rails
  g.box(-0.72, 0.72, -0.82, 0.32, 0.8, 0.82, (x, y) => (y > 0.75 ? "car_lt" : "car"));
  for (const s of [1, -1]) {
    const z = side(s, 0.5, 0.56);
    g.box(-0.6, 0.84, z[0], 0.2, 0.86, z[1], "grille");
  }
  for (const x of [-0.45, 0.06]) g.box(x - 0.02, 0.84, -0.5, x + 0.02, 0.86, 0.5, "grille");
  // wheel arches with dark flares
  for (const wx of [-0.95, 0.98]) {
    for (const s of [1, -1]) {
      const d = (x, y) => Math.hypot(x - wx, y + 0.42);
      const cut = side(s, 0.7, 0.9), trim = side(s, 0.84, 0.965);
      g.box(wx - 0.62, -0.33, cut[0], wx + 0.62, 0.2, cut[1], (x, y) => (d(x, y) < 0.5 ? null : undefined));
      g.box(wx - 0.64, -0.33, trim[0], wx + 0.64, 0.2, trim[1],
        (x, y) => (d(x, y) >= 0.5 && d(x, y) < 0.58 ? "grille" : undefined));
    }
  }
  // side skirts
  for (const s of [1, -1]) {
    const z = side(s, 0.8, 0.9);
    g.box(-0.36, -0.33, z[0], 0.4, -0.2, z[1], "grille");
  }
  // bumpers, grille, plate, exhaust
  g.box(1.24, -0.27, -0.9, 1.36, -0.1, 0.9, "grille");
  g.box(-1.38, -0.27, -0.9, -1.24, -0.1, 0.9, "grille");
  g.paint(1.2, -0.08, -0.4, 1.36, 0.1, 0.4, (x, y) => (y > -0.02 && y < 0.04 ? "chrome" : "black"));
  g.box(1.32, -0.24, -0.24, 1.36, -0.14, 0.24, "white");
  g.box(-1.38, -0.22, -0.24, -1.34, -0.12, 0.24, "white");
  g.box(-1.38, -0.33, 0.36, -1.26, -0.27, 0.48, "chrome");
  // lights wrap around the corners so they read from the side
  for (const s of [1, -1]) {
    const z = side(s, 0.48, 0.9), amber = side(s, 0.84, 0.9);
    g.paint(1.13, 0.0, z[0], 1.36, 0.15, z[1], "light");
    g.paint(-1.38, 0.0, z[0], -1.2, 0.2, z[1], "tail");
    g.paint(1.16, -0.08, amber[0], 1.3, -0.02, amber[1], "boost");
  }
  for (const s of [1, -1]) {
    const skin = side(s, 0.84, 0.9), out = side(s, 0.9, 0.965);
    for (const x of [-0.38, 0.44]) g.paint(x - 0.02, -0.18, skin[0], x + 0.02, 0.3, skin[1], "car_dk"); // door seams
    g.box(-0.24, 0.14, out[0], -0.1, 0.18, out[1], "chrome"); // handle
    // mirror
    g.box(0.46, 0.3, out[0], 0.58, 0.44, out[1], "car");
    g.box(0.46, 0.33, out[0], 0.48, 0.4, out[1], "glass_dk");
  }
  return g.mesh();
};

M.veh_truck = () => {
  const g = new Grid(0.065, [-2.16, -0.62, -1.11], [2.2, 1.44, 1.11]);
  // chassis
  g.box(-2.08, -0.5, -0.82, 2.08, -0.36, 0.82, "black");
  // cargo box: light edges, ribs, reflective strip, rear doors
  g.box(-2.1, -0.36, -1.04, 0.76, 1.02, 1.04, (x, y) => (y > 0.94 ? "cargo_lt" : y < -0.28 ? "cargo_dk" : "cargo"));
  for (const s of [1, -1]) {
    const skin = side(s, 0.98, 1.04), out = side(s, 1.04, 1.11);
    for (const x of [-2.05, -1.5, -0.95, -0.4, 0.15, 0.71]) g.box(x - 0.03, -0.3, out[0], x + 0.03, 0.96, out[1], "cargo_lt");
    g.paint(-2.1, -0.02, skin[0], 0.76, 0.09, skin[1], (x) => (Math.floor((x + 3) / 0.26) % 2 ? "white" : "tail"));
  }
  for (const s of [1, -1]) {
    const z = side(s, 0.98, 1.04);
    g.poly([[-1.36, 0.3], [-0.78, 0.3], [-0.78, 0.18], [-0.5, 0.46], [-0.78, 0.74], [-0.78, 0.62], [-1.36, 0.62]], z[0], z[1], "white");
  }
  g.paint(-2.16, -0.36, -0.03, -2.04, 1.02, 0.03, "cargo_dk");
  for (const z of [-0.18, 0.18]) g.box(-2.16, 0.0, z - 0.04, -2.1, 0.6, z + 0.04, "chrome_dk");
  for (const s of [1, -1]) {
    const z = side(s, 0.7, 0.96);
    g.box(-2.16, -0.3, z[0], -2.1, -0.16, z[1], "tail");
  }
  // cab (painted)
  g.box(0.9, -0.42, -1.0, 2.08, 0.36, 1.0, (x, y) => (y < -0.29 ? "truck_dk" : "truck"));
  g.poly([[0.9, 0.36], [2.08, 0.36], [1.93, 0.98], [0.9, 0.98]], -1.0, 1.0, "truck");
  g.box(0.9, 0.98, -0.96, 1.92, 1.06, 0.96, "truck_lt");
  for (const z of [-0.72, -0.36, 0, 0.36, 0.72]) g.box(1.86, 0.92, z - 0.05, 1.98, 1.02, z + 0.05, "boost_arrow");
  // windscreen (follows the rake) and side windows
  g.paint(1.78, 0.46, -0.86, 2.1, 0.88, 0.86, "glass");
  g.paint(1.78, 0.6, 0.3, 2.1, 0.88, 0.6, "glass_lt");
  for (const s of [1, -1]) {
    const skin = side(s, 0.94, 1.0), out = side(s, 1.0, 1.11), handle = side(s, 1.0, 1.05), mirror = side(s, 1.05, 1.11);
    g.paint(1.16, 0.44, skin[0], 1.84, 0.88, skin[1], "glass");
    g.line(1.32, 0.52, 1.52, 0.82, 0.09, ...skin, "glass_lt");
    g.paint(1.04, -0.14, skin[0], 1.09, 0.92, skin[1], "truck_dk"); // door seams
    g.paint(1.9, -0.02, skin[0], 1.95, 0.4, skin[1], "truck_dk");
    g.paint(1.04, 0.36, skin[0], 1.9, 0.41, skin[1], "truck_lt");
    g.box(1.16, 0.2, handle[0], 1.34, 0.25, handle[1], "chrome");
    // mirror on an arm
    g.box(1.92, 0.76, out[0], 2.04, 0.82, out[1], "black");
    g.box(1.98, 0.46, mirror[0], 2.06, 0.8, mirror[1], "black");
  }
  // wheel arches with dark fenders (front in the cab, tandem under the box)
  for (const wx of [1.45, -0.5, -1.55]) {
    for (const s of [1, -1]) {
      const d = (x, y) => Math.hypot(x - wx, y + 0.62);
      const cut = side(s, 0.74, 1.11), trim = side(s, 0.98, 1.11);
      g.box(wx - 0.62, -0.62, cut[0], wx + 0.62, 0.06, cut[1], (x, y) => (d(x, y) < 0.58 ? null : undefined));
      g.box(wx - 0.66, -0.4, trim[0], wx + 0.66, 0.08, trim[1], (x, y) => (d(x, y) >= 0.58 && d(x, y) < 0.66 ? "black" : undefined));
    }
  }
  // front: bumper, grille, headlights
  g.box(2.08, -0.44, -1.02, 2.2, -0.24, 1.02, "chrome");
  g.paint(2.0, -0.2, -0.62, 2.1, 0.24, 0.62, (x, y) => (Math.floor((y + 1) / 0.13) % 2 ? "grille" : "chrome"));
  for (const s of [1, -1]) {
    const lamp = side(s, 0.7, 1.0), lens = side(s, 0.7, 0.94), amber = side(s, 0.82, 1.0);
    g.paint(1.95, -0.16, lamp[0], 2.1, 0.06, lamp[1], "light");
    g.box(2.1, -0.16, lens[0], 2.14, 0.06, lens[1], "light");
    g.paint(1.95, 0.07, amber[0], 2.1, 0.16, amber[1], "boost");
  }
  // fuel tank, mud flaps, exhaust stacks
  for (const s of [1, -1]) {
    const tank = side(s, 0.86, 1.08), flap = side(s, 0.74, 1.02), z = side(s, 0.84, 0.98);
    g.box(0.16, -0.5, tank[0], 0.76, -0.2, tank[1], (x) => (Math.abs(x - 0.3) < 0.04 || Math.abs(x - 0.62) < 0.04 ? "chrome_dk" : "chrome"));
    g.box(-2.14, -0.62, flap[0], -2.1, -0.34, flap[1], "rubber");
    g.box(0.8, -0.56, flap[0], 0.86, -0.34, flap[1], "rubber");
    g.box(0.79, -0.36, z[0], 0.9, 1.36, z[1], (x, y) => (y > 0.3 && y < 0.5 ? "chrome_dk" : "chrome"));
    g.box(0.77, 1.36, z[0], 0.9, 1.44, z[1], "black");
  }
  return g.mesh();
};

// Wheels: the camera only ever sees the +z face of a tyre, so only that face is detailed.
// Pattern tests are in polar coordinates around the axle.
function polar(x, y) {
  return { d: Math.hypot(x, y), a: Math.atan2(y, x) };
}
// distance from the point to the nearest of n spokes (first one points up)
function spoke(x, y, n) {
  const { d, a } = polar(x, y);
  const step = (Math.PI * 2) / n;
  let da = (((a - Math.PI / 2) % step) + step) % step;
  if (da > step / 2) da = step - da;
  return d * Math.sin(Math.min(da, Math.PI / 2));
}

M.wheel_moto = () => {
  const R = 0.39;
  const g = new Grid([R / 9, R / 9, 0.0302], [-R, -R, -0.112], [R, R, 0.13]);
  const c = g.step[0];
  const disc = (z0, z1, fn) => g.box(-R, -R, z0, R, R, z1, (x, y) => fn(x, y, polar(x, y).d));
  disc(-0.09, 0.09, (x, y, d) => (d <= R + c * 0.15 && d > R - c * 1.9 ? "tire" : undefined));
  // see-through wheel: rim ring, eight thin spokes, hub
  disc(-0.06, 0.06, (x, y, d) => (d <= R - c * 1.9 && d > R - c * 3 ? "chrome" : undefined));
  disc(-0.01, 0.02, (x, y, d) => (d <= R - c * 3 && spoke(x, y, 8) < c * 0.55 ? "chrome_dk" : undefined));
  disc(-0.112, 0.13, (x, y, d) => (d < c * 1.6 ? "rim" : undefined));
  disc(0.1, 0.13, (x, y, d) => (d < c * 0.8 ? "bolt_x" : undefined));
  return g.mesh();
};

// axle pair of the car / truck
function axle(R, cells, z0, z1, zc, width, detail) {
  const g = new Grid([(R * 2) / cells, (R * 2) / cells, (z1 - z0) / 36], [-R, -R, z0], [R, R, z1]);
  const lz = g.step[2];
  for (const z of zc) {
    const back = z < 0 ? z0 : z - width / 2;
    const front = z < 0 ? z + width / 2 : z1 - lz;
    detail(g, back, front, lz);
  }
  g.box(-0.05, -0.05, zc[1] + width / 2, 0.05, 0.05, zc[0] - width / 2, "black");
  return g.mesh();
}

M.wheel_car = () => {
  const R = 0.455;
  return axle(R, 18, -1.042, 1.06, [0.88, -0.88], 0.29, (g, back, front, lz) => {
    const c = g.step[0];
    const disc = (a, b, fn) => g.box(-R, -R, a, R, R, b, (x, y) => fn(x, y, polar(x, y).d));
    disc(back, front - lz, (x, y, d) => (d <= R + c * 0.1 ? "tire" : undefined));
    if (back < -R - 0.4) {
      // far wheel: hardly seen behind the chassis, a plain tyre with a hub
      disc(front, front, (x, y, d) => (d <= R + c * 0.1 ? (d < R * 0.4 ? "chrome_dk" : "tire") : undefined));
      return;
    }
    // raised sidewall, the alloy sits one layer inside it
    disc(front, front, (x, y, d) => (d <= R + c * 0.1 && d > R * 0.7 ? "tire" : undefined));
    disc(front - lz, front - lz, (x, y, d) => {
      if (d > R * 0.7) return undefined;
      return d > R * 0.7 - c * 0.9 || spoke(x, y, 5) < c * 0.62 ? "chrome" : "black";
    });
    disc(front, front + lz, (x, y, d) => (d < c * 1.3 ? "chrome_dk" : undefined)); // hub cap
  });
};

M.wheel_truck = () => {
  const R = 0.53;
  return axle(R, 18, -1.162, 1.18, [0.98, -0.98], 0.33, (g, back, front, lz) => {
    const c = g.step[0];
    const disc = (a, b, fn) => g.box(-R, -R, a, R, R, b, (x, y) => fn(x, y, polar(x, y).d, polar(x, y).a));
    disc(back, front, (x, y, d) => (d <= R - c * 0.9 ? "tire" : undefined));
    // chunky lugs: every other sector of the outer ring
    disc(back, front, (x, y, d, a) =>
      d > R - c * 0.9 && d <= R + c * 0.25 && Math.floor(((a + Math.PI) / (Math.PI * 2)) * 16) % 2 === 0 ? "tire_lt" : undefined);
    // deep dish
    disc(front - lz * 2, front, (x, y, d) => (d < R * 0.6 ? null : undefined));
    disc(front - lz * 3, front - lz * 3, (x, y, d) => (d < R * 0.6 ? (d > R * 0.6 - c * 1.1 ? "chrome" : "rim_dk") : undefined));
    disc(front - lz * 2, front + lz, (x, y, d) => (d < c * 1.6 ? "chrome_dk" : undefined));
    // wheel nuts
    disc(front - lz * 2, front - lz * 2, (x, y, d) =>
      d > c * 2 && d < c * 3.2 && spoke(x, y, 8) < c * 0.45 ? "chrome" : undefined);
  });
};

// ------------------------------------------------------------------ terrain (tinted)
M.terrain_body = () => new Mesh().box(0, 0, 0, 1, 1, 1, { top: "base", side: "base", front: "base_lo", back: "base", bottom: "base_dk" });

// top slab: surface at y = 0, 0.4 thick, grass fringe on the front edge
M.terrain_top = () => {
  const m = new Mesh();
  m.boxMM(-0.5, -0.4, -0.5, 0.5, 0, 0.5, { top: "white", side: "base_hi", front: "base_hi", back: "base_hi" });
  // overhanging grass lip (front)
  m.boxMM(-0.5, -0.09, 0.46, 0.5, 0.01, 0.54, { top: "white", side: "base_lo", front: "base" });
  // grass tufts along the visible front edge
  const tufts = [-0.39, -0.16, 0.09, 0.33];
  for (let i = 0; i < tufts.length; i++) {
    const x = tufts[i];
    const h = 0.1 + (i % 3) * 0.035;
    m.boxMM(x - 0.012, 0, 0.49, x + 0.012, h, 0.505, "base_hi");
    m.boxMM(x - 0.045, 0, 0.485, x - 0.012, h * 0.6, 0.5, "base_hi");
    m.boxMM(x + 0.012, 0, 0.485, x + 0.045, h * 0.45, 0.5, "base_hi");
  }
  // a few darker clumps so the top surface is not a flat plane
  for (const [x, z] of [[-0.3, 0.1], [0.15, -0.15], [0.38, 0.2]]) {
    m.boxMM(x - 0.08, 0, z - 0.06, x + 0.08, 0.012, z + 0.06, "base_hi");
  }
  return m;
};

// terrain wedges: sloped hypotenuse face omitted to prevent Z-fighting with cap_row's terrain_top
M.wedge_up = () => new Mesh().prism([[-0.5, 0], [0.5, 0], [0.5, 1]], -0.5, 0.5, {
  cap: "base_lo",
  side: (a, b) => (a[0] !== b[0] && a[1] !== b[1] ? null : "base"),
});
M.wedge_dn = () => new Mesh().prism([[-0.5, 0], [0.5, 0], [-0.5, 1]], -0.5, 0.5, {
  cap: "base_lo",
  side: (a, b) => (a[0] !== b[0] && a[1] !== b[1] ? null : "base"),
});
// ------------------------------------------------------------------ garage toppers
// Real-size props (metres), base at y = 0, centred on x / z, facing +x. world/vehicle_view.lua puts
// them on the vehicle's mount point (game/config/vehicles.lua `mounts`) and scales by `topper_scale`.
M.spoiler = () => {
  const g = new Grid(0.035, [-0.28, 0, -0.64], [0.24, 0.42, 0.64]);
  for (const s of [1, -1]) {
    const base = side(s, 0.35, 0.49);
    g.box(-0.1, 0, base[0], 0.14, 0.035, base[1], "black");
    g.line(0.05, 0.03, -0.07, 0.28, 0.08, ...side(s, 0.39, 0.46), "chrome_dk"); // raked uprights
  }
  // one wing plate: red gurney lip at the back, bright leading edge
  g.poly([[-0.25, 0.3], [0.21, 0.26], [0.21, 0.32], [-0.25, 0.37]], -0.6, 0.6, (x) => (x > 0.14 ? "chrome" : "tire_lt"));
  g.box(-0.25, 0.35, -0.6, -0.21, 0.39, 0.6, "curb_red");
  for (const s of [1, -1]) {
    g.poly([[-0.28, 0.19], [0.16, 0.19], [0.24, 0.34], [-0.2, 0.42], [-0.28, 0.42]], ...side(s, 0.58, 0.64), "curb_red");
    g.line(-0.2, 0.29, 0.14, 0.27, 0.035, ...side(s, 0.61, 0.64), "white");
  }
  return g.mesh();
};

M.topper_beacon = () => {
  const m = new Mesh();
  m.bevelBox(0, 0.035, 0, 0.36, 0.07, 0.32, 0.015, { top: "tire_lt", side: "black", bottom: "black", layer: "black" });
  // red dome with a bright band and a chrome cap
  m.bevelBox(0, 0.19, 0, 0.24, 0.24, 0.22, 0.04, {
    top: "steel_lt", side: "tail", front: "tail", back: "steel_dk", bottom: "steel_dk", layer: "steel",
  });
  m.boxMM(-0.125, 0.14, -0.115, 0.125, 0.19, 0.115, "light");
  m.bevelBox(0, 0.33, 0, 0.1, 0.05, 0.1, 0.012, { top: "chrome", side: "chrome_dk" });
  return m;
};

M.topper_duck = () => {
  const m = new Mesh();
  const yellow = { top: "helmet", side: "helmet", front: "helmet", back: "helmet_dk", bottom: "helmet_dk", layer: "helmet_dk" };
  m.bevelBox(-0.03, 0.13, 0, 0.46, 0.26, 0.32, 0.06, yellow); // body
  m.boxRotZ(-0.25, 0.26, 0, 0.14, 0.09, 0.16, 0.7, "helmet"); // tail tip
  m.bevelBox(0.12, 0.38, 0, 0.22, 0.22, 0.22, 0.045, yellow); // head
  m.boxMM(0.22, 0.33, -0.055, 0.33, 0.38, 0.055, "boost"); // beak
  m.boxMM(0.22, 0.315, -0.045, 0.31, 0.335, 0.045, "boost_dk");
  for (const s of [1, -1]) {
    const z0 = s > 0 ? 0.105 : -0.125, z1 = s > 0 ? 0.125 : -0.105;
    m.boxMM(0.15, 0.4, z0, 0.2, 0.45, z1, "black"); // eyes
    m.boxMM(0.165, 0.425, s > 0 ? 0.124 : -0.128, 0.18, 0.44, s > 0 ? 0.128 : -0.124, "white");
    const w0 = s > 0 ? 0.155 : -0.175, w1 = s > 0 ? 0.175 : -0.155;
    m.bevelBoxMM(-0.17, 0.09, w0, 0.06, 0.21, w1, 0.015, "helmet_dk"); // wings
  }
  return m;
};

M.topper_hat = () => {
  const g = new Grid(0.031, [-0.31, 0, -0.26], [0.31, 0.341, 0.26]);
  // brim: an oval whose front and back curl up
  g.box(-0.31, 0, -0.26, 0.31, 0.14, 0.26, (x, y, z) => {
    if ((x / 0.32) ** 2 + (z / 0.265) ** 2 > 1) return undefined;
    const lift = Math.abs(x) > 0.25 ? 2 : Math.abs(x) > 0.18 ? 1 : 0;
    const row = Math.floor(y / g.step[1]);
    return row === lift || (lift && row === lift - 1) ? "trunk_lt" : undefined;
  });
  // tall crown, pinched at the top with a crease along x
  g.box(-0.17, 0.03, -0.15, 0.17, 0.34, 0.15, (x, y, z) => {
    const t = y > 0.21 ? 0.8 : 1;
    if ((x / (0.175 * t)) ** 2 + (z / (0.155 * t)) ** 2 > 1.05) return undefined;
    // crease: the middle of the top is pressed in, the two ridges stay
    if (y > 0.28 && (Math.abs(z) < 0.035 || Math.abs(x) < 0.035)) return undefined;
    return y > 0.28 ? "wood_lt" : "wood";
  });
  g.paint(-0.2, 0.06, -0.2, 0.2, 0.12, 0.2, "black"); // band
  g.paint(-0.04, 0.06, 0.08, 0.05, 0.12, 0.2, "lane"); // buckle
  return g.mesh();
};

M.coin = () => {
  const g = new Grid([0.0583, 0.0583, 0.0533], [-0.35, -0.35, -0.08], [0.35, 0.35, 0.08]);
  const disc = ["...######...", ".##########.", ".##########.", "############", "############", "############"];
  const face = [...disc, ...disc.slice().reverse()];
  const rim = face.map((row, r) => row.replace(/#/g, (c, i) => {
    const inside = (a, b) => face[a] && face[a][b] === "#";
    return inside(r - 1, i) && inside(r + 1, i) && inside(r, i - 1) && inside(r, i + 1) ? "." : "#";
  }));
  const star = ["", "", ".....##.....", ".....##.....", "..########..", "...######...", "....####....", "...##..##...", "...#....#...", "", "", ""];
  g.art(face, 1, { "#": "truck_dk" });
  for (const k of [0, 2]) g.art(rim, k, { "#": "lane" }).art(star, k, { "#": "helmet" });
  return g.mesh();
};

M.topper_cone = () => {
  const g = new Grid(0.044, [-0.198, 0, -0.198], [0.198, 0.528, 0.198]);
  g.box(-0.2, 0, -0.2, 0.2, 0.033, 0.2, (x, y, z) => (Math.abs(x) + Math.abs(z) < 0.34 ? "boost_dk" : undefined));
  g.box(-0.2, 0.05, -0.2, 0.2, 0.53, 0.2, (x, y, z) => {
    const r = 0.155 - ((y - 0.05) / 0.48) * 0.125;
    if (Math.hypot(x, z) > r) return undefined;
    return (y > 0.14 && y < 0.22) || (y > 0.3 && y < 0.37) ? "white" : "boost";
  });
  return g.mesh();
};

M.topper_propeller = () => {
  const g = new Grid(0.044, [-0.264, 0, -0.198], [0.33, 0.363, 0.198]);
  const wedge = ["flower_r", "lane", "bounce", "leaf"];
  g.ball(0, 0, 0, 0.2, 0.215, 0.19, (x, y, z) => wedge[Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * 8) % 4]);
  g.box(0.16, 0, -0.1, 0.33, 0.03, 0.1, "bounce"); // peak
  g.box(-0.02, 0.21, -0.02, 0.02, 0.33, 0.02, "chrome_dk");
  g.box(-0.26, 0.27, -0.066, -0.04, 0.29, 0.033, "flower_r");
  g.box(0.04, 0.3, -0.033, 0.26, 0.32, 0.066, "bounce_lt");
  g.box(-0.04, 0.27, -0.033, 0.04, 0.36, 0.033, "chrome");
  return g.mesh();
};

M.topper_cat = () => {
  const g = new Grid(0.044, [-0.264, 0, -0.165], [0.264, 0.528, 0.165]);
  g.ball(-0.08, 0.13, 0, 0.14, 0.14, 0.14, "boost"); // haunches
  g.line(-0.05, 0.12, 0.07, 0.27, 0.17, -0.1, 0.1, "boost");
  for (const s of [1, -1]) {
    const leg = side(s, 0.03, 0.1), foot = side(s, 0.1, 0.16);
    g.box(0.07, 0, leg[0], 0.13, 0.2, leg[1], "boost"); // front legs
    g.box(0.08, 0, leg[0], 0.18, 0.03, leg[1], "white");
    g.box(-0.06, 0, foot[0], 0.04, 0.05, foot[1], "boost_lt");
  }
  g.paint(0.05, 0.1, -0.07, 0.2, 0.25, 0.07, "white"); // chest
  g.paint(-0.2, 0.2, -0.16, -0.06, 0.3, 0.16, (x) => (Math.floor((x + 1) / 0.066) % 2 ? "boost_dk" : undefined));
  // head
  g.rbox(0.0, 0.26, -0.13, 0.23, 0.45, 0.13, "boost");
  g.box(0.2, 0.28, -0.07, 0.26, 0.34, 0.07, "white");
  g.box(0.23, 0.33, -0.02, 0.26, 0.36, 0.02, "flower_r");
  for (const s of [1, -1]) {
    const eye = side(s, 0.03, 0.08), profile = side(s, 0.09, 0.13);
    const x = s > 0 ? 0.0 : 0.12; // staggered so both ears show in profile
    g.poly([[x, 0.44], [x + 0.11, 0.44], [x + 0.055, 0.56]], ...side(s, 0.06, 0.13), "boost");
    g.paint(0.17, 0.36, eye[0], 0.23, 0.41, eye[1], "black");
    g.paint(0.13, 0.36, profile[0], 0.17, 0.41, profile[1], "black"); // side eye
  }
  // tail up
  g.line(-0.17, 0.05, -0.23, 0.14, 0.07, -0.035, 0.035, "boost");
  g.line(-0.23, 0.14, -0.23, 0.38, 0.06, -0.035, 0.035, "boost");
  g.line(-0.23, 0.38, -0.18, 0.47, 0.06, -0.035, 0.035, "white");
  return g.mesh();
};

M.topper_party = () => {
  const g = new Grid(0.041, [-0.165, 0, -0.165], [0.165, 0.528, 0.165]);
  g.box(-0.17, 0, -0.17, 0.17, 0.47, 0.17, (x, y, z) => {
    const r = 0.17 - (y / 0.47) * 0.135;
    if (Math.hypot(x, z) > r) return undefined;
    if (y < 0.04) return "lane";
    const turn = (Math.atan2(z, x) + Math.PI) / (Math.PI * 2);
    return (y * 6.5 + turn) % 1 < 0.34 ? "lane" : "flower_b";
  });
  g.ball(0, 0.495, 0, 0.055, 0.04, 0.055, "flower_r");
  return g.mesh();
};

M.topper_crown = () => {
  const g = new Grid(0.042, [-0.231, 0, -0.198], [0.231, 0.33, 0.198]);
  const gems = ["flower_r", "bounce", "leaf"];
  g.box(-0.24, 0, -0.2, 0.24, 0.33, 0.2, (x, y, z) => {
    const e = Math.hypot(x / 0.235, z / 0.2), a = Math.atan2(z, x);
    if (e > 1.03 || e < 0.68) return undefined;
    // six points: the band is solid, above it the height follows a saw wave
    const step = (Math.PI * 2) / 5;
    const off = Math.abs(((((a - Math.PI / 2) % step) + step * 1.5) % step) - step / 2) / (step / 2);
    const top = 0.13 + 0.2 * Math.max(0, 1 - off * 1.7);
    if (y > top) return undefined;
    if (y < 0.035 || z < -0.07) return "helmet_dk";
    return y > 0.25 ? "helmet" : "lane";
  });
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + Math.PI / 2;
    const x = Math.cos(a) * 0.2, z = Math.sin(a) * 0.17;
    g.paint(x - 0.035, 0.04, z - 0.035, x + 0.035, 0.11, z + 0.035, gems[i % 3]);
    g.paint(x - 0.03, 0.29, z - 0.03, x + 0.03, 0.33, z + 0.03, "flower_r");
  }
  return g.mesh();
};

M.topper_rocket = () => {
  const g = new Grid(0.038, [-0.396, 0, -0.165], [0.396, 0.33, 0.165]);
  const cy = 0.165;
  const tube = (x0, x1, radius, color) =>
    g.box(x0, cy - 0.12, -0.12, x1, cy + 0.12, 0.12, (x, y, z) => (Math.hypot(y - cy, z) <= radius(x) ? color(x, y, z) : undefined));
  g.box(-0.1, 0, -0.07, 0.1, 0.07, 0.07, "grille"); // saddle
  tube(-0.16, 0.18, () => 0.11, (x) => (x > 0.11 || (x > -0.11 && x < -0.07) ? "curb_red" : "white"));
  tube(0.18, 0.4, (x) => 0.11 - (x - 0.18) * 0.47, () => "curb_red");
  tube(-0.22, -0.16, () => 0.085, () => "chrome_dk");
  tube(-0.4, -0.22, (x) => 0.09 + (x + 0.22) * 0.4, (x, y, z) => (Math.hypot(y - cy, z) < 0.035 ? "boost_arrow" : "boost"));
  g.poly([[-0.17, 0.24], [-0.03, 0.24], [-0.17, 0.33]], -0.033, 0.033, "curb_red");
  for (const s of [1, -1]) {
    g.poly([[-0.19, 0.1], [-0.06, 0.15], [-0.19, 0.17]], ...side(s, 0.11, 0.165), "curb_red");
  }
  g.paint(0.0, 0.16, 0.06, 0.08, 0.23, 0.13, "glass");
  g.paint(0.04, 0.2, 0.06, 0.08, 0.23, 0.13, "glass_lt");
  return g.mesh();
};

M.block = () => new Mesh().bevelBox(0, 0, 0, 1, 1, 1, 0.07, {
  top: "base_hi", side: "base", front: "base_lo", back: "base", bottom: "base_dk", layer: "base_dk",
});

M.water = () => new Mesh().box(0, -0.5, 0, 1, 1, 1, { top: "water_lt", side: "water", front: "water", back: "water", bottom: "water_dk" });
// thin translucent surface and wave crest (both alpha)
M.water_top = () => new Mesh().boxMM(-0.5, -0.015, -0.5, 0.5, 0.018, 0.5, { top: "water_lt", side: "water", front: "water_lt", back: "water_lt" });
M.water_wave = () => {
  const m = new Mesh();
  m.boxMM(-0.5, -0.01, -0.055, 0.5, 0.05, 0.055, { top: "foam", side: "foam", front: "foam", back: "foam" });
  for (const x of [-0.34, 0.04, 0.36]) m.boxMM(x - 0.09, 0.0, -0.12, x + 0.09, 0.035, 0.12, "white");
  return m;
};

// ------------------------------------------------------------------ level props
function flag(m, color1, color2, checker) {
  m.boxMM(-0.06, 0, -0.06, 0.06, 3.2, 0.06, "pole");
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 4; j++) {
      const c = checker ? ((i + j) % 2 ? color1 : color2) : ((i + j) % 2 ? color1 : color2);
      m.boxMM(0.06 + i * 0.2, 2.4 + j * 0.2, -0.04, 0.26 + i * 0.2, 2.6 + j * 0.2, 0.04, c);
    }
  }
  m.box(0, 3.25, 0, 0.2, 0.12, 0.2, "chrome");
  m.box(0, 0.06, 0, 0.34, 0.12, 0.34, "chrome_dk");
}
M.flag_finish = () => {
  const m = new Mesh();
  const f = new Mesh();
  flag(f, "flag_w", "flag_k", true);
  m.add(f, 0, 0, -1.7);
  m.add(f, 0, 0, 1.7);
  // checkered banner between the poles
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 2; j++) {
      m.boxMM(0.06 + i * 0.2, 2.9 - j * 0.2, -1.7, 0.26 + i * 0.2, 3.1 - j * 0.2, 1.7, (i + j) % 2 ? "flag_w" : "flag_k");
    }
  }
  // checkered line across the road
  for (let k = 0; k < 13; k++) {
    for (let i = 0; i < 2; i++) {
      m.boxMM(-0.2 + i * 0.2, 0.16, -1.3 + k * 0.2, i * 0.2, 0.185, -1.1 + k * 0.2, (i + k) % 2 ? "flag_w" : "flag_k");
    }
  }
  return m;
};
M.flag_start = () => {
  const m = new Mesh();
  const f = new Mesh();
  flag(f, "flag_g", "flag_w", true);
  m.add(f, 0, 0, -1.7);
  m.add(f, 0, 0, 1.7);
  // green / white chequered banner, the start-line twin of the finish banner
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 2; j++) {
      m.boxMM(0.06 + i * 0.2, 2.9 - j * 0.2, -1.7, 0.26 + i * 0.2, 3.1 - j * 0.2, 1.7, (i + j) % 2 ? "flag_w" : "flag_g");
    }
  }
  return m;
};

function portal(color, light, dark) {
  const m = new Mesh();
  // outer frame
  m.ring(0, 0, 0.66, 1.24, 0.24, 0.52, 18, { front: dark, side: dark }, 0);
  m.ring(0, 0, 0.62, 1.2, 0.17, 0.56, 18, { front: color, side: dark }, 0);
  m.ring(0, 0, 0.48, 1.04, 0.08, 0.58, 18, { front: light, side: color }, 0);
  // emitter studs
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const x = Math.cos(a) * 0.62, y = Math.sin(a) * 1.2;
    m.boxMM(x - 0.07, y - 0.07, -0.25, x + 0.07, y + 0.07, 0.25, "chrome_dk");
    m.boxMM(x - 0.045, y - 0.045, 0.26, x + 0.045, y + 0.045, 0.3, light);
  }
  // base plate with hazard marks
  m.bevelBox(0, -1.4, 0, 1.5, 0.24, 1.1, 0.03, {
    top: "cargo_lt", side: "cargo_dk", front: "cargo_dk", back: "cargo_dk", bottom: "black", layer: "cargo_dk",
  });
  for (const x of [-0.5, 0, 0.5]) m.boxMM(x - 0.09, -1.27, 0.56, x + 0.09, -1.25, 0.575, light);
  // cable conduits
  m.boxMM(-0.1, -1.34, -0.6, 0.1, -0.2, -0.48, "cargo_dk");
  m.boxMM(-0.1, -1.34, 0.48, 0.1, -0.2, 0.6, "cargo_dk");
  return m;
}
M.portal_blue = () => portal("portal_b", "portal_b_lt", "portal_b_dk");
M.portal_orange = () => portal("portal_o", "portal_o_lt", "portal_o_dk");
M.portal_glow = () => new Mesh().cylinder(0, 0, 1, -0.02, 0.02, 18, { cap: "white", side: "white" });

M.spikes = () => {
  const m = new Mesh();
  m.bevelBox(0, -0.06, 0, 1.0, 0.12, 2.8, 0.02, {
    top: "spike_dk", side: "spike_dk", front: "spike_dk", back: "spike_dk", bottom: "black", layer: "black",
  });
  let k = 0;
  for (const z of [-1, 0, 1]) {
    for (const x of [-0.25, 0.25]) {
      const h = 0.6 + (k % 2) * 0.2;
      m.pyramid(x, 0, z, 0.42, h, 0.42, "spike", "spike_dk");
      m.boxMM(x - 0.06, 0, z - 0.06, x + 0.06, 0.12, z + 0.06, "chrome_dk");
      k++;
    }
  }
  for (const z of [-0.7, 0.7]) m.boxMM(-0.5, 0.0, z - 0.05, 0.5, 0.05, z + 0.05, "hazard");
  return m;
};

// build helpers (alpha material)
M.grid_dots = () => {
  const m = new Mesh();
  const s = 0.045;
  for (let x = 0; x <= 1; x++) {
    for (let y = 0; y <= 1; y++) {
      m.quad([x - s, y - s, 0], [x + s, y - s, 0], [x + s, y + s, 0], [x - s, y + s, 0], "grid");
      m.quad([x - s * 0.35, y - s * 1.8, 0], [x + s * 0.35, y - s * 1.8, 0], [x + s * 0.35, y - s, 0], [x - s * 0.35, y - s, 0], "grid");
      m.quad([x - s * 0.35, y + s, 0], [x + s * 0.35, y + s, 0], [x + s * 0.35, y + s * 1.8, 0], [x - s * 0.35, y + s * 1.8, 0], "grid");
    }
  }
  return m;
};
M.zone = () => new Mesh().quad([-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0], "zone");
M.select_ring = () => {
  const m = new Mesh();
  m.ring(0, 0, 0.38, 0.38, 0.09, 0.1, 18, { front: "white", side: "sel" });
  m.ring(0, 0, 0.5, 0.5, 0.035, 0.06, 18, { front: "white", side: "sel" });
  return m;
};
M.debris = () => new Mesh().bevelBox(0, 0, 0, 0.24, 0.24, 0.24, 0.035, {
  top: "white", side: "base_hi", front: "base_hi", back: "base_hi", bottom: "base_lo", layer: "base_lo",
});
M.shadow = () => {
  const m = new Mesh();
  m.prismY([[-0.5, -0.3], [-0.32, -0.5], [0.32, -0.5], [0.5, -0.3], [0.5, 0.3], [0.32, 0.5], [-0.32, 0.5], [-0.5, 0.3]], -0.01, 0.01, "shadow");
  return m;
};
M.sky_band = () => new Mesh().quad([-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0], "white");

// ------------------------------------------------------------------ decor
// leaf clump: light top, dark underside
const leafTone = (g, y0, y1) => (x, y) => (y > y1 - g.step[1] * 1.2 ? "leaf_lt" : y < y0 + g.step[1] * 1.6 ? "leaf_dk" : "leaf");
const clump = (g, x0, y0, z0, x1, y1, z1) => g.rbox(x0, y0, z0, x1, y1, z1, leafTone(g, y0, y1));

M.tree = () => {
  const g = new Grid(0.125, [-0.68, -0.05, -0.575], [0.67, 2.81, 0.615]);
  g.box(-0.13, -0.05, -0.1, 0.13, 1.5, 0.14, (x) => (x > 0.04 ? "trunk_dk" : "trunk"));
  g.box(-0.24, -0.05, -0.1, 0.24, 0.05, 0.14, "trunk_dk"); // roots
  g.line(0.08, 0.72, 0.46, 1.2, 0.12, 0.0, 0.0, "trunk"); // branch
  // crown: separate round clumps, each with its own light top, so the layers read
  for (const [x, y, z, rx, ry, rz] of [
    [0.02, 1.68, -0.08, 0.52, 0.45, 0.46], [-0.4, 1.4, 0.26, 0.29, 0.28, 0.35], [0.42, 1.88, -0.2, 0.27, 0.34, 0.36],
    [-0.04, 2.36, 0.02, 0.42, 0.45, 0.4],
  ]) g.ball(x, y, z, rx, ry, rz, (px, py) => (py > y + ry * 0.45 ? "leaf_lt" : py < y - ry * 0.35 ? "leaf_dk" : "leaf"));
  for (const [x, y, z, c] of [[0.24, 1.74, 0.36, "flower_r"], [-0.42, 1.36, 0.56, "flower_r"], ]) {
    g.box(x - 0.05, y - 0.05, z - 0.05, x + 0.05, y + 0.05, z + 0.05, c);
  }
  return g.mesh();
};

M.pine = () => {
  const g = new Grid(0.115, [-0.575, -0.05, -0.46], [0.575, 2.85, 0.46]);
  g.box(-0.11, -0.05, -0.11, 0.11, 0.6, 0.11, (x) => (x > 0 ? "trunk_dk" : "trunk"));
  // tiers: a ragged dark skirt, then narrower steps up to the next one
  const tiers = [[0.46, 0.575], [0.98, 0.47], [1.5, 0.36], [2.02, 0.26]];
  const h = g.step[1];
  tiers.forEach(([y0, r], n) => {
    [[r, "pine_dk"], [r * 0.78, "pine"], [r * 0.55, "pine"], [r * 0.4, "pine_lt"]].forEach(([w, color], k) => {
      const y = y0 + h * (k + 0.5);
      g.box(-w, y, -w * 0.8, w, y, w * 0.8, (x, cy, z) => {
        const e = (x / w) ** 2 + (z / (w * 0.8)) ** 2;
        if (e > 1.12) return undefined;
        if (k === 0 && e > 0.75 && noise(x, n, z) < 0.22) return undefined;
        return color;
      });
    });
  });
  g.box(-0.12, 2.48, -0.06, 0.12, 2.62, 0.06, "pine");
  g.box(-0.06, 2.6, -0.06, 0.06, 2.85, 0.06, "pine_lt");
  return g.mesh();
};

M.bush = () => {
  const g = new Grid(0.095, [-0.575, 0, -0.35], [0.64, 0.71, 0.4]);
  // domes of different height
  for (const [x, z, rx, h, rz] of [[-0.35, 0.05, 0.23, 0.46, 0.28], [-0.04, -0.06, 0.28, 0.71, 0.29], [0.38, 0.07, 0.27, 0.54, 0.31], [0.06, 0.18, 0.21, 0.34, 0.22]]) {
    const tone = leafTone(g, 0, h);
    g.box(x - rx, 0, z - rz, x + rx, h, z + rz, (px, py, pz) =>
      ((px - x) / rx) ** 2 + (py > h * 0.4 ? (py - h * 0.4) / (h * 0.62) : 0) ** 2 + ((pz - z) / rz) ** 2 <= 1.06 ? tone(px, py) : undefined);
  }
  // loose leaves break the outline
  for (const [x, y, z] of [[-0.42, 0.48, 0.1], [0.4, 0.55, 0.1], [0.02, 0.38, 0.36]]) g.box(x - 0.04, y - 0.04, z - 0.04, x + 0.04, y + 0.04, z + 0.04, "leaf_lt");
  for (const [x, y, z] of [[-0.14, 0.52, 0.27], [0.4, 0.3, 0.36], [-0.4, 0.22, 0.28], [0.1, 0.18, 0.36]]) {
    g.box(x - 0.035, y - 0.035, z - 0.035, x + 0.035, y + 0.035, z + 0.035, "flower_r");
  }
  return g.mesh();
};

// angular boulder: a box with unevenly cut corners, optionally narrowing towards the top.
// Neutral greys only: the game tints rocks with the theme colour.
function chunk(g, x0, y0, z0, x1, y1, z1, opts = {}) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  const hx = (x1 - x0) / 2, hy = (y1 - y0) / 2, hz = (z1 - z0) / 2;
  const seed = opts.seed || 1;
  g.box(x0, y0, z0, x1, y1, z1, (x, y, z) => {
    const h = (y - y0) / (y1 - y0);
    const t = 1 - (opts.taper || 0) * h;
    const u = (x - cx - (opts.lean || 0) * h) / (hx * t), v = (y - cy) / hy, w = (z - cz) / (hz * t);
    const cut = (a, b, k) => Math.abs(a) + Math.abs(b) > 1.38 + 0.42 * noise(seed + k, a > 0 ? 1 : 2, b > 0 ? 3 : 4);
    // the foot stays wide, only the upper corners are chipped hard
    if ((v > 0 && (cut(u, v, 0) || cut(w, v, 1))) || cut(u, w, 2) || Math.abs(u) > 1.05 || Math.abs(w) > 1.05) return undefined;
    if (y > y1 - g.step[1] * 1.3) return "base_hi";
    return h < 0.22 ? "base_dk" : z > cz ? "base" : "base_lo";
  });
}

M.rock_small = () => {
  const g = new Grid(0.075, [-0.52, 0, -0.4], [0.55, 0.78, 0.4]);
  // a pointed shard with pebbles at its foot
  chunk(g, -0.3, 0, -0.34, 0.26, 0.78, 0.18, { taper: 0.55, lean: 0.1, seed: 3 });
  chunk(g, 0.1, 0, -0.08, 0.55, 0.36, 0.4, { seed: 5 });
  chunk(g, -0.52, 0, -0.1, -0.16, 0.26, 0.32, { seed: 8 });
  chunk(g, -0.14, 0, 0.14, 0.08, 0.14, 0.4, { seed: 2 });
  g.paint(-0.1, 0.62, -0.4, 0.3, 0.78, 0.4, "white");
  return g.mesh();
};

M.rock_big = () => {
  const g = new Grid(0.13, [-0.97, 0, -0.65], [1.0, 1.45, 0.66]);
  chunk(g, -0.72, 0, -0.65, 0.52, 1.12, 0.45, { taper: 0.3, seed: 11 });
  chunk(g, -0.42, 0.7, -0.45, 0.55, 1.45, 0.3, { taper: 0.45, lean: 0.12, seed: 4 });
  chunk(g, 0.24, 0, -0.3, 1.0, 0.74, 0.66, { taper: 0.2, seed: 7 });
  chunk(g, -0.97, 0, -0.2, -0.36, 0.55, 0.56, { taper: 0.2, seed: 9 });
  // bright cap and a crack down the face
  g.paint(-0.2, 1.3, -0.65, 0.4, 1.45, 0.66, "white");
  for (const [x0, y0, x1, y1] of [[-0.34, 0.98, -0.12, 0.66], [-0.12, 0.66, -0.26, 0.34]]) {
    g.line(x0, y0, x1, y1, 0.07, 0.2, 0.66, (x, y, z) => {
      const i = Math.floor((x - g.origin[0]) / g.step[0]), j = Math.floor((y - g.origin[1]) / g.step[1]), k = Math.floor((z - g.origin[2]) / g.step[2]);
      return g.has(i, j, k) ? "base_dk" : undefined;
    });
  }
  return g.mesh();
};

M.cloud = () => {
  const g = new Grid(0.125, [-1.5, -0.31, -0.45], [1.5, 0.875, 0.45]);
  // overlapping lumps over one flat, shaded bottom
  const c = (y) => (y < -0.19 ? "cloud_sh" : "cloud");
  for (const [x, y, rx, ry, rz] of [
    [-0.98, -0.04, 0.53, 0.4, 0.34], [-0.38, 0.23, 0.6, 0.65, 0.45], [0.55, 0.14, 0.55, 0.55, 0.4],
    [1.1, -0.05, 0.4, 0.34, 0.3], [0.1, -0.05, 0.6, 0.34, 0.36],
  ]) {
    g.box(x - rx, -0.31, -rz, x + rx, y + ry, rz, (px, py, pz) =>
      ((px - x) / rx) ** 2 + (py > y ? (py - y) / ry : 0) ** 2 + (pz / rz) ** 2 <= 1.04 ? c(py) : undefined);
  }
  return g.mesh();
};

// Background peak: crisp two-facet low poly (sunlit left face, shaded right face) with a jagged
// snow cap. Tinted per theme with aerial perspective by world/level_view.lua. Kept procedural
// (not voxelised): at 30-60 m wide a voxel grid turns into noisy stairs.
M.mountain = () => {
  const m = new Mesh();
  const P = [0.03, 0.62]; // peak
  m.prism([[-0.55, 0], [P[0], 0], P], -0.2, 0.2, { cap: "base_hi", side: "base_lo", back: "base_dk" });
  m.prism([[P[0], 0], [0.55, 0], P], -0.2, 0.2, { cap: "base_lo", side: "base_dk", back: "base_dk" });
  // snow: a cap above y = 0.43 with a ragged lower edge, split along the ridge like the rock
  const snow = (pts, c) => m.prism(pts, 0.2, 0.208, c);
  snow([[-0.135, 0.43], [P[0], 0.43], P], "snow");
  snow([[P[0], 0.43], [0.19, 0.43], P], "cloud_sh");
  snow([[-0.135, 0.43], [-0.07, 0.43], [-0.11, 0.37]], "snow");
  snow([[-0.035, 0.43], [0.03, 0.43], [0.0, 0.38]], "snow");
  snow([[0.03, 0.43], [0.11, 0.43], [0.07, 0.36]], "cloud_sh");
  snow([[0.13, 0.43], [0.19, 0.43], [0.165, 0.39]], "cloud_sh");
  // a lower shoulder on the left breaks the perfect cone
  m.prism([[-0.55, 0], [-0.05, 0], [-0.3, 0.36]], -0.16, 0.16, { cap: "base", side: "base_lo", back: "base_dk" });
  m.prism([[-0.05, 0], [0.12, 0], [-0.3, 0.36]], -0.16, 0.16, { cap: "base_lo", side: "base_dk", back: "base_dk" });
  return m;
};

// Distant forest silhouette: a strip of simple flat pines (tinted dark per theme).
M.forest = () => {
  const m = new Mesh();
  const trees = [[-0.46, 0.5], [-0.33, 0.72], [-0.2, 0.58], [-0.06, 0.86], [0.08, 0.64], [0.22, 0.78], [0.36, 0.55], [0.47, 0.68]];
  for (const [x, h] of trees) {
    m.prism([[x - 0.075, 0.06], [x + 0.075, 0.06], [x, h * 0.62]], -0.02, 0.02, { cap: "base_lo", side: "base_dk" });
    m.prism([[x - 0.06, h * 0.38], [x + 0.06, h * 0.38], [x, h]], -0.02, 0.02, { cap: "base_lo", side: "base_dk" });
  }
  // deep base: reaches below the water line, so no sky shows under the strip through the gap
  m.boxMM(-0.55, -4, -0.02, 0.55, 0.1, 0.02, { front: "base_lo", side: "base_dk", top: "base_lo" });
  return m;
};
M.lab_panel = () => {
  const g = new Grid([0.0625, 0.0625, 0.0575], [-1, -1, -0.1], [1, 1, 0.13]);
  const z = (k) => g.center(k, 2);
  const slab = (x0, y0, x1, y1, k, c) => g.box(x0, y0, z(k), x1, y1, z(k), c);
  slab(-1, -1, 1, 1, 0, "lab_line");
  slab(-1, -1, 1, 1, 1, "lab_line");
  // four plates; the gaps between them are the seams
  for (const [x, y] of [[-1, -1], [0.06, -1], [-1, 0.06], [0.06, 0.06]]) slab(x, y, x + 0.94, y + 0.94, 2, "lab_panel");
  // frame and screws
  for (const s of [1, -1]) {
    g.box(s > 0 ? 0.9 : -1, -1, z(2), s > 0 ? 1 : -0.9, 1, z(3), "lab_line");
    g.box(-1, s > 0 ? 0.9 : -1, z(2), 1, s > 0 ? 1 : -0.9, z(3), "lab_line");
  }
  for (const x of [-0.78, -0.16, 0.16, 0.78]) {
    for (const y of [-0.78, -0.16, 0.16, 0.78]) slab(x - 0.02, y - 0.02, x + 0.02, y + 0.02, 3, "bolt_dk");
  }
  // vent slats in one plate, status lights and a quiet light strip in two others
  for (const y of [-0.62, -0.47, -0.32]) slab(0.24, y, 0.68, y + 0.04, 2, "lab_dark");
  for (const [x, c] of [[-0.6, "lab_light"], [-0.47, "lab_light"], [-0.34, "lab_dark"]]) slab(x - 0.02, 0.46, x + 0.02, 0.5, 3, c);
  slab(0.26, 0.54, 0.66, 0.58, 3, "lab_light");
  return g.mesh();
};

// small ground decor: heads face the camera, four silhouettes (tulip, buttercup, bellflower, daisy)
function flower(rows, keys, front) {
  const g = new Grid([0.0364, 0.0377, 0.036], [-0.128, 0, -0.054], [0.127, 0.49, 0.054]);
  g.art(rows, 1, keys);
  if (front) g.art(front, 2, keys);
  return g.mesh();
}
const STALK = ["...S...", "...S...", "LL.S...", ".LLS...", "...SLL.", "...S.LL", "...S..."];
const FK = (petal) => ({ P: petal, C: "lane", N: "wood_dk", S: "stem", L: "leaf" });
M.flower_red = () => flower(["P..P..P", "PP.P.PP", "PPPPPPP", "PPPPPPP", ".PPPPP.", "..PPP..", ...STALK], FK("flower_r"));
M.flower_yellow = () => flower([".PP.PP.", "PPPPPPP", "PPNNNPP", ".PNNNP.", "PPPPPPP", ".PP.PP.", ...STALK], FK("flower_y"),
  ["", "", "..NNN..", "..NNN..", "", "", "", "", "", "", "", "", ""]);
M.flower_blue = () => flower(["..SSS..", ".S...S.", ".S..PPP", "PPP.PPP", "PPPSP.P", "P.PS...", ...STALK], FK("flower_b"));
M.flower_white = () => flower(["..PPP..", "P.PPP.P", "PPPCPPP", "PPCCCPP", "PPPCPPP", "P.PPP.P", "..PPP..",
  ...STALK.slice(1)], FK("flower_w"), ["", "", "...C...", "..CCC..", "...C...", "", "", "", "", "", "", "", ""]);

M.stump = () => {
  const g = new Grid(0.044, [-0.31, 0, -0.31], [0.31, 0.46, 0.25]);
  const cz = -0.03;
  g.box(-0.24, 0, -0.27, 0.24, 0.46, 0.21, (x, y, z) => {
    const d = Math.hypot(x, z - cz), a = Math.atan2(z - cz, x);
    if (d > 0.225) return undefined;
    if (y > 0.42) {
      // growth rings on the cut
      if (d > 0.18) return "trunk";
      return d > 0.13 ? "wood_lt" : d > 0.085 ? "wood_grain" : d > 0.035 ? "wood_lt" : "wood_dk";
    }
    return Math.floor((a + Math.PI) * 3.2) % 3 === 0 ? "trunk_dk" : "trunk";
  });
  // roots flaring at the base
  for (const [x, z] of [[-0.31, 0.0], [0.31, -0.08], [-0.12, 0.25], [0.04, -0.31]]) {
    for (const [t, h, c] of [[0.72, 0.14, "trunk"], [1.0, 0.055, "trunk_dk"]]) {
      g.box(x * t - 0.045, 0, cz + (z - cz) * t - 0.045, x * t + 0.045, h, cz + (z - cz) * t + 0.045, c);
    }
  }
  // mushroom and a sprout
  g.box(0.16, 0, 0.18, 0.2, 0.1, 0.22, "white");
  g.box(0.11, 0.1, 0.13, 0.25, 0.16, 0.25, "flower_r");
  g.box(0.15, 0.17, 0.17, 0.21, 0.2, 0.21, "flower_r");
  g.box(0.13, 0.13, 0.23, 0.16, 0.16, 0.25, "white");
  g.box(-0.29, 0.28, -0.03, -0.23, 0.32, 0.02, "leaf_dk");
  g.box(-0.31, 0.32, -0.03, -0.27, 0.38, 0.02, "leaf_lt");
  return g.mesh();
};

M.crate = () => {
  const g = new Grid(0.04, [-0.3, 0, -0.3], [0.3, 0.56, 0.3]);
  // plank core, one voxel inside the frame
  g.box(-0.26, 0.04, -0.26, 0.26, 0.52, 0.26, (x, y) => (Math.abs(y - 0.2) < 0.02 || Math.abs(y - 0.36) < 0.02 ? "wood_grain" : "wood"));
  const lo = [-0.3, 0, -0.3], hi = [0.3, 0.56, 0.3];
  // twelve frame beams and metal corners
  g.box(-0.3, 0, -0.3, 0.3, 0.56, 0.3, (x, y, z) => {
    const near = [x, y, z].map((v, k) => Math.min(v - lo[k], hi[k] - v));
    if (near.filter((d) => d < 0.075).length < 2 || near.filter((d) => d < 0.04).length < 1) return undefined;
    if (near.every((d) => d < 0.085)) return "bolt_dk";
    return y > 0.5 ? "wood_lt" : "wood_dk";
  });
  // diagonal brace on the front, a metal band on the sides
  g.line(-0.22, 0.08, 0.22, 0.48, 0.07, 0.28, 0.3, "wood_lt");
  // lid planks
  g.box(-0.22, 0.54, -0.22, 0.22, 0.54, 0.22, (x, y, z) => (Math.abs(z) < 0.02 ? "wood_grain" : "wood_lt"));
  return g.mesh();
};

M.fence = () => {
  const g = new Grid(0.04, [-0.63, 0, -0.08], [0.63, 0.84, 0.08]);
  // posts with caps
  for (const s of [1, -1]) {
    g.box(s * 0.55 - 0.055, 0, -0.06, s * 0.55 + 0.055, 0.78, 0.06, "wood_dk");
    g.box(s * 0.55 - 0.08, 0.76, -0.08, s * 0.55 + 0.08, 0.8, 0.08, "wood");
    g.box(s * 0.55 - 0.04, 0.82, -0.04, s * 0.55 + 0.04, 0.84, 0.04, "wood_lt");
  }
  // uneven rails behind uneven pointed pickets
  g.poly([[-0.51, 0.17], [0.51, 0.21], [0.51, 0.29], [-0.51, 0.25]], -0.04, 0.0, "wood_grain");
  g.poly([[-0.51, 0.47], [0.51, 0.45], [0.51, 0.53], [-0.51, 0.55]], -0.04, 0.0, "wood_grain");
  [[-0.31, 0.68, "wood"], [-0.1, 0.74, "wood_lt"], [0.11, 0.66, "wood"], [0.31, 0.72, "wood_lt"]].forEach(([x, h, c]) => {
    g.box(x - 0.065, 0.04, 0.0, x + 0.065, h - 0.08, 0.04, c);
    g.box(x - 0.025, h - 0.08, 0.0, x + 0.025, h, 0.04, c);
    for (const y of [0.22, 0.5]) g.box(x - 0.01, y, 0.06, x + 0.01, y + 0.02, 0.06, "bolt_dk");
  });
  return g.mesh();
};

M.sign = () => {
  const g = new Grid(0.035, [-0.42, 0, -0.053], [0.5, 1.1, 0.055]);
  g.box(-0.05, 0, -0.053, 0.05, 1.1, -0.01, "wood_dk"); // post
  g.box(-0.06, 1.07, -0.053, 0.06, 1.1, -0.01, "wood_lt");
  // arrow board made of two planks
  g.poly([[-0.42, 0.7], [0.3, 0.7], [0.3, 0.63], [0.51, 0.86], [0.3, 1.09], [0.3, 1.02], [-0.42, 1.02]], -0.02, 0.02,
    (x, y) => (Math.abs(y - 0.86) < 0.018 ? "wood_dk" : y > 0.86 ? "wood_lt" : "wood"));
  // painted arrow and nails
  g.box(-0.3, 0.81, 0.04, 0.12, 0.91, 0.055, "boost_arrow");
  g.poly([[0.1, 0.73], [0.33, 0.86], [0.1, 0.99]], 0.04, 0.055, "boost_arrow");
  for (const y of [0.76, 0.97]) g.box(-0.38, y, 0.04, -0.35, y + 0.03, 0.055, "bolt_dk");
  // stones at the foot
  g.box(-0.16, 0, -0.053, -0.04, 0.09, 0.055, "rock");
  g.box(0.03, 0, -0.02, 0.17, 0.06, 0.055, "rock_lt");
  g.box(-0.06, 0, 0.01, 0.03, 0.035, 0.055, "rock_dk");
  return g.mesh();
};

module.exports = M;
