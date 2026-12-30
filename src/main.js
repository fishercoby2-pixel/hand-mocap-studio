import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HandRetargeter } from './retargeter.js';
import { HandMocapTracker } from './mocap.js';

const BASE = import.meta.env.BASE_URL || './';
document.documentElement.style.setProperty('--btn-rect-bg', `url('${BASE}ui/btn_rect.png')`);

// --- DOM Elements ---
const canvas = document.getElementById('three-canvas');
const viewportWrap = document.getElementById('viewport-wrap');
const modelSubtitle = document.getElementById('model-subtitle');
const statusBadge = document.getElementById('status-badge');
const handednessBadge = document.getElementById('handedness-badge');
const fpsBadge = document.getElementById('fps-badge');

const perspButtons = document.querySelectorAll('.persp-btn');
const quadOverlay = document.getElementById('quad-overlay');

const pipCard = document.getElementById('pip-card');
const pipTitle = document.getElementById('pip-title');
const mocapVideo = document.getElementById('mocap-video');
const overlayCanvas = document.getElementById('overlay-canvas');
const pipNoHand = document.getElementById('pip-no-hand');
const toggle2dOverlay = document.getElementById('toggle-2d-overlay');
const btnPipMinimize = document.getElementById('btn-pip-minimize');

const transportBar = document.getElementById('transport-bar');
const btnPlayPause = document.getElementById('btn-play-pause');
const playPauseIcon = document.getElementById('play-pause-icon');
const btnStepBack = document.getElementById('btn-step-back');
const btnStepFwd = document.getElementById('btn-step-fwd');
const videoScrubber = document.getElementById('video-scrubber');
const timeCurrent = document.getElementById('time-current');
const timeDuration = document.getElementById('time-duration');
const videoFilename = document.getElementById('video-filename');
const playbackSpeed = document.getElementById('playback-speed');
const toggleLoop = document.getElementById('toggle-loop');

const medallionUpload = document.getElementById('medallion-upload');
const medallionDemo = document.getElementById('medallion-demo');
const medallionRig = document.getElementById('medallion-rig');
const medallionReset = document.getElementById('medallion-reset');

const btnModelClean = document.getElementById('btn-model-clean');
const btnModelMystical = document.getElementById('btn-model-mystical');

const dropOverlay = document.getElementById('drop-overlay');
const uploadZone = document.getElementById('upload-zone');
const videoFileInput = document.getElementById('video-file-input');
const btnWebcam = document.getElementById('btn-webcam');
const btnDemo = document.getElementById('btn-demo');
const btnResetPose = document.getElementById('btn-reset-pose');

const selectVideoPersp = document.getElementById('select-video-persp');
const sliderSmoothing = document.getElementById('slider-smoothing');
const valSmoothing = document.getElementById('val-smoothing');
const sliderCurlGain = document.getElementById('slider-curl-gain');
const valCurlGain = document.getElementById('val-curl-gain');
const selectMirror = document.getElementById('select-mirror');
const toggleTrackPos = document.getElementById('toggle-track-pos');
const toggleTrackRot = document.getElementById('toggle-track-rot');
const toggleSkeleton = document.getElementById('toggle-skeleton');
const toggleLandmarks3d = document.getElementById('toggle-landmarks-3d');

const manualSliders = document.querySelectorAll('.manual-finger');
const statBones = document.getElementById('stat-bones');
const statVerts = document.getElementById('stat-verts');
const statFaces = document.getElementById('stat-faces');
const boneListEl = document.getElementById('bone-list');

const btnRecord = document.getElementById('btn-record');
const btnExportJson = document.getElementById('btn-export-json');
const recordInfo = document.getElementById('record-info');

// --- Three.js Scene Setup ---
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.autoClear = false;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x070a12, 0.12);

const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 50);
camera.position.set(0.55, 0.72, 1.72);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.target.set(0, 0.52, 0);
controls.minDistance = 0.55;
controls.maxDistance = 5.5;
controls.update();

// Studio lighting designed to flatter BOTH the porcelain/gold Clean Hand & runed Mystical Hand
const hemiLight = new THREE.HemisphereLight(0xc2e2ff, 0x261d34, 1.3);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xfffaf0, 2.5);
keyLight.position.set(1.8, 2.8, 3.0);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const frontFillLight = new THREE.DirectionalLight(0xc8e4ff, 1.15);
frontFillLight.position.set(-1.6, 0.9, 2.4);
scene.add(frontFillLight);

