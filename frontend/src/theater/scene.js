import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SCREEN, seatPosition } from './layout.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { createTheaterRenderer, getTheaterDeviceProfile, pixelRatioForQuality } from '../designs/render/renderer.js';
import { buildRoom, createCarpetTexture } from '../designs/rooms/buildRoom.js';
import { ROOM_THEME_BY_KEY, SEAT_DESIGN_BY_KEY } from '../designs/registry.js';
import { getMaterialLibrary } from '../designs/materials/library.js';
import { THEATER_LIGHTING } from '../designs/lighting.js';
import { createScreenTexture } from '../designs/fx/screenTexture.js';
import { applyFX, createOptionalDust } from '../designs/fx/applyFX.js';

const FINISH_SHADER = {
  uniforms: { tDiffuse: { value: null }, time: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
  fragmentShader: 'uniform sampler2D tDiffuse; uniform float time; varying vec2 vUv; float rand(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);} void main(){float d=distance(vUv,vec2(.5));float vig=smoothstep(.86,.24,d);float aberration=smoothstep(.3,.82,d)*.0007;vec2 shift=(vUv-.5)*aberration;vec4 c=texture2D(tDiffuse,vUv);c.r=texture2D(tDiffuse,vUv+shift).r;c.b=texture2D(tDiffuse,vUv-shift).b;c.rgb*=mix(.84,1.0,vig);c.rgb+=(rand(vUv*vec2(950.,650.)+time)-.5)*.005;gl_FragColor=c;}'
};

const PBR_SETS = {
  leather_grey: ['albedo', 'normal', 'roughness'],
  carpet_red: ['albedo', 'normal', 'roughness'], wall_fabric: ['albedo', 'normal', 'roughness'],
  ceiling_black: ['albedo', 'normal', 'roughness'], metal_brushed: ['albedo', 'normal', 'roughness', 'metalness'],
};
let sharedPBRPromise;
let sharedSeatPBRReady = false;
let sharedVelvetPromise;
async function downsampleTexture(texture, maxSize) {
  const image = texture.image;
  const sourceWidth = image?.naturalWidth || image?.width || 0;
  const sourceHeight = image?.naturalHeight || image?.height || 0;
  const largest = Math.max(sourceWidth, sourceHeight);
  if (!largest || largest <= maxSize) return texture;
  const scale = maxSize / largest;
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  if (typeof createImageBitmap === 'function') {
    try {
      texture.image = await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
      texture.needsUpdate = true;
      return texture;
    } catch { /* fall back to a canvas if bitmap resizing is unavailable */ }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d')?.drawImage(image, 0, 0, width, height);
  texture.image = canvas;
  texture.needsUpdate = true;
  return texture;
}

function loadPBRSet(loader, set, kinds, anisotropy, maxSize) {
  return Promise.all(kinds.map(async (kind) => {
    const path = `/assets/textures/${set}_${kind}.jpg`;
    try {
      const texture = await loader.loadAsync(path);
      await downsampleTexture(texture, kind === 'albedo' ? maxSize : Math.min(maxSize, 1024));
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = anisotropy;
      texture.colorSpace = kind === 'albedo' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      return [kind, texture];
    } catch {
      console.error(`Could not load PBR texture asset: ${path}`);
      return [kind, null];
    }
  })).then((entries) => Object.fromEntries(entries.filter(([, texture]) => texture)));
}

function loadPBRTextures(anisotropy, profile, includeVelvet = false) {
  if (!sharedPBRPromise) {
    const loader = new THREE.TextureLoader();
    const maxSize = profile.mobile ? 1024 : 2048;
    sharedPBRPromise = Promise.all(Object.entries(PBR_SETS).map(async ([set, kinds]) => [
      set,
      await loadPBRSet(loader, set, kinds, anisotropy, maxSize),
    ])).then(Object.fromEntries);
    sharedPBRPromise.loader = loader;
  }
  return sharedPBRPromise.then(async (maps) => {
    if (includeVelvet && !maps.velvet_curtain) {
      if (!sharedVelvetPromise) {
        sharedVelvetPromise = loadPBRSet(sharedPBRPromise.loader, 'velvet_curtain', ['albedo', 'normal', 'roughness'], anisotropy, profile.mobile ? 1024 : 2048);
      }
      maps.velvet_curtain = await sharedVelvetPromise;
    }
    return maps;
  });
}

function applySeatPBR(textures, anisotropy) {
  if (sharedSeatPBRReady) return;
  const library = getMaterialLibrary();
  const bind = (material, source, repeat = 2.4) => {
    for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) material[key]?.dispose?.();
    const clone = (texture) => {
      if (!texture) return null;
      const map = texture.clone(); map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.set(repeat, repeat); map.anisotropy = anisotropy; map.needsUpdate = true; return map;
    };
    material.map = clone(source.albedo); material.normalMap = clone(source.normal);
    material.roughnessMap = clone(source.roughness); material.metalnessMap = clone(source.metalness);
    material.needsUpdate = true;
  };
  bind(library.leather, textures.leather_grey);
  library.leather.roughness = .48; library.leather.clearcoat = .24; library.leather.clearcoatRoughness = .42; library.leather.envMapIntensity = .4;
  bind(library.fabric, textures.wall_fabric);
  library.fabric.roughness = .9; library.fabric.sheen = .55; library.fabric.sheenRoughness = .55; library.fabric.envMapIntensity = .35;
  bind(library.metal, textures.metal_brushed, 1.4);
  library.metal.roughness = .34; library.metal.metalness = .86; library.metal.envMapIntensity = .5;
  sharedSeatPBRReady = true;
}

export function createTheater(container, options = {}) {
  const room = { width: 24, depth: 30, height: 12, ...options.room };
  const screenConfig = { ...SCREEN, ...options.screen };
  const seatExtents = (options.seats || []).map((seat) => {
    const position = Number.isFinite(seat.z) ? seat : seatPosition(seat.row, seat.number);
    const design = SEAT_DESIGN_BY_KEY[seat.design];
    const depth = design
      ? (seat.design_options?.recline ? design.depthOpen : design.depthClosed)
      : 0.8;
    return { centerZ: position.z, rearZ: position.z + depth / 2 };
  }).filter((seat) => Number.isFinite(seat.centerZ));
  const lastSeatCenterZ = seatExtents.length ? Math.max(...seatExtents.map((seat) => seat.centerZ)) : null;
  if (seatExtents.length) {
    const rearSeatEdge = Math.max(...seatExtents.map((seat) => seat.rearZ));
    // Keep a short rear access strip, then put the back wall there instead of
    // leaving the unused hall depth behind the final row.
    room.depth = Math.min(room.depth, Math.max(screenConfig.z + 4, rearSeatEdge + 1.55));
  }
  const deviceProfile = getTheaterDeviceProfile();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x07070a);
  scene.fog = new THREE.Fog(0x07070a, 25, 60);

  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 200);
  let qualityMode = options.qualityMode || 'auto';
  const requestedQuality = ['low', 'medium', 'high'].includes(options.themeOptions?.quality)
    ? options.themeOptions.quality
    : null;
  let quality = ['low', 'medium', 'high'].includes(qualityMode)
    ? qualityMode
    : requestedQuality || deviceProfile.initialQuality;
  const renderer = createTheaterRenderer(quality);
  const textureAnisotropy = Math.min(deviceProfile.mobile ? 2 : 4, renderer.capabilities.getMaxAnisotropy());
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environmentIntensity = THEATER_LIGHTING.render.environment[quality] ?? THEATER_LIGHTING.render.environment.high;
  let disposed = false;
  let environmentTexture = null;
  new RGBELoader().loadAsync('/assets/hdri/cinema_dark.hdr').then((hdr) => {
    if (disposed) { hdr.dispose(); return; }
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    environmentTexture = pmrem.fromEquirectangular(hdr).texture;
    scene.environment = environmentTexture;
    hdr.dispose();
  }).catch(() => console.error('Could not load PBR environment asset: /assets/hdri/cinema_dark.hdr'));
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.rotateSpeed = 0.8;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.75;
  controls.enableZoom = false; // handled below with a damped wheel/pinch target
  controls.minDistance = 3;
  const orbitDistanceLimit = Math.hypot(room.width, room.height, room.depth);
  controls.maxDistance = orbitDistanceLimit;
  controls.minPolarAngle = 0.24;
  controls.maxPolarAngle = 2.18;
  renderer.domElement.style.touchAction = 'none';

  let frameRequestId = 0;
  let sceneDirty = true;
  function invalidate() {
    sceneDirty = true;
    if (!disposed && !document.hidden && frameRequestId === 0) frameRequestId = requestAnimationFrame(renderFrame);
  }

  let zoomTargetDistance = 10;
  const zoomOffset = new THREE.Vector3();
  const cameraOffset = new THREE.Vector3();
  const cameraDirection = new THREE.Vector3();
  const previousTarget = new THREE.Vector3();
  const targetShift = new THREE.Vector3();
  const cameraClearance = { side: 0.9, floor: 1.05, ceiling: 1.15, front: 1.1, back: 1.1 };
  const cameraBounds = {
    minX: -room.width / 2 + cameraClearance.side, maxX: room.width / 2 - cameraClearance.side,
    minY: cameraClearance.floor, maxY: room.height - cameraClearance.ceiling,
    minZ: Math.max(cameraClearance.front, screenConfig.z + cameraClearance.front),
    maxZ: Math.min(room.depth - cameraClearance.back, (lastSeatCenterZ ?? room.depth - 2) + 1),
  };
  const targetBounds = {
    minX: -room.width / 2 + 1.2, maxX: room.width / 2 - 1.2,
    minY: 1.2, maxY: room.height - 1.4,
    minZ: Math.max(1.5, screenConfig.z + 1.5), maxZ: room.depth - 1.4,
  };
  let minimumZoomDistance = 3;
  function distanceToRoomEdge(origin, direction) {
    let distance = Infinity;
    if (direction.x > 1e-6) distance = Math.min(distance, (cameraBounds.maxX - origin.x) / direction.x);
    else if (direction.x < -1e-6) distance = Math.min(distance, (cameraBounds.minX - origin.x) / direction.x);
    if (direction.y > 1e-6) distance = Math.min(distance, (cameraBounds.maxY - origin.y) / direction.y);
    else if (direction.y < -1e-6) distance = Math.min(distance, (cameraBounds.minY - origin.y) / direction.y);
    if (direction.z > 1e-6) distance = Math.min(distance, (cameraBounds.maxZ - origin.z) / direction.z);
    else if (direction.z < -1e-6) distance = Math.min(distance, (cameraBounds.minZ - origin.z) / direction.z);
    return Math.max(0.15, distance - 0.12);
  }
  function clampCameraToRoom() {
    previousTarget.copy(controls.target);
    controls.target.set(
      THREE.MathUtils.clamp(controls.target.x, targetBounds.minX, targetBounds.maxX),
      THREE.MathUtils.clamp(controls.target.y, targetBounds.minY, targetBounds.maxY),
      THREE.MathUtils.clamp(controls.target.z, targetBounds.minZ, targetBounds.maxZ),
    );
    targetShift.copy(controls.target).sub(previousTarget);
    camera.position.add(targetShift);

    cameraOffset.copy(camera.position).sub(controls.target);
    const distance = cameraOffset.length();
    if (distance < 1e-5) return;
    cameraDirection.copy(cameraOffset).multiplyScalar(1 / distance);
    const maxDistance = Math.min(orbitDistanceLimit, distanceToRoomEdge(controls.target, cameraDirection));
    const minDistance = Math.min(minimumZoomDistance, maxDistance);
    controls.minDistance = minDistance;
    controls.maxDistance = maxDistance;
    if (distance > maxDistance) camera.position.copy(controls.target).addScaledVector(cameraDirection, maxDistance);
    zoomTargetDistance = THREE.MathUtils.clamp(zoomTargetDistance, minDistance, maxDistance);
  }
  const activeTouches = new Map();
  let lastPinchDistance = 0;
  let panBeforePinch = true;
  const handleWheel = (event) => {
    if (event.defaultPrevented || !controls.enabled) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? innerHeight : 1;
    const delta = THREE.MathUtils.clamp(event.deltaY * unit, -240, 240);
    const currentDistance = camera.position.distanceTo(controls.target);
    if (!Number.isFinite(zoomTargetDistance) || zoomTargetDistance < controls.minDistance || zoomTargetDistance > controls.maxDistance) {
      zoomTargetDistance = currentDistance;
    }
    zoomTargetDistance = THREE.MathUtils.clamp(
      zoomTargetDistance * Math.exp(delta * 0.0011 * controls.zoomSpeed),
      controls.minDistance,
      controls.maxDistance,
    );
    invalidate();
  };
  const touchDistance = () => {
    const points = [...activeTouches.values()];
    return points.length < 2 ? 0 : Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  };
  const handlePointerDown = (event) => {
    if (event.pointerType !== 'touch') return;
    activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activeTouches.size === 2) {
      panBeforePinch = controls.enablePan;
      controls.enablePan = false;
      lastPinchDistance = touchDistance();
      zoomTargetDistance = camera.position.distanceTo(controls.target);
    }
  };
  const handlePointerMove = (event) => {
    if (!activeTouches.has(event.pointerId)) return;
    activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activeTouches.size < 2) return;
    const nextDistance = touchDistance();
    if (lastPinchDistance > 0 && nextDistance > 0) {
      zoomTargetDistance = THREE.MathUtils.clamp(
        zoomTargetDistance * (lastPinchDistance / nextDistance),
        controls.minDistance,
        controls.maxDistance,
      );
      invalidate();
    }
    lastPinchDistance = nextDistance;
  };
  const handlePointerEnd = (event) => {
    activeTouches.delete(event.pointerId);
    if (activeTouches.size < 2) {
      lastPinchDistance = 0;
      controls.enablePan = panBeforePinch;
    }
  };
  renderer.domElement.addEventListener('wheel', handleWheel, { capture: true, passive: false });
  renderer.domElement.addEventListener('pointerdown', handlePointerDown, { passive: true });
  renderer.domElement.addEventListener('pointermove', handlePointerMove, { passive: true });
  renderer.domElement.addEventListener('pointerup', handlePointerEnd, { passive: true });
  renderer.domElement.addEventListener('pointercancel', handlePointerEnd, { passive: true });

  // --- room -------------------------------------------------------------
  const floorMat = new THREE.MeshPhysicalMaterial({ color: 0x15151b, roughness: 0.98, metalness: 0 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(room.width, room.depth), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.01, room.depth / 2);
  floor.receiveShadow = true;
  scene.add(floor);

  const shellGeometries = [];

  const wallMat = new THREE.MeshPhysicalMaterial({ color: 0x1c1c24, roughness: 0.95, sheen: .35, sheenRoughness: .8 });
  const ceilingMat = new THREE.MeshPhysicalMaterial({ color: 0x151316, roughness: .95 });
  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.3, room.height, room.depth), wallMat);
    shellGeometries.push(wall.geometry);
    wall.position.set(side * (room.width / 2), room.height / 2, room.depth / 2);
    scene.add(wall);
  }
  const back = new THREE.Mesh(new THREE.BoxGeometry(room.width, room.height, 0.3), wallMat);
  shellGeometries.push(back.geometry);
  back.position.set(0, room.height / 2, room.depth);
  scene.add(back);
  const ceiling = new THREE.Mesh(new THREE.BoxGeometry(room.width, .3, room.depth), ceilingMat);
  ceiling.position.set(0, room.height, room.depth / 2); shellGeometries.push(ceiling.geometry); scene.add(ceiling);
  const ceilingDetails = new THREE.Group(); ceilingDetails.name = 'acoustic ceiling details';
  const ceilingWash = new THREE.Group(); ceilingWash.name = 'warm ceiling wash lights';
  const ceilingGeometries = new Set();
  const ceilingMaterials = new Set();
  const makeCeilingMesh = (geometry, material, x, y, z, parent = ceilingDetails) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z); parent.add(mesh);
    ceilingGeometries.add(geometry); ceilingMaterials.add(material);
    return mesh;
  };
  const ceilingPanelMaterial = new THREE.MeshStandardMaterial({ color: THEATER_LIGHTING.ceiling.panelColor, roughness: .82, metalness: .08 });
  const ceilingTrimMaterial = new THREE.MeshStandardMaterial({
    color: THEATER_LIGHTING.ceiling.trimColor, emissive: THEATER_LIGHTING.ceiling.glowColor,
    emissiveIntensity: THEATER_LIGHTING.ceiling.glowIntensity, roughness: .48, toneMapped: false,
  });
  const classicCorniceMaterial = new THREE.MeshStandardMaterial({ color: THEATER_LIGHTING.ceiling.classicCornice, roughness: .62, metalness: .16 });
  const classicInsetMaterial = new THREE.MeshStandardMaterial({ color: THEATER_LIGHTING.ceiling.classicInset, roughness: .7, metalness: .08 });
  const classicGoldMaterial = new THREE.MeshStandardMaterial({
    color: THEATER_LIGHTING.ceiling.classicGold, emissive: 0x28170b, emissiveIntensity: .28,
    roughness: .42, metalness: .64,
  });
  const classicCoveMaterial = new THREE.MeshStandardMaterial({
    color: THEATER_LIGHTING.ceiling.classicGlow, emissive: THEATER_LIGHTING.ceiling.classicGlow,
    emissiveIntensity: THEATER_LIGHTING.ceiling.coveIntensity, roughness: .45, toneMapped: false,
  });
  const ceilingFixtureMaterial = new THREE.MeshStandardMaterial({
    color: 0x392d25, metalness: .48, roughness: .42,
  });
  const ceilingGlowMaterial = new THREE.MeshBasicMaterial({ color: THEATER_LIGHTING.ceiling.glowColor, toneMapped: false });
  // Art-deco side coffers and layered cornices bring the ceiling down at the
  // left and right edges, like a traditional auditorium's proscenium canopy.
  const corniceWidth = Math.min(room.width * THEATER_LIGHTING.ceiling.corniceWidthScale, 2.25);
  const corniceDrop = THEATER_LIGHTING.ceiling.corniceDrop;
  const corniceCenterY = room.height - corniceDrop / 2 - .13;
  for (const side of [-1, 1]) {
    const x = side * (room.width / 2 - corniceWidth / 2);
    makeCeilingMesh(new THREE.BoxGeometry(corniceWidth, corniceDrop, room.depth - .35), classicCorniceMaterial,
      x, corniceCenterY, room.depth / 2);
    for (const edgeOffset of [.12, corniceWidth - .12]) {
      const edgeX = side * (room.width / 2 - edgeOffset);
      makeCeilingMesh(new THREE.BoxGeometry(.055, .045, room.depth - .5), classicGoldMaterial,
        edgeX, room.height - corniceDrop - .145, room.depth / 2);
    }
    const coveX = side * (room.width / 2 - corniceWidth + .22);
    makeCeilingMesh(new THREE.BoxGeometry(.035, .025, room.depth - .75), classicCoveMaterial,
      coveX, room.height - corniceDrop - .155, room.depth / 2);
    for (let z = 1.25; z < room.depth - 1.1; z += 3.3) {
      makeCeilingMesh(new THREE.BoxGeometry(corniceWidth - .32, .025, 2.45), classicInsetMaterial,
        x, room.height - corniceDrop - .145, z);
      for (const endZ of [z - 1.25, z + 1.25]) {
        makeCeilingMesh(new THREE.BoxGeometry(corniceWidth - .2, .045, .055), classicGoldMaterial,
          x, room.height - corniceDrop - .17, endZ);
      }
    }
  }
  const centerCeilingWidth = Math.max(1, room.width - corniceWidth * 2);
  for (let z = 2.8; z < room.depth - 1.2; z += 5.5) {
    makeCeilingMesh(new THREE.BoxGeometry(centerCeilingWidth, .16, .22), classicCorniceMaterial,
      0, room.height - .285, z);
    makeCeilingMesh(new THREE.BoxGeometry(centerCeilingWidth - .35, .018, .035), classicGoldMaterial,
      0, room.height - .374, z - .03);
  }
  const panelLength = 2.2;
  for (let z = 1.2; z < room.depth - .8; z += 3.15) {
    makeCeilingMesh(new THREE.BoxGeometry(room.width * .82, .09, panelLength), ceilingPanelMaterial,
      0, room.height - .2, z);
    for (const side of [-1, 1]) {
      makeCeilingMesh(new THREE.BoxGeometry(.06, .018, panelLength - .08), ceilingTrimMaterial,
        side * room.width * .405, room.height - .151, z);
    }
  }
  for (const side of [-1, 1]) {
    makeCeilingMesh(new THREE.BoxGeometry(.11, .022, Math.max(1, room.depth - 1.1)), ceilingTrimMaterial,
      side * room.width * .455, room.height - .164, room.depth / 2);
  }
  for (const side of [-1, 1]) for (const fraction of [.3, .7]) {
    const x = side * room.width * .32;
    const z = room.depth * fraction;
    const light = new THREE.SpotLight(
      THEATER_LIGHTING.ceiling.washColor,
      THEATER_LIGHTING.ceiling.washIntensity,
      room.depth * THEATER_LIGHTING.ceiling.washDistanceScale,
      THEATER_LIGHTING.ceiling.washAngle,
      THEATER_LIGHTING.ceiling.washPenumbra,
      THEATER_LIGHTING.ceiling.washDecay,
    );
    light.position.set(x, room.height - .42, z);
    light.target.position.set(side * room.width * .2, .35, z + room.depth * .035);
    light.castShadow = false;
    ceilingWash.add(light, light.target);
    makeCeilingMesh(new THREE.CylinderGeometry(.16, .18, .055, 24), ceilingFixtureMaterial,
      x, room.height - .19, z);
    const glow = makeCeilingMesh(new THREE.CircleGeometry(.115, 24), ceilingGlowMaterial,
      x, room.height - .224, z);
    glow.rotation.x = Math.PI / 2;
  }
  scene.add(ceilingDetails, ceilingWash);
  const front = new THREE.Mesh(new THREE.BoxGeometry(room.width, room.height, .3), wallMat);
  front.position.set(0, room.height / 2, -.15); shellGeometries.push(front.geometry); scene.add(front);

  // --- screen -----------------------------------------------------------
  const posterTexture = createScreenTexture();
  posterTexture.minFilter = THREE.LinearMipmapLinearFilter;
  posterTexture.magFilter = THREE.LinearFilter;
  posterTexture.anisotropy = textureAnisotropy;
  posterTexture.generateMipmaps = true;
  posterTexture.wrapS = posterTexture.wrapT = THREE.ClampToEdgeWrapping;
  const cropTextureToScreen = (texture, sourceAspect) => {
    const screenAspect = screenConfig.width / screenConfig.height;
    if (screenAspect > sourceAspect) {
      const visibleHeight = sourceAspect / screenAspect;
      texture.repeat.set(1, visibleHeight);
      texture.offset.set(0, (1 - visibleHeight) / 2);
    } else {
      const visibleWidth = screenAspect / sourceAspect;
      texture.repeat.set(visibleWidth, 1);
      texture.offset.set((1 - visibleWidth) / 2, 0);
    }
    texture.needsUpdate = true;
  };
  cropTextureToScreen(posterTexture, 2);
  posterTexture.needsUpdate = true;
  const screenVideo = document.createElement('video');
  screenVideo.crossOrigin = 'anonymous';
  screenVideo.loop = true;
  screenVideo.muted = true;
  screenVideo.playsInline = true;
  screenVideo.preload = 'none';
  let screenVideoSourceAssigned = false;
  let screenVideoPlaying = false;
  const screenVideoTexture = new THREE.VideoTexture(screenVideo);
  screenVideoTexture.colorSpace = THREE.SRGBColorSpace;
  screenVideoTexture.minFilter = THREE.LinearFilter;
  screenVideoTexture.magFilter = THREE.LinearFilter;
  screenVideoTexture.generateMipmaps = false;
  screenVideoTexture.wrapS = screenVideoTexture.wrapT = THREE.ClampToEdgeWrapping;
  screenVideoTexture.anisotropy = 1;
  const fitScreenVideo = () => {
    const videoAspect = screenVideo.videoWidth && screenVideo.videoHeight
      ? screenVideo.videoWidth / screenVideo.videoHeight
      : 16 / 9;
    cropTextureToScreen(screenVideoTexture, videoAspect);
    invalidate();
  };
  screenVideo.addEventListener('loadedmetadata', fitScreenVideo);
  const screenGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(screenConfig.width + 0.36, screenConfig.height + 0.36),
    new THREE.MeshBasicMaterial({ color: 0x75549d, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
  );
  screenGlow.position.set(screenConfig.x || 0, screenConfig.y, screenConfig.z + 0.003);
  scene.add(screenGlow);
  const screenBezel = new THREE.Mesh(
    new THREE.PlaneGeometry(screenConfig.width + 0.14, screenConfig.height + 0.14),
    new THREE.MeshBasicMaterial({ color: 0x050509, side: THREE.DoubleSide, toneMapped: false }),
  );
  screenBezel.position.set(screenConfig.x || 0, screenConfig.y, screenConfig.z + 0.01);
  scene.add(screenBezel);
  const screenGeometry = new THREE.PlaneGeometry(screenConfig.width, screenConfig.height);
  const screen = new THREE.Mesh(
    screenGeometry,
    new THREE.MeshBasicMaterial({ map: posterTexture, color: 0xffffff, side: THREE.DoubleSide, toneMapped: false })
  );
  screen.position.set(screenConfig.x || 0, screenConfig.y, screenConfig.z + 0.02);
  scene.add(screen);
  const showScreenVideo = () => {
    screen.material.map = screenVideoTexture;
    screen.material.needsUpdate = true;
    screenVideoPlaying = true;
    invalidate();
  };
  const handleScreenVideoPause = () => { screenVideoPlaying = false; invalidate(); };
  const handleScreenVideoError = () => {
    screenVideo.pause();
    screenVideoPlaying = false;
    screen.material.map = posterTexture;
    screen.material.needsUpdate = true;
    invalidate();
    console.error('Could not load screen video asset: /assets/video/screen_loop.mp4; using the cinema placeholder.');
  };
  screenVideo.addEventListener('playing', showScreenVideo);
  screenVideo.addEventListener('pause', handleScreenVideoPause);
  screenVideo.addEventListener('error', handleScreenVideoError);
  const startScreenVideo = () => {
    if (!screenVideoSourceAssigned) {
      screenVideoSourceAssigned = true;
      screenVideo.src = '/assets/video/screen_loop.mp4';
      screenVideo.load();
    }
    screenVideo.play().catch(() => {});
  };
  renderer.domElement.addEventListener('pointerdown', startScreenVideo, { once: true });

  // --- lights -----------------------------------------------------------
  scene.add(new THREE.AmbientLight(THEATER_LIGHTING.ambient.color, THEATER_LIGHTING.ambient.intensity));
  scene.add(new THREE.HemisphereLight(THEATER_LIGHTING.hemisphere.sky, THEATER_LIGHTING.hemisphere.ground, THEATER_LIGHTING.hemisphere.intensity));
  const screenBounce = new THREE.PointLight(
    THEATER_LIGHTING.screenArea.color,
    THEATER_LIGHTING.screenArea.intensity,
    room.depth * 0.7,
    2,
  );
  screenBounce.position.set(screenConfig.x || 0, screenConfig.y, screenConfig.z + THEATER_LIGHTING.screenArea.surfaceOffset);
  scene.add(screenBounce);
  const screenFill = new THREE.PointLight(
    THEATER_LIGHTING.screenFill.color,
    quality === 'low' ? THEATER_LIGHTING.screenFill.lowIntensity : THEATER_LIGHTING.screenFill.intensity,
    room.depth * THEATER_LIGHTING.screenFill.distanceScale,
    THEATER_LIGHTING.screenFill.decay,
  );
  screenFill.position.set(screenConfig.x || 0, screenConfig.y * THEATER_LIGHTING.screenFill.yScale, screenConfig.z + THEATER_LIGHTING.screenFill.zOffset);
  scene.add(screenFill);
  const screenLowerFill = new THREE.PointLight(THEATER_LIGHTING.screenLowerFill.color, THEATER_LIGHTING.screenLowerFill.intensity, room.depth * THEATER_LIGHTING.screenLowerFill.distanceScale, THEATER_LIGHTING.screenLowerFill.decay);
  screenLowerFill.position.set(screenConfig.x || 0, THEATER_LIGHTING.screenLowerFill.y, screenConfig.z + THEATER_LIGHTING.screenLowerFill.zOffset);
  scene.add(screenLowerFill);
  const key = new THREE.SpotLight(THEATER_LIGHTING.screenKey.color, THEATER_LIGHTING.screenKey.intensity, room.depth * THEATER_LIGHTING.screenKey.distanceScale, THEATER_LIGHTING.screenKey.angle, THEATER_LIGHTING.screenKey.penumbra, THEATER_LIGHTING.screenKey.decay);
  key.position.set(screenConfig.x || 0, screenConfig.y, screenConfig.z + 0.2);
  key.target.position.set(0, Math.max(THEATER_LIGHTING.screenKey.targetYFloor, screenConfig.y * THEATER_LIGHTING.screenKey.targetYScale), room.depth * THEATER_LIGHTING.screenKey.targetZScale);
  scene.add(key, key.target);
  const rim = new THREE.DirectionalLight(THEATER_LIGHTING.rim.color, THEATER_LIGHTING.rim.intensity);
  rim.position.set(THEATER_LIGHTING.rim.x, room.height * THEATER_LIGHTING.rim.yScale, room.depth * THEATER_LIGHTING.rim.zScale);
  rim.target.position.set(0, THEATER_LIGHTING.rim.targetY, room.depth * THEATER_LIGHTING.rim.targetZScale);
  rim.castShadow = quality === 'high' && !deviceProfile.mobile;
  rim.shadow.mapSize.set(1024, 1024);
  rim.shadow.camera.left = -room.width; rim.shadow.camera.right = room.width;
  rim.shadow.camera.top = room.height; rim.shadow.camera.bottom = -2;
  rim.shadow.bias = THEATER_LIGHTING.rim.shadowBias;
  scene.add(rim, rim.target);

  const seatSpot = new THREE.SpotLight(
    THEATER_LIGHTING.seatSpot.color,
    THEATER_LIGHTING.seatSpot.intensity,
    room.depth * THEATER_LIGHTING.seatSpot.distanceScale,
    THEATER_LIGHTING.seatSpot.angle,
    THEATER_LIGHTING.seatSpot.penumbra,
    THEATER_LIGHTING.seatSpot.decay,
  );
  seatSpot.position.set(0, room.height * THEATER_LIGHTING.seatSpot.yScale, room.depth * THEATER_LIGHTING.seatSpot.zScale);
  seatSpot.target.position.set(0, THEATER_LIGHTING.seatSpot.targetY, room.depth * THEATER_LIGHTING.seatSpot.targetZScale);
  seatSpot.castShadow = quality === 'high' && !deviceProfile.mobile;
  seatSpot.shadow.mapSize.set(1024, 1024);
  seatSpot.shadow.bias = THEATER_LIGHTING.seatSpot.shadowBias;
  scene.add(seatSpot, seatSpot.target);

  const washGroup = new THREE.Group(); washGroup.name = 'cinema wall wash lighting'; scene.add(washGroup);
  const washSpots = [];
  {
    for (const zFraction of [0.28]) for (const side of [-1, 1]) {
      const z = room.depth * zFraction;
      const spot = new THREE.SpotLight(THEATER_LIGHTING.ceilingSpot.color, THEATER_LIGHTING.ceilingSpot.intensity, room.depth * THEATER_LIGHTING.ceilingSpot.distanceScale, THEATER_LIGHTING.ceilingSpot.angle, THEATER_LIGHTING.ceilingSpot.penumbra, THEATER_LIGHTING.ceilingSpot.decay);
      spot.position.set(side * room.width * THEATER_LIGHTING.ceilingSpot.xScale, room.height - THEATER_LIGHTING.ceilingSpot.yOffset, z);
      spot.target.position.set(side * room.width * THEATER_LIGHTING.ceilingSpot.targetXScale, THEATER_LIGHTING.ceilingSpot.targetY, z + room.depth * THEATER_LIGHTING.ceilingSpot.targetZScale);
      spot.castShadow = false;
      washGroup.add(spot, spot.target); washSpots.push(spot);
    }
  }
  const wallWashGroup = new THREE.Group(); wallWashGroup.name = 'warm wall wash lights'; scene.add(wallWashGroup);
  for (const side of [-1, 1]) for (const zFraction of [0.25, 0.75]) {
    const wash = new THREE.PointLight(THEATER_LIGHTING.wallWash.color, THEATER_LIGHTING.wallWash.intensity, room.width * THEATER_LIGHTING.wallWash.distanceScale, THEATER_LIGHTING.wallWash.decay);
    wash.position.set(side * room.width * THEATER_LIGHTING.wallWash.sideScale, room.height * THEATER_LIGHTING.wallWash.yScale, room.depth * zFraction);
    wallWashGroup.add(wash);
  }
  const floorPoolGroup = new THREE.Group(); floorPoolGroup.name = 'low amber floor light pools'; scene.add(floorPoolGroup);
  for (const zFraction of [0.2, 0.55, 0.85]) {
    const pool = new THREE.PointLight(THEATER_LIGHTING.floorPool.color, THEATER_LIGHTING.floorPool.intensity, THEATER_LIGHTING.floorPool.distance, THEATER_LIGHTING.floorPool.decay);
    pool.position.set(0, THEATER_LIGHTING.floorPool.y, room.depth * zFraction);
    floorPoolGroup.add(pool);
  }

  let themedRoom = null;
  let floorTexture = null;
  let pbrTextures = null;
  let currentThemeKey = options.theme || 'multiplex';
  let currentThemeOptions = options.themeOptions || {};
  let currentSeats = options.seats || [];
  const shellTextures = [];
  const modeLightSources = [];
  function setRoomAccentQuality(level) {
    const enabled = level === 'high' && !deviceProfile.mobile;
    for (const name of ['room accent spotlights', 'room accent wall wash lights']) {
      const lightGroup = themedRoom?.scene.getObjectByName(name);
      if (lightGroup) lightGroup.visible = enabled;
    }
  }
  let modeIntensity = THEATER_LIGHTING.view.orbit;
  let modeTransitionStart = modeIntensity;
  let modeTransitionTarget = modeIntensity;
  let modeTransitionElapsed = THEATER_LIGHTING.view.transitionSeconds;
  function refreshModeLightSources() {
    modeLightSources.length = 0;
    scene.traverse((object) => {
      if (!object.isLight) return;
      for (let parent = object.parent; parent; parent = parent.parent) if (!parent.visible) return;
      if (!object.visible) return;
      object.userData.theaterBaseIntensity = object === screenFill
        ? (quality === 'low' ? THEATER_LIGHTING.screenFill.lowIntensity : THEATER_LIGHTING.screenFill.intensity)
        : object.intensity;
      modeLightSources.push(object);
    });
  }
  function setLightingMode(mode) {
    modeTransitionStart = modeIntensity;
    modeTransitionTarget = mode === 'seat' ? THEATER_LIGHTING.view.seat : THEATER_LIGHTING.view.orbit;
    modeTransitionElapsed = 0;
    invalidate();
  }
  function updateLightingMode(deltaSeconds, elapsedSeconds, animatePulse) {
    if (modeTransitionElapsed < THEATER_LIGHTING.view.transitionSeconds) {
      modeTransitionElapsed = Math.min(THEATER_LIGHTING.view.transitionSeconds, modeTransitionElapsed + deltaSeconds);
      const progress = modeTransitionElapsed / THEATER_LIGHTING.view.transitionSeconds;
      const smoothProgress = progress * progress * (3 - 2 * progress);
      modeIntensity = THREE.MathUtils.lerp(modeTransitionStart, modeTransitionTarget, smoothProgress);
    }
    const screenBase = (quality === 'low' ? THEATER_LIGHTING.screenFill.lowIntensity : THEATER_LIGHTING.screenFill.intensity)
      + (animatePulse ? Math.sin(elapsedSeconds * THEATER_LIGHTING.screenFill.pulseRate) * THEATER_LIGHTING.screenFill.pulseAmplitude : 0);
    for (const light of modeLightSources) {
      const base = light === screenFill ? screenBase : light.userData.theaterBaseIntensity;
      light.intensity = base * modeIntensity;
    }
    return modeTransitionElapsed < THEATER_LIGHTING.view.transitionSeconds;
  }
  const assignMaps = (material, set, repeatX, repeatY, destination = shellTextures) => {
    const maps = {};
    for (const [key, source] of Object.entries(set || {})) {
      const map = source.clone(); map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.set(repeatX, repeatY); map.needsUpdate = true; maps[key] = map; destination.push(map);
    }
    material.map = maps.albedo || null; material.normalMap = maps.normal || null;
    material.roughnessMap = maps.roughness || null; material.metalnessMap = maps.metalness || null;
    material.needsUpdate = true;
  };
  const projectorBeamGeometry = new THREE.CylinderGeometry(room.width * .24, .06, room.depth * .94, 28, 1, true);
  const projectorBeamMaterial = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(0xf4d3ae) }, strength: { value: .014 } },
    vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader: 'uniform vec3 color; uniform float strength; varying vec2 vUv; void main(){float edge=1.0-smoothstep(.08,.98,abs(vUv.x-.5)*2.0);float ends=smoothstep(0.0,.14,vUv.y)*(1.0-smoothstep(.78,1.0,vUv.y));float alpha=edge*ends*strength;gl_FragColor=vec4(color,alpha);}',
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  });
  const projectorBeam = new THREE.Mesh(projectorBeamGeometry, projectorBeamMaterial);
  const beamStart = new THREE.Vector3(0, room.height * .76, room.depth - .35);
  const beamEnd = new THREE.Vector3(screenConfig.x || 0, screenConfig.y, screenConfig.z);
  projectorBeam.position.copy(beamStart).add(beamEnd).multiplyScalar(.5);
  projectorBeam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), beamEnd.clone().sub(beamStart).normalize());
  projectorBeam.userData.fx = 'haze'; projectorBeam.visible = false;
  const optionalDust = createOptionalDust(room.width, room.depth);
  scene.add(projectorBeam, optionalDust);
  function applyTheme(themeKey = 'multiplex', themeOptions = {}, seats = []) {
    currentThemeKey = themeKey; currentThemeOptions = themeOptions; currentSeats = seats;
    themedRoom?.dispose();
    const theme = ROOM_THEME_BY_KEY[themeKey] || ROOM_THEME_BY_KEY.multiplex;
    shellTextures.splice(0).forEach((texture) => texture.dispose());
    floorMat.color.set(theme.palette.carpet); wallMat.color.set(theme.palette.wall);
    ceilingMat.color.set(theme.palette.ceiling || theme.palette.wall);
    floorTexture?.dispose();
    floorTexture = !pbrTextures && theme.style === 'crimson-premiere' ? createCarpetTexture(room.width, room.depth) : null;
    floorMat.map = floorTexture;
    if (pbrTextures) {
      assignMaps(floorMat, pbrTextures.carpet_red, room.width / 1.5, room.depth / 1.5);
      assignMaps(wallMat, pbrTextures.wall_fabric, room.depth / 1.5, room.height / 1.5);
      assignMaps(ceilingMat, pbrTextures.ceiling_black, room.width / 2.2, room.depth / 2.2);
    }
    floorMat.needsUpdate = true;
    washGroup.visible = quality === 'high' && !deviceProfile.mobile && theme.style !== 'crimson-premiere';
    wallWashGroup.visible = quality !== 'low' && !deviceProfile.mobile && theme.style !== 'crimson-premiere';
    floorPoolGroup.visible = quality !== 'low' && !deviceProfile.mobile && theme.style !== 'crimson-premiere';
    scene.environmentIntensity = THEATER_LIGHTING.render.environment[quality] ?? THEATER_LIGHTING.render.environment.high;
    renderer.shadowMap.enabled = quality === 'high' && !deviceProfile.mobile && themeOptions.shadows !== false;
    rim.castShadow = renderer.shadowMap.enabled;
    seatSpot.castShadow = renderer.shadowMap.enabled;
    themedRoom = buildRoom(scene, themeKey, room, { anchors: seats }, theme.defaultSeat, themeOptions.quality || quality, pbrTextures);
    applyFX(scene, themeOptions);
    setRoomAccentQuality(quality);
    refreshModeLightSources();
    return themedRoom;
  }
  applyTheme(options.theme || 'multiplex', options.themeOptions || {}, options.seats || []);

  const initialTheme = ROOM_THEME_BY_KEY[currentThemeKey] || ROOM_THEME_BY_KEY.multiplex;
  loadPBRTextures(textureAnisotropy, deviceProfile, Boolean(initialTheme.palette.curtain)).then((loaded) => {
    if (disposed) return;
    pbrTextures = loaded;
    applySeatPBR(pbrTextures, textureAnisotropy);
    applyTheme(currentThemeKey, currentThemeOptions, currentSeats);
  });

  // --- camera modes -----------------------------------------------------
  const orbitHomeZ = Math.min(room.depth - cameraClearance.back, Math.max(room.depth * .78, (lastSeatCenterZ ?? room.depth - 2) + .75));
  const orbitHome = { pos: new THREE.Vector3(room.width * .28, room.height * 0.72, orbitHomeZ), target: new THREE.Vector3(0, room.height * 0.18, room.depth * 0.3) };
  function orbitView() {
    setLightingMode('orbit');
    controls.enabled = true;
    controls.minDistance = 3;
    minimumZoomDistance = 3;
    controls.minDistance = minimumZoomDistance;
    controls.maxDistance = orbitDistanceLimit;
    camera.position.copy(orbitHome.pos);
    controls.target.copy(orbitHome.target);
    camera.fov = 55; camera.updateProjectionMatrix();
    controls.update();
    clampCameraToRoom();
    zoomTargetDistance = camera.position.distanceTo(controls.target);
    invalidate();
  }
  function seatView(seatOrRow, number) {
    setLightingMode('seat');
    const p = typeof seatOrRow === 'object'
      ? (Number.isFinite(seatOrRow.x) && Number.isFinite(seatOrRow.z) ? seatOrRow : seatPosition(seatOrRow.row, seatOrRow.number))
      : seatPosition(seatOrRow, number);
    // Seat rows face toward decreasing Z (the screen is at Z=0). Put the
    // virtual eye just in front of the seat so its back cannot fill the view.
    camera.position.set(p.x, p.y + 1.3, p.z - 0.55);
    controls.target.set(screenConfig.x || 0, screenConfig.y, screenConfig.z);    // look at screen
    minimumZoomDistance = 2.5;
    controls.minDistance = minimumZoomDistance;
    controls.maxDistance = orbitDistanceLimit;
    camera.fov = 80; camera.updateProjectionMatrix();
    controls.update();
    clampCameraToRoom();
    zoomTargetDistance = camera.position.distanceTo(controls.target);
    invalidate();
  }
  function seatGroupView(seatList = []) {
    const positions = seatList.map((seat) => (
      Number.isFinite(seat.x) && Number.isFinite(seat.z) ? seat : seatPosition(seat.row, seat.number)
    ));
    if (!positions.length) return;
    if (positions.length === 1) { seatView(seatList[0]); return; }

    const bounds = positions.reduce((result, point) => ({
      minX: Math.min(result.minX, point.x), maxX: Math.max(result.maxX, point.x),
      minY: Math.min(result.minY, point.y || 0), maxY: Math.max(result.maxY, point.y || 0),
      minZ: Math.min(result.minZ, point.z), maxZ: Math.max(result.maxZ, point.z),
    }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity });
    const center = new THREE.Vector3(
      (bounds.minX + bounds.maxX) / 2,
      (bounds.minY + bounds.maxY) / 2,
      (bounds.minZ + bounds.maxZ) / 2,
    );
    const depthSpan = bounds.maxZ - bounds.minZ;
    const centerY = center.y + .55;
    setLightingMode('orbit');
    controls.enabled = true;
    controls.target.set(center.x, centerY, center.z);
    camera.position.set(
      center.x,
      Math.min(cameraBounds.maxY, Math.max(room.height * .68, center.y + 5.2)),
      Math.min(cameraBounds.maxZ, center.z + Math.max(4, depthSpan * .45 + 2)),
    );
    minimumZoomDistance = 3;
    controls.minDistance = minimumZoomDistance;
    controls.maxDistance = orbitDistanceLimit;
    camera.fov = 70;
    camera.updateProjectionMatrix();
    controls.update();
    clampCameraToRoom();
    zoomTargetDistance = camera.position.distanceTo(controls.target);
    invalidate();
  }

  function fromScreenView() {
    setLightingMode('orbit');
    controls.enabled = true;
    camera.position.set(0, 1.55, Math.max(1.5, room.depth * .08));
    controls.target.set(0, Math.min(room.height * .45, screenConfig.y), room.depth * .72);
    minimumZoomDistance = 3;
    controls.minDistance = minimumZoomDistance; controls.maxDistance = orbitDistanceLimit;
    camera.fov = 64; camera.updateProjectionMatrix(); controls.update(); clampCameraToRoom();
    zoomTargetDistance = camera.position.distanceTo(controls.target); invalidate();
  }
  function aisleView() {
    setLightingMode('orbit');
    controls.enabled = true;
    camera.position.set(room.width * .28, Math.max(2.2, room.height * .35), room.depth * .86);
    controls.target.set(0, room.height * .24, room.depth * .15);
    minimumZoomDistance = 3;
    controls.minDistance = minimumZoomDistance; controls.maxDistance = orbitDistanceLimit;
    camera.fov = 58; camera.updateProjectionMatrix(); controls.update(); clampCameraToRoom();
    zoomTargetDistance = camera.position.distanceTo(controls.target); invalidate();
  }
  function moveCamera(direction, distance = 1.4) {
    if (!controls.enabled) controls.enabled = true;
    const travel = new THREE.Vector3();
    if (direction === 'rise') travel.y = Math.min(.75, distance * .45);
    else if (direction === 'lower') travel.y = -Math.min(.75, distance * .45);
    else {
      const forward = controls.target.clone().sub(camera.position);
      forward.y = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
      forward.normalize();
      const right = new THREE.Vector3(-forward.z, 0, forward.x).normalize();
      if (direction === 'forward') travel.copy(forward).multiplyScalar(distance);
      else if (direction === 'backward') travel.copy(forward).multiplyScalar(-distance);
      else if (direction === 'left') travel.copy(right).multiplyScalar(-distance);
      else if (direction === 'right') travel.copy(right).multiplyScalar(distance);
      else return;
    }
    camera.position.add(travel);
    controls.target.add(travel);
    controls.update();
    clampCameraToRoom();
    zoomTargetDistance = camera.position.distanceTo(controls.target);
    invalidate();
  }
  function viewPreset(preset) {
    const availableZ = (options.seats || [])
      .map((seat) => Number.isFinite(seat.z) ? seat.z : seatPosition(seat.row, seat.number).z)
      .filter(Number.isFinite);
    const firstRow = availableZ.length ? Math.min(...availableZ) : 4;
    const lastRow = availableZ.length ? Math.max(...availableZ) : Math.max(12, room.depth * .55);
    const span = Math.max(1, lastRow - firstRow);
    const z = preset === 'front' ? firstRow + 3.5
      : preset === 'back' ? lastRow + 2
        : firstRow + span * .55;
    setLightingMode('orbit');
    controls.enabled = true;
    minimumZoomDistance = 2.5;
    controls.minDistance = minimumZoomDistance;
    controls.maxDistance = orbitDistanceLimit;
    camera.position.set(0, screenConfig.y, THREE.MathUtils.clamp(z, cameraBounds.minZ, cameraBounds.maxZ));
    controls.target.set(screenConfig.x || 0, screenConfig.y, screenConfig.z);
    camera.fov = 72;
    camera.updateProjectionMatrix();
    controls.update();
    clampCameraToRoom();
    zoomTargetDistance = camera.position.distanceTo(controls.target);
    invalidate();
  }
  function fitView() { orbitView(); }
  function resetView() { orbitView(); }

  let composer = null;
  let bloomPass = null;
  let bokehPass = null;
  let finishPass = null;
  let composerUsesCinematicFx = false;
  let composerRevision = 0;
  let resizeDirty = true;
  let lastFps = null;
  let fpsFrames = 0;
  let fpsWindowStart = 0;
  let slowWindows = 0;
  let fastWindows = 0;
  let resumeVideoWhenVisible = false;
  let resumeVideoWhenContainerVisible = false;
  const screenViewPosition = new THREE.Vector3();
  const clock = new THREE.Clock();

  function resize() {
    resizeDirty = true;
    invalidate();
  }
  function applyResize() {
    if (!resizeDirty) return;
    resizeDirty = false;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) {
      if (!screenVideo.paused) {
        resumeVideoWhenContainerVisible = true;
        screenVideo.pause();
      }
      return;
    }
    if (resumeVideoWhenContainerVisible && !document.hidden) {
      resumeVideoWhenContainerVisible = false;
      screenVideo.play().catch(() => {});
    }
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    composer?.setSize(width, height);
    const needsCinematicFx = !deviceProfile.mobile && quality === 'high' && width > 900;
    if (composer && needsCinematicFx !== composerUsesCinematicFx) configureComposer();
  }
  addEventListener('resize', resize, { passive: true });
  const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
  resizeObserver?.observe(container);
  applyResize();

  function disposeComposer() {
    composer?.dispose?.();
    composer = null;
    bloomPass = null;
    bokehPass = null;
    finishPass = null;
    composerUsesCinematicFx = false;
  }

  async function configureComposer() {
    const revision = ++composerRevision;
    disposeComposer();
    // Phones and low quality render directly; emissive materials retain the hall's glow.
    if (deviceProfile.mobile || quality === 'low') return;
    try {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      const useCinematicFx = quality === 'high' && width > 900;
      const [composerModule, renderModule, bloomModule, outputModule] = await Promise.all([
        import('three/addons/postprocessing/EffectComposer.js'),
        import('three/addons/postprocessing/RenderPass.js'),
        import('three/addons/postprocessing/UnrealBloomPass.js'),
        import('three/addons/postprocessing/OutputPass.js'),
      ]);
      let bokehModule, ssaoModule, shaderModule;
      if (useCinematicFx) {
        [bokehModule, ssaoModule, shaderModule] = await Promise.all([
          import('three/addons/postprocessing/BokehPass.js'),
          import('three/addons/postprocessing/SSAOPass.js'),
          import('three/addons/postprocessing/ShaderPass.js'),
        ]);
      }
      if (disposed || revision !== composerRevision) return;
      composer = new composerModule.EffectComposer(renderer);
      composer.renderTarget1.samples = Math.min(2, renderer.capabilities.maxSamples || 2);
      composer.renderTarget2.samples = composer.renderTarget1.samples;
      composer.addPass(new renderModule.RenderPass(scene, camera));
      if (useCinematicFx) {
        bokehPass = new bokehModule.BokehPass(scene, camera, { focus: 15, aperture: .000008, maxblur: .0018 });
        composer.addPass(bokehPass);
        const ssao = new ssaoModule.SSAOPass(scene, camera, Math.ceil(width * .62), Math.ceil(height * .62));
        ssao.kernelRadius = 8; ssao.minDistance = .004; ssao.maxDistance = .16;
        composer.addPass(ssao);
      }
      bloomPass = new bloomModule.UnrealBloomPass(
        new THREE.Vector2(width, height),
        quality === 'high' ? THEATER_LIGHTING.bloom.intensity : 0.42,
        quality === 'high' ? THEATER_LIGHTING.bloom.radius : 0.32,
        quality === 'high' ? THEATER_LIGHTING.bloom.threshold : 1.15,
      );
      composer.addPass(bloomPass);
      if (useCinematicFx) {
        finishPass = new shaderModule.ShaderPass(FINISH_SHADER);
        composer.addPass(finishPass);
      }
      composer.addPass(new outputModule.OutputPass());
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(width, height);
      composerUsesCinematicFx = useCinematicFx;
      invalidate();
    } catch (error) {
      if (revision === composerRevision) disposeComposer();
      console.warn('Cinema post-processing unavailable; rendering directly.', error);
    }
  }

  function qualityState() { return { mode: qualityMode, quality, fps: lastFps, drawCalls: renderer.info.render.calls }; }
  function setQualityMode(mode) {
    if (!['auto', 'low', 'medium', 'high'].includes(mode)) return qualityState();
    qualityMode = mode;
    const nextQuality = mode === 'auto' ? deviceProfile.initialQuality : mode;
    if (nextQuality !== quality) applyQuality(nextQuality);
    else {
      options.onQualityChange?.(qualityState());
      invalidate();
    }
    return qualityState();
  }
  function applyQuality(nextQuality) {
    quality = nextQuality;
    renderer.setPixelRatio(pixelRatioForQuality(quality, deviceProfile));
    scene.environmentIntensity = THEATER_LIGHTING.render.environment[quality] ?? THEATER_LIGHTING.render.environment.medium;
    const shadows = quality === 'high' && !deviceProfile.mobile && currentThemeOptions.shadows !== false;
    renderer.shadowMap.enabled = shadows;
    renderer.shadowMap.needsUpdate = true;
    rim.castShadow = shadows;
    seatSpot.castShadow = shadows;
    const mapSize = quality === 'high' ? 1024 : 512;
    rim.shadow.mapSize.set(mapSize, mapSize);
    seatSpot.shadow.mapSize.set(mapSize, mapSize);
    const theme = ROOM_THEME_BY_KEY[currentThemeKey] || ROOM_THEME_BY_KEY.multiplex;
    const isCrimson = theme.style === 'crimson-premiere';
    washGroup.visible = quality === 'high' && !deviceProfile.mobile && !isCrimson;
    wallWashGroup.visible = quality !== 'low' && !deviceProfile.mobile && !isCrimson;
    floorPoolGroup.visible = quality !== 'low' && !deviceProfile.mobile && !isCrimson;
    setRoomAccentQuality(quality);
    resizeDirty = true;
    configureComposer();
    refreshModeLightSources();
    options.onQualityChange?.(qualityState());
    invalidate();
  }

  function smoothZoom(deltaSeconds) {
    const distance = camera.position.distanceTo(controls.target);
    if (distance < 1e-5 || Math.abs(distance - zoomTargetDistance) < .003) return false;
    const alpha = 1 - Math.exp(-12 * Math.min(deltaSeconds, .1));
    const nextDistance = THREE.MathUtils.lerp(distance, zoomTargetDistance, alpha);
    zoomOffset.copy(camera.position).sub(controls.target).multiplyScalar(nextDistance / distance);
    camera.position.copy(controls.target).add(zoomOffset);
    clampCameraToRoom();
    return true;
  }

  function updateFps(timestamp) {
    fpsFrames += 1;
    if (!fpsWindowStart) fpsWindowStart = timestamp;
    const elapsed = timestamp - fpsWindowStart;
    if (elapsed < 2000) return;
    lastFps = fpsFrames * 1000 / elapsed;
    fpsFrames = 0;
    fpsWindowStart = timestamp;
    if (qualityMode === 'auto') {
      if (lastFps < 40) { slowWindows += 1; fastWindows = 0; }
      else if (lastFps > 54) { fastWindows += 1; slowWindows = 0; }
      else { slowWindows = 0; fastWindows = 0; }
      if (slowWindows >= 2 && quality !== 'low') {
        applyQuality(quality === 'high' ? 'medium' : 'low');
        slowWindows = 0;
      } else if (fastWindows >= 6 && quality !== 'high') {
        applyQuality(quality === 'low' ? 'medium' : 'high');
        fastWindows = 0;
      } else options.onQualityChange?.(qualityState());
    } else options.onQualityChange?.(qualityState());
  }

  function renderFrame(timestamp) {
    frameRequestId = 0;
    if (disposed || document.hidden) return;
    if (!container.clientWidth || !container.clientHeight) { applyResize(); return; }
    const frameLimit = quality === 'low' ? 30 : 60;
    const frameInterval = 1000 / frameLimit;
    if (renderFrame.lastTime && timestamp - renderFrame.lastTime < frameInterval - 1) {
      frameRequestId = requestAnimationFrame(renderFrame);
      return;
    }
    const deltaSeconds = Math.min(clock.getDelta(), .1);
    renderFrame.lastTime = timestamp;
    applyResize();
    sceneDirty = false;
    controls.update();
    clampCameraToRoom();
    const zoomMoving = smoothZoom(deltaSeconds);
    const lightingMoving = updateLightingMode(deltaSeconds, clock.elapsedTime, screenVideoPlaying);
    if (bokehPass) {
      camera.updateMatrixWorld();
      screenViewPosition.copy(screen.position).applyMatrix4(camera.matrixWorldInverse);
      bokehPass.uniforms.focus.value = Math.max(.5, -screenViewPosition.z);
    }
    if (finishPass?.uniforms?.time) finishPass.uniforms.time.value = clock.elapsedTime;
    if (composer) composer.render();
    else renderer.render(scene, camera);
    updateFps(timestamp);
    if (screenVideoPlaying || zoomMoving || lightingMoving || sceneDirty) invalidate();
  }

  controls.addEventListener('change', invalidate);
  function onVisibilityChange() {
    if (document.hidden) {
      resumeVideoWhenVisible = !screenVideo.paused;
      if (resumeVideoWhenVisible) screenVideo.pause();
      if (frameRequestId) cancelAnimationFrame(frameRequestId);
      frameRequestId = 0;
      return;
    }
    if (resumeVideoWhenVisible) {
      if (container.clientWidth && container.clientHeight) screenVideo.play().catch(() => {});
      else resumeVideoWhenContainerVisible = true;
    }
    resumeVideoWhenVisible = false;
    invalidate();
  }
  document.addEventListener('visibilitychange', onVisibilityChange);

  orbitView();
  configureComposer();
  options.onQualityChange?.(qualityState());

  function dispose() {
    disposed = true;
    composerRevision += 1;
    if (frameRequestId) cancelAnimationFrame(frameRequestId);
    controls.removeEventListener('change', invalidate);
    controls.dispose();
    renderer.domElement.removeEventListener('wheel', handleWheel, true);
    renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
    renderer.domElement.removeEventListener('pointermove', handlePointerMove);
    renderer.domElement.removeEventListener('pointerup', handlePointerEnd);
    renderer.domElement.removeEventListener('pointercancel', handlePointerEnd);
    renderer.domElement.removeEventListener('pointerdown', startScreenVideo);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    removeEventListener('resize', resize);
    resizeObserver?.disconnect();
    screenVideo.pause();
    screenVideo.removeAttribute('src');
    screenVideo.load();
    screenVideoTexture.dispose();
    screenVideo.removeEventListener('loadedmetadata', fitScreenVideo);
    screenVideo.removeEventListener('playing', showScreenVideo);
    screenVideo.removeEventListener('pause', handleScreenVideoPause);
    screenVideo.removeEventListener('error', handleScreenVideoError);
    themedRoom?.dispose();
    ceilingDetails.removeFromParent(); ceilingWash.removeFromParent();
    ceilingGeometries.forEach((geometry) => geometry.dispose());
    ceilingMaterials.forEach((material) => material.dispose());
    floor.geometry.dispose(); shellGeometries.forEach((geometry) => geometry.dispose()); floorTexture?.dispose(); floorMat.dispose(); wallMat.dispose(); ceilingMat.dispose();
    screen.geometry.dispose(); posterTexture.dispose(); screen.material.dispose();
    screenBezel.geometry.dispose(); screenBezel.material.dispose();
    screenGlow.geometry.dispose(); screenGlow.material.dispose();
    shellTextures.splice(0).forEach((texture) => texture.dispose());
    projectorBeam.geometry.dispose(); projectorBeam.material.dispose();
    optionalDust.geometry.dispose(); optionalDust.material.dispose();
    key.dispose(); screenBounce.dispose(); screenFill.dispose(); screenLowerFill.dispose(); rim.dispose(); seatSpot.dispose();
    disposeComposer();
    renderer.dispose();
    pmrem.dispose();
    environmentTexture?.dispose?.();
    renderer.domElement.remove();
  }

  return {
    scene, camera, renderer, controls, orbitView, seatView, seatGroupView, fromScreenView, aisleView, moveCamera, viewPreset, fitView, resetView,
    applyTheme, setQualityMode, getQualityState: qualityState, invalidate, dispose,
  };
}
