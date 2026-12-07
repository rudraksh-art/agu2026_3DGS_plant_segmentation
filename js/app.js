import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";

// 3D background comes from the --pane color in css/style.css
const BACKGROUND = new THREE.Color(
  getComputedStyle(document.documentElement).getPropertyValue("--pane").trim() || "#ffffff");
// Same red and blue as show_plant_comparison() in Cluster_3d_Testing.py
const PREDICTED_COLOR = "#e63333";
const GROUND_TRUTH_COLOR = "#3373e6";
const DIMMED = 0.85;            // how far non-highlighted groups fade toward the background on legend hover
const POINT_SCALE = 1.8;        // point diameter relative to the typical point spacing
const VIEW_DIR = {              // camera direction for each view's starting position (y is up)
  scene: [0, 0.8, 1],
  segmented: [0, 0.95, 0.8],
  plant: [0.55, 0.45, 0.9],
};

const $ = (sel, root = document) => root.querySelector(sel);
const fmt = (n) => n.toLocaleString("en-US");

// ---------------------------------------------------------------------------
// One interactive 3D window: its own canvas, camera and orbit controls.
// ---------------------------------------------------------------------------
class Viewer {
  constructor(pane, { splats = false } = {}) {
    this.pane = pane;
    this.viewport = $(".viewport", pane);  // the canvas fills this element
    this.visible = false;
    this.onScreen = true;  // false while scrolled out of view (phones), to save battery
    this.home = null;

    this.renderer = new THREE.WebGLRenderer({ antialias: !splats });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(BACKGROUND, 1);
    this.viewport.prepend(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;

    if (splats) this.scene.add(new SparkRenderer({ renderer: this.renderer }));

    // Every file is in the original splat coordinates. This group applies the
    // exported transform that puts the ground plane at y = 0.
    this.world = new THREE.Group();
    this.scene.add(this.world);

    $(".pane-reset", pane).addEventListener("click", () => resetViews(this));
    const markLead = () => { state.lead = this; };
    this.renderer.domElement.addEventListener("pointerdown", markLead);
    this.renderer.domElement.addEventListener("wheel", markLead, { passive: true });
    new ResizeObserver(() => this.resize()).observe(this.viewport);
    new IntersectionObserver(([entry]) => { this.onScreen = entry.isIntersecting; })
      .observe(this.viewport);
  }

  setTransform({ quaternion, position }) {
    this.world.quaternion.fromArray(quaternion);
    this.world.position.fromArray(position);
  }

  show(objects) {
    this.world.clear();
    for (const obj of objects) if (obj) this.world.add(obj);
  }

  setLabel(title, sub, color = null) {
    $(".pane-title", this.pane).textContent = title;
    $(".pane-sub", this.pane).textContent = sub;
    const dot = $(".dot", this.pane);
    dot.hidden = !color;
    if (color) dot.style.setProperty("--c", color);
  }

  resize() {
    const w = this.viewport.clientWidth;
    const h = this.viewport.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // Put the camera on the `dir` side of the box, just far enough back that all
  // eight corners fit on screen. `margin` < 1 leaves some empty border.
  frame(bbox, dir, margin = 0.9) {
    const min = new THREE.Vector3().fromArray(bbox.min);
    const max = new THREE.Vector3().fromArray(bbox.max);
    const center = min.clone().add(max).multiplyScalar(0.5);
    const back = new THREE.Vector3().fromArray(dir).normalize();          // center -> camera
    const right = new THREE.Vector3().crossVectors(THREE.Object3D.DEFAULT_UP, back).normalize();
    const up = new THREE.Vector3().crossVectors(back, right);
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * margin;
    const tanH = tanV * (this.camera.aspect || 1);
    let dist = 1e-3;
    const corner = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).sub(center);
      const depth = corner.dot(back);  // how much nearer the camera this corner is
      dist = Math.max(dist,
        depth + Math.abs(corner.dot(right)) / tanH,
        depth + Math.abs(corner.dot(up)) / tanV);
    }
    const position = center.clone().addScaledVector(back, dist);
    this.home = { target: center, position, near: dist / 500, far: dist * 50 };
    this.resetView();
  }

  resetView() {
    if (!this.home) return;
    this.camera.position.copy(this.home.position);
    this.camera.near = this.home.near;
    this.camera.far = this.home.far;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(this.home.target);
    this.controls.update();
  }