const emberRimLight = new THREE.PointLight(0xff8e3c, 3.2, 6);
emberRimLight.position.set(-1.3, 0.9, -1.2);
scene.add(emberRimLight);

const goldBackLight = new THREE.PointLight(0xe5bf6d, 2.6, 6);
goldBackLight.position.set(1.5, 0.5, -1.1);
scene.add(goldBackLight);

// Pedestal + gold arcane ring + subtle grid
const pedestal = new THREE.Mesh(
  new THREE.CylinderGeometry(0.62, 0.72, 0.06, 48),
  new THREE.MeshStandardMaterial({
    color: 0x0f1522,
    roughness: 0.45,
    metalness: 0.38,
  })
);
pedestal.position.y = -0.035;
pedestal.receiveShadow = true;
scene.add(pedestal);

const ringGlow = new THREE.Mesh(
  new THREE.RingGeometry(0.6, 0.635, 64),
  new THREE.MeshBasicMaterial({
    color: 0xd8ae5e,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.55,
  })
);
ringGlow.rotation.x = -Math.PI / 2;
ringGlow.position.y = -0.003;
scene.add(ringGlow);

const gridHelper = new THREE.GridHelper(6, 24, 0x4b3d24, 0x171d2c);
gridHelper.position.y = -0.066;
scene.add(gridHelper);

// --- Multi-Perspective Camera Presets & Quad Split Cameras ---
const PERSPECTIVES = {
  hero:  { pos: new THREE.Vector3(0.55, 0.72, 1.72), target: new THREE.Vector3(0, 0.52, 0) },
  palm:  { pos: new THREE.Vector3(0.0,  0.54, 1.82), target: new THREE.Vector3(0, 0.52, 0) },
  back:  { pos: new THREE.Vector3(0.0,  0.56, -1.82), target: new THREE.Vector3(0, 0.52, 0) },
  thumb: { pos: new THREE.Vector3(1.82, 0.54, 0.06), target: new THREE.Vector3(0, 0.52, 0) },
  pinky: { pos: new THREE.Vector3(-1.82, 0.54, 0.06), target: new THREE.Vector3(0, 0.52, 0) },
  top:   { pos: new THREE.Vector3(0.0,  2.25, 0.25), target: new THREE.Vector3(0, 0.50, 0) },
  pov:   { pos: new THREE.Vector3(-0.22, 0.72, -1.25), target: new THREE.Vector3(0.04, 0.56, 0.1) },
};

let activeView = 'hero';
let camTransition = null;

// Dedicated cameras for the 2x2 Quad Multi-Perspective mode
const quadDefs = [
  { key: 'palm',  col: 0, row: 1 }, // top-left
  { key: 'thumb', col: 1, row: 1 }, // top-right
  { key: 'back',  col: 0, row: 0 }, // bottom-left
  { key: 'hero',  col: 1, row: 0 }, // bottom-right
];
const quadCameras = quadDefs.map((d) => {
  const c = new THREE.PerspectiveCamera(36, 1, 0.05, 50);
  c.position.copy(PERSPECTIVES[d.key].pos);
  c.lookAt(PERSPECTIVES[d.key].target);
  return { ...d, cam: c };
});

function selectPerspective(viewKey) {
  activeView = viewKey;
  perspButtons.forEach((b) => b.classList.toggle('active', b.dataset.view === viewKey));

  if (viewKey === 'quad') {
    quadOverlay.classList.remove('hidden');
    controls.enabled = false;
    camTransition = null;
    return;
  }

  quadOverlay.classList.add('hidden');
  controls.enabled = true;
  const preset = PERSPECTIVES[viewKey];
  if (!preset) return;

  camTransition = {
    startPos: camera.position.clone(),
    endPos: preset.pos.clone(),
    startTarget: controls.target.clone(),
    endTarget: preset.target.clone(),
    t: 0,
  };
}

// Cancel animated camera transition if user manually grabs OrbitControls
controls.addEventListener('start', () => {
  camTransition = null;
});

perspButtons.forEach((btn) => {
  btn.addEventListener('click', () => selectPerspective(btn.dataset.view));
});

