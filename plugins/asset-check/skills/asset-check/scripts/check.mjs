// Written by scripts/sync_contract.py from checks/asset-check.mjs and checks/core.mjs. Edit those.
const TOOL = "asset-check";

// Decodes the model with typed arrays and measures it again: areas by Heron's formula
// where the tool uses a cross product, distinct vertices by their raw bytes.
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const TOP = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
const NAMES = { 5120: "BYTE", 5121: "UNSIGNED_BYTE", 5122: "SHORT", 5123: "UNSIGNED_SHORT", 5125: "UNSIGNED_INT", 5126: "FLOAT" };
const MODES = ["POINTS", "LINES", "LINE_LOOP", "LINE_STRIP", "TRIANGLES", "TRIANGLE_STRIP", "TRIANGLE_FAN"];

function unpack(bytes) {
  if (text(bytes.subarray(0, 4)) !== "glTF") return { document: JSON.parse(text(bytes)), binary: null };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = {};
  for (let position = 12; position + 8 <= bytes.length;) {
    const size = view.getUint32(position, true), kind = view.getUint32(position + 4, true), part = bytes.subarray(position + 8, position + 8 + size);
    if (kind === 0x4e4f534a) out.document = JSON.parse(text(part)); else if (kind === 0x004e4942) out.binary = part;
    position += 8 + size;
  }
  return out;
}
const inline = async (uri) => new Uint8Array(await (await fetch(uri)).arrayBuffer());

function reader(document, buffers) {
  return (index) => {
    const item = document.accessors[index], width = WIDTH[item.type], Kind = ARRAYS[item.componentType], size = Kind.BYTES_PER_ELEMENT * width, out = new Uint8Array(item.count * size);
    const copy = (viewIndex, offset, count, length, stride, put) => {
      const view = document.bufferViews[viewIndex], source = buffers[view.buffer], from = (view.byteOffset ?? 0) + offset;
      for (let row = 0; row < count; row += 1) put(row, source.subarray(from + row * (stride ? view.byteStride ?? length : length), from + row * (stride ? view.byteStride ?? length : length) + length));
    };
    if (item.bufferView !== undefined) copy(item.bufferView, item.byteOffset ?? 0, item.count, size, true, (row, part) => out.set(part, row * size));
    if (item.sparse) {
      const { indices, values, count } = item.sparse, Index = ARRAYS[indices.componentType], places = new Uint8Array(count * Index.BYTES_PER_ELEMENT);
      copy(indices.bufferView, indices.byteOffset ?? 0, count, Index.BYTES_PER_ELEMENT, false, (row, part) => places.set(part, row * Index.BYTES_PER_ELEMENT));
      const where = new Index(places.buffer);
      copy(values.bufferView, values.byteOffset ?? 0, count, size, false, (row, part) => out.set(part, where[row] * size));
    }
    const list = new Kind(out.buffer);
    return { rows: item.count, width, size, bytes: out, values: item.normalized && TOP[item.componentType] ? Float64Array.from(list, (value) => Math.max(-1, value / TOP[item.componentType])) : list };
  };
}
const corners = (mode, count) => (mode === 4 ? Array.from({ length: Math.floor(count / 3) }, (_, i) => [3 * i, 3 * i + 1, 3 * i + 2]) : Array.from({ length: Math.max(0, count - 2) }, (_, i) => (mode === 6 ? [0, i + 1, i + 2] : i % 2 ? [i + 1, i, i + 2] : [i, i + 1, i + 2])));
const triangles = (mode, count) => (mode < 4 ? 0 : mode === 4 ? Math.floor(count / 3) : Math.max(0, count - 2));

function turn(node, [x, y, z]) {
  if (node.matrix) { const m = node.matrix; return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]; }
  const [sx, sy, sz] = node.scale ?? [1, 1, 1], [a, b, c, w] = node.rotation ?? [0, 0, 0, 1], [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [px, py, pz] = [x * sx, y * sy, z * sz], [ux, uy, uz] = [2 * (b * pz - c * py), 2 * (c * px - a * pz), 2 * (a * py - b * px)];
  return [px + w * ux + b * uz - c * uy + tx, py + w * uy + c * ux - a * uz + ty, pz + w * uz + a * uy - b * ux + tz];
}
function picture(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) === 0x89504e47) return [view.getUint32(16), view.getUint32(20)];
  if (view.getUint16(0) === 0xffd8) for (let at = 2; at + 9 < bytes.length; at += 2 + view.getUint16(at + 2)) if (bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(bytes[at + 1])) return [view.getUint16(at + 7), view.getUint16(at + 5)];
  return null;
}

