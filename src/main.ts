import { Rescue } from './world/Rescue';
import { marconi } from './audio/Marconi';
import { bowerAnchors } from './render/BowerAnchors';
import { Evacuation } from './render/Evacuation';
import { ShipCard } from './ui/ShipCard';
import { Arrival } from './ui/Arrival';
import { MudRidges } from './render/MudRidges';
import { LAYER } from './render/Layers';
import { displayHz, measureDisplay, sawRate } from './render/DisplayRate';
import { AsyncShaders } from './render/SlicedDraw';
import { clearVoyage, loadVoyage, saveVoyage, savedAgo, type SavedVoyage } from './world/Voyage';
import { captureState, type ShipStateMsg } from './sim/ShipState';
import { Fleet } from './world/Fleet';
import { ENV_PRESETS, loadEnv, seaToward } from './world/EnvPresets';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, rotate } from './core/math';
import { SHORE_DEPTH, type ShipTelemetry } from './ship/ShipPhysics';
import { WaveField, seaStateLabel } from './world/Waves';
import { Ocean } from './world/Ocean';
import { SinkingFx } from './render/SinkingFx';
import { flagWind, rainFilm, darkness, mainCameraAbove, shipLights } from './render/ship/ShipMaterials';
import { Environment } from './world/Environment';
import { loading } from './ui/LoadingScreen';
import { setWaterLight } from './world/WaterLight';
import { Weather } from './world/Weather';
import { ShipEntity } from './ship/ShipEntity';
import { titanic, linerSpec, type Liner } from './ship/titanic/particulars';
import { createSandboxPanel, type SimControls, type SimStats } from './ui/SandboxPanel';
import { CompartmentStrip } from './ui/CompartmentStrip';
import { Bridge } from './ui/Bridge';
import { Hud } from './ui/Hud';
import { SettingsMenu } from './ui/SettingsMenu';
import { MainMenu } from './ui/MainMenu';
import { Tutorial } from './ui/Tutorial';
import { installTheme } from './ui/theme';
import { MenuCamera } from './render/MenuCamera';
import { settings, keyLabel, isTypingTarget, type Action } from './ui/Settings';
import { CameraRig, CAMERA_LABELS } from './render/CameraRig';
import { NightSlider } from './ui/NightSlider';
import { UnderwaterNote } from './ui/UnderwaterNote';
import { MAIN_PIECE, WreckGuide, type Watch } from './render/WreckGuide';
import { Effects } from './render/Effects';
import { AudioEngine, type Emitter } from './audio/AudioEngine';
import { ShipSounds } from './audio/ShipSounds';
import { WorldSounds } from './audio/WorldSounds';
import { closingHazard } from './audio/Approach';
import { MenuMusic } from './audio/MenuMusic';
import { ShipAmbience } from './audio/ShipAmbience';
import { DynamicWater } from './render/water/DynamicWater';
import { Tools, TOOL_ORDER, type ToolId } from './ui/Tools';
import { PhysicsHost } from './sim/PhysicsHost';
import { PostFX } from './render/PostFX';
import { AdaptiveResolution } from './render/AdaptiveResolution';
import { TerrainStage } from './render/TerrainView';
import { ObstacleView } from './render/ObstacleView';
import { WorldObjects } from './world/WorldObjects';
import { Slipstream } from './render/Slipstream';
import { Traffic } from './world/Traffic';
import { ShipFocus } from './ui/ShipFocus';
import { shipStatus } from './ui/shipStatus';
import { ShipDesigner } from './ui/ShipDesigner';
import type { DamageVisual } from './sim/HullDamage';
import { BERG_1912, Night1912 } from './sim/Night1912';
import { MINE_1916, MORNING, Morning1916 } from './sim/Morning1916';
import { Ground, type TerrainSettings } from './world/Terrain';

const FIXED_DT = 1 / 60;
/** How long after she is holed (s) a ship that will float is seen in to port, at the soonest. */
const SEEN_IN = 1800;
/** The most marks of damage a saved voyage keeps, the latest. */
const WOUNDS_KEPT = 4000;
/** Carpathia came up at about 04:00: 4 h 20 min (s) after the ice. */
const RESCUE_1912 = 15600;
/** Steps of the flooding sum a frame while the wait for Carpathia is skipped (about a second in all). */
const SKIP_STEPS = 30;
/** A ship that will not last till help comes is skipped to so long (s) before she goes. */
const LAST_MINUTES = 600;
/** This near the middle of the map (m), the waters she is in stand for a new voyage's in the menu. */
const NEAR_START = 500;
const MAX_DT = 0.25; // validated by the headless 1912 scenario (npm run scenario)
/** Floating origin: rebase when the ship is this far from the origin (keeps float32 GPU/physics precision). */
const REBASE_DISTANCE = 5000;
/** Map origin: the collision site, about 41°43.9′N 49°56.8′W. +x = north, +z = east. */
const ORIGIN_LAT = 41.732, ORIGIN_LON = -49.946;
/** Helm change while a wheel key is held (degrees of helm per second; the steering gear lags behind). */
const HELM_KEY_RATE = 8;
/** Clear underwater view: least light in the water (as a share of daylight's), and the fill light in it. */
const CLEAR_LIGHT = 0.5, CLEAR_FILL = 0.9;
/** Re-light the sky after the ship's clock has moved this far (hours): 5 simulated minutes. */
const SKY_RELIGHT_H = 5 / 60;

