import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

const MASK = "Demo/glb/white_mask.glb";
const $ = (id) => document.getElementById(id);
const view = $("view");

// 1. Scene, camera, lights, renderer
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(window.devicePixelRatio);
view.append(renderer.domElement);
const sun = new THREE.DirectionalLight(0xffffff, 2);
sun.position.set(2, 3, 4);
scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x555566, 1.5));
const controls = new OrbitControls(camera, renderer.domElement);

new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = view;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}).observe(view);
renderer.setAnimationLoop(() => renderer.render(scene, camera));

// 2. Load the mask
const root = new THREE.Group(); // whole-mask stretch is applied here
const meshes = [];
const materials = new Set();
const undoStack = [];
let size = 1;

const draco = new DRACOLoader().setDecoderPath(
  "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/");
const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);

// used by both the default mask and imported files
function showModel(gltf) {
  // remove the previous mask and free its memory
  meshes.forEach((m) => m.geometry.dispose());
  materials.forEach((m) => { m.userData.map?.dispose(); m.dispose(); });
  meshes.length = 0;
  materials.clear();
  undoStack.length = 0;
  stroke = null;
  root.clear();
  root.scale.set(1, 1, 1);
  ["sx", "sy", "sz"].forEach((id) => ($(id).value = 1));
  $("color").value = "#ffffff";
  $("plain").checked = false;

  const model = gltf.scene;
  const box = new THREE.Box3().setFromObject(model);
  size = Math.max(...box.getSize(new THREE.Vector3()).toArray());
  model.position.sub(box.getCenter(new THREE.Vector3())); // centre it
  root.add(model);
  scene.add(root);

  model.traverse((o) => {
    if (!o.isMesh) return;
    // copy positions into a plain float array so every GLB can be edited
    const p = o.geometry.attributes.position;
    const data = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) data.set([p.getX(i), p.getY(i), p.getZ(i)], i * 3);
    o.geometry.setAttribute("position", new THREE.BufferAttribute(data, 3));
    o.userData.original = data.slice();
    meshes.push(o);
    for (const m of [o.material].flat()) {
      materials.add(m);
      m.userData.color = m.color.clone();
      m.userData.map = m.map;
    }
  });

  camera.position.set(0, 0, size * 2.2);
  camera.near = size / 100;
  camera.far = size * 100;
  camera.updateProjectionMatrix();
  controls.target.set(0, 0, 0);
  controls.update();
  $("status").textContent = "Ready";
}

function loadFailed(err) {
  console.error(err);
  $("status").textContent = "Could not load that model. Check the F12 console.";
}

let imported = false; // stops a slow default load from replacing your file
loader.load(MASK, (gltf) => imported || showModel(gltf), undefined,
  (err) => imported || loadFailed(err));

$("import").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  imported = true;
  $("status").textContent = `Loading ${file.name}...`;
  try {
    showModel(await loader.parseAsync(await file.arrayBuffer(), ""));
    $("status").textContent = file.name;
  } catch (err) {
    loadFailed(err);
  }
  e.target.value = ""; // lets you pick the same file again
});

// 3. Pull tool (like Blender's proportional editing)
const ray = new THREE.Raycaster();
const plane = new THREE.Plane();
let stroke = null;

function aim(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(
    ((e.clientX - r.left) / r.width) * 2 - 1,
    -((e.clientY - r.top) / r.height) * 2 + 1), camera);
}

const snapshot = () => meshes.map((m) => m.geometry.attributes.position.array.slice());

function refresh() {
  for (const { geometry } of meshes) {
    geometry.attributes.position.needsUpdate = true;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
}

// capture: true makes this run before OrbitControls sees the click
view.addEventListener("pointerdown", (e) => {
  const tool = document.querySelector("[name=tool]:checked").value;
  controls.enabled = true;
  if (tool !== "pull" || e.button !== 0 || !e.isPrimary) return;
  aim(e);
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
  stroke = { start: hit.point.clone(), verts, before: snapshot() };
}, { capture: true });

view.addEventListener("pointermove", (e) => {
  if (!stroke) return;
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
  refresh();
});

function endStroke() {
  if (!stroke) return;
  undoStack.push(stroke.before);
  if (undoStack.length > 20) undoStack.shift();
  stroke = null;
  meshes.forEach((m) => m.geometry.computeVertexNormals()); // fix lighting
}
view.addEventListener("pointerup", endStroke);
view.addEventListener("pointercancel", endStroke);

function restore(arrays) {
  meshes.forEach((m, i) => m.geometry.attributes.position.array.set(arrays[i]));
  refresh();
  meshes.forEach((m) => m.geometry.computeVertexNormals());
}

// 4. Stretch, colour, undo, reset
const stretch = () => root.scale.set(+$("sx").value, +$("sy").value, +$("sz").value);
["sx", "sy", "sz"].forEach((id) => $(id).addEventListener("input", stretch));

$("color").addEventListener("input", (e) => materials.forEach((m) => m.color.set(e.target.value)));
$("plain").addEventListener("change", (e) => materials.forEach((m) => {
  m.map = e.target.checked ? null : m.userData.map;
  m.needsUpdate = true;
}));

$("undo").addEventListener("click", () => undoStack.length && restore(undoStack.pop()));
$("reset").addEventListener("click", () => {
  restore(meshes.map((m) => m.userData.original));
  undoStack.length = 0;
  ["sx", "sy", "sz"].forEach((id) => ($(id).value = 1));
  stretch();
  $("color").value = "#ffffff";
  $("plain").checked = false;
  materials.forEach((m) => {
    m.color.copy(m.userData.color);
    m.map = m.userData.map;
    m.needsUpdate = true;
  });
});

// 5. Save the edited mask
$("download").addEventListener("click", async () => {
  if (!meshes.length) return;
  const glb = await new GLTFExporter().parseAsync(root, { binary: true });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([glb], { type: "model/gltf-binary" }));
  link.download = "mukha_edited.glb";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});