const rules = {
  async inspect(run) {
    const bytes = await run.input(run.data.source.name), { document, binary } = unpack(bytes), { data } = run;
    const args = run.result.provenance.arguments, asked = (name) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : null);
    run.same("source", { name: run.result.provenance.inputs[0].name, format: binary !== undefined && binary !== null || text(bytes.subarray(0, 4)) === "glTF" ? "glb" : "gltf", bytes: bytes.length, asset_version: document.asset.version, generator: document.asset.generator ?? null }, "The source is described correctly.", "Read the file's own header.");
    const buffers = [], sizes = new Map();
    const outside = async (uri) => { const name = decodeURIComponent(uri), found = await run.world.file(name) ?? await run.world.file(name.split("/").at(-1)); if (found) sizes.set(name, found.length); return found; };
    for (const buffer of document.buffers ?? []) buffers.push(buffer.uri === undefined ? binary : buffer.uri.startsWith("data:") ? await inline(buffer.uri) : await outside(buffer.uri));
    for (const [name, size] of sizes) { const item = run.result.provenance.inputs.find((input) => input.name === name.split("/").at(-1)); if (!item || item.bytes !== size || item.sha256 !== await sha256(await run.world.file(name) ?? await run.world.file(item.name))) run.record("provenance.inputs", false, `The answer is about this ${name}.`, "Hashed the file again.", [{ at: "provenance.inputs", answer: item?.sha256 ?? null, found: name }]); }
    const read = reader(document, buffers), accessors = document.accessors ?? [], meshes = document.meshes ?? [], nodes = document.nodes ?? [];
    const primitives = meshes.flatMap((mesh, mesh_index) => mesh.primitives.map((primitive, primitive_index) => {
      const mode = primitive.mode ?? 4, vertices = accessors[primitive.attributes.POSITION]?.count ?? 0, elements = primitive.indices === undefined ? vertices : accessors[primitive.indices].count;
      return { primitive, mesh_index, primitive_index, mode, vertices, elements, packed: Boolean(primitive.extensions?.KHR_draco_mesh_compression ?? primitive.extensions?.EXT_meshopt_compression), triangles: triangles(mode, elements), name: mesh.name ?? null };
    }));
    const add = (list, key) => list.reduce((sum, item) => sum + item[key], 0), open = primitives.every((item) => !item.packed) && buffers.every(Boolean);
    run.same("geometry.accessor_count", accessors.length, "The accessors are counted right.", "Counted them.");
    run.same("geometry.mesh_count", meshes.length, `The file holds ${meshes.length} meshes.`, "Counted them.");
    run.same("geometry.primitive_count", primitives.length, "The primitives are counted right.", "Counted them.");
    run.same("geometry.declared_vertices_in_mesh_primitives", add(primitives, "vertices"), "The vertices are counted right.", "Read the accessor behind each one.");
    run.same("geometry.accessors", accessors.map((item, index) => ({ index, count: item.count, type: item.type, component_type: item.componentType, component_name: NAMES[item.componentType], element_bytes: ["MAT2", "MAT3"].includes(item.type) ? SKIP : WIDTH[item.type] * ARRAYS[item.componentType].BYTES_PER_ELEMENT, range_status: SKIP })), "Every accessor is listed as it is in the file.", "Compared each one.");
    if (open) {
      run.same("geometry.vertices_in_mesh_primitives", add(primitives, "vertices"), "They can all be read.", "Read them.");
      run.same("geometry.triangle_candidates_in_mesh_primitives", add(primitives, "triangles"), `The meshes hold ${add(primitives, "triangles")} triangles.`, "Worked them out from the drawing mode.");
      primitives.forEach((item, index) => {
        for (const [key, value] of Object.entries({ mesh_index: item.mesh_index, mesh_name: item.name, primitive_index: item.primitive_index, mode: MODES[item.mode], mode_value: item.mode, position_accessor: item.primitive.attributes.POSITION, declared_vertex_count: item.vertices, vertex_count: item.vertices, element_count: item.elements, index_accessor: item.primitive.indices ?? null, material_index: item.primitive.material ?? null, triangle_candidates: item.triangles })) run.same(`geometry.primitives[${index}].${key}`, value, `Primitive ${index + 1} has the stated ${key.replaceAll("_", " ")}.`, "Read it from the file.");
      });
      MODES.forEach((mode, value) => { const list = primitives.filter((item) => item.mode === value); run.same(`geometry.topology.${mode}.primitive_count`, list.length, `${mode} primitives are counted right.`, "Counted them."); run.same(`geometry.topology.${mode}.declared_vertices`, add(list, "vertices"), `${mode} vertices are counted right.`, "Added them."); run.same(`geometry.topology.${mode}.element_count`, add(list, "elements"), `${mode} elements are counted right.`, "Added them."); run.same(`geometry.topology.${mode}.points`, value === 0 ? add(list, "elements") : 0, `${mode} points are counted right.`, "Added them."); run.same(`geometry.topology.${mode}.line_segments`, list.reduce((sum, item) => sum + (value === 1 ? Math.floor(item.elements / 2) : value === 2 ? (item.elements > 1 ? item.elements : 0) : value === 3 ? Math.max(0, item.elements - 1) : 0), 0), `${mode} segments are counted right.`, "Added them."); run.same(`geometry.topology.${mode}.triangle_candidates`, add(list, "triangles"), `${mode} triangles are counted right.`, "Added them."); });
    }
    const active = document.scene ?? (document.scenes?.length ? 0 : null);
    run.same("scene.scenes.length", document.scenes?.length ?? 0, "The scenes are counted right.", "Counted them.");
    if (data.scene.active_scene_index !== null || document.scene !== undefined) run.same("scene.active_scene_index", active, "The default scene is the right one.", "Read it from the file.");
    const drawn = [], reached = [];
    const visit = (index, parents) => { const line = [nodes[index], ...parents]; reached.push(index); if (nodes[index].mesh !== undefined) drawn.push({ index, line }); (nodes[index].children ?? []).forEach((child) => visit(child, line)); };
    (document.scenes?.[active]?.nodes ?? []).forEach((index) => visit(index, []));
    const plainScene = open && drawn.every(({ index }) => !nodes[index].extensions?.EXT_mesh_gpu_instancing), perMesh = (mesh, key) => add(primitives.filter((item) => item.mesh_index === mesh), key);
    if (plainScene && data.scene.active_scene_index === active && document.scenes?.length) {
      const at = `scene.scenes[${active}]`, all = drawn.map(({ index }) => index).sort((a, b) => a - b), sum = (key) => all.reduce((count, index) => count + perMesh(nodes[index].mesh, key), 0);
      run.same(`${at}.index`, active, "The scene is numbered right.", "Read it from the file.");
      run.same(`${at}.reachable_node_count`, reached.length, `The scene reaches ${reached.length} nodes.`, "Walked the tree.");
      run.same(`${at}.mesh_node_count`, all.length, "The nodes that draw something are counted right.", "Walked the tree.");
      run.same(`${at}.triangle_candidates`, sum("triangles"), `The scene draws ${sum("triangles")} triangles.`, "Added each mesh once per node that draws it.");
      run.same(`${at}.vertices`, sum("vertices"), "The scene's vertices are counted right.", "Added each mesh once per node that draws it.");
      run.same(`${at}.rendered_mesh_occurrences`, all.length, "Each drawing of a mesh is counted.", "Walked the tree.");
      data.scene.scenes[active].mesh_nodes.forEach((item, position) => { const node = nodes[item.node_index]; for (const [key, value] of Object.entries({ node_index: all.includes(item.node_index) ? item.node_index : -1, mesh_index: node?.mesh, node_name: node?.name ?? null, mesh_name: meshes[node?.mesh]?.name ?? null, triangle_candidates: perMesh(node?.mesh, "triangles"), vertices: perMesh(node?.mesh, "vertices"), drawn_mesh_occurrences: 1, gpu_instance_count: 1, gpu_instancing: false })) run.same(`${at}.mesh_nodes[${position}].${key}`, value, `Mesh node ${position + 1} has the stated ${key.replaceAll("_", " ")}.`, "Read it from the file."); });
    }
    if (data.surface.status === "measured") surface(run, document, read, drawn);
    await textures(run, document, buffers, outside);
    const uses = data.materials.texture_uses, slot = (use) => use.slot.split(".").reduce((value, key) => value?.[key], document.materials?.[use.material_index]);
    run.same("materials.material_count", document.materials?.length ?? 0, "The materials are counted right.", "Counted them.");
    run.same("materials.texture_count", document.textures?.length ?? 0, "The textures are counted right.", "Counted them.");
    run.same("materials.image_count", document.images?.length ?? 0, "The images are counted right.", "Counted them.");
    run.test("materials.texture_uses", uses.every((use) => slot(use)?.index === use.texture_index && document.textures[use.texture_index].source === use.image_index && (document.materials[use.material_index].name ?? null) === use.material_name) && uses.length === (JSON.stringify(document.materials ?? []).match(/Texture":\{/g) ?? []).length, "Every use of a texture is listed.", "Followed each one through the file.");
    run.same("materials.texture_use_count", uses.length, "The uses are counted right.", "Counted the list.");
    run.same("materials.textures_used_count", new Set(uses.map((use) => use.texture_index)).size, "The textures in use are counted right.", "Counted the list.");
    const apart = [...sizes.values()].reduce((a, b) => a + b, 0), foot = data.file_footprint;
    run.same("file_footprint.source_file_bytes", bytes.length, "The model file has the stated size.", "Measured it.");
    if (open) {
      const inside = primitives.map((item) => ({ line: item.mode === 1 ? Math.floor(item.elements / 2) : item.mode === 2 ? (item.elements > 1 ? item.elements : 0) : item.mode === 3 ? Math.max(0, item.elements - 1) : 0, point: item.mode ? 0 : item.elements }));
      run.same("geometry.primitives.length", primitives.length, "Every primitive is listed.", "Counted them.");
      inside.forEach((item, index) => { run.same(`geometry.primitives[${index}].line_segments`, item.line, "Its segments are counted right.", "Worked them out from the drawing mode."); run.same(`geometry.primitives[${index}].points`, item.point, "Its points are counted right.", "Worked them out from the drawing mode."); });
    }
    (data.scene.scenes ?? []).forEach((scene, index) => {
      const wanted = document.scenes[index], under = [], down = (item) => { under.push(item); (nodes[item].children ?? []).forEach(down); };
      (wanted.nodes ?? []).forEach(down);
      run.same(`scene.scenes[${index}].name`, wanted.name ?? `Scene ${index + 1}`, "The scene has the stated name.", "Read it from the file.");
      run.test(`scene.scenes[${index}].transforms`, scene.transforms.every((item) => { const node = nodes[item.node_index]; return under.includes(item.node_index) && (node.name ?? null) === (item.name ?? null) && Object.keys(item).every((key) => ["node_index", "name", "type"].includes(key) ? key !== "type" || item.type === (node.matrix ? "matrix" : ["translation", "rotation", "scale"].some((part) => node[part]) ? "trs" : "identity") : JSON.stringify(node[key]) === JSON.stringify(item[key])); }) && scene.transforms.length === under.length, "Every node is listed with its own numbers.", "Compared each one with the file.");
      if (plainScene) { run.same(`scene.scenes[${index}].gpu_instance_count`, 0, "Nothing in it is instanced.", "Looked for the extension."); run.same(`scene.scenes[${index}].mesh_nodes.length`, under.filter((item) => nodes[item].mesh !== undefined).length, "Every node that draws is listed.", "Walked the tree."); }
    });
    run.same("file_footprint.resources.length", (document.buffers?.length ?? 0) + (document.images?.length ?? 0), "Every resource is listed.", "Counted them.");
    run.same("extensions_used", [...(document.extensionsUsed ?? [])].sort(), "The extensions it uses are listed.", "Read them from the file.");
    run.same("required_extensions", [...(document.extensionsRequired ?? [])].sort(), "The extensions it needs are listed.", "Read them from the file.");
    if (foot.resources.every((item) => item.status === "available")) {
      run.same("file_footprint.external_bytes", apart, "The files beside it have the stated size.", "Measured them.");
      run.same("file_footprint.external_resource_count", sizes.size, "The files beside it are counted right.", "Counted them.");
      run.same("file_footprint.total_asset_bytes", bytes.length + apart, `The whole asset is ${(bytes.length + apart).toLocaleString("en")} bytes.`, "Added the files.");
      foot.resources.forEach((item, index) => { const from = (item.kind === "buffer" ? document.buffers : document.images)[item.index]; run.test([`file_footprint.resources[${index}].uri`, `file_footprint.resources[${index}].kind`, `file_footprint.resources[${index}].index`], ["buffer", "image"].includes(item.kind) && Number.isInteger(item.index) && from !== undefined && (!from.uri || from.uri.startsWith("data:") || from.uri === item.uri), `Resource ${index + 1} is named in the file.`, "Looked for it."); if (item.storage === "external_file") for (const key of ["available_bytes", "external_bytes"]) run.same(`file_footprint.resources[${index}].${key}`, sizes.get(decodeURIComponent(item.uri)), `Resource ${index + 1} has the stated size.`, "Measured it."); });
    }
    for (const [name, limit, measured] of [["triangles", asked("--max-triangles"), data.scene.scenes[active]?.triangle_candidates], ["bytes", asked("--max-bytes"), foot.total_asset_bytes]]) {
      const item = data.budgets[name];
      if (item === undefined) continue;
      run.same(`budgets.${name}.limit`, limit, `The ${name} limit is the one that was asked for.`, "Read it from the command.");
      if (item.measured !== null || measured !== undefined) { run.same(`budgets.${name}.measured`, measured, `The ${name} budget was compared with the right number.`, "Compared it with the measurement."); if (limit !== null) run.same(`budgets.${name}.result`, measured > limit ? "over" : "within", `The ${name} are ${measured > limit ? "over" : "within"} budget.`, "Compared the two."); }
      run.same(`budgets.${name}.over_by`, limit !== null && item.measured !== null ? Math.max(0, item.measured - limit) : 0, "The overrun is right.", "Subtracted the two.");
    }
  },
};

function surface(run, document, read, drawn) {
  const { surface: stated } = run.data, areas = [], low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  let stored = 0, distinct = 0, runs = 0, flat = 0, uvTotal = 0, skinned = false;
  for (const { index, line } of drawn) {
    const node = document.nodes[index], path = node.skin === undefined ? line : [];
    skinned ||= node.skin !== undefined;
    for (const primitive of document.meshes[node.mesh].primitives) {
      const mode = primitive.mode ?? 4;
      if (mode < 4) continue;
      const parts = Object.values(primitive.attributes).map(read), at = read(primitive.attributes.POSITION), uv = primitive.attributes.TEXCOORD_0 === undefined ? null : read(primitive.attributes.TEXCOORD_0);
      const points = Array.from({ length: at.rows }, (_, row) => path.reduce((point, item) => turn(item, point), Array.from(at.values.subarray(3 * row, 3 * row + 3))));
      const order = primitive.indices === undefined ? points.map((_, row) => row) : Array.from(read(primitive.indices).values);
      stored += at.rows;
      const keys = new Set();
      for (let row = 0; row < at.rows; row += 1) { let key = ""; for (const part of parts) for (let byte = row * part.size; byte < (row + 1) * part.size; byte += 1) key += String.fromCharCode(part.bytes[byte]); keys.add(key); }
      distinct += keys.size;
      const queue = [];
      for (const item of order) if (!queue.includes(item)) { runs += 1; queue.push(item); if (queue.length > 32) queue.shift(); }
      for (const corner of corners(mode, order.length)) {
        const [a, b, c] = corner.map((step) => points[order[step]]);
        for (const point of [a, b, c]) for (let axis = 0; axis < 3; axis += 1) { low[axis] = Math.min(low[axis], point[axis]); high[axis] = Math.max(high[axis], point[axis]); }
        // Heron's formula in Kahan's order, which stays accurate for thin triangles.
        const [p, q, r] = [Math.hypot(...a.map((v, i) => v - b[i])), Math.hypot(...b.map((v, i) => v - c[i])), Math.hypot(...c.map((v, i) => v - a[i]))].sort((x, y) => y - x);
        const area = Math.sqrt(Math.max(0, (p + (q + r)) * (r - (p - q)) * (r + (p - q)) * (p + (q - r)))) / 4;
        areas.push(area);
        if (area <= 1e-7 * p * p) flat += 1;
        if (uv) { const [s, t, u] = corner.map((step) => [uv.values[2 * order[step]], uv.values[2 * order[step] + 1]]); uvTotal += Math.abs(s[0] * (t[1] - u[1]) + t[0] * (u[1] - s[1]) + u[0] * (s[1] - t[1])) / 2; }
      }
    }
  }
  const total = areas.reduce((a, b) => a + b, 0), across = Math.hypot(...high.map((value, axis) => value - low[axis])), sorted = [...areas].sort((a, b) => a - b), share = (part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))], how = "Decoded the mesh and measured it with Heron's formula.", near = (value) => ({ within: 0.6e-6 + Math.abs(value) * 1e-7 });
  run.same("surface.triangles", areas.length, `${areas.length.toLocaleString("en")} triangles are drawn.`, "Decoded them.");
  run.same("surface.vertices_stored", stored, "The stored vertices are counted right.", "Decoded them.");
  run.same("surface.vertices_distinct", distinct, `Only ${distinct.toLocaleString("en")} vertices are different.`, "Compared their raw bytes.");
  run.same("surface.vertices_repeated", stored - distinct, "The rest are copies.", "Subtracted the two.");
  run.same("surface.vertex_shader_runs", runs, `The vertex shader runs ${runs.toLocaleString("en")} times.`, "Played the triangles through a 32-slot queue.");
  run.same("surface.shader_runs_per_triangle", runs / areas.length, "The runs per triangle are right.", "Divided the two.", { digits: 3 });
  run.same("surface.degenerate_triangles", flat, `${flat} triangles have no area.`, how);
  run.same("surface.skinned_bind_pose", skinned, "It says whether the pose is the bind pose.", "Looked for a skin.");
  run.same("surface.area.total", total, "The surface area is right.", how, near(total));
  for (const [key, part] of [["median", 0.5], ["p10", 0.1], ["p90", 0.9]]) run.same(`surface.area.${key}`, share(part), `The ${key} triangle has the stated area.`, how, near(share(part)));
  run.same("surface.uv_area", uvTotal, "The texture area in use is right.", "Added the triangles in texture space.", near(uvTotal));
  run.same("surface.bounds", { min: low, max: high, diagonal: across }, "The model's size is right.", "Looked at every corner.", near(across));
  run.same("surface.screen_sizes", [1080, 540, 270, 135, 68].map((pixels) => { const scale = (pixels / across) ** 2 / 2, small = areas.filter((area) => area * scale < 4).length; return { pixels_across: pixels, triangles_under_4px: small, share: Math.round(small / areas.length * 1e4) / 1e4, median_triangle_px: SKIP }; }), "The tiny triangles at each size are counted right.", "Scaled every triangle.", { within: 1e-4 / 2 });
  stated.screen_sizes.forEach((item, index) => run.same(`surface.screen_sizes[${index}].median_triangle_px`, share(0.5) * (item.pixels_across / across) ** 2 / 2, `The middle triangle at ${item.pixels_across} pixels has the stated size.`, "Scaled it.", { digits: 2 }));
}
async function textures(run, document, buffers, outside) {
  const stated = run.data.textures;
  run.same("textures.length", document.images?.length ?? 0, "The textures are counted right.", "Counted them.");
  for (const [index, image] of (document.images ?? []).entries()) {
    const view = document.bufferViews?.[image.bufferView], bytes = view ? buffers[view.buffer].subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength) : image.uri.startsWith("data:") ? await inline(image.uri) : await outside(image.uri);
    if (!bytes) continue;
    const size = picture(bytes);
    run.same(`textures[${index}].index`, index, "It is numbered right.", "Counted.");
    run.same(`textures[${index}].file_bytes`, bytes.length, `Texture ${index + 1} is ${bytes.length.toLocaleString("en")} bytes on disk.`, "Measured it.");
    if (size) { run.same(`textures[${index}].width`, size[0], "Its width is right.", "Read the picture's header."); run.same(`textures[${index}].height`, size[1], "Its height is right.", "Read the picture's header."); run.same(`textures[${index}].gpu_bytes`, Math.floor(size[0] * size[1] * 16 / 3), "Its size in graphics memory is right.", "Four bytes a pixel and a third more for the smaller copies.", { within: 1 }); }
  }
  if (!stated) throw new TypeError("textures are missing");
}

