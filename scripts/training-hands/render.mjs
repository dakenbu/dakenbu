import {
  pitch,
  bind,
  norm,
  add,
  cross,
  dot,
  faces,
  mul,
  pose,
  sub,
  unit,
  joints,
  weights,
  vertices,
} from "./rig.mjs";

const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x) => Math.max(0, Math.min(1, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// Join duplicate positions on texture seams for smooth silhouette and normals.
const weld = new Map(),
  ids = [];
const newIndex = vertices.map((p, i) => {
  const id = p.map((x) => x.toFixed(3)).join("/");
  if (!weld.has(id)) {
    weld.set(id, ids.length);
    ids.push(i);
  }
  return weld.get(id);
});
const tris = Array.from({ length: faces.length / 3 }, (_, i) => [
  newIndex[faces[3 * i]],
  newIndex[faces[3 * i + 1]],
  newIndex[faces[3 * i + 2]],
]);

// Loop subdivision, including per-vertex pigment.
function subdivide(verts, triangles) {
  const points = verts.slice(),
    out = [];
  const edges = new Map(),
    neighbors = verts.map(() => []);
  function edge(i, j, k) {
    const id = Math.min(i, j) * verts.length + Math.max(i, j);
    let index = edges.get(id);
    if (index !== undefined) {
      points[index] = points[index].map((x, h) => x + (verts[k][h] - 0.5 * (verts[i][h] + verts[j][h])) * 0.125);
    } else {
      index = points.length;
      edges.set(id, index);
      neighbors[i].push(j);
      neighbors[j].push(i);
      points.push(verts[i].map((x, h) => (x + verts[j][h]) * 0.4375 + 0.125 * verts[k][h]));
    }
    return index;
  }
  for (const [i, j, k] of triangles) {
    const a = edge(i, j, k),
      b = edge(j, k, i),
      c = edge(k, i, j);
    out.push([i, a, c], [a, j, b], [c, b, k], [a, b, c]);
  }
  verts.forEach((v, i) => {
    const nn = neighbors[i];
    const t = nn.length === 3 ? 9 / 16 : 3 / 8;
    points[i] = v.map((x, h) => mix(x, nn.reduce((s, k) => s + verts[k][h], 0) / nn.length, t));
  });
  return [points, out];
}

// Skin coordinates in the bind pose travel with the animated mesh.
function markings(i) {
  const j = joints[4 * i],
    finger = Math.floor(j / 5),
    k = finger * 5 + 1;
  const f = unit(sub(bind[k], bind[k + 1]));
  const side = unit(cross(finger === 4 ? [0.84, 0, 0.54] : [0, 0, 1], f));
  const d = sub(vertices[i], bind[k]);
  const r = [4.0, 4.65, 5.1, 4.75, 5.65][finger];
  const u = dot(side, d),
    v = dot(f, d);
  return [u / r, v, dot(cross(f, side), d), norm(sub(bind[k], bind[k + 1])), finger];
}

function detail(attrs) {
  const [u, v, z, pip, finger] = attrs;
  const pad = smooth(1.6, 3.9, z);
  if (v < -39 || !pad) return [0, 0];
  // Arched crescents at the middle and distal knuckles.
  const middle = v + pip - 0.72 * (1 - u * u) - u * 0.5;
  const crease = (k, width) =>
    (1 - smooth(0.05, 0.52, Math.abs(k))) * (1 - smooth(width - 0.5, width, Math.abs(u)));
  let line = crease(middle, 1.24) * 0.6 + crease(middle + 2.15, 0.87) * 0.38 + crease(v + 0.65 * u * u, 1) * 0.58;
  const x = u + [0, -0.1, 0.13, 0.18, 0.1][Math.round(finger)];
  const y = (v - [13, 11.7, 10.4, 12.35, 14.5][Math.round(finger)]) / 6.4;
  const nail = (Math.abs(x) ** 2.45 + Math.abs(y) ** 2.45) ** (1 / 2.45);
  line += 0.9 * (1 - smooth(0.025, 0.14, Math.abs(nail - 1)));
  return [pad * line, pad * (1 - smooth(0.86, 1, nail))];
}

function geometry(opts) {
  const { points, rotations } = pose(opts);
  const v = ids.map((i) => {
    let ink = 0;
    for (let k = 4 * i; k < 4 * i + 4; k++) {
      const bone = joints[k];
      if (Math.floor(bone / 5) === opts.finger) ink += weights[k] * [1, 1, 1, 0.54, 0][bone % 5];
    }
    const attrs = markings(i);
    const [u, along, z, pip, n] = attrs;
    let p = points[i];
    const b = n * 5 + 1;
    if (n < 4) {
      const side = unit(cross([0, 0, 1], unit(sub(bind[b], bind[b + 1]))));
      const joint = smooth(10, 0, Math.abs(along + pip));
      const taper = smooth(-63, -42, along) * smooth(20, 0, along);
      const bulge = (0.53 + 0.29 * joint) * taper;
      const width = bulge * Math.min(1, Math.max(-1, u));
      // Add volume at the knuckles.
      const lateral = rotations[Math.min(b + 2, Math.max(b, joints[4 * i]))](side);
      p = add(p, mul(lateral, width));
      p[2] +=
        smooth(3, 6, z) *
        (1.05 * joint + 0.9 * smooth(13, 0, Math.abs(along + pip + 36))) *
        smooth(1.4, 0.25, Math.abs(u));
    }
    return [...p, ink, ...attrs];
  });
  return subdivide(...subdivide(v, tris));
}
// Z-buffer with barycentric interpolation of light and skin coordinates.
function raster(verts, triangles, w, h, opts) {
  const depth = new Float32Array(w * h).fill(-1000);
  const shade = new Float32Array(w * h),
    pigment = new Float32Array(w * h);
  const normals = verts.map(() => [0, 0, 0]);
  for (const [i, j, k] of triangles) {
    const n = cross(sub(verts[j], verts[i]), sub(verts[k], verts[i]));
    for (const idx of [i, j, k]) normals[idx] = add(normals[idx], n);
  }
  // Orthographic view just off vertical so the viewer can see the
  // fingertips in front of the first joint. Project one key to 94/640
  // of the tile width. In the left tile A lies at 217/640 of its width.
  const theta = 0.405,
    s = Math.sin(theta),
    c = Math.cos(theta);
  const extended = !!opts.row;
  const scale = w / (extended ? 768 : 640);
  // Reserve extra room on the inside edge for the stretch from J to 6.
  const originX = extended ? (opts.row === -2 ? 255 : 281) : 217;
  // Match the 10.2% row pitch of the diagram after the oblique projection.
  const originY = extended ? (opts.row === -2 ? 297 : 169) + opts.row * (102 - c * 94) * opts.travel : 78;
  const light = unit([-0.64, 0.17, 1]);
  const line = new Float32Array(w * h),
    nail = new Float32Array(w * h);
  const screen = verts.map(([x, y, z, ink, ...attrs], i) => {
    return [
      ((x * 94) / pitch + originX) * scale,
      (((c * y + s * z) * 94) / pitch + originY) * scale,
      c * z - s * y,
      ink,
      -dot(unit(normals[i]), light),
      ...attrs,
    ];
  });
  for (const [i, j, k] of triangles) {
    const a = screen[i],
      b = screen[j],
      c = screen[k];
    const [x, y] = a,
      dx = b[0] - x,
      dy = b[1] - y,
      ex = c[0] - x,
      ey = c[1] - y;
    const det = dx * ey - ex * dy;
    if (Math.abs(det) < 1e-5) continue;
    const top = Math.max(0, Math.ceil(Math.min(y, b[1], c[1]))),
      bottom = Math.min(h - 1, Math.max(y, b[1], c[1]));
    const left = Math.max(0, Math.ceil(Math.min(x, b[0], c[0]))),
      right = Math.min(w - 1, Math.max(x, b[0], c[0]));
    for (let py = top; py <= bottom; py++)
      for (let px = left; px <= right; px++) {
        const u = ((px - x) * ey - (py - y) * ex) / det,
          v = ((py - y) * dx - (px - x) * dy) / det,
          t = 1 - u - v;
        if (u < 0 || v < 0 || t < 0) continue;
        const idx = py * w + px,
          z = t * a[2] + u * b[2] + v * c[2];
        if (z > depth[idx]) {
          depth[idx] = z;
          shade[idx] = t * a[4] + u * b[4] + v * c[4];
          pigment[idx] = t * a[3] + u * b[3] + v * c[3];
          if (a[6] > -44 || b[6] > -44 || c[6] > -44) {
            const attrs = [];
            for (let l = 5; l < 10; l++) attrs.push(t * a[l] + u * b[l] + v * c[l]);
            [line[idx], nail[idx]] = detail(attrs);
          } else line[idx] = nail[idx] = 0;
        }
      }
  }
  return { depth, shade, pigment, line, nail };
}
const shadow = [202, 174, 145],
  middle = [238, 218, 188],
  paper = [255, 249, 234];
const dark = [11, 67, 52],
  green = [23, 100, 72],
  mint = [60, 136, 103];
function tones(s, ao, lit) {
  const a = lit ? dark : shadow,
    b = lit ? green : middle,
    c = lit ? mint : paper;
  const s1 = 0.25 * smooth(-0.44, 0.35, s) + 0.75 * smooth(-0.1, 0.02, s);
  const s2 = 0.33 * smooth(0.16, 0.97, s) + 0.67 * smooth(0.54, 0.66, s);
  return b.map((ch, k) => mix(mix(a[k], ch, s1), c[k], s2) * (1 - ao * 0.25));
}
// Use changes in depth to ink silhouettes and cast soft shadows in the gaps.
function paint({ depth, shade, pigment, line, nail }, w, h, opts) {
  const rgba = Buffer.alloc(w * h * 4);
  const r = Math.round((3.1 * w) / (opts.row ? 768 : 640));
  const tipEnd = opts.row ? (((opts.row === -2 ? 297 : 169) + opts.row * 102 * opts.travel) * w) / 768 : null;
  const dirs = [1, -1, w, -w];
  const offsets = dirs.map((d) => d * r);
  const diag = Math.round(0.707 * r);
  offsets.push(diag * (1 + w), diag * (1 - w), diag * (-1 + w), diag * (-1 - w));
  for (let i = 0; i < depth.length; i++) {
    const z = depth[i];
    if (z < -500 || i >= (h - 5) * w) continue;
    let edge = 0,
      ao = 0;
    for (const off of offsets) {
      const dz = z - (depth[i + off] ?? z);
      edge = Math.max(edge, smooth(3.6, 7, dz));
      ao += smooth(1, 18, (depth[i + off * 5] ?? z) - z);
    }
    ao /= offsets.length;
    // Let the skin weights soften the transition at the base of the finger.
    const lit = smooth(0.16, 0.92, pigment[i]);
    const normal = tones(shade[i], ao, false),
      highlight = tones(shade[i], ao, true);
    for (let k = 0; k < 3; k++) {
      const surface = mix(normal[k], highlight[k], lit);
      const lighter = mix(surface, [255, 251, 238][k], nail[i] * (0.81 - 0.48 * lit));
      const contour = mix(lighter, mix([104, 81, 59][k], 241, lit), line[i] * 0.66);
      // Leave a narrow light contour where a green finger meets the green key.
      const y = Math.floor(i / w);
      const tip = lit * (tipEnd === null ? smooth(0.31, 0.23, y / h) : smooth(0.074, 0.023, (y - tipEnd) / w));
      const ink = mix([53, 59, 51][k], [221, 241, 226][k], tip);
      rgba[i * 4 + k] = mix(contour, ink, edge);
    }
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}
export function frame(opts, w, h) {
  return paint(raster(...geometry(opts), w, h, opts), w, h, opts);
}
