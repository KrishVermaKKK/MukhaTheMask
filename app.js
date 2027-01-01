// A classic script, not a module, so index.html also works when double-clicked.
(async () => {
  const $ = (id) => document.getElementById(id);
  const status = (text) => ($("status").textContent = text);

  let THREE, OrbitControls, GLTFLoader, DRACOLoader, MeshoptDecoder, GLTFExporter;
  try {
    THREE = await import("three");
    ({ OrbitControls } = await import("three/addons/controls/OrbitControls.js"));
    ({ GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js"));
    ({ DRACOLoader } = await import("three/addons/loaders/DRACOLoader.js"));
    ({ MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js"));
    ({ GLTFExporter } = await import("three/addons/exporters/GLTFExporter.js"));
  } catch (err) {
    console.error(err);
    status("Could not download three.js. Check your internet connection and reload.");
    return;
  }

  // 1. Scene, camera, lights, renderer
  const view = $("view");
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  view.append(renderer.domElement);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(2, 3, 4);
  const root = new THREE.Group(); // whole-mask stretch is applied here
  scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x555566, 1.5), root);
  const controls = new OrbitControls(camera, renderer.domElement);

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = view;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }).observe(view);
  renderer.setAnimationLoop(() => renderer.render(scene, camera));

  // 2. Load a model
  // Kept outside userData, which the exporter would write into the saved file
  const originals = new WeakMap(); // geometry or material -> starting values
  const meshes = [];
  const materials = new Set();
  const undoStack = [];
  const redoStack = [];
  let tint = null; // chosen mask colour; null keeps the model's own colours
  let size = 1;
  let stroke = null;

  const draco = new DRACOLoader().setDecoderPath(
    "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/");
  const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);

  function resetControls() {
    ["sx", "sy", "sz"].forEach((id) => ($(id).value = 1));
    root.scale.set(1, 1, 1);
    const first = [...materials].map((m) => originals.get(m).color).find(Boolean);
    $("color").value = first ? "#" + first.getHexString() : "#ffffff";
    $("plain").checked = false;
    tint = null;
  }

  // Shown vertex colour = mask colour, covered by paint as far as its strength
  function recolor() {
    for (const { geometry: g, material: m } of meshes) {
      const { vertex, paint } = originals.get(g);
      const base = tint || originals.get(m).color || new THREE.Color(1, 1, 1);
      const out = g.attributes.color.array;
      for (let i = 0; i < out.length / 3; i++) {
        const a = paint[i * 4 + 3];
        [base.r, base.g, base.b].forEach((channel, k) => {
          out[i * 3 + k] = vertex[i * 3 + k] * channel * (1 - a) + paint[i * 4 + k] * a;
        });
      }
      g.attributes.color.needsUpdate = true;
    }
  }

  function showModel(gltf) {
    const model = gltf.scene;
    const found = [];
    model.traverse((o) => o.isMesh && found.push(o));
    if (!found.length) throw new Error("This file has no mesh in it.");

    // free the previous model
    meshes.forEach((m) => m.geometry.dispose());
    materials.forEach((m) => { originals.get(m).map?.dispose(); m.dispose(); });
    meshes.length = 0;
    materials.clear();
    undoStack.length = redoStack.length = 0;
    stroke = null;
    root.clear();

    for (const mesh of found) {
      mesh.geometry = mesh.geometry.clone(); // meshes may share geometry
      const g = mesh.geometry;
      const p = g.attributes.position;
      const data = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) data.set([p.getX(i), p.getY(i), p.getZ(i)], i * 3);
      g.setAttribute("position", new THREE.BufferAttribute(data, 3));
      if (!g.attributes.normal) g.computeVertexNormals();
      const c = g.attributes.color;
      const vertex = new Float32Array(p.count * 3).fill(1);
      if (c) for (let i = 0; i < p.count; i++) vertex.set([c.getX(i), c.getY(i), c.getZ(i)], i * 3);
      g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(p.count * 3), 3));
      originals.set(g, { position: data.slice(), normal: g.attributes.normal.clone(),
        vertex, paint: new Float32Array(p.count * 4) });
      meshes.push(mesh);
      for (const m of [mesh.material].flat()) {
        if (materials.has(m)) continue;
        materials.add(m);
        originals.set(m, { color: m.color?.clone(), map: m.map });
        m.color?.set(0xffffff); // the colour now lives in the vertices
        m.vertexColors = true;
        m.needsUpdate = true;
      }
    }

    const box = new THREE.Box3().setFromObject(model);
    size = Math.max(...box.getSize(new THREE.Vector3()).toArray()) || 1;
    model.position.sub(box.getCenter(new THREE.Vector3())); // centre it
    root.add(model);
    resetControls();
    recolor();

    camera.position.set(0, 0, size * 2.2);
    camera.near = size / 100;
    camera.far = size * 100;
    camera.updateProjectionMatrix();
    controls.target.set(0, 0, 0);
    controls.update();
  }

  let latest = 0; // only the newest load is allowed to show
  async function load(name, buffer) {
    const id = ++latest;
    status(`Loading ${name}...`);
    try {
      const gltf = await loader.parseAsync(buffer, "");
      if (id !== latest) return;
      showModel(gltf);
      status(name);
    } catch (err) {
      console.error(err);
      if (id === latest) status(`Could not load ${name}: ${err.message}`);
    }
  }

  $("import").addEventListener("click", () => $("file").click());
  $("file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = ""; // lets you pick the same file again
    if (file) await load(file.name, await file.arrayBuffer());
  });

  // 3. Pull tool (like Blender's proportional editing)
  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane();

  function aim(e) {
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  }

  function refresh() {
    for (const { geometry } of meshes) {
      geometry.attributes.position.needsUpdate = true;
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
  }

  const snapshot = () => meshes.map(({ geometry: g }) => ({
    position: g.attributes.position.array.slice(),
    normal: g.attributes.normal.clone(),
    paint: originals.get(g).paint.slice(),
  }));

  function restore(states) {
    meshes.forEach(({ geometry: g }, i) => {
      g.attributes.position.array.set(states[i].position);
      g.setAttribute("normal", states[i].normal.clone());
      originals.get(g).paint.set(states[i].paint);
    });
    refresh();
    recolor();
  }

  // smooth falloff: 1 at the centre, 0 at the brush edge
  const falloff = (d, radius) => {
    const t = Math.max(0, 1 - d / radius);
    return t * t * (3 - 2 * t);
  };
  const mirrored = (p) => new THREE.Vector3(-p.x, p.y, p.z);

  // Every vertex in world space, worked out once per stroke
  function worldVerts() {
    const out = [];
    for (const mesh of meshes) {
      const { position: pos, normal } = mesh.geometry.attributes;
      const turn = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        out.push({ mesh, pos, i,
          world: new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld),
          n: new THREE.Vector3().fromBufferAttribute(normal, i).applyMatrix3(turn).normalize() });
      }
    }
    return out;
  }

  // One dab of the brush (or eraser) at a point on the surface
  function dab(point, facing) {
    const radius = size * Number($("radius").value);
    const strength = Number($("strength").value);
    const color = new THREE.Color($("paint").value);
    const spots = [[point, facing]];
    if ($("mirror").checked) spots.push([mirrored(point), mirrored(facing)]);
    for (const [centre, dir] of spots) {
      for (const { mesh, i, world, n } of stroke.verts) {
        const d = world.distanceTo(centre);
        if (d >= radius || n.dot(dir) < 0) continue; // don't bleed through to the back
        // solid middle, soft outer edge
        const a = strength * Math.min(1, falloff(d, radius) * 3);
        const paint = originals.get(mesh.geometry).paint;
        const j = i * 4;
        const old = paint[j + 3];
        if (stroke.tool === "erase") {
          paint[j + 3] = old * (1 - a);
          continue;
        }
        const total = a + old * (1 - a);
        if (!total) continue;
        [color.r, color.g, color.b].forEach((channel, k) => {
          paint[j + k] = (channel * a + paint[j + k] * old * (1 - a)) / total;
        });
        paint[j + 3] = total;
      }
    }
    stroke.changed = true;
  }

  function surfaceHit(e) {
    aim(e);
    const hit = ray.intersectObjects(meshes, false)[0];
    if (!hit) return null;
    const facing = hit.face.normal.clone()
      .applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
    if (facing.dot(ray.ray.direction) > 0) facing.negate(); // seen from inside
    return { point: hit.point, facing };
  }

  // capture: true makes this run before OrbitControls sees the click
  view.addEventListener("pointerdown", (e) => {
    if (stroke) return; // a second finger must not start rotating mid-stroke
    controls.enabled = true;
    const tool = document.querySelector("[name=tool]:checked").value;
    if (tool === "rotate" || e.button !== 0 || !e.isPrimary) return;
    root.updateMatrixWorld(true);
    const hit = surfaceHit(e);
    if (!hit) return;
    controls.enabled = false;
    view.setPointerCapture(e.pointerId);
    stroke = { id: e.pointerId, tool, before: snapshot(), verts: worldVerts(), changed: false };

    if (tool !== "pull") {
      stroke.last = hit.point;
      dab(hit.point, hit.facing);
      recolor();
      return;
    }
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit.point);
    const radius = size * Number($("radius").value);
    const other = mirrored(hit.point);
    stroke.start = hit.point.clone();
    stroke.verts = stroke.verts.filter((v) => {
      v.a = falloff(v.world.distanceTo(hit.point), radius);
      v.b = $("mirror").checked ? falloff(v.world.distanceTo(other), radius) : 0;
      v.inverse = v.mesh.matrixWorld.clone().invert();
      return v.a || v.b;
    });
  }, { capture: true });

  view.addEventListener("pointermove", (e) => {
    if (!stroke || e.pointerId !== stroke.id) return;
    if (stroke.tool !== "pull") {
      const hit = surfaceHit(e);
      if (!hit) return void (stroke.last = null);
      // fill the gap between mouse events so lines stay unbroken
      const from = stroke.last || hit.point;
      const gap = size * Number($("radius").value) / 2;
      const steps = Math.min(20, Math.floor(from.distanceTo(hit.point) / gap));
      if (stroke.last && !steps) return;
      for (let s = 1; s <= Math.max(1, steps); s++) {
        dab(from.clone().lerp(hit.point, s / Math.max(1, steps)), hit.facing);
      }
      stroke.last = hit.point;
      recolor();
      return;
    }
    aim(e);
    const point = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!point) return;
    const d = point.sub(stroke.start);
    const v = new THREE.Vector3();
    for (const { pos, i, world, inverse, a, b } of stroke.verts) {
      const total = Math.max(1, a + b);
      v.copy(world);
      v.x += (d.x * a - d.x * b) / total; // mirrored side moves the opposite way
      v.y += (d.y * (a + b)) / total;
      v.z += (d.z * (a + b)) / total;
      v.applyMatrix4(inverse);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    stroke.changed = true;
    refresh();
  });

  function endStroke(e) {
    if (!stroke || e.pointerId !== stroke.id) return;
    if (stroke.changed) {
      undoStack.push(stroke.before);
      if (undoStack.length > 20) undoStack.shift();
      redoStack.length = 0;
      if (stroke.tool === "pull") meshes.forEach((m) => m.geometry.computeVertexNormals());
    }
    stroke = null;
  }
  view.addEventListener("pointerup", endStroke);
  view.addEventListener("pointercancel", endStroke);

  // 4. Stretch, colour, undo, reset
  const stretch = () => root.scale.set(+$("sx").value, +$("sy").value, +$("sz").value);
  ["sx", "sy", "sz"].forEach((id) => $(id).addEventListener("input", stretch));

  $("color").addEventListener("input", (e) => {
    tint = new THREE.Color(e.target.value);
    recolor();
  });
  $("plain").addEventListener("change", (e) => materials.forEach((m) => {
    m.map = e.target.checked ? null : originals.get(m).map;
    m.needsUpdate = true;
  }));

  function step(from, to) {
    if (stroke || !from.length) return;
    to.push(snapshot());
    restore(from.pop());
  }
  const undo = () => step(undoStack, redoStack);
  const redo = () => step(redoStack, undoStack);
  $("undo").addEventListener("click", undo);
  $("redo").addEventListener("click", redo);
  window.addEventListener("keydown", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    const key = e.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    e.preventDefault();
    key === "y" || e.shiftKey ? redo() : undo();
  });

  $("reset").addEventListener("click", () => {
    if (!meshes.length) return;
    restore(meshes.map(({ geometry }) => {
      const o = originals.get(geometry);
      return { position: o.position, normal: o.normal, paint: new Float32Array(o.paint.length) };
    }));
    undoStack.length = redoStack.length = 0;
    materials.forEach((m) => {
      m.map = originals.get(m).map;
      m.needsUpdate = true;
    });
    resetControls();
    recolor();
  });

  // 5. Save the edited mask
  $("download").addEventListener("click", async () => {
    if (!meshes.length) return;
    try {
      const glb = await new GLTFExporter().parseAsync(root, { binary: true });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([glb], { type: "model/gltf-binary" }));
      link.download = "mukha_edited.glb";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (err) {
      console.error(err);
      status(`Could not save: ${err.message}`);
    }
  });

  // Preload the built-in mask from mask.js (no network request)
  if (!window.MASK_BASE64) return status("mask.js is missing. Keep it next to index.html.");
  const bytes = Uint8Array.from(atob(window.MASK_BASE64), (c) => c.charCodeAt(0));
  await load("white_mask.glb", bytes.buffer);
})();