// A checker never runs the tool or shares code with it. It reads the tool's answer and
// your file, works the answer out again its own way, and compares the two value by value.
// Every value in the answer ends up in one of three lists: holds, broken, or not checked.

const isObject = (value) => value !== null && typeof value === "object";
const text = (bytes) => new TextDecoder("utf-8", { ignoreBOM: false }).decode(bytes);
const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));

// Work that depends only on the file is kept, so checking an edited answer again is quick.
const kept = new WeakMap();
function once(object, key, make) {
  if (!kept.has(object)) kept.set(object, new Map());
  const store = kept.get(object);
  if (!store.has(key)) store.set(key, make());
  return store.get(key);
}

function at(root, path) {
  return path.split(/[.[\]]+/).filter(Boolean).reduce((value, key) => (isObject(value) ? value[key] : undefined), root);
}

function leaves(value, path = "", out = []) {
  if (Array.isArray(value)) {
    out.push(`${path}.length`);
    value.forEach((item, index) => leaves(item, `${path}[${index}]`, out));
  } else if (isObject(value)) {
    for (const key of Object.keys(value)) leaves(value[key], path ? `${path}.${key}` : key, out);
  } else out.push(path);
  return out;
}

const show = (value) => {
  const shown = value === undefined ? "nothing" : JSON.stringify(value);
  return shown.length > 90 ? `${shown.slice(0, 87)}...` : shown;
};