// --- Model Catalog & Caching (Instant Switch Between Clean Hand & Mystical Hand) ---
const MODEL_CONFIGS = {
  clean: {
    label: 'Clean Articulated Hand',
    url: `${BASE}models/clean_hand.glb`,
  },
  mystical: {
    label: 'Mystical Runed Hand',
    url: `${BASE}models/mystical_hand.glb`,
  },
};

const loadedModels = {};
let activeModelKey = 'clean';
let handRoot = null;
let retargeter = null;
let skeletonHelper = null;

const tracker = new HandMocapTracker();
const loader = new GLTFLoader();

/** @type {'rest' | 'demo' | 'manual' | 'video' | 'webcam'} */
let mode = 'demo';
let currentVideoUrl = null;
let webcamStream = null;
let isScrubbing = false;
let forceDetectOnce = false;
let lastVideoTime = -1;

// Recording state
let isRecording = false;
let recordStartPerf = 0;
let recordedFrames = [];

// Manual finger curl state
const manualCurls = { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 };

function setStatus(text, kind = 'idle') {
  statusBadge.textContent = text;
  statusBadge.className = `pill pill-${kind}`;
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

function applySettingsToRetargeter(rt) {
  if (!rt) return;
  rt.smoothing = Number(sliderSmoothing.value);
  rt.curlGain = Number(sliderCurlGain.value);
  rt.mirrorMode = selectMirror.value;
  rt.videoPerspective = selectVideoPersp.value;
  rt.trackPosition = toggleTrackPos.checked;
  rt.trackRotation = toggleTrackRot.checked;
  rt.setShowLandmarks3D(toggleLandmarks3d.checked);
}

function activateLoadedModel(key) {
  const entry = loadedModels[key];
  if (!entry) return;

  // Hide all other loaded models cleanly
  for (const [k, item] of Object.entries(loadedModels)) {
    const isCurrent = k === key;
    item.root.visible = isCurrent;
    item.skeletonHelper.visible = isCurrent && toggleSkeleton.checked;
    item.retargeter.setShowLandmarks3D(isCurrent && toggleLandmarks3d.checked);
  }

  activeModelKey = key;
  handRoot = entry.root;
  retargeter = entry.retargeter;
  skeletonHelper = entry.skeletonHelper;

  applySettingsToRetargeter(retargeter);

  // Update Model Switcher buttons & inspection stats
  btnModelClean.classList.toggle('active', key === 'clean');
  btnModelMystical.classList.toggle('active', key === 'mystical');

  statBones.textContent = String(entry.boneCount);
  statVerts.textContent = entry.verts.toLocaleString();
  statFaces.textContent = Math.round(entry.faces).toLocaleString();
  modelSubtitle.textContent = `${MODEL_CONFIGS[key].label} · ${entry.boneCount} Bones`;

  boneListEl.innerHTML = '';
  for (const b of entry.skeleton.bones) {
    const chip = document.createElement('span');
    chip.className = 'bone-chip';
    chip.textContent = b.name;
    boneListEl.appendChild(chip);
  }

  if (mode === 'manual') {
    retargeter.applyManualCurls(manualCurls);
  } else if (mode === 'rest') {
    retargeter.resetRestPose();
  } else if (mode === 'video') {
    forceDetectOnce = true;
  }
}

function loadModel(key) {
  if (loadedModels[key]) {
    activateLoadedModel(key);
    return;
  }

  const cfg = MODEL_CONFIGS[key];
  setStatus(`Loading ${cfg.label}…`, 'warn');

  loader.load(
    cfg.url,
    (gltf) => {
      const root = new THREE.Group();
      root.name = `HandRoot_${key}`;
      root.add(gltf.scene);
      scene.add(root);

      let skinnedMesh = null;
      let totalVerts = 0;
      let totalFaces = 0;

      gltf.scene.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          if (obj.material && key === 'mystical') {
            obj.material.roughness = Math.min(obj.material.roughness ?? 0.65, 0.72);
          }
          const geom = obj.geometry;
          if (geom) {
            totalVerts += geom.attributes.position ? geom.attributes.position.count : 0;
            totalFaces += geom.index
              ? geom.index.count / 3
              : (geom.attributes.position?.count || 0) / 3;
          }
        }
        if (obj.isSkinnedMesh) {
          skinnedMesh = obj;
        }
      });

      if (skinnedMesh && skinnedMesh.skeleton) {
        const skel = skinnedMesh.skeleton;
        const rt = new HandRetargeter(root, skel, key);
        scene.add(rt.getLandmarkDebugGroup());

        const sh = new THREE.SkeletonHelper(root);
        sh.visible = false;
        scene.add(sh);

        loadedModels[key] = {
          root,
          skeleton: skel,
          retargeter: rt,
          skeletonHelper: sh,
          boneCount: skel.bones.length,
          verts: totalVerts,
          faces: totalFaces,
        };

        activateLoadedModel(key);
        syncActiveIndicators();
        if (mode === 'demo') {
          setStatus('Demo Active — Upload a Video', 'active');
        } else if (mode === 'video') {
          setStatus('Mocap Tracking Video', 'active');
        }
      }
    },
    undefined,
    (err) => {
      console.error(`Failed to load ${cfg.url}:`, err);
      setStatus('Model Load Error', 'warn');
    }
  );
}

