// pages/twin.js — 3D digital twin of Camp 1 Bridge (Three.js / R3F-free)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { status, loadConfig as getConfig, classifyRisk, on } from '../state.js';
import { fmtNum, timeAgo, $, $$, clamp } from '../util.js';

const WATER_Y_PER_M = 0.32;      // world units per metre of water level
const LEVEL_MAX_WORLD = 6.5 * WATER_Y_PER_M;

let scene, camera, renderer, controls;
let waterMesh, waterGeo, sensorMarker, sensorPoleTop;
let animId = null;
let unsub = [];
let waterTargetY = 0;
let isoMode = false;
let destroyed = false;
let fullListenerAdded = false;

const RIVER_HALF = 10;           // river half-width (x)
const DECK_Y = 3.4;              // deck top world height
const DECK_LEN = 34;             // along x
const DECK_W = 4.6;              // along z

export function render(container) {
  destroyed = false;
  container.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div>
          <h2>Digital Twin Environment</h2>
          <div class="sub">Camp 1 Bridge — real-time synchronized 3D model · drag to orbit, scroll to zoom</div>
        </div>
        <div class="twin-btn-group">
          <button class="twin-btn" id="btn-reset">Reset View</button>
          <button class="twin-btn" id="btn-iso">Isometric</button>
          <button class="twin-btn" id="btn-full">Fullscreen</button>
        </div>
      </div>
      <div class="twin-layout">
        <div class="card twin-canvas-card">
          <div id="twin-canvas"></div>
          <div class="twin-overlay-tl">
            <span class="chip ${status.mode === 'SIM' ? 'warn' : 'ok'}" id="twin-mode-chip">
              <span class="dot"></span>${status.mode === 'SIM' ? 'SIMULATION MODE — DEMO DATA' : 'LIVE SENSOR DATA'}
            </span>
          </div>
          <div class="twin-hint">Left-drag orbit · Right-drag pan · Scroll zoom · Double-click reset</div>
          <div class="twin-info-panel hidden" id="sensor-panel">
            <div class="tip-name">Sensor Node Alpha</div>
            <div class="tip-level" id="tip-level">—<span class="unit"> m</span></div>
            <div class="tip-sub" id="tip-sub">—</div>
          </div>
        </div>
        <div class="twin-side">
          <div class="card card-pad sensor-node-card">
            <div class="card-title"><span>Sensor Node Alpha</span><span class="node-dot"></span></div>
            <div id="side-sensor"></div>
          </div>
          <div class="card card-pad">
            <div class="card-title"><span>Water Level</span></div>
            <div id="side-level"></div>
          </div>
          <div class="card card-pad">
            <div class="card-title"><span>Flood Risk</span></div>
            <div id="side-risk"></div>
          </div>
          <div class="card card-pad">
            <div class="card-title"><span>Digital Twin Sync</span></div>
            <div class="stat-sub" id="side-sync"></div>
          </div>
        </div>
      </div>
    </div>`;

  initScene($('#twin-canvas', container));
  wireButtons(container);
  refreshSide();

  unsub.push(
    on('reading', refreshSide),
    on('status', refreshSide),
    on('config', refreshSide),
    on('sim-ctl', refreshSide),
  );
}

export function destroy() {
  destroyed = true;
  unsub.forEach(fn => fn());
  unsub = [];
  if (animId) cancelAnimationFrame(animId);
  if (controls) controls.dispose();
  if (renderer) {
    renderer.dispose();
    renderer.domElement.remove();
  }
  scene = camera = renderer = controls = null;
  waterMesh = waterGeo = sensorMarker = null;
}

// ============================ SCENE ============================
function initScene(host) {
  const w = host.clientWidth || 800;
  const h = host.clientHeight || 600;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a1a2b);
  scene.fog = new THREE.Fog(0x0a1a2b, 60, 160);

  camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 500);
  camera.position.set(26, 18, 30);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(w, h);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  host.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.maxPolarAngle = Math.PI / 2.05;
  controls.minDistance = 8;
  controls.maxDistance = 120;
  controls.target.set(0, 2, 0);

  // lights
  scene.add(new THREE.HemisphereLight(0x9ec7ff, 0x0a1420, 0.75));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(30, 45, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -45; sun.shadow.camera.right = 45;
  sun.shadow.camera.top = 45; sun.shadow.camera.bottom = -45;
  sun.shadow.camera.far = 140;
  scene.add(sun);

  buildEnvironment();
  buildBridge();
  buildSensor();

  window.addEventListener('resize', onResize);
  host.addEventListener('dblclick', resetView);
  animate();
}

function onResize() {
  if (destroyed || !renderer) return;
  const host = renderer.domElement.parentElement;
  if (!host) return;
  camera.aspect = host.clientWidth / host.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(host.clientWidth, host.clientHeight);
}

function resetView() {
  if (isoMode) setIso(false);
  camera.position.set(26, 18, 30);
  controls.target.set(0, 2, 0);
}

function setIso(on) {
  isoMode = on;
  $('#btn-iso')?.classList.toggle('active', on);
  if (on) {
    camera.position.set(34, 34, 34);
    controls.target.set(0, 1.5, 0);
  } else {
    camera.position.set(26, 18, 30);
    controls.target.set(0, 2, 0);
  }
}

// ---------- terrain with river channel ----------
function buildEnvironment() {
  // terrain: plane displaced so |x| < RIVER_HALF forms the channel
  const size = 140, seg = 96;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const d = Math.abs(x);
    let y;
    if (d < RIVER_HALF - 3) y = -1.4;                       // riverbed
    else if (d < RIVER_HALF + 3) {
      const t = (d - (RIVER_HALF - 3)) / 6;                  // bank slope
      y = -1.4 + t * t * (0.3 + 1.4);                        // smooth-ish bank
    } else {
      // gentle rolling terrain away from river
      y = 0.3 + 0.25 * Math.sin(x * 0.08) * Math.cos(z * 0.06) + 0.15 * Math.sin(x * 0.23 + z * 0.11);
      y = Math.max(y, 0.15);
    }
    // keep bridge footprint flatter
    if (Math.abs(z) < 6 && d > RIVER_HALF - 4) y = Math.min(y, 0.35);
    pos.setY(i, y);
  }
  geo.computeVertexNormals();
  const terrain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    color: 0x274a35, roughness: 1, metalness: 0, flatShading: false,
  }));
  terrain.receiveShadow = true;
  scene.add(terrain);

  // water surface (animated in loop)
  const wLen = 160, wWid = RIVER_HALF * 2;
  waterGeo = new THREE.PlaneGeometry(wWid, wLen, 40, 110);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x0e4d6e, transparent: true, opacity: 0.82,
    roughness: 0.15, metalness: 0.35,
  });
  waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = waterTargetY = levelToY(currentLevel());
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // subtle underwater glow strip
  const bed = new THREE.Mesh(
    new THREE.PlaneGeometry(wWid, wLen),
    new THREE.MeshBasicMaterial({ color: 0x06283d })
  );
  bed.rotation.x = -Math.PI / 2;
  bed.position.y = -1.38;
  scene.add(bed);
}

// ---------- bridge ----------
function buildBridge() {
  const concrete = new THREE.MeshStandardMaterial({ color: 0x8fa3b8, roughness: 0.85 });
  const concreteDark = new THREE.MeshStandardMaterial({ color: 0x6b7f96, roughness: 0.9 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x2f6f9f, roughness: 0.5, metalness: 0.6 });
  const road = new THREE.MeshStandardMaterial({ color: 0x1c2733, roughness: 0.95 });

  const bridge = new THREE.Group();

  // main deck
  const deck = new THREE.Mesh(new THREE.BoxGeometry(DECK_LEN, 0.55, DECK_W), concrete);
  deck.position.y = DECK_Y - 0.275;
  deck.castShadow = deck.receiveShadow = true;
  bridge.add(deck);

  // roadway strip
  const roadMesh = new THREE.Mesh(new THREE.BoxGeometry(DECK_LEN - 1, 0.06, DECK_W - 1.1), road);
  roadMesh.position.y = DECK_Y + 0.03;
  roadMesh.receiveShadow = true;
  bridge.add(roadMesh);

  // center dashed line
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xd8c56a });
  for (let x = -DECK_LEN / 2 + 1.5; x < DECK_LEN / 2 - 1; x += 3) {
    const dash = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.02, 0.12), lineMat);
    dash.position.set(x, DECK_Y + 0.065, 0);
    bridge.add(dash);
  }

  // edge beams (girder look)
  [-1, 1].forEach(s => {
    const girder = new THREE.Mesh(new THREE.BoxGeometry(DECK_LEN, 0.7, 0.35), concreteDark);
    girder.position.set(0, DECK_Y - 0.75, s * (DECK_W / 2 - 0.25));
    girder.castShadow = true;
    bridge.add(girder);
  });

  // railings: posts + rails both sides
  [-1, 1].forEach(s => {
    const z = s * (DECK_W / 2 - 0.15);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(DECK_LEN, 0.08, 0.08), steel);
    rail.position.set(0, DECK_Y + 0.85, z);
    bridge.add(rail);
    const rail2 = rail.clone();
    rail2.position.y = DECK_Y + 0.45;
    rail2.scale.set(1, 0.7, 1);
    bridge.add(rail2);
    for (let x = -DECK_LEN / 2 + 0.4; x <= DECK_LEN / 2 - 0.4; x += 2.2) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.9, 0.07), steel);
      post.position.set(x, DECK_Y + 0.45, z);
      bridge.add(post);
    }
  });

  // piers in the water
  [-6.5, 6.5].forEach(px => {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(2.2, DECK_Y + 1.6, DECK_W - 0.8), concreteDark);
    pier.position.set(px, (DECK_Y - 1.6) / 2 - 0.2, 0);
    pier.castShadow = pier.receiveShadow = true;
    bridge.add(pier);
    // pier cap
    const cap = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.35, DECK_W - 0.2), concrete);
    cap.position.set(px, DECK_Y - 0.55, 0);
    bridge.add(cap);
  });

  // approach piers on banks
  [-14.5, 14.5].forEach(px => {
    const p = new THREE.Mesh(new THREE.BoxGeometry(1.6, DECK_Y - 0.4, DECK_W - 1.2), concreteDark);
    p.position.set(px, (DECK_Y - 0.4) / 2 - 0.4, 0);
    p.castShadow = true;
    bridge.add(p);
  });

  // suspension towers
  const towerZ = DECK_W / 2 - 0.4;
  [-9.5, 9.5].forEach(tx => {
    [-1, 1].forEach(s => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.7, 6.2, 0.7), concrete);
      leg.position.set(tx, DECK_Y + 3.1, s * towerZ);
      leg.castShadow = true;
      bridge.add(leg);
    });
    // cross beam between legs
    const cross = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.8, towerZ * 2 + 0.7), concrete);
    cross.position.set(tx, DECK_Y + 6.1, 0);
    cross.castShadow = true;
    bridge.add(cross);
    // tower saddle
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.4, towerZ * 2 + 0.9), concreteDark);
    saddle.position.set(tx, DECK_Y + 6.6, 0);
    bridge.add(saddle);
  });

  // main suspension cables — parabola between tower tops
  const cableMat = new THREE.MeshStandardMaterial({ color: 0x1a2433, roughness: 0.4, metalness: 0.8 });
  const cableY = DECK_Y + 6.4;
  const cableSag = 2.1;
  [-1, 1].forEach(s => {
    const z = s * (towerZ - 0.1);
    const pts = [];
    const halfSpan = 9.5;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;                    // 0..1 across span
      const x = -halfSpan + t * halfSpan * 2;
      const u = Math.abs(x) / halfSpan;    // 0 center → 1 tower
      const y = cableY - cableSag * (1 - u * u); // parabola: low at center
      pts.push(new THREE.Vector3(x, y, z));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 60, 0.07, 8), cableMat);
    tube.castShadow = true;
    bridge.add(tube);

    // hangers
    for (let x = -8; x <= 8; x += 1.6) {
      const u = Math.abs(x) / halfSpan;
      const cy = cableY - cableSag * (1 - u * u);
      const h = cy - (DECK_Y + 0.1);
      if (h < 0.3) continue;
      const hanger = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, h, 6), cableMat);
      hanger.position.set(x, DECK_Y + 0.1 + h / 2, z);
      bridge.add(hanger);
    }
  });

  // anchor blocks at ends
  [-1, 1].forEach(s => {
    const ax = s * (DECK_LEN / 2 - 0.5);
    const anchor = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.2, DECK_W - 1), concreteDark);
    anchor.position.set(ax, DECK_Y - 1.2, 0);
    anchor.castShadow = true;
    bridge.add(anchor);
  });

  scene.add(bridge);
}

// ---------- sensor node ----------
function buildSensor() {
  const cfg = getConfig();
  // sensor mounted on the right pier, above water
  const px = 8.2, pz = 3.4;
  const group = new THREE.Group();

  // mounting pole from pier top area upward
  const poleH = levelToY(cfg.refHeight) + 0.6;
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.08, poleH, 8),
    new THREE.MeshStandardMaterial({ color: 0x39424e, roughness: 0.6, metalness: 0.5 })
  );
  pole.position.set(px, poleH / 2 - 0.4, pz);
  pole.castShadow = true;
  group.add(pole);

  // cross-arm
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.06, 0.06), pole.material);
  arm.position.set(px - 0.3, poleH - 0.4, pz);
  group.add(arm);

  // sensor head (ultrasonic transducer)
  const head = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.2, 0.3, 12),
    new THREE.MeshStandardMaterial({ color: 0x00B8FF, roughness: 0.3, metalness: 0.4, emissive: 0x005a78, emissiveIntensity: 0.6 })
  );
  head.position.set(px - 0.6, poleH - 0.55, pz);
  group.add(head);

  // glowing marker
  sensorMarker = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 16, 16),
    new THREE.MeshStandardMaterial({ color: 0x00B8FF, emissive: 0x00B8FF, emissiveIntensity: 1.6, roughness: 0.2 })
  );
  sensorMarker.position.set(px - 0.6, poleH - 0.1, pz);
  group.add(sensorMarker);

  const halo = new THREE.Mesh(
    new THREE.SphereGeometry(0.4, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0x00B8FF, transparent: true, opacity: 0.15 })
  );
  halo.position.copy(sensorMarker.position);
  group.add(halo);

  sensorPoleTop = new THREE.Vector3(px - 0.6, poleH - 0.1, pz);
  scene.add(group);
}

function levelToY(level) { return clamp(level, 0, 8) * WATER_Y_PER_M; }
function currentLevel() { return status.lastReading ? status.lastReading.level : getConfig().simBaseLevel; }

// ---------- animation ----------
let waterPhase = 0;
function animate() {
  if (destroyed) return;
  animId = requestAnimationFrame(animate);
  waterPhase += 0.016;

  // smooth water level toward target
  const target = levelToY(currentLevel());
  waterTargetY += (target - waterTargetY) * 0.06;
  if (waterMesh) {
    waterMesh.position.y = waterTargetY;
    animateWater();
  }

  // pulse sensor marker
  if (sensorMarker) {
    const s = 1 + Math.sin(waterPhase * 3) * 0.15;
    sensorMarker.scale.setScalar(s);
  }

  // project sensor panel
  updateSensorPanel();

  controls.update();
  renderer.render(scene, camera);
}

const waterBase = [];
function animateWater() {
  const pos = waterGeo.attributes.position;
  if (!waterBase.length) {
    for (let i = 0; i < pos.count; i++) waterBase.push(pos.getX(i), pos.getZ(i));
  }
  for (let i = 0; i < pos.count; i++) {
    const x = waterBase[i * 2], z = waterBase[i * 2 + 1];
    const y = Math.sin(x * 0.55 + waterPhase * 1.7) * 0.06
            + Math.sin(z * 0.32 - waterPhase * 1.1) * 0.05
            + Math.sin((x + z) * 0.18 + waterPhase * 0.7) * 0.04;
    pos.setY(i, y);
  }
  pos.needsUpdate = true;
  waterGeo.computeVertexNormals();
}

const panelVec = new THREE.Vector3();
function updateSensorPanel() {
  const panel = $('#sensor-panel');
  if (!panel || !sensorPoleTop || !camera) return;
  panelVec.copy(sensorPoleTop).project(camera);
  if (panelVec.z > 1) { panel.classList.add('hidden'); return; }
  const host = renderer.domElement.parentElement;
  const x = (panelVec.x * 0.5 + 0.5) * host.clientWidth;
  const y = (-panelVec.y * 0.5 + 0.5) * host.clientHeight;
  panel.style.left = `${x}px`;
  panel.style.top = `${y}px`;
  panel.classList.remove('hidden');
}

// ---------- side panel ----------
function refreshSide() {
  const cfg = getConfig();
  const r = status.lastReading;
  const level = r ? r.level : null;
  const risk = classifyRisk(level, cfg.warnLevel, cfg.critLevel);

  const chip = $('#twin-mode-chip');
  if (chip) {
    chip.className = `chip ${status.mode === 'SIM' ? 'warn' : 'ok'}`;
    chip.innerHTML = `<span class="dot"></span>${status.mode === 'SIM' ? 'SIMULATION MODE — DEMO DATA' : 'LIVE SENSOR DATA'}`;
  }

  const tipLevel = $('#tip-level');
  if (tipLevel) tipLevel.innerHTML = `${fmtNum(level)}<span class="unit"> m</span>`;
  const tipSub = $('#tip-sub');
  if (tipSub) {
    tipSub.textContent = status.lastDistance !== null
      ? `Distance ${fmtNum(status.lastDistance * 100, 1)} cm · ${timeAgo(status.lastReadingAt)}`
      : 'Awaiting first reading…';
  }

  const sideSensor = $('#side-sensor');
  if (sideSensor) {
    sideSensor.innerHTML = `
      <div class="stat-value" style="font-size:20px">${status.lastDistance !== null ? 'TRACKING' : '—'}</div>
      <div class="stat-sub">Distance: <strong>${status.lastDistance !== null ? fmtNum(status.lastDistance * 100, 1) + ' cm' : '—'}</strong></div>
      <div class="stat-sub">Sensor height (ref): <strong>${cfg.refHeight.toFixed(2)} m</strong></div>
      <div class="stat-sub">Updated: <strong>${status.lastReadingAt ? timeAgo(status.lastReadingAt) : '—'}</strong></div>`;
  }

  const sideLevel = $('#side-level');
  if (sideLevel) {
    sideLevel.innerHTML = `
      <div class="stat-value">${fmtNum(level)}<span class="unit" style="font-size:13px;color:var(--text-2)"> m</span></div>
      <div class="stat-sub">Water surface driven by ${status.mode === 'SIM' ? '<span class="tag sim">SIMULATED</span>' : '<span class="tag live">LIVE</span>'} readings</div>
      <div class="stat-sub">Warn ${cfg.warnLevel.toFixed(2)} m · Crit ${cfg.critLevel.toFixed(2)} m</div>`;
  }

  const sideRisk = $('#side-risk');
  if (sideRisk) {
    sideRisk.innerHTML = `<span class="risk-pill ${risk}"><span class="dot"></span>${risk.toUpperCase()}</span>
      <div class="stat-sub" style="margin-top:8px">${risk === 'normal' ? 'Within normal operating range.' : risk === 'warning' ? 'Approaching critical — monitor rainfall & flow.' : 'Critical flood risk — immediate action advised.'}</div>`;
  }

  const sideSync = $('#side-sync');
  if (sideSync) {
    sideSync.innerHTML = status.mode === 'SIM'
      ? 'Twin is driven by the simulation engine. All values are DEMO data.'
      : 'Twin is synchronized with live ESP32 readings.';
  }
}

// ---------------- buttons ----------------
function wireButtons(container) {
  $('#btn-reset', container).onclick = resetView;
  $('#btn-iso', container).onclick = () => {
    setIso(!isoMode);
    refreshBtn(container);
  };
  $('#btn-full', container).onclick = () => {
    const card = container.querySelector('.twin-canvas-card');
    if (!document.fullscreenElement) card.requestFullscreen?.();
    else document.exitFullscreen?.();
  };
  if (!fullListenerAdded) {
    fullListenerAdded = true;
    document.addEventListener('fullscreenchange', () => onResize());
  }
}
function refreshBtn(container) {
  const b = $('#btn-iso', container);
  if (b) b.classList.toggle('active', isoMode);
}