class Check {
  constructor(result, world) {
    this.result = result;
    this.data = result.data ?? {};
    this.world = world;
    this.claims = [];
    this.covered = new Map(); // leaf path -> verdict
    this.command = result.command;
  }

  // The value at `path` must equal `expected`. With `digits`, the answer must be `expected`
  // correctly rounded to that many places; with `within`, it may differ by that much.
  same(path, expected, says, how, { digits, within } = {}) {
    const wrong = [];
    const visit = (actual, wanted, where) => {
      if (Array.isArray(wanted)) {
        if (!Array.isArray(actual)) return miss(where, actual, wanted);
        mark(`${where}.length`, actual.length === wanted.length, actual.length, wanted.length);
        for (let index = 0; index < Math.max(actual.length, wanted.length); index += 1) {
          if (index < actual.length && index < wanted.length) visit(actual[index], wanted[index], `${where}[${index}]`);
          else if (index < actual.length) leaves(actual[index], `${where}[${index}]`).forEach((leaf) => this.covered.set(leaf, false));
        }
      } else if (isObject(wanted)) {
        if (!isObject(actual) || Array.isArray(actual)) return miss(where, actual, wanted);
        for (const key of new Set([...Object.keys(wanted), ...Object.keys(actual)])) {
          const next = where ? `${where}.${key}` : key;
          if (!(key in wanted)) leaves(actual[key], next).forEach((leaf) => mark(leaf, false, at(this.data, leaf), undefined));
          else if (wanted[key] !== SKIP) visit(actual[key], wanted[key], next);
        }
      } else mark(where, equal(actual, wanted), actual, wanted);
    };
    const equal = (actual, wanted) => {
      if (typeof wanted !== "number" || typeof actual !== "number") return Object.is(actual, wanted) || (actual === 0 && wanted === 0);
      const slack = within ?? (digits === undefined ? 0 : 0.5 * 10 ** -digits);
      return Math.abs(actual - wanted) <= slack * (1 + 1e-9) + Math.abs(wanted) * 1e-13;
    };
    const mark = (where, ok, actual, wanted) => {
      this.covered.set(where, ok && this.covered.get(where) !== false);
      if (!ok) wrong.push({ at: where, answer: actual ?? null, found: wanted ?? null });
    };
    const miss = (where, actual, wanted) => {
      leaves(actual ?? null, where).forEach((leaf) => this.covered.set(leaf, false));
      wrong.push({ at: where, answer: actual ?? null, found: wanted });
    };
    visit(at(this.data, path), expected, path);
    return this.record(path, wrong.length === 0, says, how, wrong);
  }