// Load default Clean Articulated Hand on startup!
loadModel('clean');

btnModelClean.addEventListener('click', () => loadModel('clean'));
btnModelMystical.addEventListener('click', () => loadModel('mystical'));

function syncActiveIndicators() {
  btnDemo.classList.toggle('active', mode === 'demo');
  medallionDemo.classList.toggle('active', mode === 'demo');
  medallionUpload.classList.toggle('active', mode === 'video');
  medallionRig.classList.toggle('active', toggleSkeleton.checked);
  viewportWrap.classList.toggle('has-video', mode === 'video');
}

function setPlayVisual(isPlaying) {
  playPauseIcon.textContent = isPlaying ? '⏸' : '▶';
  btnPlayPause.classList.toggle('active', isPlaying);
}

// --- Video & Webcam Handling ---
function stopWebcam() {
  if (webcamStream) {
    webcamStream.getTracks().forEach((t) => t.stop());
    webcamStream = null;
  }
  btnWebcam.classList.remove('active');
  btnWebcam.querySelector('.rect-btn-inner').textContent = 'Live Webcam';
}

function stopVideoMode() {
  mocapVideo.pause();
  mocapVideo.srcObject = null;
  if (currentVideoUrl) {
    URL.revokeObjectURL(currentVideoUrl);
    currentVideoUrl = null;
  }
  mocapVideo.removeAttribute('src');
  pipCard.classList.add('hidden');
  transportBar.classList.add('hidden');
  pipNoHand.classList.add('hidden');
  setPlayVisual(false);
  handednessBadge.textContent = 'Hand: —';
  viewportWrap.classList.remove('has-video');
}

async function loadUploadedVideo(file) {
  const isVideoFile =
    file &&
    (file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|ogg|3gp)$/i.test(file.name || ''));
  if (!isVideoFile) {
    setStatus('Please choose a video file', 'warn');
    return;
  }

  stopWebcam();
  btnDemo.classList.remove('active');

  if (currentVideoUrl) URL.revokeObjectURL(currentVideoUrl);
  currentVideoUrl = URL.createObjectURL(file);

  mode = 'video';
  syncActiveIndicators();
  pipCard.classList.remove('hidden');
  pipCard.classList.remove('minimized');
  pipTitle.textContent = 'Video Mocap Input';
  transportBar.classList.remove('hidden');
  videoFilename.textContent = file.name || 'Uploaded Video';

  mocapVideo.srcObject = null;
  mocapVideo.src = currentVideoUrl;
  mocapVideo.loop = toggleLoop.checked;
  mocapVideo.playbackRate = Number(playbackSpeed.value);
  mocapVideo.muted = true;
  mocapVideo.playsInline = true;
  mocapVideo.setAttribute('webkit-playsinline', '');
  mocapVideo.load();

  const updateMetaUI = () => {
    if (Number.isFinite(mocapVideo.duration) && mocapVideo.duration > 0) {
      videoScrubber.max = String(mocapVideo.duration);
      timeDuration.textContent = formatTime(mocapVideo.duration);
    }
    videoScrubber.value = String(mocapVideo.currentTime || 0);
    timeCurrent.textContent = formatTime(mocapVideo.currentTime || 0);
    forceDetectOnce = true;
  };
  mocapVideo.onloadedmetadata = updateMetaUI;
  mocapVideo.onloadeddata = () => {
    updateMetaUI();
    forceDetectOnce = true;
  };

  setStatus('Loading MediaPipe Hands…', 'warn');
  try {
    await tracker.init((msg) => setStatus(msg, 'warn'));
  } catch (err) {
    console.error('MediaPipe init failed:', err);
    setStatus('MediaPipe Load Failed (check internet)', 'warn');
    return;
  }

  updateMetaUI();
  lastVideoTime = -1;
  forceDetectOnce = true;

  mocapVideo
    .play()
    .then(() => {
      setPlayVisual(true);
      setStatus('Mocap Tracking Video', 'active');
    })
    .catch(() => {
      setPlayVisual(false);
      setStatus('Tap ▶ Play to start mocap', 'idle');
    });
}

