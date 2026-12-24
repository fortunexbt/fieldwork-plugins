import { calm, clamp, count, drag, h, size } from '../lib.js';

export const accepts = 'A .glb, or a .gltf together with its .bin and pictures.';
export const types = '.glb,.gltf,.bin,.png,.jpg,.jpeg,.webp,.ktx2';
export function own(files) {
  const name = Object.keys(files).find((file) => /\.gl(b|tf)$/i.test(file));
  if (!name) return { error: 'There is no .glb or .gltf among those files.' };
  return { steps: [{ name: 'inspect', argv: ['inspect', '--input', name, '--triangles', 'triangles.bin'] }], files };
}

const VERTEX = `#version 300 es
in vec3 place; in vec3 side; in float area; uniform mat4 view; uniform float scale; out float pixels; out vec3 normal;
void main() { gl_Position = view * vec4(place, 1.0); pixels = area * scale; normal = side; }`;
// Below four pixels a triangle wastes shading work. Orange is under, blue is over.
const FRAGMENT = `#version 300 es
precision highp float; in float pixels; in vec3 normal; uniform vec3 light; out vec4 colour;
void main() {
  float heat = clamp(log2(max(pixels, 0.03) / 4.0) / 5.0, -1.0, 1.0);
  vec3 cold = mix(vec3(0.72, 0.83, 0.90), vec3(0.10, 0.27, 0.45), max(heat, 0.0));
  vec3 hot = mix(vec3(1.0, 0.74, 0.45), vec3(0.86, 0.22, 0.05), clamp(-heat * 1.6, 0.0, 1.0));
  float lit = 0.62 + 0.38 * abs(dot(normalize(normal), light));
  colour = vec4((heat < 0.0 ? hot : cold) * lit, 1.0);
}`;

