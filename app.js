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
  let size = 1;
  let stroke = null;

  const draco = new DRACOLoader().setDecoderPath(
    "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/");
  const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);

  function resetControls() {
    ["sx", "sy", "sz"].forEach((id) => ($(id).value = 1));
    root.scale.set(1, 1, 1);
    const first = [...materials].find((m) => m.color);
    $("color").value = first ? "#" + first.color.getHexString() : "#ffffff";
    $("plain").checked = false;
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
    undoStack.length = 0;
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
      originals.set(g, { position: data.slice(), normal: g.attributes.normal.clone() });
      meshes.push(mesh);
      for (const m of [mesh.material].flat()) {
        materials.add(m);
        originals.set(m, { color: m.color?.clone(), map: m.map });
      }
    }

    const box = new THREE.Box3().setFromObject(model);
    size = Math.max(...box.getSize(new THREE.Vector3()).toArray()) || 1;
    model.position.sub(box.getCenter(new THREE.Vector3())); // centre it
    root.add(model);
    resetControls();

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

  // capture: true makes this run before OrbitControls sees the click
  view.addEventListener("pointerdown", (e) => {
    if (stroke) return; // a second finger must not start rotating mid-pull
    controls.enabled = true;
    const tool = document.querySelector("[name=tool]:checked").value;
    if (tool !== "pull" || e.button !== 0 || !e.isPrimary) return;
    aim(e);
    root.updateMatrixWorld(true);
    const hit = ray.intersectObjects(meshes, false)[0];
    if (!hit) return;
    controls.enabled = false;
    view.setPointerCapture(e.pointerId);
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit.point);

    const radius = size * Number($("radius").value);
    const other = hit.point.clone();
    other.x = -other.x;
    // smooth falloff: 1 at the centre, 0 at the brush edge
    const falloff = (d) => {
      const t = Math.max(0, 1 - d / radius);
      return t * t * (3 - 2 * t);
    };

    const verts = [];
    for (const mesh of meshes) {
      const pos = mesh.geometry.attributes.position;
      const inverse = mesh.matrixWorld.clone().invert();
      for (let i = 0; i < pos.count; i++) {
        const world = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const a = falloff(world.distanceTo(hit.point));
        const b = $("mirror").checked ? falloff(world.distanceTo(other)) : 0;
        if (a || b) verts.push({ pos, i, world, inverse, a, b });
      }
    }
    const before = meshes.map((m) => ({
      position: m.geometry.attributes.position.array.slice(),
      normal: m.geometry.attributes.normal.clone(),
    }));
    stroke = { id: e.pointerId, start: hit.point.clone(), verts, before, moved: false };
  }, { capture: true });

  view.addEventListener("pointermove", (e) => {
    if (!stroke || e.pointerId !== stroke.id) return;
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
    stroke.moved = true;
    refresh();
  });

  function endStroke(e) {
    if (!stroke || e.pointerId !== stroke.id) return;
    if (stroke.moved) { // a plain click leaves nothing to undo
      undoStack.push(stroke.before);
      if (undoStack.length > 20) undoStack.shift();
      meshes.forEach((m) => m.geometry.computeVertexNormals()); // fix lighting
    }
    stroke = null;
  }
  view.addEventListener("pointerup", endStroke);
  view.addEventListener("pointercancel", endStroke);

  function restore(states) {
    meshes.forEach(({ geometry }, i) => {
      geometry.attributes.position.array.set(states[i].position);
      geometry.setAttribute("normal", states[i].normal.clone());
    });
    refresh();
  }

  // 4. Stretch, colour, undo, reset
  const stretch = () => root.scale.set(+$("sx").value, +$("sy").value, +$("sz").value);
  ["sx", "sy", "sz"].forEach((id) => $(id).addEventListener("input", stretch));

  $("color").addEventListener("input", (e) =>
    materials.forEach((m) => m.color?.set(e.target.value)));
  $("plain").addEventListener("change", (e) => materials.forEach((m) => {
    m.map = e.target.checked ? null : originals.get(m).map;
    m.needsUpdate = true;
  }));

  const undo = () => !stroke && undoStack.length && restore(undoStack.pop());
  $("undo").addEventListener("click", undo);
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
    }
  });

  $("reset").addEventListener("click", () => {
    if (!meshes.length) return;
    restore(meshes.map((m) => originals.get(m.geometry)));
    undoStack.length = 0;
    materials.forEach((m) => {
      const o = originals.get(m);
      if (o.color) m.color.copy(o.color);
      m.map = o.map;
      m.needsUpdate = true;
    });
    resetControls();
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