async function toggleWebcamMode() {
  if (mode === 'webcam') {
    stopWebcam();
    stopVideoMode();
    mode = 'rest';
    syncActiveIndicators();
    retargeter?.resetRestPose();
    setStatus('Webcam Stopped', 'idle');
    return;
  }

  stopVideoMode();
  btnDemo.classList.remove('active');
  setStatus('Starting Webcam + MediaPipe…', 'warn');

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus('Webcam needs HTTPS — use Upload Video!', 'warn');
      return;
    }
    await tracker.init((msg) => setStatus(msg, 'warn'));
    webcamStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    });
    mocapVideo.srcObject = webcamStream;
    mocapVideo.loop = false;
    mocapVideo.muted = true;
    await mocapVideo.play();

    mode = 'webcam';
    syncActiveIndicators();
    pipCard.classList.remove('hidden');
    pipCard.classList.remove('minimized');
    pipTitle.textContent = 'Live Webcam Mocap';
    transportBar.classList.add('hidden');
    btnWebcam.classList.add('active');
    btnWebcam.querySelector('.rect-btn-inner').textContent = '⏹ Stop Cam';
    setStatus('Live Webcam Mocap', 'active');
  } catch (err) {
    console.error('Webcam error:', err);
    stopWebcam();
    setStatus('Webcam unavailable', 'warn');
  }
}

// --- UI Event Listeners ---
uploadZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    videoFileInput.click();
  }
});
videoFileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) loadUploadedVideo(file);
  videoFileInput.value = '';
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropOverlay.classList.remove('hidden');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.add('hidden');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add('hidden');
  const file = e.dataTransfer?.files?.[0];
  if (file) loadUploadedVideo(file);
});

btnWebcam.addEventListener('click', toggleWebcamMode);

const activateDemo = () => {
  stopWebcam();
  stopVideoMode();
  mode = 'demo';
  syncActiveIndicators();
  setStatus('Spell Demo Active', 'active');
};

const activateReset = () => {
  stopWebcam();
  stopVideoMode();
  mode = 'rest';
  syncActiveIndicators();
  manualSliders.forEach((s) => {
    s.value = '0';
    const f = s.dataset.finger;
    manualCurls[f] = 0;
    document.getElementById(`val-m-${f}`).textContent = '0°';
  });
  retargeter?.resetRestPose();
  setStatus('Rest Pose', 'idle');
};

btnDemo.addEventListener('click', activateDemo);
medallionDemo.addEventListener('click', activateDemo);
btnResetPose.addEventListener('click', activateReset);
medallionReset.addEventListener('click', activateReset);
medallionRig.addEventListener('click', () => {
  toggleSkeleton.checked = !toggleSkeleton.checked;
  if (skeletonHelper) skeletonHelper.visible = toggleSkeleton.checked;
  syncActiveIndicators();
});

btnPlayPause.addEventListener('click', () => {
  if (mode !== 'video') return;
  if (mocapVideo.paused) {
    mocapVideo.play();
    setPlayVisual(true);
    setStatus('Mocap Tracking Video', 'active');
  } else {
    mocapVideo.pause();
    setPlayVisual(false);
    setStatus('Video Paused', 'idle');
  }
});

const stepFrame = (deltaSec) => {
  if (mode !== 'video' || !Number.isFinite(mocapVideo.duration)) return;
  mocapVideo.pause();
  setPlayVisual(false);
  mocapVideo.currentTime = THREE.MathUtils.clamp(
    mocapVideo.currentTime + deltaSec,
    0,
    mocapVideo.duration
  );
  forceDetectOnce = true;
};
btnStepBack.addEventListener('click', () => stepFrame(-1 / 30));
btnStepFwd.addEventListener('click', () => stepFrame(1 / 30));

