import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Specific to WebXR Input Profiles' generic-hand/left.glb. Its 25 joint
// transforms share a parent. The fragment below is not a general glTF loader.
const glb = readFileSync(new URL("left.glb", import.meta.url));
if (
  createHash("sha256").update(glb).digest("hex") !==
  "bc67783144944ea1cda54d9247885825ea5fb9d4651469fe7d00be517a5c2b87"
) {
  throw new Error("Unexpected left.glb. Check the joint order and buffer layout before changing models.");
}
const length = glb.readUInt32LE(12);
const { accessors, bufferViews, nodes } = JSON.parse(glb.subarray(20, 20 + length));
function data(index) {
  const { bufferView, componentType } = accessors[index];
  const { byteOffset, byteLength } = bufferViews[bufferView];
  const ArrayType = { 5121: Uint8Array, 5123: Uint16Array, 5126: Float32Array }[componentType];
  return new ArrayType(
    glb.buffer,
    glb.byteOffset + 28 + length + byteOffset,
    byteLength / ArrayType.BYTES_PER_ELEMENT,
  );
}

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => Math.sqrt(dot(a, a));
export const unit = (a) => mul(a, 1 / (norm(a) || 1));

// Model -> keyboard coordinates in millimetres. X right, Y towards typist, Z above keys.
const keySpace = ([x, y, z]) => [-z * 1000, y * 1000, -x * 1000];
export const bind = nodes.slice(0, 25).map((n) => keySpace(n.translation));
const positions = data(0);
export const vertices = Array.from({ length: positions.length / 3 }, (_, i) =>
  keySpace(positions.subarray(i * 3, i * 3 + 3)),
);
export const joints = data(3),
  weights = data(4),
  faces = data(5);

export const pitch = 19.05;
const { sin, cos, atan2 } = Math;
const up = [0, 0, 1];
const basis = [[1, 0, 0], [0, 1, 0], up];
const rotate = (v, axis, angle) =>
  add(add(mul(v, cos(angle)), mul(cross(axis, v), sin(angle))), mul(axis, dot(v, axis) * (1 - cos(angle))));
const distance = (a, b) => norm(sub(a, b));
function mapFrame(forward, top) {
  const y = unit(forward);
  const x = unit(cross(y, top));
  return [x, y, cross(x, y)];
}
function swing(source, goal, sourceTop, top) {
  const from = mapFrame(source, sourceTop),
    to = mapFrame(goal, top);
  return (p) => add(add(mul(to[0], dot(from[0], p)), mul(to[1], dot(from[1], p))), mul(to[2], dot(from[2], p)));
}

// Three-link inverse kinematics. Bend in a plane pointing towards the knuckle,
// coupling the final joint to the middle one. No scaling of bones.
function solve(root, target, [a, b, c], curl, pole) {
  const axis = unit(sub(target, root)),
    d = distance(target, root);
  const plane = unit(cross(axis, pole));
  const forward = (bend) => a + b * cos(bend) + c * cos(bend * (1 + curl));
  const down = (bend) => b * sin(bend) + c * sin(bend * (1 + curl));
  let lo = 0,
    hi = 1.98;
  if (d > a + b + c || d < Math.hypot(forward(hi), down(hi))) throw new Error("Unreachable key at " + target);
  for (let i = 0; i < 28; i++) {
    const bend = (lo + hi) / 2;
    if (Math.hypot(forward(bend), down(bend)) > d) lo = bend;
    else hi = bend;
  }
  const first = atan2(down(lo), forward(lo));
  const p1 = add(root, mul(rotate(axis, plane, first), a));
  const p2 = add(p1, mul(rotate(axis, plane, first - lo), b));
  return [root, p1, p2, target];
}