  // A direct test of one or more values, for claims that are easier to test than to recompute.
  test(paths, ok, says, how, wrong = []) {
    const list = [paths].flat();
    for (const path of list) {
      const value = at(this.data, path);
      for (const leaf of leaves(value === undefined ? null : value, path)) this.covered.set(leaf, ok && this.covered.get(leaf) !== false);
    }
    return this.record(list[0], ok, says, how, wrong.length || ok ? wrong : [{ at: list[0], answer: at(this.data, list[0]) ?? null, found: null }]);
  }

  record(path, ok, says, how, wrong) {
    this.claims.push({ says, how, at: path, verdict: ok ? "holds" : "broken", wrong: wrong.slice(0, 5), wrong_count: wrong.length });
    return ok;
  }

  // The answer must be about these exact bytes.
  async input(name) {
    const listed = (this.result.provenance?.inputs ?? []).filter((item) => !name || item.name === name);
    const record = listed[0];
    if (!record) {
      this.record("provenance.inputs", false, "The answer names the file it read.", "Looked it up in the answer's own list of inputs.", [{ at: "provenance.inputs", answer: null, found: name ?? null }]);
      throw new Unchecked("The answer does not say which file it read.");
    }
    const bytes = await this.world.file(record.name);
    if (!bytes) throw new Unchecked(`${record.name} was not found, so nothing about it could be checked.`);
    const found = { bytes: bytes.length, sha256: await sha256(bytes) };
    const ok = found.sha256 === record.sha256 && found.bytes === record.bytes;
    this.record("provenance.inputs", ok, `The answer is about this ${record.name}.`, "Hashed the file again.",
      ok ? [] : [{ at: "provenance.inputs", answer: record.sha256, found: found.sha256 }]);
    return bytes;
  }