videoScrubber.addEventListener('input', () => {
  if (mode !== 'video') return;
  isScrubbing = true;
  mocapVideo.currentTime = Number(videoScrubber.value);
  timeCurrent.textContent = formatTime(mocapVideo.currentTime);
  forceDetectOnce = true;
});
videoScrubber.addEventListener('change', () => {
  isScrubbing = false;
  forceDetectOnce = true;
});

mocapVideo.addEventListener('seeked', () => {
  forceDetectOnce = true;
});
mocapVideo.addEventListener('ended', () => {
  if (!toggleLoop.checked) {
    setPlayVisual(false);
    setStatus('Video Ended', 'idle');
  }
});

playbackSpeed.addEventListener('change', () => {
  mocapVideo.playbackRate = Number(playbackSpeed.value);
});
toggleLoop.addEventListener('change', () => {
  mocapVideo.loop = toggleLoop.checked;
});
btnPipMinimize.addEventListener('click', () => {
  pipCard.classList.toggle('minimized');
  btnPipMinimize.textContent = pipCard.classList.contains('minimized') ? '+' : '−';
});

// Retargeting controls
selectVideoPersp.addEventListener('change', () => {
  if (retargeter) retargeter.videoPerspective = selectVideoPersp.value;
});
sliderSmoothing.addEventListener('input', () => {
  const v = Number(sliderSmoothing.value);
  valSmoothing.textContent = v.toFixed(2);
  if (retargeter) retargeter.smoothing = v;
});
sliderCurlGain.addEventListener('input', () => {
  const v = Number(sliderCurlGain.value);
  valCurlGain.textContent = `${v.toFixed(2)}×`;
  if (retargeter) retargeter.curlGain = v;
});
selectMirror.addEventListener('change', () => {
  if (retargeter) retargeter.mirrorMode = selectMirror.value;
});
toggleTrackPos.addEventListener('change', () => {
  if (retargeter) retargeter.trackPosition = toggleTrackPos.checked;
});
toggleTrackRot.addEventListener('change', () => {
  if (retargeter) retargeter.trackRotation = toggleTrackRot.checked;
});
toggleSkeleton.addEventListener('change', () => {
  if (skeletonHelper) skeletonHelper.visible = toggleSkeleton.checked;
  syncActiveIndicators();
});
toggleLandmarks3d.addEventListener('change', () => {
  if (retargeter) retargeter.setShowLandmarks3D(toggleLandmarks3d.checked);
});

manualSliders.forEach((slider) => {
  slider.addEventListener('input', () => {
    stopWebcam();
    if (mode === 'video') mocapVideo.pause();
    mode = 'manual';
    syncActiveIndicators();
    const finger = slider.dataset.finger;
    const deg = Number(slider.value);
    manualCurls[finger] = deg;
    document.getElementById(`val-m-${finger}`).textContent = `${deg}°`;
    retargeter?.applyManualCurls(manualCurls);
    setStatus('Manual Rig Test', 'idle');
  });
});

btnRecord.addEventListener('click', () => {
  if (!retargeter) return;
  if (!isRecording) {
    recordedFrames = [];
    recordStartPerf = performance.now();
    isRecording = true;
    btnRecord.classList.add('recording');
    btnRecord.querySelector('.rect-btn-inner').textContent = '⏹ Stop';
    btnExportJson.disabled = true;
    recordInfo.textContent = 'Recording bone keyframes…';
  } else {
    isRecording = false;
    btnRecord.classList.remove('recording');
    btnRecord.querySelector('.rect-btn-inner').textContent = '⏺ Record';
    btnExportJson.disabled = recordedFrames.length === 0;
    recordInfo.textContent = `Captured ${recordedFrames.length} keyframes (${(
      recordedFrames[recordedFrames.length - 1]?.t || 0
    ).toFixed(2)}s).`;
  }
});