  copyPose(other) {
    this.camera.position.copy(other.camera.position);
    this.camera.quaternion.copy(other.camera.quaternion);
    this.controls.target.copy(other.controls.target);
    if (this.camera.near !== other.camera.near || this.camera.far !== other.camera.far) {
      this.camera.near = other.camera.near;
      this.camera.far = other.camera.far;
      this.camera.updateProjectionMatrix();
    }
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}

// ---------------------------------------------------------------------------
// Loading (each file is fetched once, then reused)
// ---------------------------------------------------------------------------
const cache = new Map();
function cached(key, start) {
  if (!cache.has(key)) {
    cache.set(key, start().catch((err) => { cache.delete(key); throw err; }));
  }
  return cache.get(key);
}

const plyLoader = new PLYLoader();
const loadPoints = (url, onProgress) => cached(url, () => plyLoader.loadAsync(url, onProgress));
const loadSplat = (url, onProgress) => cached(url, () => {
  const mesh = new SplatMesh({ url, onProgress });
  return mesh.initialized.then(() => mesh);
});

function loaderOf(viewer) { return $(".loader", viewer.pane); }

function setProgress(viewer, event) {
  const bar = $(".loader-bar", viewer.pane);
  const fill = bar.firstElementChild;
  if (event && event.lengthComputable && event.total) {
    const done = event.loaded / event.total;
    bar.classList.toggle("indeterminate", done >= 1);  // downloaded; now decoding
    fill.style.width = done >= 1 ? "" : `${(done * 100).toFixed(1)}%`;
  } else {
    bar.classList.add("indeterminate");
    fill.style.width = "";
  }
}

function clearLoader(viewer) {
  const el = loaderOf(viewer);
  clearTimeout(el.timer);
  el.hidden = true;
}

function paneMessage(viewer, text, kind = "notice") {
  const el = loaderOf(viewer);
  clearTimeout(el.timer);
  el.classList.remove("notice", "error");
  el.classList.add(kind);
  $(".loader-text", el).textContent = text;
  el.hidden = false;
}

// Runs `start(onProgress)` with a loading overlay on the viewer's pane. Returns
// null if the user has switched views in the meantime.
async function withLoader(viewer, token, text, start) {
  const el = loaderOf(viewer);
  clearTimeout(el.timer);
  el.classList.remove("notice", "error");
  $(".loader-text", el).textContent = text;
  setProgress(viewer, null);
  el.timer = setTimeout(() => { if (token === state.token) el.hidden = false; }, 150);
  try {
    const result = await start((e) => { if (token === state.token) setProgress(viewer, e); });
    if (token !== state.token) return null;
    clearLoader(viewer);
    return result;
  } catch (err) {
    console.error(err);
    if (token === state.token) paneMessage(viewer, `Couldn't load this view. ${err?.message ?? err}`, "error");
    return null;
  }
}

// ---------------------------------------------------------------------------
// Point clouds
// ---------------------------------------------------------------------------
const pointMaterials = new Set();
const DOT = (() => {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.beginPath();
  g.arc(32, 32, 30, 0, Math.PI * 2);
  g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
})();

const pointSize = () => manifest.point_spacing * POINT_SCALE * state.sizeFactor;

function makePoints(geometry, color) {
  const material = new THREE.PointsMaterial({
    size: pointSize(), sizeAttenuation: true, map: DOT, alphaTest: 0.5, color,
  });
  pointMaterials.add(material);
  return new THREE.Points(geometry, material);
}

// Plant panes show points either in a solid color (blue for ground truth, red
// for the prediction) or in their own color from the splat.
function applyColorMode(points) {
  const natural = state.colorMode === "natural";
  points.material.vertexColors = natural;
  points.material.color.set(natural ? 0xffffff : points.userData.solidColor);
  points.material.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
let manifest;
let plants = [];
const plantsById = new Map();
const plantPoints = new Map();   // "7:gt" / "7:pred" -> THREE.Points for the plant panes
const segmentedGroups = new Map(); // plant id -> THREE.Points for the segmented scene

const state = {
  view: null, mode: null, plant: null, token: 0,
  sizeFactor: 1, colorMode: "plant", linked: false, lead: null,
};

const stage = $("#stage");
const select = $("#view-select");
const A = new Viewer($("#pane-a"), { splats: true });
const B = new Viewer($("#pane-b"));
const C = new Viewer($("#pane-c"));
const viewers = [A, B, C];

function setView(view) {
  const plant = view.startsWith("plant-") ? plantsById.get(view.slice(6)) : null;
  if (view !== "scene" && view !== "segmented" && !plant) view = "scene";
  const mode = plant ? "plant" : view;
  const token = ++state.token;
  Object.assign(state, { view, mode, plant });

  stage.dataset.mode = mode;
  select.value = view;
  history.replaceState(null, "", `#${view}`);
  for (const el of document.querySelectorAll("[data-modes]")) {
    el.classList.toggle("is-off", !el.dataset.modes.split(" ").includes(mode));
  }
  $("#legend").hidden = mode !== "segmented";
  $("#stats").hidden = mode !== "plant";

  A.visible = mode !== "segmented";
  B.visible = mode !== "scene";
  C.visible = mode === "plant";
  for (const v of viewers) {
    clearLoader(v);
    if (v.visible) v.resize();
  }

  if (mode === "scene") showScene(token);
  else if (mode === "segmented") showSegmented(token);
  else showPlant(plant, token);
}

async function showScene(token) {
  const scene = manifest.scene;
  A.setLabel("Full scene", `Gaussian splat · ${fmt(scene.num_splats)} splats`);
  A.frame(scene.bbox, VIEW_DIR.scene, 1.05);
  A.show([]);
  const mesh = await withLoader(A, token, "Loading the full scene splat…",
    (onProgress) => loadSplat(scene.splat, onProgress));
  if (mesh) A.show([mesh]);
}

async function showSegmented(token) {
  const seg = manifest.segmented;
  B.setLabel("Overall segmented scene",
    `${plants.length} plant groups merged from ${fmt(seg.hdbscan_clusters)} HDBSCAN clusters`);
  B.frame(seg.bbox, VIEW_DIR.segmented, 0.95);
  B.show([]);

  const files = plants.filter((p) => p.pred).map((p) => p.pred);
  const ok = await withLoader(B, token, "Loading cluster groups…", (onProgress) => {
    let done = 0;
    const tick = () => onProgress({ lengthComputable: true, loaded: ++done, total: files.length });
    return Promise.all(files.map((f) => loadPoints(f).then(tick)));
  });
  if (!ok) return;

  if (!segmentedGroups.size) {
    for (const p of plants) {
      if (p.pred) segmentedGroups.set(String(p.id), makePoints(await loadPoints(p.pred), p.color));
    }
  }
  if (token !== state.token) return;
  highlightGroup(null);
  B.show([...segmentedGroups.values()]);
}

function highlightGroup(id) {
  for (const [pid, points] of segmentedGroups) {
    points.material.color.set(plantsById.get(pid).color);
    if (id && pid !== id) points.material.color.lerp(BACKGROUND, DIMMED);
  }
}

async function getPlantPoints(plant, kind, onProgress) {
  const key = `${plant.id}:${kind}`;
  if (!plantPoints.has(key)) {
    const geometry = await loadPoints(plant[kind], onProgress);
    if (!plantPoints.has(key)) {
      const solidColor = kind === "pred" ? PREDICTED_COLOR : GROUND_TRUTH_COLOR;
      const points = makePoints(geometry, solidColor);
      points.userData.solidColor = solidColor;
      plantPoints.set(key, points);
    }
  }
  const points = plantPoints.get(key);
  applyColorMode(points);
  return points;
}

function showPlant(plant, token) {
  A.setLabel(plant.name, `Gaussian splat · ${fmt(plant.num_splats)} splats`, plant.color);
  B.setLabel("Ground truth", `Hand-segmented · ${fmt(plant.gt_points)} points`, GROUND_TRUTH_COLOR);
  C.setLabel("Predicted cluster group", plant.pred
    ? `${fmt(plant.clusters_merged)} clusters merged · ${fmt(plant.pred_points)} points`
    : "No cluster group was assigned to this plant", PREDICTED_COLOR);

  $("#stat-iou").textContent = plant.iou.toFixed(3);
  $("#stat-purity").textContent = plant.purity_pct == null ? "–" : `${plant.purity_pct.toFixed(1)}%`;
  $("#stat-clusters").textContent = fmt(plant.clusters_merged);

  for (const v of [A, B, C]) {
    v.frame(plant.bbox, VIEW_DIR.plant, 0.85);
    v.show([]);
  }

  withLoader(A, token, `Loading ${plant.name} splat…`, (p) => loadSplat(plant.splat, p))
    .then((mesh) => mesh && A.show([mesh]));
  withLoader(B, token, "Loading ground truth…", (p) => getPlantPoints(plant, "gt", p))
    .then((points) => points && B.show([points]));
  if (plant.pred) {
    withLoader(C, token, "Loading predicted group…", (p) => getPlantPoints(plant, "pred", p))
      .then((points) => points && C.show([points]));
  } else {
    paneMessage(C, "HDBSCAN produced no cluster whose majority of points belongs to this plant.");
  }
}

function resetViews(from) {
  const targets = state.linked && state.mode === "plant" ? [A, B, C] : [from];
  for (const v of targets) v.resetView();
}

// ---------------------------------------------------------------------------
// Render loop. With "Link cameras" on, the pane you last touched leads and the
// other plant panes copy its camera.
// ---------------------------------------------------------------------------
function animate() {
  requestAnimationFrame(animate);
  const linked = state.linked && state.mode === "plant";
  const lead = linked ? (state.lead?.visible ? state.lead : A) : null;
  if (lead) lead.controls.update();
  for (const v of viewers) {
    if (!v.visible) continue;
    if (!linked) v.controls.update();
    else if (v !== lead) { v.controls.update(); v.copyPose(lead); }
    if (v.onScreen) v.render();
  }
}

// ---------------------------------------------------------------------------
// Page setup
// ---------------------------------------------------------------------------
function pageMessage(title, html) {
  const el = document.createElement("div");
  el.className = "page-message";
  el.innerHTML = `<h2>${title}</h2><p>${html}</p>`;
  stage.append(el);
}

function ordinal(n) {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function buildUI() {
  const optgroup = $("#plant-options");
  const legend = $("#legend-list");
  for (const p of plants) {
    optgroup.append(new Option(p.name, `plant-${p.id}`));

    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.innerHTML = `<span class="swatch" style="--c:${p.color}"></span><span>${p.name}</span><span class="iou">${p.iou.toFixed(2)}</span>`;
    btn.addEventListener("click", () => setView(`plant-${p.id}`));
    btn.addEventListener("pointerenter", () => highlightGroup(String(p.id)));
    btn.addEventListener("pointerleave", () => highlightGroup(null));
    btn.addEventListener("focus", () => highlightGroup(String(p.id)));
    btn.addEventListener("blur", () => highlightGroup(null));
    li.append(btn);
    legend.append(li);
  }
  $("#legend-meta").textContent = `mean IoU ${manifest.segmented.mean_iou.toFixed(2)}`;

  const prm = manifest.params;
  $("#pipeline").innerHTML = [
    `<b>Pipeline</b> RANSAC ground removal (${+(prm.ransac.distance_threshold * 100).toFixed(1)} cm)`,
    `keep every ${ordinal(prm.downsample_every_k)} point`,
    `HDBSCAN (${prm.hdbscan.cluster_selection_method}, min cluster size ${prm.hdbscan.min_cluster_size})`,
    "majority-vote merge into plant groups",
    "pointwise IoU vs hand-segmented plants",
  ].join(" → ");
  const touch = window.matchMedia("(pointer: coarse)").matches;
  $("#hint").textContent = touch
    ? "One finger rotates · pinch to zoom · two fingers pan · scroll the page from the title bars"
    : "Drag to rotate · scroll to zoom · right-drag to pan · ←/→ change plant · R reset view";
  if (touch) $("#legend-note").textContent = "Tap a plant to inspect it";

  select.addEventListener("change", () => { setView(select.value); select.blur(); });
  window.addEventListener("hashchange", () => {
    const view = location.hash.slice(1);
    if (view && view !== state.view) setView(view);
  });

  $("#point-size").addEventListener("input", (e) => {
    state.sizeFactor = Number(e.target.value);
    for (const m of pointMaterials) m.size = pointSize();
  });

  for (const btn of document.querySelectorAll(".seg button")) {
    btn.addEventListener("click", () => {
      state.colorMode = btn.dataset.color;
      for (const b of document.querySelectorAll(".seg button")) {
        b.setAttribute("aria-pressed", String(b === btn));
      }
      for (const points of plantPoints.values()) applyColorMode(points);
    });
  }

  $("#link-cameras").addEventListener("change", (e) => {
    state.linked = e.target.checked;
    if (state.linked) {
      state.lead = A;
      B.copyPose(A);
      C.copyPose(A);
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.("select, input, textarea")) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const step = e.key === "ArrowRight" ? 1 : -1;
      const i = state.plant ? plants.indexOf(state.plant) : (step > 0 ? -1 : 0);
      setView(`plant-${plants[(i + step + plants.length) % plants.length].id}`);
      e.preventDefault();
    } else if (e.key === "r" || e.key === "R") {
      for (const v of viewers) if (v.visible) v.resetView();
    }
  });
}

async function boot() {
  if (location.protocol === "file:") {
    pageMessage("Open this page through a local server",
      "Browsers block 3D files opened straight from disk. In the <code>website</code> folder run " +
      "<code>python3 -m http.server 8000</code> and go to <code>http://localhost:8000</code>.");
    return;
  }
  try {
    const res = await fetch("assets/manifest.json", { cache: "no-store" });
    if (!res.ok) throw new Error(res.statusText);
    manifest = await res.json();
  } catch {
    pageMessage("No exported data yet",
      "Run <code>python export_assets.py</code> in the <code>website</code> folder, then reload.");
    return;
  }

  plants = manifest.plants;
  for (const p of plants) plantsById.set(String(p.id), p);
  for (const v of viewers) v.setTransform(manifest.transform);
  buildUI();
  setView(location.hash.slice(1) || "scene");
  animate();
}

boot();