  // The value must be the option that was asked for on the command line.
  asked(path, option, says) {
    const list = this.result.provenance?.arguments ?? [], value = option === null ? list[1] : list[list.indexOf(option) + 1];
    const base = (item) => String(item).split("/").at(-1), told = at(this.data, path);
    return this.test(path, typeof told === "string" && base(told) === base(value), says, "Read it from the command.");
  }

  // Every number in a sentence must be a number in the checked answer, as printed.
  sentence(where, sentence) {
    const wrong = this.trace(sentence).filter((item) => item.at === null).map((item) => ({ at: where, answer: item.text, found: null }));
    return this.record(where, wrong.length === 0, `Every number in "${sentence.length > 80 ? `${sentence.slice(0, 77)}...` : sentence}" is in the answer.`,
      "Matched each printed number to a value in the data, allowing only for rounding.", wrong);
  }

  // Finds where in the answer each number of a sentence comes from. When several values
  // would do, it takes the one whose name shares most words with the sentence.
  trace(sentence) {
    const words = new Set((sentence.toLowerCase().match(/[a-z]{3,}/g) ?? []).map(stem));
    const score = (path) => (path.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((word) => words.has(stem(word))).length - path.length / 1000;
    return numbersIn(sentence).map((item) => {
      const from = this.numbers().filter((known) => fits(item, known.value)).map((known) => known.path);
      return { text: item.text, index: item.index, at: from.length ? from.reduce((a, b) => (score(b) > score(a) ? b : a)) : null };
    });
  }

  numbers() {
    if (this.known) return this.known;
    const known = [];
    const add = (value, path) => {
      if (typeof value === "number") known.push({ value, path });
      else if (typeof value === "string" && value.length < 400) known.push(...numbersIn(value).map((item) => ({ value: item.value, path })));
      else if (Array.isArray(value)) {
        known.push({ value: value.length, path });
        if (value.length <= 60) value.forEach((item, index) => add(item, `${path}[${index}]`)); // A long series would match almost any number.
      } else if (isObject(value)) for (const key of Object.keys(value)) add(value[key], path ? `${path}.${key}` : key);
    };
    add(this.data, "");
    add(this.result.provenance?.inputs, "inputs");
    this.known = known;
    return known;
  }

  finish(extra = {}) {
    const all = leaves(this.data);
    const unchecked = all.filter((leaf) => !this.covered.has(leaf));
    const broken = this.claims.filter((claim) => claim.verdict === "broken").length;
    return {
      checker_version: 1, tool: this.result.tool, command: this.command,
      verdict: broken ? "broken" : this.claims.length ? "holds" : "not_checked",
      claims: this.claims, values: all.length, values_checked: all.length - unchecked.length,
      not_checked: [...new Set(unchecked.map((leaf) => leaf.replace(/\[\d+\]/g, "[]")))], ...extra,
    };
  }
}

const stem = (word) => word.replace(/(?:ies|es|s|ed|ing)$/, "").slice(0, 6);
class Unchecked extends Error {}
const SKIP = Symbol("not part of this comparison");

const NUMBER = /(?<![\w.])[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
function numbersIn(sentence) {
  return [...sentence.matchAll(NUMBER)].map((match) => {
    const plain = match[0].replace(/,/g, "");
    const percent = /^\s?(?:%|percent)/.test(sentence.slice(match.index + match[0].length));
    return { text: match[0], index: match.index, value: Number(plain), percent, digits: (plain.split(".")[1] ?? "").replace(/e.*/i, "").length };
  });
}
function fits(item, value) {
  const wanted = item.percent ? [value, value * 100] : [value];
  const slack = 0.5 * 10 ** -item.digits * (1 + 1e-9);
  // "-1.0" and "1.0 lower" are both fair ways to print a difference.
  return wanted.some((candidate) => Math.abs(Math.abs(item.value) - Math.abs(candidate)) <= (item.text.includes("e") ? 0 : slack) && (item.digits > 0 || Number.isInteger(candidate) || Math.abs(candidate) >= 1));
}

export async function check(result, world, { says } = {}) {
  const run = new Check(result, world);
  let note = null;
  if (result.schema_version !== 2 || result.tool !== TOOL) return { ...run.finish(), verdict: "not_checked", note: `This is not a ${TOOL} answer.` };
  const code = { ok: 0, needs_attention: 3 }[result.status];
  if (code === undefined) return { ...run.finish(), verdict: "not_checked", note: "The tool reported an error, so there is no answer to check." };
  run.record("exit_code", result.exit_code === code, "The exit code matches the status.", "Compared the two.", result.exit_code === code ? [] : [{ at: "exit_code", answer: result.exit_code, found: code }]);
  try {
    if (!rules[result.command]) throw new Unchecked(`There is no checker for the ${result.command} command.`);
    await rules[result.command](run);
    run.sentence("summary", result.summary);
    (result.explain ?? []).forEach((reason, index) => {
      const value = at(result.data, reason.at);
      if (value === undefined) run.record(`explain[${index}]`, false, "Each reason points at a value in the answer.", "Followed the path.", [{ at: reason.at, answer: null, found: null }]);
      else run.sentence(`explain[${index}]`, reason.claim);
    });
  } catch (error) {
    if (error instanceof Unchecked) note = error.message;
    else if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) {
      // The answer has the wrong shape for this command. That is a wrong answer, not a crash.
      run.record("data", false, "The answer has the shape this command returns.", "Read it.", [{ at: "data", answer: String(error.message), found: null }]);
    } else throw error;
  }
  const report = run.finish(note ? { note } : {});
  if (note && report.verdict === "holds") report.verdict = "not_checked";
  if (says !== undefined) {
    report.said = run.trace(says);
    if (report.verdict === "holds" && report.said.some((item) => item.at === null)) report.verdict = "broken";
  }
  return report;
}

// Says which value in the answer each number of a sentence comes from.
export const trace = (result, sentence) => new Check(result, null).trace(sentence);

// Run from a terminal: node check.mjs answer.json [--in DIR] [--says TEXT] [--json]
if (typeof process !== "undefined" && process.argv?.[1] && import.meta.url.startsWith("file:")) {
  const [{ readFile, readdir, realpath }, { basename, join, resolve }, { fileURLToPath }] = await Promise.all([import("node:fs/promises"), import("node:path"), import("node:url")]);
  if (await realpath(process.argv[1]).catch(() => "") === await realpath(fileURLToPath(import.meta.url))) {
    const args = process.argv.slice(2);
    const take = (name) => { const index = args.indexOf(name); return index < 0 ? undefined : args.splice(index, 2)[1]; };
    const [dir, says] = [take("--in") ?? ".", take("--says")];
    const asJson = args.includes("--json");
    const target = args.find((value) => !value.startsWith("--"));
    if (!target) {
      console.error(`usage: node check.mjs answer.json [--in DIR] [--says "what the agent told you"] [--json]\n\nChecks an answer saved from ${TOOL} --json against the files it read. Use - to read standard input.\nExit codes: 0 every checked value holds, 3 something is wrong, 1 could not check.`);
      process.exit(2);
    }
    const read = async (path) => { try { return new Uint8Array(await readFile(path)); } catch { return null; } };
    let result;
    try {
      const parts = [];
      if (target === "-") for await (const part of process.stdin) parts.push(part);
      const raw = target === "-" ? Buffer.concat(parts) : await readFile(target);
      result = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      console.error(`Could not read the answer: ${error.message}`);
      process.exit(1);
    }
    const named = (result.provenance?.arguments ?? []).filter((value) => typeof value === "string" && !value.startsWith("--"));
    const world = {
      async file(name) {
        const paths = [name, join(dir, name), ...named.filter((value) => basename(value) === name || basename(value) === basename(name)).flatMap((value) => [value, join(dir, value)]),
          ...named.flatMap((value) => [join(value, name), join(value, "..", name), join(dir, value, name)])];
        for (const path of paths) { const bytes = await read(resolve(path)); if (bytes) return bytes; }
        return null;
      },
      async list(path) { try { return (await readdir(path, { withFileTypes: true })).filter((item) => item.isFile()).map((item) => item.name); } catch { return null; } },
      async get(url) {
        const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        return { status: response.status, url: response.url, bytes: new Uint8Array(await response.arrayBuffer()) };
      },
    };
    const report = await check(result, world, { says });
    if (asJson) console.log(JSON.stringify(report));
    else {
      console.log(`${{ holds: "holds", broken: "BROKEN", not_checked: "not checked" }[report.verdict]}: ${report.values_checked} of ${report.values} values in this ${report.tool} answer were worked out again.`);
      if (report.note) console.log(`  ${report.note}`);
      for (const claim of report.claims) {
        console.log(`  ${claim.verdict === "holds" ? "ok " : "BAD"} ${claim.says}`);
        for (const item of claim.wrong) console.log(`        ${item.at}: the answer says ${show(item.answer)}, the file says ${show(item.found)}`);
      }
      for (const item of report.said ?? []) console.log(item.at === null ? `  BAD ${item.text} is not in the answer` : `  ok  ${item.text} is ${item.at}`);
      if (report.not_checked.length) console.log(`  not checked: ${report.not_checked.join(", ")}`);
    }
    process.exit({ holds: 0, broken: 3, not_checked: 1 }[report.verdict]);
  }
}