async function main() {
  // The screen's refresh rate, measured while the page is still light (for a frame-rate target that matches it).
  void measureDisplay();
  // Sound first: the music plays over the loading screen.
  const audio = new AudioEngine(), music = new MenuMusic(audio);
  const wakeHint = () => loading.soundHint(!(audio.running && music.inUse) && settings.data.audio.music > 0);
  for (const e of ['focus', 'blur']) window.addEventListener(e, wakeHint);
  audio.ctx.addEventListener('statechange', wakeHint);
  wakeHint();
  music.show('loading', true);
  await loading.step(0.03, 'Starting the physics');
  await RAPIER.init();
  await loading.step(0.07, 'Starting the graphics');

  // ---------- Renderer (WebGPU, falls back to WebGL2 automatically) ----------
  const renderer = new THREE.WebGPURenderer({ antialias: true, logarithmicDepthBuffer: true });
  await renderer.init();
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  document.getElementById('app')!.appendChild(renderer.domElement);
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const scene = new THREE.Scene();
  // New shaders are built a little at a time and their pipelines compiled off this thread: nothing new on screen (a
  // first splash, a first puff of smoke) ever freezes the game, and the loading screen never stands still.
  const shaders = new AsyncShaders(renderer, scene);
  const camera = new THREE.PerspectiveCamera(settings.data.camera.fov, window.innerWidth / window.innerHeight, 0.5, 60000);
  // Fine detail is drawn by this camera (and the sun's shadow, which takes its layers), not by the sea's mirror.
  camera.layers.enable(LAYER.DETAIL);
  // Bloom, anti-aliasing and vignette, tiered by the graphics preset (see PostFX).
  const postFx = new PostFX(renderer, scene, camera);
  // Dynamic resolution: holds the target frame rate by scaling the pixel ratio (see AdaptiveResolution).
  const dynRes = new AdaptiveResolution({ minScale: 0.6 });
  /** The frame rate to aim for: as set, or (0, "match display") the screen's own refresh rate. */
  const fpsTarget = () => Number(settings.data.graphics.targetFps) || displayHz();
  dynRes.target = fpsTarget();
  const applyPixelRatio = () => {
    const g = settings.data.graphics;
    // Upscaled, the canvas keeps every pixel and the scene is what is drawn smaller.
    const up = postFx.upscales, share = { off: 1, auto: 1, quality: 0.77, balanced: 0.67, performance: 0.59 }[g.upscale];
    if (up) postFx.setScale(share * dynRes.scale);
    const pr = Math.max(0.5, Math.min(window.devicePixelRatio, g.pixelRatio) * (up ? 1 : dynRes.scale));
    if (Math.abs(renderer.getPixelRatio() - pr) > 1e-3) renderer.setPixelRatio(pr);
  };
  // Start low off her starboard bow, about where a tender would lie: at 14 m the horizon cuts across
  // her superstructure and the funnels tower over it, as she looked from the quay or a boat. From high
  // up and far off (the old view, above her funnel tops) she read like a model on a table.
  camera.position.set(120, 14, 170); // her midships (the orbit focus) is at the origin
  // OrbitControls and the camera modes steer a virtual camera; the drawn camera follows it smoothly
  // (see CameraRig), so mode switches and constraints never make the view jump.
  const rigCam = camera.clone();
  const controls = new OrbitControls(rigCam, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.035; // a heavier, slower settle: she is 46,000 tons, not a toy
  controls.maxDistance = 6000;
  controls.minDistance = 8;
  controls.maxPolarAngle = Math.PI * 0.495; // stay above the sea until the underwater view (M7)

  // ---------- World ----------
  await loading.step(0.1, 'Filling the sea');
  // The environment is kept between visits (weather, sea, time of day, water clarity).
  const storedEnv = loadEnv();
  const waves = new WaveField(storedEnv.sea);
  const env = new Environment(scene, renderer, storedEnv.env);
  const weather = new Weather(scene, env);
  await loading.step(0.11, 'Filling the sea');
  const voyage = new URL(location.href);
  const embark = voyage.searchParams.get('embark');
  const selected = linerSpec(voyage.searchParams.get('ship'), voyage.searchParams.get('ports') === 'open');
  const ocean = new Ocean(waves, { liner: selected.name });
  if (storedEnv.clarity !== undefined) ocean.clarity.value = storedEnv.clarity;
  scene.add(ocean.mesh);
  // The mirror's camera is a copy of this one, made once: it draws the main layer only (see Layers).
  ocean.reflection.reflector.getVirtualCamera(camera).layers.disable(LAYER.DETAIL);
  postFx.openSea = (xz) => ocean.openSea(xz);
  {
    const g = settings.data.graphics;
    postFx.setTier(g.postFx, g.ao, g.lens, g.upscale !== 'off' && (g.upscale !== 'auto' || g.adaptiveRes), g.motionBlur);
    postFx.setLook(g.look, g.lookStrength);
    applyPixelRatio();
  }
  await loading.step(0.12, 'Filling the sea');
  const effects = new Effects(waves);
  effects.surfaceExtra = (x, z) => ocean.shipWaveHeight(x, z);
  scene.add(effects.group);

  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  world.timestep = FIXED_DT;
  await loading.step(0.14, 'Laying her keel, plating and decks');
  const ship = new ShipEntity(selected, world);
  /** Another ship takes command: the page loads again with her (and goes on to the night of 1912, a saved voyage or a fresh one). */
  const changeShip = (name: Liner, open: boolean, embarkAs: 'sail' | '1912' | '1916' | 'continue' = 'sail') => {
    voyage.searchParams.set('ship', name);
    voyage.searchParams.set('embark', embarkAs);
    if (open && name === 'HMHS Britannic') voyage.searchParams.set('ports', 'open');
    else voyage.searchParams.delete('ports');
    document.body.style.transition = 'opacity .35s';
    document.body.style.opacity = '0';
    setTimeout(() => location.assign(voyage.href), 360);
  };
  scene.add(ship.group, ship.pieceRoot, ship.funnels.debris, ship.fittings.debris.group);
  const phys = ship.phys;
  const fleet = new Fleet(ship, waves, effects.flash);
  // Other liners that sail on their own (a setting; normal voyages only), by their own navigation.
  const traffic = new Traffic(fleet, phys);
  const transmit = marconi(audio);
  let rescue: Rescue | undefined;
  // Ships the player takes off the sea stay off: with "Ships at sea" on, the sea would only be filled again at once.
  fleet.onUserRemoved = name => {
    if (name) { traffic.excluded.add(name); return; }
    if (settings.data.physics.shipsAtSea === 'off') return;
    settings.data.physics.shipsAtSea = 'off';
    settings.commit();
    panel.pane.refresh();
    hud.toast('Ships that appear on their own are turned off. Turn them on again in the sandbox panel: Ship traffic › Ships that appear on their own');
  };
  scene.add(fleet.group);
  // Her sisters are built now, behind the loading screen, so sending one out later never stalls the game.
  await fleet.prepare((name) => loading.step(name === fleet.available[0] ? 0.17 : 0.2, `Fitting out her sister, ${name}`));
  fleet.note = text => hud.toast(text);
  // The sea surface is not drawn inside the hull (enclosed compartments, not an open box of ocean).
  ocean.setHullMask((x, y) => (y > phys.profile.topY(x) ? 0 : phys.hull.halfBreadth(x, y)), -phys.hull.counterLength - 1, titanic.lengthBP + 1, 26);

  const sim: SimControls = { paused: false, timeScale: 1, showHydroMesh: false, cutaway: false, simTime: 0, underwater: true, follow: 'auto', clockRuns: true };
  // Physics on its own CPU core (Web Worker); ?physics=main keeps it on the main thread.
  const host = new PhysicsHost(phys, world, waves);
  const physMode = await host.start(new URLSearchParams(location.search).get('physics') === 'main' ? 'main' : 'worker');
  // Sea floor and land, icebergs and mines.
  await loading.step(0.24, 'Raising the land');
  const terrain = new TerrainStage(phys.ground);
  const obstacles = new ObstacleView(phys.obstacles, phys.ground, (x, z, t) => waves.height(x, z, t));
  await loading.step(0.26, 'Raising the land');
  const objects = new WorldObjects(phys);
  const mud = new MudRidges();
  scene.add(terrain.group, obstacles.group, mud.mesh);
  host.onState = () => { ship.snapshot(host.simTime); obstacles.snapshot(host.simTime); };
  host.onError = (msg) => hud.toast(`Physics stopped: ${msg}. Reload the page, or use ?physics=main.`);
  const stats: SimStats = { stepMs: 0, oceanMs: 0, renderMs: 0, fps: 0, renderScale: 1, backend: `${backend} · physics ${physMode === 'worker' ? 'worker thread' : 'main thread'}`, stepDt: FIXED_DT, achievedScale: 1 };
  // Deep-water backdrop seen through the faded sea in cutaway mode.
  const deep = new THREE.Mesh(
    new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x06202c, fog: false }),
  );
  deep.position.y = -120;
  deep.visible = false;
  scene.add(deep);
  const oceanMat = ocean.mesh.material as THREE.MeshPhysicalMaterial;
  let wasBelow = false;
  // Underwater backdrop: a sphere around the camera in the water colour, darker looking down, lighter
  // toward the surface; replaces the sky while the camera is below the surface.
  const waterTop = new THREE.Color(), waterDeep = new THREE.Color(), waterHaze = new THREE.Color();
  const backdropMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  {
    const uTop = TSL.uniform(waterTop), uDeep = TSL.uniform(waterDeep), uHaze = TSL.uniform(waterHaze);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dirY: any = (TSL.positionLocal as any).normalize().y;
    // Level, the colour everything fades to (so neither the surface nor the bottom ends in a line).
    backdropMat.colorNode = TSL.mix(TSL.mix(uHaze, uDeep, TSL.smoothstep(0.02, 0.7, dirY.negate())), uTop, TSL.smoothstep(0.05, 0.9, dirY));
  }
  // Camera light for the underwater view (see the loop): a wide, soft spot like an ROV's lamps.
  const rovLight = new THREE.SpotLight(0xdfeeff, 0, 420, Math.PI / 4.5, 0.6, 1);
  rovLight.castShadow = false;
  scene.add(rovLight, rovLight.target);
  // Clear view: the glow of the water all round, so that the side turned from the lamp still has a shape. (Always in
  // the scene, like the lamp: dark above water.)
  const waterFill = new THREE.HemisphereLight(0xb4dde8, 0x3b5f6b, 0);
  scene.add(waterFill);
  let lampNear = 60;
  const lampAt = new THREE.Vector3();
  const backdrop = new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 16), backdropMat);
  backdrop.renderOrder = -10;
  backdrop.frustumCulled = false;
  backdrop.visible = false;
  scene.add(backdrop);
  // Always double-sided, so diving under the surface never recompiles the shader mid-flight (a hitch).
  oceanMat.side = THREE.DoubleSide;
  // In the cutaway the sea fades and loses most of its surface reflection, so you see into the hull.
  ship.cutaway.addFade(ocean.mesh, 0.35, (m) => {
    const pm = m as THREE.MeshPhysicalMaterial;
    pm.envMapIntensity = 0.05;
    pm.specularIntensity = 0.1;
    (pm as unknown as { emissiveNode: unknown }).emissiveNode = ocean.cutawayEmissive;
  });
  ship.cutaway.onToggle.push((on) => { deep.visible = on; });

  // ---------- UI ----------
  await loading.step(0.27, 'Setting up the bridge');
  installTheme();
  const strip = new CompartmentStrip(phys);
  const dynWater = new DynamicWater(renderer, ship, ocean, waves, effects, strip);
  scene.add(dynWater.group);
  /** She goes back to where she started, on the map too: the ground there is clear. */
  const resetShip = (historic = false) => {
    const o = waves.origin;
    if (o.x || o.z) shiftOrigin(-o.x, -o.z);
    arrival.hide();   // (the last voyage's)
    lookingAt = null;
    ship.reset();
    objects.again();
    fleet.reset(historic);
  };
  const menu = new SettingsMenu();
  const night = new Night1912(phys);
  /** Sim time the ice struck on the night of 1912 (the ship's clock is pinned to it), or null. */
  let struck1912: number | null = null;
  // The night of 1912 has its own world: the open Atlantic over the abyssal plain, 3,800 m down, with no land for
  // hundreds of miles, and engines that answer as a ship's do. The sandbox's own world is kept aside (and on disk, in
  // case the page is closed meanwhile) and put back when she is reset.
  const SAVED_1912 = 'titanic-sim.before1912.v1';
  type Kept = { world: typeof settings.data.world; seabedDepth: number; instantEngines: boolean };
  let voyageMode: SavedVoyage['mode'] = 'sandbox';
  const restoreWorld = () => {
    voyageMode = 'sandbox';
    let kept: Kept | null = null;
    try { kept = JSON.parse(localStorage.getItem(SAVED_1912) ?? 'null') as Kept | null; } catch { /* storage unavailable */ }
    if (!kept) return;
    try { localStorage.removeItem(SAVED_1912); } catch { /* storage unavailable */ }
    Object.assign(settings.data.world, kept.world);
    settings.data.physics.instantEngines = kept.instantEngines;
    if (kept.seabedDepth > 0) phys.seabedDepth = kept.seabedDepth;
    settings.commit();
  };
  const historicalWorld = (era: '1912' | '1916', depth: number) => {
    voyageMode = era;
    try {
      if (!localStorage.getItem(SAVED_1912)) localStorage.setItem(SAVED_1912, JSON.stringify({ world: { ...settings.data.world }, seabedDepth: phys.seabedDepth, instantEngines: settings.data.physics.instantEngines } satisfies Kept));
    } catch { /* storage unavailable */ }
    Object.assign(settings.data.world, { kind: 'flat', relief: 0, land: 'off' });
    settings.data.physics.instantEngines = false;
    phys.seabedDepth = depth;
    settings.commit();
  };
  /** The night of 1912, with her or (to see how they would have fared) one of her sisters in her place. */
  const reenact = (name: Liner = selected.name as Liner) => {
    // (Britannic as she would have been: ward ports shut, as on any night at sea.)
    if (name !== selected.name || selected.portsOpen) return changeShip(name, false, '1912');
    struck1912 = null;
    historicalWorld('1912', 3800);
    sim.follow = 'auto';
    resetShip(true);
    panel.usePreset('night1912');
    sim.paused = false;
    sim.timeScale = 1;
    objects.scene([BERG_1912]);
    night.start(host.simTime);
    devView([40, 62, -95], [300, 4, 10]);
    panel.pane.refresh();
    voyage1912 = { cleared: null, steady: null, done: false };
    hud.toast(`${selected.name === titanic.name ? '' : `${selected.name} in Titanic's place. `}14 April 1912, 41°46′N 50°14′W. Flat calm, no moon, 22½ knots. Let history play out, or take the wheel (A/D) or telegraphs (W/S) and change it`);
  };
  /** A blow felt through her: how hard the view shakes (m), for how long (s), and how long is left. */
  const jolt = { amp: 0, dur: 1, t: 0 }, joltOff = new THREE.Vector3();
  /** The morning of 21 November 1916 in the Kea Channel. */
  const morning = new Morning1916(phys);
  /** That morning under way: since when the sea has stopped gaining on her (if it has), and whether she has been seen in. */
  let voyage1916: { steady: number | null; skipped?: boolean; done: boolean } | null = null;
  const PORTS_1916 = 'hullfall.ports1916';
  /**
   * The morning of 1916, with Britannic or (to see how they would have fared) one of her sisters in her place. `ports`:
   * her lower-deck ports open, as her nurses had them that morning to air the wards.
   */
  const reenact1916 = (name: Liner = selected.name as Liner, ports = true) => {
    try { sessionStorage.setItem(PORTS_1916, ports ? 'open' : 'shut'); } catch { /* storage unavailable */ }
    if (name !== selected.name || selected.portsOpen) return changeShip(name, false, '1916');
    night.stop(); voyage1912 = null; struck1912 = null;
    historicalWorld('1916', MORNING.depth);
    sim.follow = 'auto';
    resetShip(true);
    panel.usePreset('calm');
    Object.assign(env.settings, { timeOfDay: MORNING.startHour, dayOfYear: MORNING.dayOfYear, latitude: MORNING.latitude, windSpeed: 2, cloudCover: 0.2 });
    env.set({});
    sim.paused = false;
    sim.timeScale = 1;
    objects.scene([MINE_1916]);
    morning.start(ports);
    voyage1916 = { steady: null, done: false };
    devView([40, 40, -110], [300, 4, 10]);
    panel.pane.refresh();
    hud.toast(`${selected.name === 'HMHS Britannic' ? '' : `${selected.name} in Britannic's place. `}21 November 1916, 08:10, the Kea Channel. Outward bound for Mudros at 20 knots${ports ? ', her lower-deck ports open to air the wards' : ''}. Let history play out, or take the wheel (A/D) or telegraphs (W/S) and change it`);
  };
  morning.onEvent = (e) => {
    if (e === 'mine') {
      Object.assign(jolt, { amp: 0.9, dur: 2.2, t: 2.2 });
      if (phys.bowStrike1916) { audio.caption('[An explosion forward, starboard side]', 3); hud.toast('08:12 · A mine, against her starboard bow. Watertight doors closing: the door to boiler room 5 will not shut'); }
      else {
        // Taken somewhere else on her: said where (the plating that took the most of it).
        const c = phys.damage.cells.reduce((a, b) => (b.energy > a.energy ? b : a)), x = (c.x0 + c.x1) / 2, L = titanic.lengthBP;
        const side = c.side > 0 ? 'starboard' : 'port', where = x < 0.3 * L ? `${side} quarter` : x > 0.7 * L ? `${side} bow` : `${side} side amidships`;
        audio.caption(`[An explosion, ${where}]`, 3);
        hud.toast(`08:12 · A mine, against her ${where}. Watertight doors closing`);
      }
    }
    else if (e === 'turn') hud.toast('Captain Bartlett turns her for Kea, three miles off, to put her on the beach');
    else if(e==='boats' && selected.name==='HMHS Britannic') evacuation.prematureLaunch();
    else if(e==='stop') hud.toast('Stop both engines');
    else if (e === 'missed') hud.toast('The mine lay off her track. She steams on up the channel for Mudros');
    else if (e === 'sunk') hud.toast(`She is gone, ${Math.round((sim.simTime - (morning.blast ?? sim.simTime)) / 60)} minutes after the mine (Britannic: 55 minutes, at 09:07)`);
  };
  /** Both mornings and nights put aside (a new voyage, a reset). */
  const stopScenarios = () => { night.stop(); morning.stop(); voyage1912 = null; voyage1916 = null; };

  /**
   * The night of 1912 under way: when she cleared the ice (if she did), since when the sea has stopped gaining on her
   * (if it has), and whether she has been seen in to New York. Null outside that night.
   */
  let voyage1912: { cleared: number | null; steady: number | null; skipped?: boolean; done: boolean } | null = null;
  const arrival = new Arrival();
  arrival.onMenu = () => title.open();
  /** She has lived through the morning of 1916: in to Mudros. */
  const arrive1916 = () => {
    if (!voyage1916 || voyage1916.done) return;
    voyage1916.done = true;
    const damaged = phys.flooding.damageTime !== null;
    arrival.show({ ship: selected.name, damage: damaged ? { opened: 6, held: 0 } : null, place: 'mudros' }, (hour) => {
      morning.stop();
      sim.timeScale = 1;
      env.settings.timeOfDay = hour; env.set({});
      panel.pane.refresh();
    });
  };
  /** Doomed, but still afloat as Carpathia comes up: all aboard are taken off. */
  const rescued = () => {
    if (!voyage1912 || voyage1912.done) return;
    voyage1912.done = true;
    arrival.show({ ship: selected.name, damage: null, place: 'carpathia' }, (hour) => {
      night.stop();
      struck1912 = null;
      sim.timeScale = 1;
      env.settings.timeOfDay = hour; env.set({});
      panel.pane.refresh();
    });
  };
  /** She has lived through it: in to New York, by the morning she would have got there. */
  const arrive = () => {
    if (!voyage1912 || voyage1912.done) return;
    voyage1912.done = true;
    const struck = voyage1912.cleared === null;
    // (Rammed, what is open is what the ice broke, not the wound of that night.)
    const damage = !struck ? null : rammed()
      ? { opened: Math.max(1, Math.min(6, phys.flooding.state.filter((c) => c.volume > 50).length)), held: 0 }
      : { opened: phys.opened1912().length, held: 6 - phys.opened1912().length };
    arrival.show({ ship: selected.name, damage }, (hour) => {
      night.stop();
      struck1912 = null;
      sim.timeScale = 1;
      env.settings.timeOfDay = hour; env.set({});
      panel.pane.refresh();
    });
  };
  menu.onNight1912 = () => reenact();
  menu.onMorning1916 = () => reenact1916();
  const title = new MainMenu(selected), filmed = new MenuCamera();
  // Preview without persisting conditions or changing a paused voyage.
  const conditions = () => ({ sky: { ...env.settings }, sea: { ...waves.state }, clarity: ocean.clarity.value });
  let previous: ReturnType<typeof conditions> | undefined;
  /** The menu's look at other waters: their ground is drawn, the voyage at sea keeps its own. */
  let watersShown = '';
  /** The voyage under way has wrecked or hurt her: a new voyage is shown with her as built, her middle here. */
  let afresh: THREE.Vector3 | null = null;
  /** The liner chosen in the menu, if not the one in command. */
  let chosen: Liner | null = null;
  const spoiled = () => afloat && (phys.broken || phys.beachedAt !== null || phys.founderedAt !== null || phys.flooding.damageTime !== null || ship.crumple.crumpled || phys.worldCom().y < -15);
  const showShip = () => {
    fleet.preview(chosen ?? (afresh ? selected.name as Liner : null), afresh);
    const own = !fleet.previewing;
    ship.pieceRoot.visible = ship.funnels.debris.visible = ship.fittings.debris.group.visible = own;
    // (Smoke, fire and wash are the wreck's.)
    effects.group.visible = !afresh;
  };
  const previewWaters = (waters: TerrainSettings['land'] | null) => {
    if (waters === null) {
      if (!watersShown && !afresh) return;
      watersShown = '';
      terrain.preview(null);
      filmed.lookToward(null);
      if (afresh && title.isOpen) {
        filmed.lookToward(new THREE.Vector3(0.35, 0, -1));
        filmed.cut();
      }
      return;
    }
    const first = !afresh && spoiled();
    if (first) {
      const at = new THREE.Vector3();
      ship.groupAt(titanic.lengthBP / 2).localToWorld(at.set(titanic.lengthBP / 2, 0, 0));
      afresh = at.setY(0);
      watersShown = '';
      showShip();
    }
    if (waters === watersShown) return;
    watersShown = waters;
    // Looked at from under water she keeps the ground and the camera she has: no land shows from there.
    if (!afresh && afloat && rig.underwater) {
      watersShown = '';
      return;
    }
    const { keepMap: _, ...world } = settings.data.world, here = new THREE.Vector3(), hers = phys.ground;
    if (afresh) here.copy(afresh);
    else ship.group.localToWorld(here.set(titanic.lengthBP / 2, 0, 0));
    // The waters she is in, and by the middle of their map: they are on show already.
    const same = !afresh && hers.terrain.s.land === waters && Math.hypot(here.x + hers.origin.x, here.z + hers.origin.z) < NEAR_START;
    // A new voyage starts at the middle of the map: that place is put under her where she lies.
    const look = same ? hers : new Ground({ ...world, land: waters }, phys.seabedDepth, { x: -here.x, z: -here.z });
    terrain.preview(same ? null : look);
    // Open ocean has nothing to turn to: she is filmed as she always was.
    if (waters === 'off') {
      // (As built, she is looked at from abeam: the orbit was the wreck's, and may be under water.)
      filmed.lookToward(afresh ? new THREE.Vector3(0.35, 0, -1) : null);
      if (first) filmed.cut();
      return;
    }
    const port = [...look.terrain.ports].sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0], bearing = THREE.MathUtils.degToRad(world.landBearing);
    filmed.lookToward(port ? new THREE.Vector3(port.x, 0, port.z) : new THREE.Vector3(Math.cos(bearing), 0, Math.sin(bearing)));
    if (first) filmed.cut();
  };
  title.onConditions = choice => {
    previewWaters(!choice ? null : typeof choice === 'string' ? 'off' : choice.waters);
    if (!choice) {
      if (previous) {
        env.set(previous.sky);
        waves.set(previous.sea);
        ocean.clarity.value = previous.clarity;
        previous = undefined;
      }
      return;
    }
    previous ??= conditions();
    const preset = ENV_PRESETS[choice === '1912' ? 'night1912' : choice === '1916' ? 'calm' : choice.weather];
    const sky = { ...previous.sky, ...preset.env };
    if (choice === '1916') Object.assign(sky, { timeOfDay: MORNING.startHour, dayOfYear: MORNING.dayOfYear, latitude: MORNING.latitude, windSpeed: 2, cloudCover: 0.2 });
    else if (choice !== '1912') sky.timeOfDay = choice.time;
    env.set(sky);
    waves.set({ ...previous.sea, ...preset.sea, directionDeg: seaToward(sky.windFromDeg) });
    ocean.clarity.value = preset.clarity ?? previous.clarity;
  };
  title.fps = () => stats.fps;
  title.onNight1912 = (name) => reenact(name);
  title.onMorning1916 = (name, ports) => reenact1916(name, ports);
  title.onSettings = (tab) => menu.toggle(true, tab);
  menu.onMainMenu = () => title.open();
  menu.onChangeShip = () => title.open('new');
  // Choosing a ship shows her behind the menu, in the place of the one in command (see Fleet.preview).
  title.onPreview = (name) => {
    chosen = name;
    showShip();
  };
  /** Holed on the night of 1912 by running into the ice, not along it: the wound of that night is not hers. */
  const rammed = () => phys.obstacles.struck1912 === null && phys.flooding.damageTime !== null;
  night.onEvent = (e) => {
    if (e === 'struck') struck1912 = sim.simTime;
    if (e === 'missed' && voyage1912) voyage1912.cleared = sim.simTime;
    if (e === 'sighted') { shipSounds.gong(3, 1.1); hud.toast('23:39 · Crow\'s nest: three bells. “Iceberg, right ahead!”'); }
    else if (e === 'order') { shipSounds.gong(2, 0.92); hud.toast('Bridge: “Hard a-starboard!” (her head goes to port)'); }
    else if (e === 'port') hud.toast('“Hard a-port!” to swing her stern clear of it');
    else if (e === 'struck') { shipSounds.gong(3, 1.6); audio.caption('[Alarm bell — watertight doors closing]', 2.5); hud.toast(rammed() ? '23:40 · She has run into it. Watertight doors closing' : '23:40 · The ice takes her along the starboard bow. Watertight doors closing'); }
    else if (e === 'missed') hud.toast('She has cleared it. Well steered: no sinking tonight');
    else if (rammed()) hud.toast('She took it on her bow. If her bulkheads hold she can limp in to New York: speed up time to see');
    else if (selected.name === titanic.name) hud.toast('Six compartments are open to the sea: she has about 2 h 40 min. Speed up time under Simulation');
    else {
      const open = phys.opened1912().length, held = 6 - open;
      hud.toast(`${['None', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'][open]} of her compartments ${open === 1 ? 'is' : 'are'} open to the sea${held ? `; her inner skin keeps ${held === 1 ? 'one more' : `${held} more`} dry` : ', as in her sister'}. Speed up time under Simulation to see if she stays afloat`);
    }
  };
  const noAnswer = (why: string) => hud.toast(`No answer from the engine room. ${why}`);
  const panel = createSandboxPanel({ fleet, ai: traffic,
    wireless: {
      status: () => voyageMode === 'sandbox' ? rescue?.status ?? 'Starting wireless' : 'Historical voyage · wireless unavailable',
      send: () => {
        if (voyageMode !== 'sandbox' || !rescue) return;
        if (!rescue.responder) { void transmit(); rescue.request(); }
        hud.toast(rescue.status);
      },
      cancel: () => rescue?.cancel('Distress call cancelled'),
    }, objects, onEngineFault: noAnswer, onNight1912: () => reenact(), onMorning1916: () => reenact1916(), onReset: () => { stopScenarios(); restoreWorld(); sim.timeScale = 1; resetShip(); }, env, waves, ship, sim, stats, strip, onDoors: (open) => bridge.onDoors?.(open), waterClarity: ocean.clarity, envStore: storedEnv });
  // Closed during the night of 1912: the sandbox gets its own world back.
  restoreWorld();
  const bridge = new Bridge(phys, key => ship.fittings.screwState(ship.props[key].children[0])!);
  bridge.getSimTime = () => sim.simTime;
  const hud = new Hud();
  const rig = new CameraRig(camera, rigCam, controls, renderer.domElement);
  const guide = new WreckGuide(phys);
  const uwNote = new UnderwaterNote();
  const nightSlider = new NightSlider((v) => env.setNightBrightness(v));
  /** Under water the view is lightened to see by, unless that is set otherwise or real darkness has been asked for. */
  const clearView = () => settings.data.graphics.underwaterView !== 'realistic' && !uwNote.realDark;
  scene.add(guide.group);
  rig.inputBlocked = () => menu.isOpen || title.isOpen;
  const hint = document.getElementById('hint')!;
  let allHidden = false;
  // ---------- The camera on one ship or another ----------
  // Her own, and the others at sea (the sisters, sailing on their own or placed): the list at the bottom left, or Tab, puts the camera on one.
  const shipFocus = new ShipFocus();
  /** The other ship the camera is on (null: her own). */
  let lookingAt: ShipEntity | null = null;
  /** Her own ship, then every other ship at sea, however far off (there are only three ships): what Tab and the list go through. Kept current. */
  let focusList: ShipEntity[] = [ship];
  const nearShips = (): ShipEntity[] => {
    return [ship, ...fleet.ships];
  };
  const midOf = (s: ShipEntity) => s.group.localToWorld(new THREE.Vector3(s.p.lengthBP / 2, 12, 0));
  const lookAt = (target: ShipEntity) => {
    lookingAt = target === ship || !fleet.ships.includes(target) ? null : target;
    const on = lookingAt ?? ship;
    on.group.updateWorldMatrix(true, false);
    rig.frame(midOf(on), on.p.lengthBP);
    hud.toast(lookingAt ? `Camera on ${lookingAt.p.name}` : 'Camera on your ship');
    shipFocus.expand();
  };
  const cycleShip = (dir: number) => {
    focusList = nearShips();
    if (focusList.length < 2) { hud.toast('There is no other ship at sea'); return; }
    const at = focusList.indexOf(lookingAt ?? ship);
    lookAt(focusList[(at + dir + focusList.length) % focusList.length]);
  };
  shipFocus.onPick = (i) => { const t = focusList[i]; if (t) lookAt(t); };
  // Always-visible toggle for the helm/engine panel (it covers the lower middle of the screen).
  const helmBtn = document.createElement('button');
  helmBtn.id = 'helm-toggle';
  Object.assign(helmBtn.style, {
    position: 'fixed', left: '50%', transform: 'translateX(-50%)', zIndex: '30', padding: '5px 16px',
    font: 'bold 11px Georgia, serif', letterSpacing: '.14em', textTransform: 'uppercase', color: '#f7dea6',
    background: 'linear-gradient(#274342,#0a1b1d)', border: '1px solid #d3b170', boxShadow: 'inset 0 0 0 2px #0b1718, 0 -3px 9px #0005',
    borderRadius: '6px 6px 0 0', cursor: 'pointer',
  } as Partial<CSSStyleDeclaration>);
  helmBtn.addEventListener('click', () => { settings.data.interface.showBridge = !settings.data.interface.showBridge; settings.commit(); });
  document.body.appendChild(helmBtn);
  // The helm panel is CSS-scaled (UI scale, narrow windows): measure its drawn height, not its layout height.
  const measureHelm = () => {
    const el = document.getElementById('bridge');
    const h = el && el.style.display !== 'none' ? el.getBoundingClientRect().height : 0;
    if (h) document.documentElement.style.setProperty('--helm-h', `${Math.round(h)}px`);
  };
  new ResizeObserver(measureHelm).observe(document.getElementById('bridge') ?? document.body);
  window.addEventListener('resize', measureHelm);
  let tools: Tools | null = null;
  // Key guide: grouped, built from the current bindings; folds to a "Keys" chip (button or the bound key).
  // `hintCramped`: no free spot on screen right now, so it shows as the chip; `hintPeek` opens it anyway.
  let hintCramped = false, hintPeek = false, hintFull = { w: 330, h: 170 };
  const hintOpen = () => settings.data.interface.showHints && (!hintCramped || hintPeek);
  const toggleHints = () => {
    if (settings.data.interface.showHints && hintCramped) { hintPeek = !hintPeek; renderHint(); requestAnimationFrame(layoutOverlays); return; }
    hintPeek = false;
    settings.data.interface.showHints = !settings.data.interface.showHints;
    settings.commit();
  };
  const renderHint = () => {
    const c = settings.data.controls, open = hintOpen();
    const kl = (a: Action) => keyLabel(c[a]);
    hint.replaceChildren();
    hint.className = open ? '' : 'chip';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const mb = document.createElement('button');
    mb.type = 'button';
    mb.textContent = '☰ Menu  Esc';
    mb.title = 'Settings, and the main menu (Esc)';
    mb.addEventListener('click', () => menu.toggle(true));
    hd.append(mb);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.title = `${open ? 'Hide' : 'Show'} the key guide (${kl('toggleHints')})`;
    btn.setAttribute('aria-expanded', String(open));
    btn.addEventListener('click', (e) => { e.stopPropagation(); toggleHints(); btn.blur(); });
    if (open) {
      const t = document.createElement('span');
      t.textContent = 'Keys';
      btn.textContent = '✕';
      btn.setAttribute('aria-label', 'Hide the key guide');
      hd.append(t, btn);
    } else {
      btn.textContent = `⌨ Keys  ${kl('toggleHints')}`;
      hd.append(btn);
    }
    hint.append(hd);
    if (!open) return;
    const dl = document.createElement('dl');
    const item = (keys: string[], text: string) => {
      const s = document.createElement('span');
      s.className = 'it';
      for (const key of keys) { const kb = document.createElement('kbd'); kb.textContent = key; s.append(kb); }
      s.append(` ${text}`);
      return s;
    };
    const row = (label: string, ...items: HTMLElement[]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label;
      dd.append(...items);
      dl.append(dt, dd);
    };
    row('Ship',
      item([kl('bothAhead'), kl('bothAstern')], 'engines'),
      item([kl('helmPort'), kl('helmStbd')], 'wheel'),
      item([kl('helmCentre')], 'midships'),
      item([kl('whistle')], 'horn'),
      item([kl('wtDoors')], 'doors'));
    row('Camera',
      item([kl('camera')], 'mode'),
      item([kl('freeCamera')], 'fly (WASD, Q/E, Shift)'),
      item([kl('watchBow'), kl('watchStern')], 'bow/stern'),
      item([kl('wreckGuide')], 'wreck paths'),
      item(['←↑↓→'], 'move'),
      item([kl('camUp'), kl('camDown')], 'up/down'),
      item([kl('cutaway')], 'cutaway'));
    row('Tools',
      item([`${kl('tool1')}–${kl('tool9')}`], 'pick'),
      item([kl('tool0')], 'off'),
      item([kl('pause')], 'pause'));
    row('Panels',
      item([kl('toggleBridge')], 'helm'),
      item([kl('toggleMetrics')], 'metrics'),
      item([kl('hideAll')], 'hide all'),
      item(['Esc'], 'settings'));
    hint.append(dl);
    const r = hint.getBoundingClientRect();
    if (r.width && !hintCramped) hintFull = { w: r.width, h: r.height };
  };
  let laid = '', laying = 0, groundUp = false;
  const layGround = (s: TerrainSettings) => phys.setTerrain(s);
  const applyVisibility = () => {
    const i = settings.data.interface;
    const bare = allHidden || title.isOpen;
    panel.pane.hidden = bare || !i.showPanel;
    bridge.visible = !bare && i.showBridge;
    hud.visible = !bare && i.showMetrics;
    strip.visible = !bare && i.showPanel;
    if (tools) tools.visible = !bare;
    hint.style.display = bare ? 'none' : '';
    renderHint();
    helmBtn.style.display = bare ? 'none' : '';
    shipFocus.visible = !bare;
    helmBtn.textContent = i.showBridge ? 'Hide helm ▾' : 'Show helm ▴';
    helmBtn.style.bottom = i.showBridge ? 'calc(var(--helm-h, 250px) + 6px)' : '8px';
    requestAnimationFrame(measureHelm);
  };
  let regraph: (() => Promise<void>) | null = null;
  settings.onChange((d) => {
    applyVisibility();
    dynRes.enabled = d.graphics.adaptiveRes;
    dynRes.target = fpsTarget();
    dynRes.reset();
    renderer.shadowMap.enabled = d.graphics.shadows;
    if (postFx.setTier(d.graphics.postFx, d.graphics.ao, d.graphics.lens, d.graphics.upscale !== 'off' && (d.graphics.upscale !== 'auto' || d.graphics.adaptiveRes), d.graphics.motionBlur)) void regraph?.();
    postFx.setLook(d.graphics.look, d.graphics.lookStrength);
    applyPixelRatio();
    env.setShadows(d.graphics.shadows);
    env.setNightBrightness(d.graphics.nightBrightness);
    const sres = Number(d.graphics.shadowRes) || 2048;
    if (env.sun.shadow.mapSize.x !== sres) {
      env.sun.shadow.mapSize.set(sres, sres);
      env.sun.shadow.map?.dispose();
      env.sun.shadow.map = null;
    }
    ocean.setResolution(Number(d.graphics.oceanDetail) || 256);
    ocean.setReflections(Number(d.graphics.reflections) || 0);
    effects.particleScale = d.graphics.particles;
    strip.setStill(d.accessibility.reduceMotion);
    dynWater.setOn(d.graphics.water === 'simulated');
    weather.starsEnabled = d.graphics.stars;
    phys.propulsion.instantResponse = d.physics.instantEngines;
    sim.timeScale = Math.min(sim.timeScale, d.physics.maxTimeScale);
    // New ground once a slider has been still for a moment.
    const { keepMap: _, ...want } = d.world;
    if (JSON.stringify(want) === laid) return;
    laid = JSON.stringify(want);
    clearTimeout(laying);
    if (groundUp) laying = window.setTimeout(() => layGround(want), 180);
    else layGround(want);
  });
  groundUp = true;
  objects.begin();

  // ---------- Audio ----------
  title.soundOn = () => audio.running && music.inUse;
  audio.onCaption = (t, s) => hud.caption(t, s);
  // Browsers start audio only after a click or key press: say so until it is running.
  const soundHint = document.createElement('div');
  soundHint.id = 'sound-hint';
  soundHint.textContent = '🔇 Click anywhere or press a key to enable sound';
  document.body.appendChild(soundHint);
  const checkSound = () => {
    if (!audio.running) return;
    soundHint.remove();
    window.removeEventListener('pointerdown', onGesture);
    window.removeEventListener('keydown', onGesture);
  };
  const onGesture = () => setTimeout(checkSound, 300);
  window.addEventListener('pointerdown', onGesture);
  window.addEventListener('keydown', onGesture);
  checkSound();
  const sinkingFx = new SinkingFx(ship, effects, waves);
  ship.onReset.push(() => {
    mud.reset(); effects.reset(); sinkingFx.reset(); guide.reset();
    // (Where she has been put is not in her world matrices until they are asked for: read before, they were the wreck's,
    // and the scenarios' camera was set by them. A second press was needed to find her.)
    ship.group.updateWorldMatrix(true, false);
    rig.home(ship.group, ship.group.localToWorld(new THREE.Vector3(titanic.lengthBP / 2, 12, 0)));
  });
  // The funnels coming down: no smoke from a fallen one, white water where it hits the sea.
  effects.funnelGone = ship.funnels.down;
  ship.funnels.surface = (x, z) => waves.height(x, z, host.renderTime());
  ship.funnels.onDeckHit = (p, speed) => worldSounds.impact(p, 30000 * speed * speed, "steel", camera.position);
  ship.funnels.onSplash = (p, k) => { effects.splash(p, k * 1.65); worldSounds.splash(p, k / 3, camera.position); };
  ship.fittings.debris.onSplash = (p, k) => { effects.splash(p, k); worldSounds.splash(p, k / 5, camera.position); };
  ship.fittings.debris.waterY = (x, z) => waves.height(x, z, host.renderTime());
  // The water she moves about her (her screws' draw and race, the pull along her side) carries what floats near her: boats, wreckage.
  const slipstream = new Slipstream();
  ship.fittings.debris.wash = (x, y, z, out) => slipstream.at(x, y, z, out);
  effects.screws = () => ship.screws();
  ship.fittings.onScrew = (label, what) => audio.caption(what === 'shakes' ? `[${label} shaking: out of balance]` : `[${label} throws a blade]`, 3);
  ship.funnels.onFall = (label, cause) => {
    hud.toast(`${label} is down: ${cause}`);
    const at = ship.group.localToWorld(new THREE.Vector3(titanic.lengthBP / 2, 34, 0));
    worldSounds.groan(at, 0.55, camera.position);
    worldSounds.impact(at, 4e8, 'steel', camera.position);
  };
  let lastImpactToast = 0;
  phys.onSeabedImpact.push((_p, E) => {
    if (performance.now() - lastImpactToast < 3000) return;
    lastImpactToast = performance.now();
    worldSounds.impact(_p, E, 'steel', camera.position);
    hud.toast(_p.y > -13 && !phys.broken ? `She has run aground (${(E / 1e6).toFixed(0)} MJ)` : `${E > 2e8 ? 'Heavy' : 'Hull'} impact on the seabed (${(E / 1e6).toFixed(0)} MJ)`);
  });
  // Her back breaking is heard: steel groaning as it yields, the crash as it parts.
  phys.onBreak.push((b, stage) => {
    const at = ship.groupAt(b.x).localToWorld(new THREE.Vector3(b.x, 18, 0));
    worldSounds.groan(at, 1, camera.position);
    worldSounds.impact(at, stage === 'separate' ? 8e9 : 3e9, 'steel', camera.position);
  });
  phys.onBreak.push((b, stage) => hud.toast(stage === 'hinge'
    ? `Hull failing in ${b.hog ? 'hogging' : 'sagging'} at bulkhead ${b.bulkhead}`
    : stage === 'separate' ? 'Hull torn through — the double bottom still holds the halves'
    : 'The double bottom has parted: bow and stern are free'));
  const shipSounds = new ShipSounds(audio, phys);
  // (Each ship's sounds are a score of sources and eight HRTF panners: too much for the audio thread if every ship at sea is rendered. Her
  // sounds are only rendered while she is near enough to hear, and her panning is the cheap kind.)
  const trafficSounds = new Map<ShipEntity, { sounds: ShipSounds; emitters: Emitter[]; heard: boolean }>();
  const HEAR_ON = 2600, HEAR_OFF = 3200;
  const worldSounds = new WorldSounds(audio);
  const evacuation = new Evacuation(ship, audio, p => {
    effects.splash(p, 0.85);
    worldSounds.splash(p, 0.17, camera.position);
  });
  evacuation.slipstream = slipstream;
  rescue = new Rescue(fleet, traffic, ship, evacuation);
  phys.damage.onVisual.push(e => { if (e.type === 'reset') rescue?.cancel(); });
  phys.damage.onVisual.push(event => {
    if (event.type === 'reset') music.resetIncident();
  });
  // What has been done to her to be seen, for a saved voyage. (Crushing is the crumple field's, saved as that. The state
  // has the holes and the water: put back from it alone she went on sinking without a mark on her.)
  const wounds: DamageVisual[] = [];
  phys.damage.onVisual.push(v => {
    if (v.type === 'reset') wounds.length = 0;
    else if (v.type !== 'crush') {
      wounds.push(v);
      if (wounds.length > WOUNDS_KEPT) wounds.splice(0, wounds.length - WOUNDS_KEPT);
    }
  });
  evacuation.onOrder = ordered => {
    hud.toast(ordered ? 'Captain’s orders · Stop engines. Abandon ship. Lower boats when stopped.' : 'Flooding contained · Stand down');
    if(ordered) for(const side of ['port','starboard'] as const) phys.propulsion.ring(side,'STOP',sim.simTime);
  };
  evacuation.onImpact=p=>{
    hud.toast('Lifeboat struck by the port propeller');
    worldSounds.impact(p,1e7,'wood',camera.position);
    worldSounds.splash(p,1,camera.position);
  };
  scene.add(evacuation.group);
  const updateAnchors = bowerAnchors(ship,audio,scene,p=>{effects.splash(p,1.5); worldSounds.splash(p,.35,camera.position);});
  const shipAmbience = new ShipAmbience(audio, phys, worldSounds.waves, ship.funnels.down);
  shipSounds.whistle.onChange = (on) => { effects.whistleOn = on; };
  bridge.onRing = (side, answered) => {
    shipSounds.gong(answered ? 1 : 2, answered ? 0.92 : 1);
    if (answered) return;
    audio.caption(`[Telegraph — ${side}: ${phys.propulsion.engines[side].order.replace(/_/g, ' ').toLowerCase()}]`, 2);
    const fault = phys.engineFault();
    if (fault) noAnswer(fault);
  };
  let noWhistleAt = -1e9;
  /** The whistle's valve: it needs steam, and a funnel still standing above the water to blow from. */
  const blow = (on: boolean) => {
    if (shipSounds.whistle.set(on) || !on || performance.now() - noWhistleAt < 4000) return;
    noWhistleAt = performance.now();
    hud.toast(ship.funnels.down[0] ? 'The whistle went with the forward funnel' : phys.boilerPressure < 0.1 ? 'No steam for the whistle: the boilers are cold' : 'The whistle is under water');
  };
  bridge.onWhistle = blow;
  bridge.onDoors = (open) => {
    phys.flooding.setDoors(open);
    audio.caption(open ? '[Watertight doors opened]' : '[Alarm bell — watertight doors closing]', 2.5);
    shipSounds.gong(3, 1.6);
  };

  // ---------- Icebergs and mines ----------
  objects.onNote = (t) => hud.toast(t);
  const V = (p: { x: number; y: number; z: number }) => new THREE.Vector3(p.x, p.y, p.z);
  phys.obstacles.onBlast.push((p, kg, id) => {
    const at = V(p);
    effects.burst('explosion', at, kg, true);
    worldSounds.explosion(at, kg, true, camera.position);
    ship.fittings.blast(at, kg, ship.pieceRefs());
    audio.caption('[A mine explodes]', 2.5);
    if (id !== MINE_1916.id) hud.toast(`Mine exploded (${kg.toFixed(0)} kg of TNT)`);
  });
  let iceToastAt = -1e9, iceScrape = 0, iceCrunchAt = -1e9;
  const iceAt = new THREE.Vector3();
  phys.obstacles.onIce.push((p, E, slide, deck) => {
    const at = V(p), big = Math.min(14, 1 + Math.sqrt(E / 4e6));
    at.y = Math.max(at.y, -2);
    effects.burst('ice', at, big);
    // Lumps of it come down on deck.
    if (deck) effects.burst('ice', at.clone().setY(at.y + 6), 0.5 * big);
    // Crunches come at most a few times a second; between them the scrape carries on.
    const nowA = performance.now();
    if (nowA - iceCrunchAt > 280 || E > 4e8) { iceCrunchAt = nowA; worldSounds.iceCrunch(at, E, deck, camera.position); }
    iceAt.copy(at); iceScrape = Math.min(1.5, 0.4 + 0.1 * slide);
    const now = performance.now();
    if (now - iceToastAt > 6000) { hud.toast(`Ice! She ${slide > 3 ? 'scrapes along it' : 'has struck it'} (${(E / 1e6).toFixed(0)} MJ)`); audio.caption('[Ice grinds along the plating]', 2.5); }
    iceToastAt = now;
  });
  phys.obstacles.onShatter.push((p, size) => {
    const at = V(p), k = Math.min(24, 3 + size / 2);
    for (let i = 0; i < 4; i++) effects.burst('ice', at.clone().add(new THREE.Vector3((Math.random() - 0.5) * size, size * 0.25 * Math.random(), (Math.random() - 0.5) * size)), k);
    effects.splash(at, Math.min(4, size / 10));
    worldSounds.iceBreakup(at, size, camera.position);
  });

  // ---------- Damage tools ----------
  const toolsUi = (tools = new Tools(ship, camera, controls, renderer.domElement, scene, waves, effects, worldSounds, () => sim.simTime, objects, obstacles, fleet.ships));
  fleet.onRemove = s => {
    traffic.forget(s);
    if (rescue?.responder === s) rescue.cancel('Rescue vessel withdrawn');
    toolsUi.forget(s);
    trafficSounds.get(s)?.sounds.update((x, y, z) => s.groupAt(x).localToWorld(new THREE.Vector3(x, y, z)), camera.position, camFwd, true);
  };
  fleet.impact = (at, energy) => {
    worldSounds.impact(at, energy, 'steel', camera.position);
    if (Math.abs(at.y) < 4) effects.splash(at, Math.min(12, Math.sqrt(energy / 1e7)));
  };
  fleet.splash = (at, k) => worldSounds.splash(at, k, camera.position);
  // Layout: the tool bar docks under the metrics panel, the key hint wraps to stay left of the helm.
  const layoutOverlays = () => {
    const m = document.getElementById('metrics'), tl = document.getElementById('tools'), br = document.getElementById('bridge');
    if (tl) {
      const r = m && m.style.display !== 'none' ? m.getBoundingClientRect() : null;
      const top = r ? Math.round(r.bottom + 8) : 12;
      tl.style.top = `${top}px`;
      // Short windows: the tool buttons fold into extra columns instead of running off the bottom.
      const avail = window.innerHeight - top - 12;
      const cols = Math.min(4, Math.max(1, Math.ceil((TOOL_ORDER.length * 47 + 12) / Math.max(1, avail))));
      tl.style.setProperty('--tool-rows', String(Math.ceil(TOOL_ORDER.length / cols)));
      tl.style.setProperty('--tool-max-h', `${Math.max(120, avail)}px`);
    }
    // The key guide sits bottom-left; if the helm panel or its button would cover it, it moves up above them.
    let left = window.innerWidth, top = window.innerHeight;
    for (const el of [br, helmBtn]) {
      if (!el || el.style.display === 'none') continue;
      const r = el.getBoundingClientRect();
      left = Math.min(left, r.left);
      top = Math.min(top, r.top);
    }
    // On short windows the tool bar reaches down the left edge: then the guide sits to its right.
    hint.style.maxWidth = '';
    hint.style.bottom = '10px';
    hint.style.left = '12px';
    let x = 12;
    const hr = hint.getBoundingClientRect();
    if (tl && tl.style.display !== 'none') {
      const tr = tl.getBoundingClientRect();
      if (tr.height && hr.top < tr.bottom + 6) x = Math.round(tr.right + 8);
    }
    hint.style.left = `${x}px`;
    // Never under the sandbox panel on the right.
    const pe = panel.pane.element.parentElement;
    const paneLeft = pe && !panel.pane.hidden ? pe.getBoundingClientRect().left : window.innerWidth;
    hint.style.maxWidth = `${Math.max(200, Math.min(330, paneLeft - x - 12))}px`;
    // Fit test uses the full guide's size, so folding to the chip can't change the answer (no flip-flop).
    const fullW = Math.min(hintFull.w, Math.max(200, Math.min(330, paneLeft - x - 12)));
    const lift = x + fullW + 12 > left;
    let cramped = false;
    if (lift) {
      // No room beside the helm: lift the guide above the helm panel / button.
      const bottom = Math.round(window.innerHeight - top + 8);
      if (hintOpen() || x + hr.width + 12 > left) {
        hint.style.bottom = `${bottom}px`;
        const tr = tl && tl.style.display !== 'none' ? tl.getBoundingClientRect() : null;
        if (tr?.height && window.innerHeight - bottom - hr.height < tr.bottom + 6) hint.style.left = `${x = Math.round(tr.right + 8)}px`;
      }
      const mr = m && m.style.display !== 'none' ? m.getBoundingClientRect() : null;
      const ceiling = Math.max(mr && mr.right > x ? mr.bottom : 0, 0) + 8;
      cramped = window.innerHeight - bottom - hintFull.h < ceiling;
      if (cramped && !hintOpen()) hint.style.bottom = '10px';
    }
    if (cramped !== hintCramped) { hintCramped = cramped; if (!cramped) hintPeek = false; renderHint(); }
  };
  {
    const ro = new ResizeObserver(layoutOverlays);
    for (const id of ['metrics', 'bridge', 'tools', 'hint']) { const el = document.getElementById(id); if (el) ro.observe(el); }
    window.addEventListener('resize', layoutOverlays);
    settings.onChange(() => requestAnimationFrame(layoutOverlays));
    layoutOverlays();
  }
  toolsUi.listener = () => camera.position;
  toolsUi.fleet = fleet;
  fleet.selectionChanged = () => { toolsUi.syncShipChoice(); panel.pane.refresh(); };
  toolsUi.syncShipChoice();
  // Click any ship (hers too) with no tool in hand: how she is, at a glance.
  const shipCard = new ShipCard(camera, renderer.domElement, () => [ship, ...fleet.ships], () => toolsUi.tool === 'none', () => sim.simTime);
  function listenForBlades(vessel: ShipEntity) {
    vessel.onScrewStrike = (key, material, depth) => {
      const { x, y, z } = vessel.phys.mounts[key];
      worldSounds.blade(vessel.groupAt(x).localToWorld(new THREE.Vector3(x, y, z)), material, depth, camera.position);
      if (vessel === ship) audio.caption(`[${key} screw strikes ${material} and loses metal]`, 2.5);
    };
  }
  listenForBlades(ship);
  rig.leftTurns = () => toolsUi.leftTurns;
  toolsUi.onToolChange = (t: ToolId) => { rig.toolActive = t !== 'none'; };
  applyVisibility();

  // Put the camera at a ship-frame point looking at another.
  const devView = (p: [number, number, number], t: [number, number, number]) => {
    const m = ship.group.matrixWorld;
    const P = new THREE.Vector3(...p).applyMatrix4(m), T = new THREE.Vector3(...t).applyMatrix4(m);
    rig.set('orbit');
    rigCam.position.copy(P); controls.target.copy(T); camera.position.copy(P); camera.lookAt(T);
    (rig as unknown as { orbitOffset: THREE.Vector3 }).orbitOffset.subVectors(P, T);
    (rig as unknown as { blend: { t: number } }).blend.t = 1;
  };
  // Dev inspect mode (model comparison against the reference drawings): dark backdrop, no sea, sky or
  // fog, and feature-edge outlines on every ship mesh, so the silhouette and every edge read clearly.
  let inspecting = false;
  let inspectEdges: THREE.Object3D[] = [];
  const inspectBg = scene.background, inspectFog = scene.fog;
  const inspect = (on = true, angle = 25) => {
    inspecting = on;
    for (const e of inspectEdges) e.removeFromParent();
    inspectEdges = [];
    scene.background = on ? new THREE.Color(0x14181d) : inspectBg;
    scene.fog = on ? null : inspectFog;
    terrain.group.visible = obstacles.group.visible = !on;
    if (!on) { ocean.mesh.visible = true; env.sky.visible = camera.position.y >= 0; return; }
    const lineMat = new THREE.LineBasicMaterial({ color: 0x0b0f14, transparent: true, opacity: 0.9, depthTest: true });
    ship.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry || !m.visible) return;
      const l = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, angle), lineMat);
      l.raycast = () => {};
      m.add(l);
      inspectEdges.push(l);
    });
  };
  // ---------- Ship designer: flat views of her against the reference drawings ----------
  // Nothing but the ship is drawn (no sea, sky, fog, smoke, rain or post-processing), so no edge is washed out.
  let designing = false;
  const designOff: THREE.Object3D[] = [ocean.mesh, env.sky, backdrop, deep, effects.group, fleet.group, terrain.group, obstacles.group, weather.stars, weather.rain];
  let designEdges: THREE.Object3D[] = [];
  const designMats = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  let paper: THREE.MeshBasicMaterial | null = null;
  let beforeDesign: { paused: boolean; time: number; clock: boolean; tone: THREE.ToneMapping; bg: typeof scene.background; fog: typeof scene.fog; hidden: boolean; near: number; far: number } | null = null;
  const shipRoots = () => [ship.group, ship.pieceRoot];
  // Dev builds only: the released game carries no designer (no DOM, no key handlers).
  const designer = import.meta.env.DEV ? new ShipDesigner({
    ship: () => ship.group,
    profile: phys.profile,
    xMin: -phys.hull.counterLength, xMax: phys.hull.LBP,
    enter: () => {
      if (title.isOpen) title.close(); // its film camera and pause would fight the designer's
      beforeDesign = { paused: sim.paused, time: env.settings.timeOfDay, clock: sim.clockRuns, tone: renderer.toneMapping, bg: scene.background, fog: scene.fog, hidden: allHidden, near: camera.near, far: camera.far };
      designing = true;
      sim.paused = true; sim.clockRuns = false;
      toolsUi.select('none');
      allHidden = true; applyVisibility();
      rig.cinema = designer?.cinema ?? null;
    },
    exit: () => {
      designing = false;
      rig.cinema = null;
      for (const e of designEdges) e.removeFromParent();
      designEdges = [];
      for (const [m, mat] of designMats) m.material = mat;
      designMats.clear();
      const b = beforeDesign;
      if (b) {
        sim.paused = b.paused; sim.clockRuns = b.clock;
        renderer.toneMapping = b.tone;
        scene.background = b.bg; scene.fog = b.fog;
        allHidden = b.hidden;
        env.settings.timeOfDay = b.time; env.set({});
        camera.near = b.near; camera.far = b.far; camera.fov = settings.data.camera.fov; camera.updateProjectionMatrix();
      }
      for (const o of designOff) o.visible = true;
      beforeDesign = null;
      applyVisibility();
      rig.blendFrom(0.01);
    },
    setLook: (look, edges, bg) => {
      // Her own materials back, then the look.
      for (const [m, mat] of designMats) m.material = mat;
      designMats.clear();
      for (const e of designEdges) e.removeFromParent();
      designEdges = [];
      scene.background = new THREE.Color(bg);
      const light = bg !== 0x14181d;
      scene.background = new THREE.Color().setHex(bg, THREE.SRGBColorSpace);
      if (look === 'line') {
        paper ??= new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
        paper.color.set(light ? 0xffffff : 0x3a424d);
        for (const root of shipRoots()) root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh) return;
          designMats.set(m, m.material);
          m.material = paper!;
        });
      }
      renderer.toneMapping = look === 'line' ? THREE.NoToneMapping : (beforeDesign?.tone ?? THREE.ACESFilmicToneMapping);
      env.settings.timeOfDay = look === 'night' ? 0.5 : 12;
      env.set({});
      if (edges) {
        const lineMat = new THREE.LineBasicMaterial({ color: light ? 0xd0281e : 0xff6a5a });   // red: the model; the drawings' ink is black
        for (const root of shipRoots()) root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || !m.geometry || (m as unknown as THREE.InstancedMesh).isInstancedMesh || m.geometry.getAttribute('position')?.count > 400_000) return;
          const l = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), lineMat);
          l.raycast = () => {};
          l.layers.mask = m.layers.mask;
          m.add(l);
          designEdges.push(l);
        });
      }
    },
    freshShip: () => { stopScenarios(); resetShip(); },
  }) : null;
  // The designer is a modelling tool for coding agents, not for players: no button anywhere; reach it
  // in a dev build through window.__sim.designer (open(), setView(), setCompare(), setLook()).

  if (import.meta.env.DEV) Object.assign(window, { __sim: { traffic, evacuation, morning, reenact1916, fleet, designer, view: devView, inspect, hide: () => { allHidden = true; applyVisibility(); }, tools: toolsUi, world, host, ship, phys, strip, music, ocean, waves, env, sim, camera, renderer, scene, postFx, bridge, terrain, obstacles, objects, night, reenact, controls, resetShip, audio, shipSounds, worldSounds, shipAmbience, dynWater, effects, rig, settings, weather, hud, menu, title } });

  // ---------- Input ----------
  const held = new Set<Action>();
  /** The keys let go of: a wheel they were holding over springs back to midships. (One set on the bridge stays.) */
  const dropKeys = () => {
    if (held.has('helmPort') || held.has('helmStbd')) bridge.setHelm(0);
    held.clear();
  };
  // The simulation pauses while the settings menu is open, and resumes as it was.
  let pausedBeforeMenu = false;
  menu.onOpenChange = (open) => {
    if (open) { pausedBeforeMenu = sim.paused; sim.paused = true; dropKeys(); shipSounds.whistle.set(false); }
    else sim.paused = pausedBeforeMenu;
    panel.pane.refresh();
  };
  // The main menu: the first time over a running sea; opened again, the voyage waits (the settings left it as it was).
  let afloat = false, pausedBeforeTitle = false;
  // Keep the new scene covered while WebGPU compiles newly visible materials.
  // This also covers the first preview after a wreck and a same-ship restart.
  let coveredFrames = 0;
  const coverScene = () => {
    const canvas = renderer.domElement;
    canvas.style.transition = 'none';
    canvas.style.opacity = '0';
    coveredFrames = 2;
  };
  title.onChange = (open) => {
    if (afloat || fleet.previewing || !open) coverScene();
    music.show('main', open);
    if (open) {
      keepVoyage();
      arrival.hide();   // (however the menu was come to)
      shipCard.show(null);
      dropKeys(); shipSounds.whistle.set(false);
      toolsUi.select('none');
      if (afloat) {
        pausedBeforeTitle = sim.paused;
        sim.paused = true;
        putCameraOnHer();
      }
      filmed.begin(afloat ? rig.offset() : null);
      if (spoiled()) previewWaters(phys.ground.terrain.s.land);
      rig.cinema = (dt, cam, piece, at, world) => {
        filmed.update(dt, cam, piece, afresh ? focus : at, world);
        title.setVeil(filmed.veil);
      };
    } else {
      if (afloat) sim.paused = pausedBeforeTitle;
      // (The ship in command again, not one only looked at.)
      afresh = null;
      title.onPreview(null);
      if (!afloat && !night.running) fleet.reset();
      if (!tutorial.seen && !tutorial.isOpen) tourSoon();
      afloat = true;
      rig.cinema = null;
      rig.blendFrom(2.4);
      title.setVeil(0);
    }
    applyVisibility();
    panel.pane.refresh();
  };
  // ---------- The voyage: kept between visits, carried on, or begun again ----------
  /** The scenario at sea now, by name, until it has ended. */
  const scenarioUnderWay = (): string | null => {
    if (phys.founderedAt !== null || phys.broken) return null;
    if (voyage1912 && !voyage1912.done) return 'the night of 1912';
    return voyage1916 && !voyage1916.done ? 'the morning of 1916' : null;
  };
  /** Everything Continue needs to take up where she is now (see Voyage). */
  const captureVoyage = (): SavedVoyage => {
    const scenarioOn = () => scenarioUnderWay() !== null;
    const t = phys.telemetry(sim.simTime);
    return {
      v: 1, savedAt: Date.now(), ship: selected.name as Liner, portsOpen: !!selected.portsOpen, mode: voyageMode,
      evacuation: evacuation.save(),
      origin: { x: waves.origin.x, z: waves.origin.z }, timeOfDay: env.settings.timeOfDay, dayOfYear: env.settings.dayOfYear,
      seabedDepth: phys.seabedDepth, state: { ...captureState(phys, true, true), simTime: sim.simTime },
      obstacles: phys.obstacles.specs.map((o) => ({ ...o })),
      crush: ship.crumple.save(), wounds: wounds.slice(),
      scenario: scenarioOn() ? {
        cleared: voyage1912?.cleared != null ? sim.simTime - voyage1912.cleared : null,
        skipped: (voyage1912 ?? voyage1916)?.skipped,
        night: night.save(sim.simTime), morning: morning.save(sim.simTime),
      } : null,
      summary: { pieces: t.pieces, floodT: t.floodT, speedKn: t.speedKn, sinking: phys.flooding.damageTime !== null },
    };
  };
  let savedVoyageAt = 0;
  const keepVoyage = () => { if (afloat && !previous && !designing && !preparing) { saveVoyage(captureVoyage()); savedVoyageAt = performance.now(); } };
  window.addEventListener('pagehide', keepVoyage);
  /** Whether a saved ship was left lodged in the land. (A wreck on the sea floor is not.) */
  const ashore = (v: SavedVoyage) => {
    if (v.mode !== 'sandbox' || v.state.ship.founderedAt !== null) return false;
    if (v.state.ship.beachedAt != null) return true;
    if (settings.data.world.land === 'off') return false;
    const { keepMap: _, ...world } = settings.data.world, ground = new Ground(world, v.seabedDepth, v.origin);
    const L = titanic.lengthBP, cuts = [0, ...v.state.brks.map((b) => b.x).sort((a, b) => a - b), L];
    return v.state.segs.some(({ pos, rot, massProps }) => {
      let k = 1;
      while (k < cuts.length - 1 && massProps.com.x > cuts[k]) k++;
      for (let i = 0; i <= 20; i++) {
        const x = cuts[k - 1] + ((cuts[k] - cuts[k - 1]) * i) / 20;
        for (const [y, z] of [[0, 0], [2, 8], [2, -8], [18, 8], [18, -8]]) {
          const p = rotate(rot, { x, y, z }), bed = ground.at(p.x + pos.x, p.z + pos.z);
          if (bed > -SHORE_DEPTH && p.y + pos.y < bed + 0.5) return true;
        }
      }
      return false;
    });
  };
  /** The voyage at sea has ended on the land. */
  const lodged = () => voyageMode === 'sandbox' && phys.founderedAt === null && (phys.beachedAt !== null || (phys.broken && ashore(captureVoyage())));
  /** Not back into the hillside: whole again, at the start of the same waters. */
  const backWhole = (name: string) => {
    sim.timeScale = 1;
    resetShip();
    sim.follow = 'auto';
    hud.toast(`${name} had run ashore: whole again, back at the start of these waters`);
  };
  /** A saved voyage put back: the world she was in, the hour, where she lay and every scar she had. */
  /** The scenario a saved voyage was in, by name. (A save from before that was kept: the one whose world it is, if she is holed.) */
  const scenarioSaved = (v: SavedVoyage): string | null => {
    if (v.mode === 'sandbox' || v.state.ship.founderedAt !== null || v.state.brks.length) return null;
    if (v.scenario === null || (v.scenario === undefined && v.state.flood.damageTime === null)) return null;
    return v.mode === '1912' ? 'the night of 1912' : 'the morning of 1916';
  };
  /**
   * Put the camera on her, in the standard view of her, at once and whatever it was looking at: when a voyage is carried on (the
   * player is put by her, never left where the camera was, nor made to watch it fly in from across the sea), whether it was loaded
   * or was running behind the menu. Read from her body, where she now is: her drawn pose is not moved there until the next frame.
   */
  const putCameraOnHer = () => {
    lookingAt = null;
    autoFollow = null;
    sim.follow = 'auto';
    rig.set('orbit');
    const main = phys.main, mid = phys.broken ? (main.xa + main.xb) / 2 : titanic.lengthBP / 2;
    const bt = main.body.translation(), br = main.body.rotation(), bq = new THREE.Quaternion(br.x, br.y, br.z, br.w);
    const frame = new THREE.Object3D();
    frame.quaternion.copy(bq);
    rig.home(frame, new THREE.Vector3(mid, 12, 0).applyQuaternion(bq).add(new THREE.Vector3(bt.x, bt.y, bt.z)), true);
  };
  const resumeVoyage = (v: SavedVoyage, free = false) => {
    const scenario = !free && scenarioSaved(v) !== null, kept = v.scenario;
    stopScenarios();
    if (v.mode === '1912' || v.mode === '1916') historicalWorld(v.mode, v.seabedDepth); else restoreWorld();
    phys.seabedDepth = v.seabedDepth;
    if (ashore(v)) {
      env.settings.timeOfDay = v.timeOfDay; env.settings.dayOfYear = v.dayOfYear; env.set({});
      backWhole(v.ship);
      return;
    }
    // The map where she was (her pose is kept relative to it).
    const o = waves.origin;
    if (v.origin.x !== o.x || v.origin.z !== o.z) shiftOrigin(v.origin.x - o.x, v.origin.z - o.z);
    env.settings.timeOfDay = v.timeOfDay; env.settings.dayOfYear = v.dayOfYear; env.set({});
    // Times in it are on the old visit's clock: moved onto this one's, so "since damage" and the like read on.
    const shift = sim.simTime - v.state.simTime, st = v.state;
    const moved = (t: number | null) => (t === null ? null : t + shift);
    st.flood = { ...st.flood, damageTime: moved(st.flood.damageTime) };
    st.brks = st.brks.map((b) => ({ ...b, separatedAt: moved(b.separatedAt), freedAt: moved(b.freedAt) }));
    st.ship = { ...st.ship, founderedAt: moved(st.ship.founderedAt), verdict: st.ship.verdict ? { ...st.ship.verdict, at: st.ship.verdict.at + shift } : null };
    if (st.obstacles?.met) st.obstacles = { ...st.obstacles, met: { ...st.obstacles.met, struck: moved(st.obstacles.met.struck) } };
    st.simTime = sim.simTime;
    // (Her breaking again as she is put back is no news: no toasts, no groans.)
    const told = phys.onBreak.splice(0);
    try { phys.restoreVoyage(v.state as unknown as ShipStateMsg, v.obstacles, v.crush); } finally { phys.onBreak.push(...told); }
    // (The smoke, steam, wake and spray hanging in the air are where she was before she was put back: cleared, or they are left behind.)
    effects.reset();
    if (v.crush) ship.crumple.load(v.crush);
    for (const wound of v.wounds ?? []) for (const f of phys.damage.onVisual) f(wound);
    evacuation.reset(v.evacuation);
    // Holed, that night or morning is still to be lived through: the same endings as if it had not been left.
    // (Or left, if that was chosen: then she only sails on.)
    if (scenario) {
      if (v.mode === '1912') {
        voyage1912 = { cleared: kept?.cleared != null ? sim.simTime - kept.cleared : null, steady: null, skipped: kept?.skipped, done: false };
        struck1912 = st.flood.damageTime;
        if (kept?.night) night.resume(kept.night, sim.simTime);
      } else {
        voyage1916 = { steady: null, skipped: kept?.skipped, done: false };
        if (kept?.morning) morning.resume(kept.morning, sim.simTime);
      }
    }
    ship.forgetMotion();
    sim.follow = 'auto';
    // The camera goes to her, at once (see putCameraOnHer).
    putCameraOnHer();
    hud.toast(`${v.ship}: the voyage goes on`);
  };
  /** What the menu's Continue says. */
  title.continuing = () => {
    const pieces = (n: number) => (n > 1 ? ` · in ${n} pieces` : '');
    const water = (t: number) => (t > 50 ? ` · ${Math.round(t).toLocaleString()} t of water in her` : '');
    if (afloat) {
      const t = phys.telemetry(sim.simTime);
      if (lodged()) return { what: 'Continue', detail: `The ${selected.name} is wrecked ashore · sail again from the start of these waters, whole` };
      return { what: 'Continue', detail: `Back aboard the ${selected.name}${pieces(t.pieces)}${water(t.floodT)}` };
    }
    const v = loadVoyage();
    if (!v) return null;
    return { what: 'Continue', detail: `${v.ship} · saved ${savedAgo(v.savedAt)}${pieces(v.summary.pieces)}${water(v.summary.floodT)}` };
  };
  // The guided tour: on the first voyage, and from "How to play". The sea waits while it is shown.
  const tutorial = new Tutorial();
  let pausedBeforeTour = false;
  tutorial.onOpenChange = (open) => {
    if (open) {
      pausedBeforeTour = sim.paused; sim.paused = true; dropKeys();
      // Everything it points at on screen (the helm panel is often folded away).
      allHidden = false;
      const ui = settings.data.interface;
      if (!ui.showBridge || !ui.showMetrics || !ui.showPanel) { ui.showBridge = ui.showMetrics = ui.showPanel = true; settings.commit(); } else applyVisibility();
    }
    else sim.paused = pausedBeforeTour;
    panel.pane.refresh();
  };
  const tourSoon = () => setTimeout(() => { if (!title.isOpen && !menu.isOpen && !designing) tutorial.start(); }, 1100);
  title.onTutorial = tourSoon;
  title.scenario = () => {
    if (afloat) return scenarioUnderWay();
    const v = loadVoyage();
    return v && scenarioSaved(v);
  };
  title.onContinue = (pressed, free) => {
    if (afloat) {
      if (free) { stopScenarios(); struck1912 = null; hud.toast('The scenario is left: she sails on'); }
      // The voyage at sea now: closing the menu carries on with it. Unless it has ended on the land, and Continue was
      // pressed (Esc only goes back to look at her).
      if (pressed && lodged()) { backWhole(selected.name); pausedBeforeTitle = false; return; }
      // Continue and Esc both return to the player.
      putCameraOnHer();
      return;
    }
    const v = loadVoyage();
    if (!v) return;
    if (v.ship !== selected.name || v.portsOpen !== !!selected.portsOpen) {
      // (Her ship takes a load: the choice goes with the save.)
      if (free) saveVoyage({ ...v, scenario: null });
      changeShip(v.ship, v.portsOpen, 'continue');
      return;
    }
    resumeVoyage(v, free);
  };
  title.onNewVoyage = (o) => {
    stopScenarios();
    clearVoyage();
    restoreWorld();
    settings.data.world.land = o.waters;
    settings.commit();
    panel.usePreset(o.weather);
    env.settings.timeOfDay = o.time; env.set({});
    panel.persist();
    if (o.ship !== selected.name || o.portsOpen !== !!selected.portsOpen) { changeShip(o.ship, o.portsOpen, 'sail'); return; }
    fleet.preview(null);
    pausedBeforeTitle = false;
    sim.timeScale = 1;
    resetShip();
    // (The physics lays its ground a moment after the settings change: the old waters are not shown again meanwhile.)
    const { keepMap: _, ...world } = settings.data.world;
    terrain.arrive(new Ground(world, phys.seabedDepth, phys.ground.origin));
    sim.paused = false;
    panel.pane.refresh();
  };

  /** Go to a half of her, hand the choice back to the camera, or fly. */
  const watch = (w: Watch) => {
    if (w === 'free') {
      hud.toast(`Camera: ${CAMERA_LABELS[rig.set(rig.mode === 'free' ? 'orbit' : 'free')]}`);
      return;
    }
    const pieces = ship.pieceRefs();
    if (w !== 'auto' && pieces.length < 2 && phys.founderedAt === null) return;
    sim.follow = w;
    if (w === 'auto') {
      rig.set('orbit');
      rig.touched = false;
    } else {
      const main = pieces.filter((p) => p.xb - p.xa >= MAIN_PIECE), from = main.length ? main : pieces;
      const pc = w === 'bow' ? from[0] : from[from.length - 1];
      rig.frame(pc.g.localToWorld(new THREE.Vector3((pc.xa + pc.xb) / 2, 12, 0)), pc.xb - pc.xa);
    }
    panel.pane.refresh();
  };
  guide.onWatch = watch;
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && title.isOpen && !menu.isOpen) { title.back(); return; }
    // Esc always reaches the menu, even with a slider or checkbox focused.
    if (e.code === 'Escape') { menu.toggle(); return; }
    if (menu.isOpen || title.isOpen || isTypingTarget(e.target)) return;
    // Leave browser and OS shortcuts (Ctrl+S, Ctrl+F, Alt+Tab…) alone.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Arrow keys, PageUp/PageDown and Shift+W/A/S/D/Q/E belong to the camera.
    if (rig.isCameraKey(e)) return;
    const a = settings.actionFor(e.code);
    if (!a) return;
    if (a === 'pause' || a === 'cycleShip') e.preventDefault();
    if (e.repeat) return;
    held.add(a);
    switch (a) {
      case 'bothAhead': bridge.notch('both', 1); break;
      case 'bothAstern': bridge.notch('both', -1); break;
      case 'portAhead': bridge.notch('port', 1); break;
      case 'portAstern': bridge.notch('port', -1); break;
      case 'stbdAhead': bridge.notch('starboard', 1); break;
      case 'stbdAstern': bridge.notch('starboard', -1); break;
      case 'helmCentre': bridge.setHelm(0); break;
      case 'whistle': blow(true); break;
      case 'camera': hud.toast(`Camera: ${CAMERA_LABELS[rig.cycle()]}`); break;
      case 'cycleShip': cycleShip(e.shiftKey ? -1 : 1); break;
      case 'freeCamera': watch('free'); break;
      case 'watchBow': watch('bow'); break;
      case 'watchStern': watch('stern'); break;
      case 'realDark': uwNote.toggle(); break;
      case 'wreckGuide': {
        const i = settings.data.interface;
        i.wreckGuide = !i.wreckGuide;
        settings.commit();
        hud.toast(i.wreckGuide ? 'Wreck outlines and paths on' : 'Wreck outlines and paths off');
        break;
      }
      case 'cutaway': sim.cutaway = !sim.cutaway; ship.cutaway.setEnabled(sim.cutaway); panel.pane.refresh(); break;
      case 'pause': sim.paused = !sim.paused; panel.pane.refresh(); hud.toast(sim.paused ? 'Paused' : 'Running'); break;
      case 'hideAll': allHidden = !allHidden; applyVisibility(); break;
      case 'toggleBridge': settings.data.interface.showBridge = !settings.data.interface.showBridge; settings.commit(); break;
      case 'toggleMetrics': settings.data.interface.showMetrics = !settings.data.interface.showMetrics; settings.commit(); break;
      case 'toggleHints': toggleHints(); break;
      case 'wtDoors': bridge.onDoors?.(!phys.flooding.doors.some((d) => d.open && !d.rupture)); break;
      case 'tool0': case 'tool1': case 'tool2': case 'tool3': case 'tool4': case 'tool5': case 'tool6': case 'tool7': case 'tool8': case 'tool9':
        toolsUi.select(TOOL_ORDER[Number(a.slice(4))]);
        break;
      default: break;
    }
  });
  window.addEventListener('keyup', (e) => {
    const a = settings.actionFor(e.code);
    if (!a) return;
    const wasHeld = held.delete(a);
    // Let go of, the wheel springs back and she steadies on where she points. (With the other key still down, it's that one's.)
    if (wasHeld && (a === 'helmPort' || a === 'helmStbd') && !held.has('helmPort') && !held.has('helmStbd')) bridge.setHelm(0);
    if (a === 'whistle') shipSounds.whistle.set(false);
  });
  window.addEventListener('blur', () => { dropKeys(); shipSounds.whistle.set(false); });
  // Out of focus (another tab or window): the game stops, rather than run choppily in the background, and carries on when she is
  // looked at again. Only what this paused is let go: one the player (or a menu, or the designer) had paused stays paused.
  let pausedAway = false;
  // It says so: a banner over the picture (for a window left in view beside another) and the tab's own title (for a tab left behind).
  const awayBanner = document.createElement('div');
  awayBanner.setAttribute('role', 'status');
  awayBanner.textContent = 'Paused: window out of focus';
  awayBanner.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:60;display:none;padding:8px 18px;border-radius:999px;background:rgba(11,19,27,.88);border:1px solid rgba(224,196,140,.5);color:#f6e6c2;font:600 14px var(--ui-font, system-ui);letter-spacing:.04em;pointer-events:none;box-shadow:0 4px 16px rgba(0,0,0,.5)';
  document.body.appendChild(awayBanner);
  const baseTitle = document.title.replace(/^⏸ Paused · /, '');
  const showAway = (on: boolean) => { awayBanner.style.display = on ? 'block' : 'none'; document.title = on ? `⏸ Paused · ${baseTitle}` : baseTitle; };
  /** The window is out of focus and the setting asks for a pause: nothing is drawn or advanced, on the menu screen as in the game. */
  let away = false;
  const goAway = () => {
    if (!settings.data.interface.pauseWhenAway) return;
    away = true;
    audio.setAway(true);
    showAway(true);
    if (pausedAway || sim.paused) return;
    pausedAway = true; sim.paused = true; dropKeys(); shipSounds.whistle.set(false); panel.pane.refresh();
  };
  const comeBack = () => {
    away = false;
    audio.setAway(false);
    showAway(false);
    if (!pausedAway) return;
    pausedAway = false;
    if (sim.paused) { sim.paused = false; panel.pane.refresh(); hud.toast('Running'); }
  };
  window.addEventListener('blur', goAway);
  window.addEventListener('focus', comeBack);
  document.addEventListener('visibilitychange', () => { if (document.hidden) goAway(); else if (document.hasFocus()) comeBack(); });
  // Keep the canvas matched to the window. A minimised or zero-size window (or a tab opened in
  // the background) has no size: skip drawing rather than ask WebGPU for an empty swap chain,
  // and resize as soon as it has a size again.
  const drawSize = new THREE.Vector2();
  const fitCanvas = (): boolean => {
    const w = window.innerWidth, h = window.innerHeight;
    if (w < 1 || h < 1) return false;
    renderer.getSize(drawSize);
    if (drawSize.x !== w || drawSize.y !== h) {
      rig.setAspect(w / h);
      renderer.setSize(w, h);
    }
    return true;
  };
  window.addEventListener('resize', fitCanvas);

  // ---------- Floating origin ----------
  const shiftOrigin = (dx: number, dz: number) => {
    waves.shiftOrigin(dx, dz);
    phys.shiftOrigin(dx, dz);
    ship.shiftOrigin(dx, dz);
    evacuation.shiftOrigin(dx, dz);
    fleet.shiftOrigin(dx, dz);
    traffic.shiftOrigin(dx, dz);
    rescue?.shiftOrigin(dx, dz);
    effects.shiftOrigin(dx, dz);
    dynWater.shiftOrigin(dx, dz);
    ocean.shiftOrigin(dx, dz);
    tools?.shiftOrigin(dx, dz);
    rig.shiftOrigin(dx, dz);
    guide.shiftOrigin(dx, dz);
    terrain.shiftOrigin();
    obstacles.shiftOrigin(dx, dz);
  };

  // ---------- Loop: fixed-step simulation, interpolated rendering ----------
  let lastRenderT = 0, menuElapsed = 0, wasPaused = false;
  let skyLitAt = env.settings.timeOfDay;
  let weatherClock = 0;
  let lastT = performance.now();
  // The sun's shadow and the sea's mirror: redrawn every frame, or (only on a very fast screen) every other frame,
  // the two on opposite frames. Never on an irregular pattern: a ship's shadow that jumps on some frames and not on
  // others, and frames that are heavy and light by turns, are what make a high frame rate feel like half of it.
  let frameNo = 0, lightingEvery = 1;
  const previousEye = new THREE.Vector3(), previousLook = new THREE.Quaternion();
  let fpsAcc = 0, fpsFrames = 0, uiTimer = 0;
  let slowFor = 0, toldSlow = false;
  let lastFrameAt = performance.now();
  const focus = new THREE.Vector3();
  ship.syncVisual(0);
  ship.group.localToWorld(focus.set(titanic.lengthBP / 2, 12, 0));
  controls.target.copy(focus);
  // On whichever piece now holds that part of the ship.
  const toWorld = (x: number, y: number, z: number) => ship.groupAt(x).localToWorld(new THREE.Vector3(x, y, z));
  const groundY = (x: number, z: number) => phys.groundY(x, z);
  // (The menu's camera keeps out of the ground it is being shown.)
  const cameraGround = (x: number, z: number) => (watersShown ? terrain.showing.at(x, z) : groundY(x, z));
  const camFwd = new THREE.Vector3(), camUp = new THREE.Vector3(), shipFwd = new THREE.Vector3();
  const otherFwd = new THREE.Vector3(), otherUp = new THREE.Vector3();
  const pieceMids: THREE.Vector3[] = [];
  const wrecks: { g: THREE.Object3D; at: THREE.Vector3; radius: number }[] = [];
  /** The piece the auto camera is on (by its group), or null when framing the whole wreck site. */
  let autoFollow: THREE.Object3D | null = null;
  // Doomed, no one need watch hours of it: on to Carpathia if she lasts till then, else to her last ten minutes. The
  // same sum carries her there.
  let skipping = false;
  const skipTo = (t: ShipTelemetry): { secs: number; help: boolean } | null => {
    const v = phys.verdict, trip = voyage1912 ?? voyage1916;
    if (!trip || trip.done || trip.skipped || !v || v.floats || t.foundered || t.broken || t.beached || t.sinceDamage === null || t.sinceDamage <= 150) return null;
    const left = v.at + v.secs - sim.simTime;
    if (voyage1912 && t.sinceDamage < RESCUE_1912 && t.sinceDamage + left >= RESCUE_1912) return { secs: RESCUE_1912 - t.sinceDamage + 5, help: true };
    return left > 1.5 * LAST_MINUTES ? { secs: left - LAST_MINUTES, help: false } : null;
  };
  const skipLabel = (t: ShipTelemetry) => {
    if (skipping) return 'Skipping ahead…';
    const to = skipTo(t);
    return to && (to.help ? '▸▸ Skip to Carpathia (04:00)' : '▸▸ Skip to her last 10 minutes');
  };
  hud.onSkip = () => {
    const t = phys.telemetry(sim.simTime);
    const to = skipTo(t);
    if (skipping || !to) return;
    const look = phys.lookAhead(sim.simTime), secs = to.secs, trip = voyage1912 ?? voyage1916, wasPaused = sim.paused;
    if (!trip) return;
    const damageAt = phys.flooding.damageTime;
    skipping = true;
    sim.paused = true;
    const go = () => {
      if ((voyage1912 ?? voyage1916) !== trip) { skipping = false; return; }
      const got = !trip.done && !phys.broken && phys.founderedAt === null && phys.beachedAt === null && phys.flooding.damageTime === damageAt
        ? look.toward(secs, SKIP_STEPS) : 'left';
      if (got === null) { requestAnimationFrame(go); return; }
      skipping = false;
      sim.paused = wasPaused;
      if (got === 'lost') { hud.toast('She goes sooner than that: not skipped'); return; }
      if (got === 'left') return;
      trip.skipped = true;
      night.stop();
      if (voyage1916) morning.skip(got.secs);
      phys.propulsion.setImmediate('STOP');
      const hour = env.settings.timeOfDay + got.secs / 3600;
      env.set({ timeOfDay: hour % 24, dayOfYear: (env.settings.dayOfYear - 1 + Math.floor(hour / 24)) % 365 + 1 });
      if (struck1912 !== null) struck1912 -= got.secs;
      phys.jumpAhead(got);
      ship.forgetMotion();
      sim.timeScale = 1;
      panel.pane.refresh();
    };
    requestAnimationFrame(go);
  };
  /** Her state for the panel. On the night of 1912, if she is sinking, whether help comes first. */
  const statusLine = (t: ShipTelemetry) => {
    const s = shipStatus(ship, t, sim.simTime), v = phys.verdict;
    if (voyage1912 && !voyage1912.done && v && !v.floats && !t.foundered && !t.broken && t.sinceDamage !== null
      && t.sinceDamage + Math.max(0, v.at + v.secs - sim.simTime) >= RESCUE_1912) s.text += ' · help in time';
    return s;
  };

  // Behind the loading screen: light the scene (sky, reflections), then draw it as it will look with the
  // cutaway on and with her in pieces, so neither has to build shaders or buffers when it happens.
  env.update(focus, camera);
  terrain.settle(camera.position, false, (scene.fog as THREE.Fog).far);
  /** Set while shaders are being built: nothing is drawn or advanced meanwhile. */
  let preparing = true;
  /** Build every shader for the scene as it stands, and as it looks under water, between two marks on the loading bar. */
  const prepare = async (from: number, to: number, what: string) => {
    await loading.step(from, what);
    // (Not the sea: it looks at what has been drawn before it, and here nothing has. The first draw builds it.)
    const was = backdrop.visible;
    backdrop.visible = true; ocean.mesh.visible = false;
    try { await postFx.compile((k) => loading.set(from + (to - from) * k)); } catch (e) { console.warn('shaders not prepared', e); } finally { backdrop.visible = was; ocean.mesh.visible = true; }
  };
  if (fitCanvas()) {
    // The scene pass, the shadows and the mirror are drawn once per frame number: each warm-up draw
    // must count as a new frame, or only the post-processing would run again.
    const frames = (renderer as unknown as { _nodes?: { nodeFrame?: { update(): void } } })._nodes?.nodeFrame;
    const stages = [[0.3, 0.74, 'Compiling shaders: the ship, whole and in pieces'], [0.78, 0.92, 'Compiling shaders: the cutaway']] as const;
    let n = 0;
    const warmFrame = async () => {
      const s = stages[n++];
      if (s) await prepare(s[0], s[1], s[2]);
      if (n === stages.length) music.arrive();
      await loading.step(s ? s[1] : 0.95, s ? 'Shadows, reflections and light' : 'Casting off');
      // Drawn a slice at a time (see SlicedDraw), so the page, the pictures and the music never stand still for it.
      const from = s ? s[1] : 0.95, to = stages[n]?.[0] ?? (s ? 0.95 : 1);
      await shaders.warm(() => { frames?.update(); postFx.render(); }, 16, (k) => loading.set(from + (to - from) * k));
    };
    // The sisters are drawn in these frames too (their shaders, shadows, mirror and buffers), then put away.
    fleet.warm(true);
    try {
      try { await ship.warm(warmFrame); } catch (e) { console.warn('warm-up skipped', e); }
      n = 9;
      await warmFrame();
    } finally { fleet.warm(false); }
    // New graphics settings that need new shaders get them behind the same screen.
    regraph = async () => {
      if (preparing) return;
      preparing = true;
      music.show('loading', true);
      await loading.show('Preparing the new graphics settings');
      await prepare(0.05, 0.85, 'Compiling shaders');
      await shaders.warm(() => { frames?.update(); postFx.render(); }, 16, (k) => loading.set(0.85 + 0.15 * k));
      await loading.step(1);
      preparing = false;
      lastT = lastFrameAt = performance.now();
      dynRes.reset();
      loading.hide();
      music.show('loading', false);
    };
    await loading.step(1);
  }
  preparing = false;
  lastT = lastFrameAt = performance.now();
  title.open();
  if (embark) {
    voyage.searchParams.delete('embark');
    history.replaceState(null, '', voyage.href);
    if (embark === 'continue') { const v = loadVoyage(); if (v) resumeVoyage(v); }
    title.close();
    if (embark === '1912') reenact();
    if (embark === '1916') { let open = true; try { open = sessionStorage.getItem(PORTS_1916) !== 'shut'; } catch { /* storage unavailable */ } reenact1916(selected.name as Liner, open); }
  }
  loading.hide();
  music.show('loading', false);

  // A fault in one of the gameplay updates must not take the frame with it (an uncaught error here
  // skipped the draw every frame and the game looked frozen): it is reported once and the frame goes on.
  const faulted = new Set<string>();
  let groanIn = 3;
  const guard = (what: string, f: () => void) => {
    try { f(); } catch (e) { if (!faulted.has(what)) { faulted.add(what); console.error(`${what} failed (reported once):`, e); } }
  };
  renderer.setAnimationLoop((stamp?: number) => {
    if (preparing) return;
    // Out of focus: the frame is held as it was (the clock is kept, so there is no jump when she comes back).
    if (away) { lastT = typeof stamp === 'number' && stamp > lastT ? stamp : performance.now(); return; }
    // The display's own timestamp for this frame (steady, one refresh apart): the time at which this callback happens to
    // run wanders by a millisecond or two, and the ship and the view, moved by it, wobble against the screen's refresh.
    const now = typeof stamp === 'number' && stamp > lastT ? stamp : performance.now();
    const frameDt = Math.max(0, Math.min((now - lastT) / 1000, 0.1));
    lastT = now;

    // Held keys: the wheel turns while the helm keys are held.
    if (held.has('helmPort')) bridge.setHelm(phys.propulsion.helmCommand - HELM_KEY_RATE * frameDt);
    if (held.has('helmStbd')) bridge.setHelm(phys.propulsion.helmCommand + HELM_KEY_RATE * frameDt);

    // Adaptive step: at high time scales take longer steps (≤ 0.25 s) instead of more of them.
    const stepDt = Math.min(MAX_DT, FIXED_DT * Math.max(1, sim.timeScale / 4));
    stats.stepDt = stepDt;
    phys.wind.speed = env.settings.windSpeed;
    phys.wind.fromDeg = env.settings.windFromDeg;
    // Covers the pause button, keyboard, settings and returning to the tab.
    if (wasPaused && !sim.paused && !title.isOpen && !designing && lookingAt) putCameraOnHer();
    wasPaused = sim.paused;
    const simAdvanceRaw = host.frame(frameDt, sim.timeScale, sim.paused);
    sim.simTime = host.simTime;
    stats.stepMs = host.stepMs;
    if (frameDt > 0) stats.achievedScale = stats.achievedScale * 0.95 + (simAdvanceRaw / frameDt) * 0.05;
    // Everything drawn follows the interpolated sim time, so the sea, ship and effects stay in step.
    const renderT = host.renderTime();
    const simAdvance = Math.max(0, renderT - lastRenderT);
    lastRenderT = renderT;
    // The sea and weather can run while the actual voyage stays paused.
    menuElapsed = title.isOpen && sim.paused ? menuElapsed + frameDt : 0;
    const sceneryTime = renderT + menuElapsed;

    // Ship's clock: runs with simulated time (rolling the date over at midnight). The sky and its
    // reflections are re-lit every few simulated minutes, which the sun's motion can't show anyway.
    // (On the night of 1912 it is the ship's own: 23:40 as the ice strikes, and from then on the time since, so the clock and
    // the time since the damage always agree with each other and with the night as it was.)
    if (struck1912 !== null && phys.flooding.damageTime === null) struck1912 = null;
    if (!previous && struck1912 !== null && sim.clockRuns) {
      const es = env.settings, h = 23 + 40 / 60 + Math.max(0, sim.simTime - struck1912) / 3600;
      es.dayOfYear = h >= 24 ? 105 : 104;
      es.timeOfDay = h % 24;
      const moved = Math.abs(es.timeOfDay - skyLitAt);
      if (Math.min(moved, 24 - moved) > SKY_RELIGHT_H) { env.set({}); skyLitAt = es.timeOfDay; }
    } else if (!previous && sim.clockRuns && simAdvance > 0 && simAdvance < 3600) {
      const es = env.settings;
      es.timeOfDay += simAdvance / 3600;
      if (es.timeOfDay >= 24) { es.timeOfDay -= 24; es.dayOfYear = (es.dayOfYear % 365) + 1; }
      const moved = Math.abs(es.timeOfDay - skyLitAt);
      if (Math.min(moved, 24 - moved) > SKY_RELIGHT_H) { env.set({}); skyLitAt = es.timeOfDay; }
    }

    // Floating origin
    let p = phys.main.body.translation();
    if (Math.hypot(p.x, p.z) > REBASE_DISTANCE) {
      shiftOrigin(Math.round(p.x), Math.round(p.z));
      p = phys.main.body.translation();
    }
    guard('objects', () => objects.update(simAdvance));
    if (!sim.paused) { night.update(sim.simTime); morning.update(sim.simTime); }

    ship.syncVisual(renderT);
    ship.animate(simAdvance);
    const pieces = ship.pieceRefs();
    const breaksX = phys.breaks.map((b) => b.x);
    const tornX = phys.breaks.filter((b) => b.separated && b.hog && b.sev < 0.85).map((b) => b.x);
    guard('funnels', () => ship.funnels.update(simAdvance, pieces, breaksX, groundY, tornX));
    {
      const a = (env.settings.windFromDeg * Math.PI) / 180, u = 0.025 * env.settings.windSpeed + 0.04 * waves.state.significantHeight;
      ship.fittings.debris.drift.set(-Math.cos(a) * u, 0, -Math.sin(a) * u);
    }
    const tel = phys.telemetry(sim.simTime);
    updateAnchors(camera.position,simAdvance,sim.paused,!designing && !fleet.previewing,(x,z)=>waves.height(x,z,renderT));
    guard('slipstream', () => slipstream.update(ship, (x, z) => waves.height(x, z, renderT)));
    if (voyageMode === 'sandbox' && !sim.paused && !designing && !title.isOpen)
      guard('rescue', () => rescue?.update(simAdvance));
    guard('evacuation', () => {
      evacuation.update(simAdvance, renderT, tel, (x, z) => waves.height(x, z, renderT),
        camera.position, sim.paused || designing || fleet.previewing, env.night, voyageMode);
      evacuation.group.visible = !designing && !fleet.previewing && evacuation.group.visible;
    });
    guard('fittings', () => ship.fittings.update(simAdvance, pieces, breaksX, groundY));
    // Level of detail: screen pixels a metre covers at a metre's distance (0: draw everything, for the designer and inspect views).
    const lodPx = designing || inspecting ? 0 : window.innerHeight / (2 * Math.tan((camera.getEffectiveFOV() * Math.PI) / 360));
    guard('traffic ai', () => traffic.update(sim.paused ? 0 : simAdvance, { busy: settings.data.physics.shipsAtSea, enabled: voyageMode === 'sandbox' && !designing && !fleet.previewing && !title.isOpen && !phys.broken }));
    guard('traffic', () => fleet.update(simAdvance, renderT, camera, env.night, ocean.clarity.value, frameDt, lodPx, { timeScale: sim.timeScale, paused: sim.paused, simTime: host.simTime }));
    // The sea draws the other ships' own waves, hull foam and wake (two slots: the sisters). Not while broken.
    for (let j = 0; j < 2; j++) {
      const o = fleet.ships[j];
      if (!o || o.broken) { ocean.setOther(j, null); continue; }
      const q = o.group.quaternion, f = otherFwd.set(1, 0, 0).applyQuaternion(q), up = otherUp.set(0, 1, 0).applyQuaternion(q).y;
      const lv = o.phys.main.body.linvel();
      const even = THREE.MathUtils.smoothstep(up, 0.8, 0.95) * (1 - THREE.MathUtils.smoothstep(Math.abs(f.y), 0.06, 0.16));
      const sv = otherUp.set(0, 0, 1).applyQuaternion(q);
      ocean.setOther(j, o.group.matrixWorld, lv.x * f.x + lv.z * f.z, even, simAdvance, o.screws(), Math.hypot(lv.x, lv.z), !o.crumple.crumpled, lv.x * sv.x + lv.z * sv.z);
    }
    guard('thrown', () => tools?.updateThrown(simAdvance));
    ship.fittings.debris.cull(camera.position, camera.position.y < 0 || sim.cutaway);
    const displayed = fleet.previewShip ?? ship;
    ocean.followCrush(displayed.crumple, displayed.damageView);
    const asBuilt = fleet.previewedAfresh;
    ocean.setHullPose(asBuilt ? [{ m: asBuilt.matrixWorld, xa: -10, xb: titanic.lengthBP + 10 }] : pieces.map((pc) => ({ m: pc.g.matrixWorld, xa: pc.xa, xb: pc.xb })));

    // Camera: follows the ship, or the chosen piece once she has broken.
    let followed: THREE.Object3D = ship.group;
    if (!ship.broken) {
      ship.group.localToWorld(focus.set(titanic.lengthBP / 2, 12, 0));
    } else {
      while (pieceMids.length < pieces.length) pieceMids.push(new THREE.Vector3());
      pieces.forEach((pc, i) => pc.g.localToWorld(pieceMids[i].set((pc.xa + pc.xb) / 2, 12, 0)));
      const mids = pieceMids.slice(0, pieces.length);
      let pick = -1;   // −1: frame them all
      const len = pieces.map((pc) => Math.min(pc.xb, titanic.lengthBP) - Math.max(pc.xa, 0));
      const halves = pieces.map((pc, i) => (pc.xb - pc.xa >= MAIN_PIECE ? i : -1)).filter((i) => i >= 0);
      const held = rig.touched && autoFollow ? pieces.findIndex((pc) => pc.g === autoFollow) : -1;
      if (sim.follow === 'bow') pick = halves[0] ?? 0;
      else if (sim.follow === 'stern') pick = halves[halves.length - 1] ?? pieces.length - 1;
      // (Once the view has been moved by hand, it stays with what it is on.)
      else if (held >= 0) pick = held;
      else {
        // The piece still nearest the surface is where things are happening (the stern floats on
        // after the bow goes, rears up and goes down last). With 10 m hysteresis so it never
        // flip-flops; once every piece lies on the bottom, frame the wreck site. A fragment broken off her
        // (short against the longest piece) is never what is followed; at the break, the longest is.
        const longest = len.indexOf(Math.max(...len));
        const main = len.map((l) => l > 0.3 * len[longest]);
        const settled = mids.every((m, i) => !main[i] || m.y < groundY(m.x, m.z) + 45);
        if (!settled) {
          let hi = longest;
          mids.forEach((m, i) => { if (main[i] && m.y > mids[hi].y) hi = i; });
          const was = pieces.findIndex((pc) => pc.g === autoFollow), cur = was >= 0 && main[was] ? was : longest;
          pick = mids[hi].y <= mids[cur].y + 10 ? cur : hi;
        }
        autoFollow = pick >= 0 ? pieces[pick].g : null;
      }
      if (pick >= 0) { followed = pieces[pick].g; focus.copy(mids[pick]); }
      else { focus.set(0, 0, 0); for (const m of mids) focus.add(m); focus.multiplyScalar(1 / mids.length); }
    }
    wrecks.length = 0;
    if (ship.broken || phys.flooding.damageTime !== null) pieces.forEach((pc, i) => {
      while (pieceMids.length <= i) pieceMids.push(new THREE.Vector3());
      pc.g.localToWorld(pieceMids[i].set((pc.xa + pc.xb) / 2, 12, 0));
      wrecks.push({ g: pc.g, at: pieceMids[i], radius: (pc.xb - pc.xa) / 2 });
    });
    if (afresh) focus.set(afresh.x, 12, afresh.z);
    if (lookingAt && !title.isOpen) {
      if (!fleet.ships.includes(lookingAt)) {
        // (She has gone, taken off the sea or out of reach: the camera comes back to her own ship.)
        const gone = lookingAt.p.name;
        lookingAt = null;
        hud.toast(`${gone} has gone: the camera is back on your ship`);
        rig.frame(midOf(ship), ship.p.lengthBP);
      } else {
        followed = lookingAt.group;
        lookingAt.group.localToWorld(focus.set(lookingAt.p.lengthBP / 2, 12, 0));
      }
    }
    rig.update(frameDt, followed, focus, {
      wrecks,
      surface: (x, z) => waves.height(x, z, sceneryTime),
      canDive: sim.underwater,
      speed: Math.hypot(phys.main.body.linvel().x, phys.main.body.linvel().z),
      ground: cameraGround,
      hs: waves.state.significantHeight,
      solids: fleet.ships.filter((o) => o !== lookingAt).flatMap((o) => o.pieceRefs().map((pc) => ({ m: pc.g.matrixWorld, xa: pc.xa, xb: pc.xb }))),
    });

    const t1 = performance.now();
    {
      // The sea's own response to the ship (bow wave, hull wash, wake), the wind sea and the light.
      const mainPiece = phys.main, lv = mainPiece.body.linvel(), mainQ = ship.groupAt((mainPiece.xa + mainPiece.xb) / 2).quaternion;
      const fwdV = shipFwd.set(1, 0, 0).applyQuaternion(mainQ);
      const windAngle = env.settings.windFromDeg * Math.PI / 180;
      const wx = -Math.cos(windAngle) * env.settings.windSpeed - lv.x;
      const wz = -Math.sin(windAngle) * env.settings.windSpeed - lv.z;
      const localX = wx * fwdV.x + wz * fwdV.z, localZ = wz * fwdV.x - wx * fwdV.z;
      const apparent = Math.hypot(localX, localZ);
      flagWind.value.set(apparent > 0.01 ? localX / apparent : -1, apparent > 0.01 ? localZ / apparent : 0, apparent, sceneryTime);
      const upY = camUp.set(0, 1, 0).applyQuaternion(mainQ).y;
      const even = THREE.MathUtils.smoothstep(upY, 0.8, 0.95) * (1 - THREE.MathUtils.smoothstep(Math.abs(fwdV.y), 0.06, 0.16));
      const sideV = otherUp.set(0, 0, 1).applyQuaternion(mainQ);
      ocean.setShip(lv.x * fwdV.x + lv.z * fwdV.z, ship.broken ? 0 : even, simAdvance, ship.screws(), Math.hypot(lv.x, lv.z), lv.x * sideV.x + lv.z * sideV.z);
      ocean.setWind(env.settings.windSpeed, env.settings.windFromDeg + 180);
      ocean.setLight(env.keyDir, env.sun.color, env.sunLight, env.hemi.color, env.skyLight, env.night * (1 - env.settings.cloudCover));
      setWaterLight(env.keyDir, env.sun.color, env.sunLight, sceneryTime, waves.origin);
      mainCameraAbove.value = rig.underwater ? 0 : 1;
    }
    // (Up to ≈ 140 frames a second both are drawn every frame; above that, one of them on each frame in turn.)
    frameNo++;
    if (lightingEvery === 1 ? stats.fps > 150 : stats.fps < 125) lightingEvery = lightingEvery === 1 ? 2 : 1;
    env.shadowDue = lightingEvery === 1 || frameNo % 2 === 0 || simAdvance > 0.05;
    // (A mirror that is not drawn lags the view that is moving: so while it moves, every frame.)
    ocean.reflectDue = lightingEvery === 1 || frameNo % 2 === 1 || simAdvance > 0.05
      || previousEye.distanceToSquared(camera.position) > 0.0004
      || Math.abs(previousLook.dot(camera.quaternion)) < 0.9999995;
    previousEye.copy(camera.position);
    previousLook.copy(camera.quaternion);
    ocean.stepSim(simAdvance, renderT);
    const shown = terrain.showing;
    ocean.update(camera.position.x, camera.position.z, sceneryTime, shown === phys.ground ? phys.ground.terrain.ports
      : shown.terrain.ports.map((p) => ({ ...p, x: p.x - shown.origin.x + waves.origin.x, z: p.z - shown.origin.z + waves.origin.z })));
    ship.cutaway.update();
    ship.damageView.update();
    ship.cull(camera.position, rig.underwater, (scene.fog as THREE.Fog | null)?.far ?? 1e9, ocean.clarity.value, lodPx);
    // Behind the menu, a sister in her place: she is drawn where the ship in command is, and that one is not.
    if (fleet.previewing) { ship.group.visible = false; fleet.posePreview(camera, ocean.clarity.value, lodPx); }
    // The voyage is kept every few seconds (see Voyage).
    if (performance.now() - savedVoyageAt > 10000) keepVoyage();
    toolsUi.update();
    obstacles.update(renderT, env.hemi.color, env.hemi.intensity, env.sun.color, env.sun.intensity * Math.max(0, env.keyDir.y), rig.underwater, env.night);
    ocean.surf.value = (watersShown || settings.data.world.land) !== 'off' || phys.obstacles.bergs.length ? 1 : 0;
    mud.update(phys);
    for (const npc of fleet.ships) mud.update(npc.phys, phys.ground);
    const drag = phys.groundDrag;
    worldSounds.scrape('bottom', drag?.at ?? iceAt, sim.paused || !drag ? 0 :
      Math.min(1, Math.sqrt(drag.load / 3e7) * Math.min(1, drag.speed / 3)));
    iceScrape *= Math.exp(-4 * frameDt);
    worldSounds.scrape('berg', iceAt, sim.paused || iceScrape < 0.02 ? 0 : iceScrape);
    deep.position.x = camera.position.x; deep.position.z = camera.position.z;
    if (wrecks.length) guard('wreck effects', () => effects.wreck.update(simAdvance, phys, pieces, groundY, effects.particleScale));
    effects.updateUnderwater(simAdvance, !clearView() ? 0.15 + 0.6 * (1 - env.night) : 0.55 + 0.4 * (1 - env.night));
    // A hull worked near its limit groans, the oftener the nearer.
    if (!sim.paused && !phys.broken && phys.girder.utilisation > 0.7 && (groanIn -= frameDt) <= 0) {
      const u = Math.min(1, (phys.girder.utilisation - 0.7) / 0.45);
      groanIn = (9 - 6 * u) * (0.6 + 0.8 * Math.random());
      worldSounds.groan(toWorld(phys.girder.criticalX, 16, 0), 0.25 + 0.6 * u, camera.position);
    }
    guard('wreck guide', () => guide.update(frameDt, pieces, camera, groundY, !allHidden && !title.isOpen && !designing, rig.underwater, rig.mode === 'free' ? 'free' : sim.follow));
    effects.visualTime = ocean.visualTime;
    effects.update(simAdvance, renderT, phys, toWorld, camera, phys.wind, env.night, frameDt);
    guard('simulated water', () => dynWater.update(simAdvance, frameDt, renderT, camera, rig.underwater && clearView() ? Math.max(0.55, 1 - 0.85 * env.night) : 1 - 0.85 * env.night));
    sinkingFx.update(simAdvance, renderT);
    // Rain stops when paused, but never falls faster than real time (streaks at 60× would be noise).
    if (simAdvance > 0 || title.isOpen) weatherClock += frameDt;
    weather.update(camera, weatherClock);
    ocean.rainfall.value.set(env.settings.rain, (weatherClock * 2.7) % 1);
    const t2 = performance.now();
    {
      // Daylight is used up on its way down.
      const depth = rig.underwater ? Math.max(0, -camera.position.y) : 0;
      env.dim = clearView() ? 0.35 + 0.65 * Math.exp(-depth / 250) : Math.exp(-depth / 70);
    }
    env.update(focus, camera, sim.paused && !title.isOpen ? 0 : frameDt);
    {
      // Under the surface: light fades with depth (visibility ≈ 60–250 m), the sea surface seen from below.
      // Above/below with hysteresis (see CameraRig), so waves at the lens don't flicker the look.
      const below = rig.underwater;
      const fog = scene.fog as THREE.Fog;
      // Surfacing: the environment re-derives its fog (the sky may have moved on while we were down).
      if (!below && wasBelow) { env.set({}); env.update(focus, camera); }
      wasBelow = below;
      const clear = clearView();
      let lightened = 0;
      let rov = 0, fill = 0;
      if (below && fog) {   // no fog while the dev inspect view is on
        const depth = Math.max(0, -camera.position.y);
        let veil = 0;
        let lit = Math.min(1, 0.02 + 0.98 * (1 - env.night) ** 1.5 + env.night * (0.1 * env.moonlight + 0.22 * settings.data.graphics.nightBrightness)) * (1 - 0.4 * env.settings.cloudCover);
        if (clear) {
          // Follow-the-wreck view: long visibility, water that never goes fully black, an ROV light
          // and auto-exposure, so the ship stays readable all the way down (and on the 1912 night).
          // On a moonless night no light comes down at all: black water, what her own lights and the lamp show.
          const k = 0.35 + 0.65 * Math.exp(-depth / 250);
          // (Never black: her black plating needs something paler behind it to be seen by, day or night.)
          // (As far as it is lightened, so is the window overhead: none by day.)
          veil = Math.max(0, 1 - lit / CLEAR_LIGHT);
          // (Deep down it is the lamp and the exposure that do it, by day as well.)
          lightened = Math.max(veil, Math.min(1, depth / 250));
          lit = Math.max(lit, CLEAR_LIGHT);
          fill = CLEAR_FILL;
          fog.color.setRGB(0.02 + 0.07 * k, 0.08 + 0.22 * k, 0.12 + 0.26 * k).multiplyScalar(lit);
          fog.near = 15;
          fog.far = 380 + 320 * Math.exp(-depth / 800);
          waterTop.setRGB(0.05 + 0.14 * k, 0.17 + 0.34 * k, 0.22 + 0.36 * k).multiplyScalar(lit);
          rov = Math.min(1, 0.5 + depth / 150);
          renderer.toneMappingExposure = env.exposure * (1 + 1.2 * (1 - Math.exp(-depth / 200)) * (1 - 0.5 * env.night));
        } else {
          const k = Math.exp(-depth / 120);
          fog.color.setRGB(0.004 + 0.076 * k, 0.012 + 0.26 * k, 0.018 + 0.32 * k).multiplyScalar(lit);
          fog.near = 0;
          fog.far = 70 + 180 * Math.exp(-depth / 400);
          waterTop.setRGB(0.01 + 0.16 * k, 0.03 + 0.45 * k, 0.04 + 0.5 * k).multiplyScalar(lit);
          renderer.toneMappingExposure = env.exposure;
        }
        // Darker looking down, unless the bottom is in sight: that fades to the colour of the haze.
        const bottom = THREE.MathUtils.smoothstep(camera.position.y - groundY(camera.position.x, camera.position.z), 0.5 * fog.far, fog.far);
        waterDeep.copy(fog.color).multiplyScalar(1 - 0.65 * bottom);
        waterHaze.copy(fog.color);
        ocean.uBelow.value.copy(fog.color);
        ocean.uVeil.value = Math.min(1, 4 * veil);
        backdrop.position.copy(camera.position);
      }
      // ROV light: always in the scene (adding a light later would recompile every shader, a hitch),
      // dark above water.
      if (rov > 0) {
        // Set for what it shines on, as a cameraman would: turned down close to, so white paint does not burn out.
        let near = Math.max(4, camera.position.y - groundY(camera.position.x, camera.position.z));
        for (const p of ship.pieceRefs()) {
          const q = p.g.worldToLocal(lampAt.copy(camera.position));
          near = Math.min(near, Math.hypot(Math.max(p.xa - q.x, 0, q.x - p.xb), Math.max(-q.y, 0, q.y - 28), Math.max(Math.abs(q.z) - 13, 0)));
        }
        lampNear += (THREE.MathUtils.clamp(near, 6, 300) - lampNear) * (1 - Math.exp(-frameDt * 3));
      }
      nightSlider.update(frameDt, env.night > 0.6, phys.flooding.damageTime !== null || phys.broken, below, !allHidden && !title.isOpen && !designing);
      uwNote.update(frameDt, below, lightened, !allHidden && !title.isOpen && !designing);
      waterFill.intensity = fill / renderer.toneMappingExposure;
      rovLight.intensity = (rov * 2.6 * (lampNear + 4)) / renderer.toneMappingExposure;
      rovLight.position.copy(camera.position);
      camera.getWorldDirection(rovLight.target.position).multiplyScalar(60).add(camera.position);
      rovLight.target.updateMatrixWorld();
      backdrop.visible = below;
      env.sky.visible = !below;
      terrain.update(camera.position, below, fog ? fog.far : 1e9, renderT, Math.max(0, env.sunDir.y) * (1 - env.night) * (1 - 0.8 * env.settings.cloudCover));
    }
    {
      // Deeper than one sees through the water, the surface is only the haze: not drawn (293,000 triangles on High,
      // all the way down to a wreck and the whole time on the bottom with it).
      const fogFar = (scene.fog as THREE.Fog | null)?.far ?? Infinity;
      ocean.mesh.visible = !(rig.underwater && -camera.position.y > fogFar + waves.state.significantHeight);
    }
    if (inspecting) {
      env.sky.visible = false; backdrop.visible = false; ocean.mesh.visible = false;
    }
    if (designing) {
      if (designer && rig.cinema !== designer.cinema) rig.cinema = designer.cinema;
      for (const o of designOff) o.visible = false;
      // The environment re-sets the fog whenever the light changes: keep it out of reach (the camera is 20 km off).
      const fog = scene.fog as THREE.Fog | null;
      if (fog) { fog.near = 1e8; fog.far = 1e9; }
    }
    darkness.value = env.night;
    const rain = Math.sqrt(THREE.MathUtils.clamp(env.settings.rain, 0, 1));
    const soak = rain > rainFilm.value ? 5 : 65;
    rainFilm.value += (rain - rainFilm.value) * (title.isOpen ? 1 : -Math.expm1(-simAdvance / soak));
    // Ship's lights follow the dynamos; they flicker as the steam fails (as survivors described).
    shipLights.value = phys.lampLevel(renderT, settings.data.accessibility.reduceMotion);
    postFx.update(env.night, rig.underwater, ocean.clarity.value, camera.position.distanceTo(controls.target), !sim.paused && !settings.data.accessibility.reduceMotion);
    postFx.setSun(env.sunDir, env.sun.color, env.settings.haze, env.settings.cloudCover);
    // A heavy blow felt through the ship shakes the view for a moment (taken off again after the frame is drawn, so the
    // cameras never see it).
    const shook = jolt.t > 0 && !designing;
    if (shook) {
      const k = jolt.amp * (jolt.t / jolt.dur) ** 2, f = performance.now() / 1000;
      joltOff.set(Math.sin(f * 61) + Math.sin(f * 37) * 0.5, Math.sin(f * 53 + 1) * 0.8, Math.sin(f * 47 + 2) + Math.sin(f * 29) * 0.5).multiplyScalar(k);
      camera.position.add(joltOff); camera.updateMatrixWorld();
      jolt.t = Math.max(0, jolt.t - frameDt);
    }
    if (fitCanvas()) {
      shaders.draw(() => { if (designing) renderer.render(scene, camera); else postFx.render(); });
      title.rendered(shaders.complete);
      if (coveredFrames && shaders.complete && --coveredFrames === 0) {
        const canvas = renderer.domElement;
        canvas.style.transition = settings.data.accessibility.reduceMotion ? 'none' : 'opacity .45s ease';
        canvas.style.opacity = '1';
      }
    }
    if (shook) { camera.position.sub(joltOff); camera.updateMatrixWorld(); }
    const t3 = performance.now();
    stats.oceanMs = stats.oceanMs * 0.9 + (t2 - t1) * 0.1;
    stats.renderMs = stats.renderMs * 0.9 + (t3 - t2) * 0.1;

    // Audio follows the camera.
    camera.getWorldDirection(camFwd);
    camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    audio.updateMix();
    audio.setListener(camera.position, camFwd, camUp);
    audio.setUnderwater(waves.height(camera.position.x, camera.position.z, renderT) - camera.position.y);
    {
      const at = toWorld(phys.p.funnels[0].x + 5.5, phys.p.funnelTopHeight - 6, 0);
      const none = ship.funnels.down[0] || at.y < waves.height(at.x, at.z, renderT) + 1;
      shipSounds.whistle.setSteam(none ? 0 : THREE.MathUtils.clamp((phys.boilerPressure - 0.08) / 0.25, 0, 1));
    }
    shipSounds.update(toWorld, camera.position, camFwd, sim.paused);
    for (const s of fleet.ships) {
      let t = trafficSounds.get(s);
      if (!t) {
        listenForBlades(s);
        const before = new Set(audio.emitters), sounds = new ShipSounds(audio, s.phys), emitters = [...audio.emitters].filter((e) => !before.has(e));
        for (const e of emitters) e.panner.panningModel = 'equalpower';
        trafficSounds.set(s, t = { sounds, emitters, heard: true });
      }
      const m = s.phys.main.body.translation(), d = Math.hypot(m.x - camera.position.x, m.z - camera.position.z);
      const heard = t.heard ? d < HEAR_OFF : d < HEAR_ON;
      if (heard !== t.heard) { t.heard = heard; for (const e of t.emitters) e.setHeard(heard); }
      t.sounds.update((x, y, z) => s.groupAt(x).localToWorld(new THREE.Vector3(x, y, z)), camera.position, camFwd, sim.paused);
    }
    shipAmbience.update(toWorld, camera.position, sim.paused, music.onMenu);
    shipCard.update(frameDt);
    worldSounds.update(frameDt, env.settings, waves.state.significantHeight, camera.position.y, music.onMenu);

    fpsAcc += frameDt; fpsFrames++; uiTimer += frameDt;
    if (dynRes.update((now - lastFrameAt) / 1000)) applyPixelRatio();
    // As low as the resolution goes and still far from smooth: say what helps, once.
    slowFor = dynRes.enabled && dynRes.scale <= dynRes.minScale && stats.fps > 1 && stats.fps < 0.7 * Math.min(60, dynRes.target) ? slowFor + frameDt : 0;
    if (slowFor > 10 && !toldSlow) {
      toldSlow = true;
      const lower = ({ ultra: 'High', high: 'Medium', medium: 'Low' } as Record<string, string>)[settings.data.graphics.preset];
      if (lower) hud.toast(`Running slowly on this computer: try Esc › Graphics › Preset › ${lower}.`);
    }
    lastFrameAt = now;
    stats.renderScale = dynRes.scale;
    music.update(voyageMode !== 'sandbox', evacuation.evacuationOrdered || tel.foundered || tel.beached || phys.broken,
      env.settings.rain, env.settings.visibilityKm, env.settings.windSpeed, waves.state.significantHeight, tel.inflowTps,
      !phys.broken && !tel.foundered && !tel.beached && closingHazard(phys, tel.draftMean));
    // The morning of 1916 lived through (the mine missed, or the sea no longer gaining on her): in to Mudros.
    if (voyage1916 && !voyage1916.done && !tel.foundered && !phys.broken) {
      if (!morning.running && morning.blast === null && phys.flooding.damageTime === null && !phys.obstacles.mines.some((m) => m.spec.historic)) arrive1916();
      else if (phys.verdict?.floats && tel.sinceDamage !== null && tel.sinceDamage > SEEN_IN) {
        voyage1916.steady ??= sim.simTime;
        if (sim.simTime - voyage1916.steady > 300) arrive1916();
      } else voyage1916.steady = null;
    }
    // The night of 1912 lived through: a minute after she clears the ice, or once the sea has stopped gaining on her
    // (half an hour or more after it struck, the sum saying for five minutes that she will float: never because the
    // water is quiet for the moment, going over from one bulkhead to the next), she is seen in to New York.
    if (voyage1912 && !voyage1912.done && !tel.foundered && !phys.broken) {
      // (Holed after all, she has not cleared it: she has to live through it.)
      if (phys.flooding.damageTime !== null) voyage1912.cleared = null;
      if (voyage1912.cleared !== null) { if (sim.simTime - voyage1912.cleared > 60) arrive(); }
      else if (phys.verdict?.floats === false && tel.sinceDamage !== null && tel.sinceDamage >= RESCUE_1912) rescued();
      else if (phys.verdict?.floats && tel.sinceDamage !== null && tel.sinceDamage > SEEN_IN) {
        voyage1912.steady ??= sim.simTime;
        if (sim.simTime - voyage1912.steady > 300) arrive();
      } else voyage1912.steady = null;
    }
    bridge.poll();
    if (bridge.visible) bridge.update(tel.speedKn, tel.headingDeg, tel.heelDeg);
    if (uiTimer > 0.2) {
      {
        const all = (focusList = nearShips()), pm = phys.main.body.translation(), seen = lookingAt ?? ship;
        const entries = all.map((s, i) => {
          const t = s.phys.main.body.translation(), m = Math.hypot(t.x - pm.x, t.z - pm.z);
          const detail = i === 0 ? '' : m < 1000 ? `${Math.round(m / 50) * 50} m` : `${(m / 1000).toFixed(1)} km`;
          return { label: i === 0 ? `${s.p.name} (you)` : s.p.name, detail, active: s === seen };
        });
        shipFocus.update(entries, entries.map((e) => `${e.label}|${e.detail}|${e.active}`).join(';'));
      }
      stats.fps = fpsFrames / fpsAcc;
      fpsAcc = 0; fpsFrames = 0; uiTimer = 0;
      // A rate seen in play the display can do; "match display" follows what is known of it.
      sawRate(stats.fps);
      if (dynRes.target !== fpsTarget()) dynRes.target = fpsTarget();
      panel.update();
      panel.pane.refresh();
      strip.update();
      const mapX = waves.origin.x + p.x, mapZ = waves.origin.z + p.z;
      const lat = ORIGIN_LAT + mapX / 111320;
      const lon = ORIGIN_LON + mapZ / (111320 * Math.cos((lat * Math.PI) / 180));
      const tod = env.settings.timeOfDay;
      const clock = `${String(Math.floor(tod)).padStart(2, '0')}:${String(Math.floor((tod % 1) * 60)).padStart(2, '0')}`;
      const hs = waves.state.significantHeight;
      hud.update(tel, {
        status: statusLine(tel), skip: skipLabel(tel), lat, lon, clock, timeScale: sim.timeScale,
        sea: `${seaStateLabel(hs)}${hs > 0 ? ` (${hs.toFixed(1)} m)` : ''}`,
        wind: env.settings.windSpeed > 0.2 ? `${(env.settings.windSpeed / 0.514444).toFixed(0)} kn from ${env.settings.windFromDeg.toFixed(0).padStart(3, '0')}°` : 'Calm',
        camera: CAMERA_LABELS[rig.mode],
      });
    }
  });
}

main().catch((err) => {
  console.error(err);
  loading.fail(err instanceof Error ? err.message : String(err));
});