// Per-digit offsets in mm. The joints in the GLB end inside the fingertip.
// Pad depth, height and lateral lean are tuned to the vertices of this mesh.
// Each chain runs from metacarpal (4) to tip (0), with no thumb intermediate joint.
const digits = [
  { pad: 3.6, y: 4.2, z: 6.4, lean: -0.14, curl: 0.5 },
  { pad: 5.3, y: 1.6, z: 7.6, lean: -0.236, curl: 0.37 },
  { pad: 6.4, y: 0.5, z: 7.6, lean: -0.28, curl: 0.33 },
  { pad: 5, y: 2.2, z: 6.9, lean: -0.24, curl: 0.5 },
  { pad: 4.5, curl: 0.45 },
];
export function pose({ reach = 0, finger = -1, press = 0, dx = 0, row = 0, travel = 1 } = {}) {
  // Shift the palm for distant rows. The other fingers can rise with the
  // hand, but the active digit has to travel all the way to its key.
  const moving = row !== 0 && finger !== 4;
  const forward = moving && row < 0;
  // Z, X and C are offset toward the index finger. Fan the neighbouring
  // fingers slightly so there is room to curl the active finger underneath.
  const fan = moving && row === 1 && dx > 0 && finger < 3 ? travel : 0;
  const slide = moving ? dx * travel * (row === -2 ? 0.34 : 0.18) + 4 * fan : 0;
  const advance = forward ? [16, 7, 6, 11][finger] + (row === -2 ? 18 : 0) + Math.max(0, dx - 8) * 0.31 : 0;
  const pull = (finger === 4 ? -9 : moving && row > 0 ? (fan ? 13 : 9) : -advance) * travel;
  // A straighter fingertip lands on a different part of the curved pad.
  const padX = forward && finger === 3 && dx > -10 ? 4.2 : 0;
  const padY = forward
    ? [0, 2.3, 2.3, dx > 20 ? -0.4 : 1.1][finger]
    : moving
      ? [-1.4, -0.5, -0.5, -0.9][finger]
      : 0;
  const yaw = 0.324 + reach * 0.03 + slide * 0.004;
  const turn = (p) => rotate(rotate(rotate(p, basis[0], -0.115), basis[1], -0.03), up, yaw);
  // Position the palm around the base of the middle finger, joint 13.
  const mc = [19 + 3 * reach + slide, 51.5 - 2 * reach + pull, 45.5 - press * 0.55 + 0.08 * pull];
  const goal = bind.map((p) => add(mc, turn(sub(p, bind[13]))));
  const rotations = bind.map(() => turn);
  for (let i = 0; i < 5; i++) {
    const thumb = i === 4;
    const j = i * 5 + 3;
    const digit = digits[i];
    // Lift the index clear of both keycaps while travelling between F and G.
    const arc = i === 3 ? Math.sin(Math.PI * reach) : 0;
    const lifted = finger === i ? 4.5 - 7.5 * press + 2 * arc : 5 * arc;
    const active = finger === i;
    const arcLift = Math.sin(Math.PI * travel) * 5;
    const target = thumb
      ? active
        ? [75, 44 - 9 * travel, 9.6 + lifted]
        : [74 + slide * 0.9, 44 + pull * (pull > 0 ? 1 : 0.45), 9.6 + Math.abs(pull) * 0.15]
      : [
          pitch * (i + (i === 3 ? reach : 0)) -
            1 +
            (active ? (dx + padX) * travel : slide * 0.65 + (i > finger ? 12 * fan : 0)),
          digit.y + (active ? (row * pitch + padY) * travel - 0.65 * press : pull * (row === 1 ? 0.15 : 0.48)),
          digit.z + lifted + (active ? arcLift : Math.abs(pull) * 0.26),
        ];
    const lengths = [j, j - 1, j - 2].map((k) => distance(bind[k], bind[k - 1]));
    lengths[2] += digit.pad;
    const pole = thumb ? [0.74, 0, 0.7] : [digit.lean, 0, 1];
    const chain = solve(goal[j], target, lengths, digit.curl, pole);
    // Keep a common flexion axis even as the last joint passes vertical.
    const lateral = cross(sub(target, chain[0]), pole);
    for (let k = 0; k < 3; k++) {
      const b = j - k;
      const original = sub(bind[b - 1], bind[b]);
      const delta = sub(chain[k + 1], chain[k]);
      goal[b] = chain[k];
      rotations[b] = swing(original, delta, thumb ? [0.84, 0, 0.54] : up, cross(lateral, delta));
    }
    rotations[j - 3] = rotations[j - 2];
    goal[j - 3] = add(goal[j - 2], rotations[j - 2](sub(bind[j - 3], bind[j - 2])));
  }
  // Linear blend skinning using the four influences from the original mesh.
  const points = vertices.map((v, i) => {
    let p = [0, 0, 0];
    for (let k = i * 4; k < i * 4 + 4; k++) {
      const j = joints[k];
      if (weights[k]) p = add(p, mul(add(rotations[j](sub(v, bind[j])), goal[j]), weights[k]));
    }
    return p;
  });
  return { points, goal, rotations };
}