btnExportJson.addEventListener('click', () => {
  if (recordedFrames.length === 0) return;
  const payload = {
    model: `${activeModelKey}_hand.glb`,
    boneCount: retargeter?.skeleton.bones.length ?? 21,
    frameCount: recordedFrames.length,
    frames: recordedFrames,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${activeModelKey}_hand_mocap_${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

// --- Resize Handler ---
function resize() {
  const w = viewportWrap.clientWidth;
  const h = viewportWrap.clientHeight;
  if (w === 0 || h === 0) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  for (const q of quadCameras) {
    q.cam.aspect = (w * 0.5) / (h * 0.5);
    q.cam.updateProjectionMatrix();
  }
  renderer.setSize(w, h, false);
}
window.addEventListener('resize', resize);
resize();

// --- Main Animation & Multi-Perspective Render Loop ---
const clock = new THREE.Clock();
let frameCounter = 0;
let lastFpsTime = performance.now();

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;

  emberRimLight.intensity = 3.0 + Math.sin(elapsed * 2.3) * 0.45;

  // Smooth camera transition between perspectives
  if (camTransition) {
    camTransition.t = Math.min(1, camTransition.t + dt * 4.2);
    const ease = 1 - Math.pow(1 - camTransition.t, 3);
    camera.position.lerpVectors(camTransition.startPos, camTransition.endPos, ease);
    controls.target.lerpVectors(camTransition.startTarget, camTransition.endTarget, ease);
    if (camTransition.t >= 1) camTransition = null;
  }

  if (retargeter) {
    if (mode === 'demo') {
      retargeter.applyDemoAnimation(elapsed);
    } else if (mode === 'video' || mode === 'webcam') {
      const hasNewFrame =
        mode === 'webcam' ||
        forceDetectOnce ||
        (!mocapVideo.paused && mocapVideo.currentTime !== lastVideoTime);

      if (hasNewFrame && mocapVideo.readyState >= 2) {
        lastVideoTime = mocapVideo.currentTime;
        forceDetectOnce = false;

        const result = tracker.detectFrame(mocapVideo);
        if (toggle2dOverlay.checked) {
          tracker.drawOverlay(overlayCanvas, mocapVideo, result);
        } else {
          const ctx = overlayCanvas.getContext('2d');
          ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        }

        const det = retargeter.applyDetection(result);
        if (det) {
          pipNoHand.classList.add('hidden');
          handednessBadge.textContent = `Hand: ${det.handedness}${det.mirrored ? ' (Mirrored)' : ''}`;
        } else {
          pipNoHand.classList.remove('hidden');
          handednessBadge.textContent = 'Hand: Searching…';
        }
      }

      if (mode === 'video' && !isScrubbing && Number.isFinite(mocapVideo.duration)) {
        videoScrubber.value = String(mocapVideo.currentTime);
        timeCurrent.textContent = formatTime(mocapVideo.currentTime);
      }
    }

    if (isRecording) {
      const t = (performance.now() - recordStartPerf) / 1000;
      recordedFrames.push(retargeter.captureKeyframe(t));
      recordInfo.textContent = `Recording… ${recordedFrames.length} frames (${t.toFixed(1)}s)`;
    }
  }

  // Render either Single Perspective OR 2x2 Quad Multi-Perspective Split View
  const w = viewportWrap.clientWidth;
  const h = viewportWrap.clientHeight;
  if (activeView === 'quad' && w > 0 && h > 0) {
    renderer.setScissorTest(true);
    const hw = Math.floor(w / 2);
    const hh = Math.floor(h / 2);
    for (const q of quadCameras) {
      const x = q.col * hw;
      const y = q.row * hh;
      const vw = q.col === 1 ? w - hw : hw;
      const vh = q.row === 1 ? h - hh : hh;
      q.cam.aspect = vw / vh;
      q.cam.updateProjectionMatrix();
      renderer.setViewport(x, y, vw, vh);
      renderer.setScissor(x, y, vw, vh);
      renderer.clear();
      renderer.render(scene, q.cam);
    }
    renderer.setScissorTest(false);
  } else {
    controls.update();
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
    renderer.clear();
    renderer.render(scene, camera);
  }

  frameCounter++;
  const now = performance.now();
  if (now - lastFpsTime >= 500) {
    const fps = Math.round((frameCounter * 1000) / (now - lastFpsTime));
    fpsBadge.textContent = `${fps} FPS`;
    frameCounter = 0;
    lastFpsTime = now;
  }
}

animate();