export async function mount(host, runs) {
  const run = runs.get('inspect'), { data } = run.result, { surface } = data;
  if (surface?.status !== 'measured' || !run.has('triangles.bin')) { host.append(h('p', { class: 'readout' }, `${run.result.summary} Its triangles could not be decoded here, so there is no picture.`)); return; }
  const bytes = await run.file('triangles.bin'), raw = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), total = raw.length / 16;
  const { min, max, diagonal } = surface.bounds, middle = min.map((value, axis) => (value + max[axis]) / 2), areas = new Float32Array(total), mesh = new Float32Array(total * 21);
  for (let index = 0; index < total; index += 1) {
    const from = index * 16, point = (corner, axis) => raw[from + corner * 3 + axis], a = [0, 1, 2].map((axis) => point(1, axis) - point(0, axis)), b = [0, 1, 2].map((axis) => point(2, axis) - point(0, axis));
    const normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    areas[index] = raw[from + 15];
    for (let corner = 0; corner < 3; corner += 1) { const to = index * 21 + corner * 7; for (let axis = 0; axis < 3; axis += 1) { mesh[to + axis] = (point(corner, axis) - middle[axis]) / diagonal; mesh[to + 3 + axis] = normal[axis]; } mesh[to + 6] = areas[index]; }
  }
  areas.sort();
  const node = h('canvas', { class: 'model', role: 'img', tabindex: 0, 'aria-label': `The model, ${count(total)} triangles coloured by size on screen.` }), gl = node.getContext('webgl2', { antialias: true, alpha: true });
  const line = h('p', { class: 'readout', 'aria-live': 'polite' });
  let across = 135, turn = 0.7, tilt = 0.28, waiting = false, dead = false;
  const slider = h('input', { type: 'range', min: 5, max: 10.5, step: 0.01, value: Math.log2(across), 'aria-label': 'Size on screen, in pixels', oninput() { across = 2 ** Number(slider.value); say(); draw(); } });
  const actual = h('canvas', { class: 'actual', 'aria-hidden': 'true' });
  const say = () => { const limit = 4 / ((across / diagonal) ** 2 / 2); let from = 0, to = total; while (from < to) { const at = (from + to) >> 1; if (areas[at] < limit) from = at + 1; else to = at; } line.textContent = `Drawn ${Math.round(across)} pixels across, ${count(from)} of ${count(total)} triangles cover under 4 pixels each.`; };
  let paint = null;
  if (gl) {
    const program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) { const shader = gl.createShader(kind); gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader); }
    gl.linkProgram(program); gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    for (const [name, width, offset] of [['place', 3, 0], ['side', 3, 12], ['area', 1, 24]]) { const at = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, width, gl.FLOAT, false, 28, offset); }
    const [view, scale, light] = ['view', 'scale', 'light'].map((name) => gl.getUniformLocation(program, name));
    gl.enable(gl.DEPTH_TEST);
    paint = () => {
      waiting = false;
      const ratio = Math.min(devicePixelRatio || 1, 2), width = Math.round(node.clientWidth * ratio), height = Math.round(node.clientHeight * ratio);
      if (dead || !width) return;
      if (node.width !== width || node.height !== height) { node.width = width; node.height = height; }
      const zoom = 1.9, [c, s, k, t] = [Math.cos(turn), Math.sin(turn), Math.cos(tilt), Math.sin(tilt)], aspect = width / height, fit = Math.min(1, aspect);
      gl.viewport(0, 0, width, height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(view, false, [zoom * c * fit / aspect, zoom * s * t * fit, s * k, 0, 0, zoom * k * fit, -t, 0, zoom * s * fit / aspect, -zoom * c * t * fit, -c * k, 0, 0, 0, 0, 1]);
      gl.uniform1f(scale, (across / diagonal) ** 2 / 2); gl.uniform3f(light, s * 0.6 + 0.3, 0.7, c * 0.6);
      gl.drawArrays(gl.TRIANGLES, 0, total * 3);
      // The same picture at the size being talked about.
      const small = Math.max(8, Math.round(across / zoom * 2 / fit)), context = actual.getContext('2d');
      actual.width = actual.height = Math.min(small, 170);
      if (small <= 170) { const edge = Math.min(width, height); context.drawImage(node, (width - edge) / 2, (height - edge) / 2, edge, edge, 0, 0, small, small); }
      actual.hidden = small > 170;
    };
  }
  const draw = () => { if (paint && !waiting) { waiting = true; requestAnimationFrame(paint); } };
  let held;
  drag(node, ({ dx, dy, first }) => { if (first) { held = [turn, tilt]; return; } spinning = false; turn = held[0] + dx / 130; tilt = clamp(held[1] + dy / 160, -1.4, 1.4); draw(); });
  node.addEventListener('keydown', (event) => { const step = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[event.key]; if (step) { event.preventDefault(); spinning = false; turn += step[0]; tilt = clamp(tilt + step[1], -1.4, 1.4); draw(); } });
  new ResizeObserver(draw).observe(node);
  // One slow turn on arrival shows it is a solid thing, then it waits for a hand.
  let spinning = !calm.matches;
  const start = performance.now();
  const spin = (now) => { if (!spinning || dead || now - start > 2600) return; turn = 0.7 + 0.9 * (1 - (1 - Math.min(1, (now - start) / 2600)) ** 3); draw(); requestAnimationFrame(spin); };
  requestAnimationFrame(spin);
  say();
  const [picture] = data.textures ?? [];
  host.append(h('div', { class: 'above' }, h('h3', {}, 'Which triangles are too small to draw')), h('div', { class: 'viewer' }, node, h('figure', {}, actual, h('figcaption', {}, 'At that size'))),
    h('label', { class: 'wide-range' }, h('span', {}, 'Far away'), slider, h('span', {}, 'Close up')), line,
    h('p', { class: 'key' }, h('i', { class: 'hot' }), 'under 4 pixels', h('i', { class: 'cold' }), 'over'),
    h('p', { class: 'note' }, `Drag to turn it.${surface.skinned_bind_pose ? ' It is shown in the pose it was modelled in.' : ''}${picture?.gpu_bytes ? ` Its ${size(picture.file_bytes)} picture takes ${size(picture.gpu_bytes)} of graphics memory.` : ''}`));
  return () => { dead = true; gl?.getExtension('WEBGL_lose_context')?.loseContext(); };
}
