# Hullfall: Technical Plan

A browser-based, real-time 3D sandbox where ships float, flood, bend, break and sink from physically modelled causes. The first ship is a full-size approximation of RMS Titanic, generated in code. It is not a 1:1 replica or a historical reconstruction: the geometry is simplified and partly estimated, and the physics are reduced-order models with tuned values.

---

## Status audit (checked against the code, December 2026)

Key: ✅ in the game · 🔶 partly in · ⬜ not built · ➖ dropped or replaced by a decision. "No sign in the code" means a search of `src/` found nothing, not that it was tested.

| Area | Status |
|---|---|
| **M0** Scaffold (Vite, TS, three WebGPU, Rapier, worker, Tweakpane) | ✅ |
| **M1** Floating hull, hydrostatics on waves | ✅ |
| **M2** Compartments and flooding, cutaway, the 1912 damage | ✅ |
| **M3** Driving and environment (engines, rudder, telegraph, cameras, weather and time) | ✅ |
| **M4** Damage system (hammer, slicer, explosion, ice, pull, flood, drain, weights) | ✅ |
| **M5** Collisions and obstacles | 🔶 Icebergs (which also calve), mines and Minorsky collision damage ✅. Other ships ✅ since December 2026 (sister liners at sea that sail themselves, keep station, ram; collisions work both ways). Torpedoes with a launch tool and wake ⬜ (the explosion tool "acts like a mine or torpedo", nothing launches one). |
| **M6** Hull girder and breakup (S2) | ✅ |
| **M7** Full visual model and sound | ✅ procedural superstructure, interior decks, lights and their failure, GPU wave ocean, underwater rendering, sound made in code |
| **M8** Polish and replay | 🔶 Presets (weather, the night of 1912, the morning of 1916) ✅, saving and Continuing a voyage ✅, quality settings ✅. Sharing scenarios ⬜, recording a sinking and scrubbing a replay timeline ⬜. |
| **M9** Passengers and lifeboats | 🔶 Boats are lowered from the davits, float and row away ✅, with a rescue hook (`rescuePoint`, `collect`) ready. Crowd agents with schedules and flow on stairs ⬜. Survival by water temperature and time ⬜. |
| **M10** Walkable interior | ⬜ |
| **M11** Ship library | ➖ dropped (decision 10), then reopened by decision 13: ship designer ✅, sisters Olympic and Britannic ✅ |
| **S1** Exterior model | ✅ (procedural; a higher-fidelity one is on the later list) |
| **S3** Ship detail pass | ✅ lights, interior, floodwater, air bursts, funnels and masts coming down, propeller wash and cavitation. 🔶 smoke (shaded, wind-driven puffs; not yet a volumetric look) |
| **S4** Collision response | ✅ |

**The sandbox tools** (section 6): hammer, slicer, explosion, ice rub, flood, drain, pull, doors and portholes, weights, cutaway ✅, and beyond them thrown weights, a wrecking ball, icebergs and mines placed by the player ✅.

**World and driving** (section 7): sandbox map with land and a seabed of 40 to 3,800 m ✅; telegraph, wheel, free, chase, bridge and underwater cameras ✅; date, time, sun, moon, stars, sea state, wind, fog and visibility, rain ✅; icebergs, growlers and mines ✅; moving weights ✅. Sea temperature 🔶 (it makes cold steel brittle in `HullDamage`; there is no setting for it, and no air temperature or survival time). Torpedoes ⬜.

**Bridge UI** (section 7a): telegraph dials with the engine-room reply and bell, wheel and rudder indicator, modern or 1912 helm orders, compass, clinometer, door panel, metrics panel, key remapping, hide-everything mode ✅.

**Sound** (section 7b): engines, turbine, screws, bow wave, inrush, cascades, air, rain, wind, impacts, scraping, groans, explosions, whistle, telegraph bells, lights failing ✅, with a mix limiter and, since December 2026, a budget on how many positioned sounds are rendered. 🔶 Other ships' horns: the signal table and horn voice exist (`SOUND_SIGNALS`, `makeHorn`) but nothing sounds them; ships at sea give no signals, in fog or otherwise. Echoes off bergs and ships ⬜. Funnel steam venting ⬜ (no sign in the code).

**Settings** (section 7c): all seven sound groups, mute when hidden, graphics presets and individual settings, FSR 1 upscaling, frame-rate target, time scale, helm orders, telegraph delay, units, subtitles, reduce motion, interface scale, field of view, look sensitivity, key remapping, pause when the window is out of focus ✅. ⬜ Realism sliders (steel, rivets, door leaks, pumps) and a "Historical" reset, colour-blind palettes, a forced WebGL2 choice, voice count (it is automatic now), a toggle for underwater muffling.

**Ways to sink** (section 8): bow flooding, hogging break with the double-bottom hinge, capsize, rapid foundering, stern-first, collision (rammed by or ramming another ship) and downflooding ✅. A sagging break supported at both ends ✅ as far as the girder model goes.

### Possible next work (the list further down), checked
1. Run the girder per piece: ⬜ no sign in the code.
2. Split the big merged meshes into x-chunks: ⬜ no sign in the code.
3. Ocean mask for every piece: ⬜ no sign in the code.
4. Visible deformation: ✅ crumpled plating, folds, torn edges (`CrumpleField`, `TornEdge`); sideways bending ⬜.
5. More parts that come off: ✅.
6. Funnel casing flooding the boiler room: ⬜ no sign in the code.
7. Tuning against sources: ongoing.
8. Water that reacts to the ship: ✅ built (see "Fluid water").
9. Higher-fidelity model from the KantLex parts: ⬜ not started.
10. Bergs that roll over: ⬜ (they do calve into smaller ones ✅); ground that keeps the furrow: ✅ (`MudRidges`).
11. Refined funnel smoke and propeller wash: ✅ wash and wakes; 🔶 smoke.
12. More speed: 🔶 every other ship runs on its own physics worker; pieces on separate threads and GPU pressure ⬜.
13. Torpedoes ⬜, FFT ocean ✅, replay ⬜, save ✅ (Continue), passengers ⬜ (boats ✅), walkable interior ⬜, other ships ✅.

### Fluid water, checked
A1 to A5 grid, dispersion, ship source, reflection and foam ✅; screws (B) ✅; water inside her (C) ✅ as virtual-pipe columns. ⬜ A6 green water on deck, A8 feedback of the waves to the physics, a layer per deck in C, a WebGL2 fallback for the water (WebGL2 shows the drawn water instead).

### Photoreal graphics, checked
✅ Sky, sea mirror, contact shade and ambient occlusion, cinematic lens (focus, grading, grain, fringing), bloom, FSR 1, plating, rivets, rust and planking, lit windows, film looks. ⬜ Temporal anti-aliasing (4× MSAA on Full, FXAA on Fast), screen-space reflections, a volumetric smoke and fog look, a higher model detail on Ultra, new README screenshots.

### Since the plan was written (all in)
Frame pacing and stable sun shadows, motion blur, propeller suction, wind-driven wakes, rudder-aware cavitation, film looks (including 1912 black and white), pausing when the window is out of focus, ships that sail on their own (sisters only: sail on their own, in company in several formations, ram, minding their own business), per-ship orders, the ship list with Tab and Shift+Tab, and keeping the audio inside what the machine can render.

### Still to do from that
Distress calls and a ship that answers (below), the safe-spot chart with a skip, the temporary 24-knot boost, and other ships sounding their horns.

---

## 1. Realism we can actually deliver

"Everything realistically simulated" is the goal. Full CFD for the water plus finite-element analysis of 46,000 tons of riveted steel would run at about one frame per hour, even on a supercomputer. Every serious ship simulator, including the naval-architecture tools used to analyse the real sinking, uses **reduced-order physics models** instead. These are the same equations engineers use, applied at a coarser level of detail. That is what this plan uses:

| Phenomenon | What we simulate (real physics) | What is visual only |
|---|---|---|
| Buoyancy & stability | Exact hydrostatics: we integrate pressure over the hull mesh every frame. This gives heel, trim, capsizing, free-surface effect and GM loss. | — |
| Flooding | A compartment network. Water flows through each breach by Bernoulli orifice flow (Q = Cd·A·√(2gΔh)), overflows the tops of bulkheads, and passes through open doors, hatches and portholes. | Water surface inside each room, spray from breaches |
| Hull bending / breaking | Hull-girder beam model: we compute the shear and bending moment from the weight and buoyancy along the length, then compare them with each section's strength. Plating, rivets and the double bottom fail progressively. | Tearing mesh, debris, sparks |
| Local deformation | Plastic dents and tears in the hull plating, driven by impact energy and stored in a damage field | Fine-detail normal maps |
| Waves & ocean | FFT spectral ocean (JONSWAP spectrum). The wave heights it produces feed straight into buoyancy. | Foam, spray, wake |
| Ship motion | 6-DOF rigid bodies with added mass and damping, plus propeller thrust and rudder lift | — |

The result behaves like the real thing. Flooding the first six compartments sinks the ship by the bow in roughly 2.5 hours (adjustable with time-scale). Strip the stability away and she capsizes. Load the bow and lift the stern, and the girder breaks between the 3rd and 4th funnels, with the double bottom acting as a hinge.

---

## 2. Tech stack (easy setup: `npm install` → `npm run dev`)

| Layer | Choice | Why |
|---|---|---|
| Language/build | **TypeScript + Vite** | Instant dev server and zero configuration |
| Rendering | **Three.js** using the **WebGPU renderer** (it falls back to WebGL2 automatically), with TSL node materials | Most mature web 3D ecosystem; WebGPU compute shaders run the ocean on the GPU |
| Rigid-body physics & collision | **Rapier 3D** (Rust → WASM, `@dimforge/rapier3d-compat`) | Fast and deterministic; handles convex decomposition, joints (for the breakup) and CCD for torpedoes |
| Custom physics | Our own TypeScript modules for hydrostatics, flooding and the hull girder, run in a **Web Worker** | No library does naval architecture. Running them in a worker keeps the main thread smooth. |
| Ocean | FFT ocean in WebGPU compute, using the Tessendorf method with a JONSWAP spectrum. A Gerstner-wave fallback covers WebGL2. | Realistic seas that are sampled on the CPU for buoyancy |
| Sky / atmosphere | Physically based sky (Hillaire-style or three's `SkyMesh`), with sun and moon placed from date, time and latitude | Lets you choose the time of day, down to the moonless night of 14 April 1912 |
| Weather | Our own system covering wind, sea state (Beaufort 0–12), fog, rain/snow particles, cloud cover, visibility and water temperature | — |
| UI | Our own HTML/CSS bridge instruments (telegraphs, wheel, gauges), **Tweakpane** for the sandbox and debug panels | Realistic, and each layer can be hidden |
| Audio | **Web Audio API** through three.js `PositionalAudio`: engine sound generated in code from RPM, distance fading and an underwater filter | Sound that is realistic, follows the engines, and depends on where you are |
| State | Small ECS-style store (or plain classes plus an event bus) | Keeps simulation and rendering decoupled |
| Assets | Mostly **generated in code from ship data**. Any imported models use glTF (.glb) with Meshopt compression and KTX2 textures. | No external modelling tools needed |
| Testing | **Vitest** for the physics (hydrostatics checked against known Titanic numbers) | Keeps the physics correct while it is being tuned |

---

## 3. Architecture

```
src/
  main.ts                    bootstraps renderer, worker, UI
  core/
    Loop.ts                  fixed 60 Hz sim step + interpolated render
    FloatingOrigin.ts        keeps camera near (0,0,0) (269 m ship, km-scale map)
    Units.ts                 SI units everywhere (m, kg, s, N)
  ship/
    ShipDefinition.ts        data schema (hull offsets, compartments, mass items…)
    titanic/                 Titanic data files (JSON) + model refs
    HullGeometry.ts          builds hull mesh from table of offsets
    ShipEntity.ts            ties physics, damage, visuals together
  sim/ (runs in Web Worker)
    Hydrostatics.ts          panel pressure integration → force + torque
    Hydrodynamics.ts         added mass, damping, wave excitation, drag
    Flooding.ts              compartment graph, orifice flow, downflooding
    MassModel.ts             lightship + cargo + coal + water ingress → CG, inertia
    HullGirder.ts            shear/bending along length, section capacity, failure
    StructuralDamage.ts      plate dents, rivet seam failure, tear propagation
    Breakup.ts               splits ship into new rigid bodies + joints
    Propulsion.ts            engines, boilers (steam pressure), props, rudder
  world/
    Ocean.ts                 FFT ocean (GPU) + CPU height sampler
    Weather.ts / Sky.ts / Ice.ts
    Obstacles/               Iceberg, NpcShip, Mine, Torpedo
  tools/
    Hammer, Slicer, Explosion, IceRub, Flood, Drain, Pull
  render/
    WaterInterior.ts         per-compartment water surfaces
    DamageDecals.ts, Particles.ts, Underwater.ts, PostFX.ts
  audio/
    AudioEngine.ts (sound groups, voice priority, limiter), EngineSynth.ts,
    WaterSounds.ts, ImpactSounds.ts (material pairs), Horns.ts (whistles + signals),
    Ambience.ts, AudioZones.ts (attenuation, underwater filter, sound delay)
  settings/                  Settings store, presets, key remapping, persistence
  people/                    (M9) passengers, crew, lifeboats, evacuation
  replay/                    (M8) state recorder, timeline, save/load/share
  ui/
    bridge/                  Telegraph, Wheel, Binnacle, Clinometer, WTDoorPanel
    HUD, MetricsPanel, ToolBar, ScenarioPanel, WeatherPanel, CompartmentView (cutaway)
    input/                   keyboard bindings, UI visibility toggles
```

**Simulation loop (fixed timestep, 60 Hz, with a 0.1×–60× time-scale):**
1. Rapier steps the rigid bodies (collisions and contacts).
2. The worker computes the hydrostatic and hydrodynamic forces on each hull segment from the current pose and the ocean heights.
3. Flooding step: flows through every opening, and updates the water volume in each compartment and its free surface.
4. The mass model updates the CG and inertia, including floodwater that sloshes toward the low side.
5. Hull girder: weight curve minus buoyancy curve gives the shear and moment. Where a section's stress exceeds its strength, we accumulate damage there and fracture it when it fails.
6. Forces are applied back to Rapier, and the render interpolates.

---

## 4. Ship data model (keeping the approximation in data, so it can be refined)

Ships are defined by **data**, not hard-coded logic, so Titanic is the first entry in a ship library:

- **Hull lines:** a table of offsets giving the half-breadth at each station and waterline. It is digitised from the lines plan and deck plans in your references. From this we generate:
  - the render hull (smooth and subdivided)
  - the hydrostatic panel mesh (around 2–4k panels)
  - the convex pieces for collision
- **Decks:** keel-relative heights for the Tank top, Orlop, G, F, E, D, C, B, A and Boat decks.
- **Frames:** frame numbers and spacing, so damage and compartments can be placed by frame as in the real plans.
- **Watertight subdivision:** 15 transverse bulkheads (A–P) forming 16 compartments. Each bulkhead records its top deck, which is crucial because water spills over these tops. Each compartment records its contents: forepeak, holds 1–3, boiler rooms 6→1, the reciprocating-engine room, the turbine room, the electric-engine room, the aft holds and the afterpeak. Each one also gets a **permeability** (cargo hold ≈ 0.6, machinery ≈ 0.85, accommodation ≈ 0.95).
- **Double bottom & tank top:** inner bottom and tanks, so the double bottom can be modelled as the hinge in the breakup.
- **Openings:** watertight doors (closed from the bridge, with float switches), non-watertight doors, stairwells, hatches, portholes (open or closed), the scuttle levels on E and D decks, and the funnel bases. These are the progressive-flooding paths.
- **Mass items:** lightship weight distribution, 29 boilers, the engines, coal per bunker, cargo, passengers, lifeboats and funnels. Each item has a position, so the CG is calculated rather than estimated.
- **Structural sections:** about every 2–4 frames we store the section modulus, shell thickness, deck plating, and the expansion joints in the superstructure. The expansion joints set where the ship is likely to tear.

### Reference values to calibrate against (to be checked against your blueprints)
- Length overall 269.1 m (882 ft 9 in); beam 28.2 m (92 ft 6 in); design draft about 10.5 m (34 ft 7 in); displacement about 52,310 long tons
- 16 watertight compartments; she could stay afloat with any 2, or the first 4, flooded
- Iceberg damage: about 1.1 m² of total opening spread over roughly 90 m, affecting the forepeak, holds 1–3, boiler room 6 and the forward end of boiler room 5
- Collision at 23:40, foundering at about 02:20. The break happened at the surface between funnels 3 and 4.
- Double bottom about 1.6 m deep

> The encyclopedia-titanica pages return HTTP 403 to automated fetching. During the data phase we will digitise bulkhead heights, frame positions and deck heights by hand from your references, or from page text and images you paste in. Blueprint images will **not** be redistributed with the game; they are used only as modelling reference.

---

## 5. Physics design in detail

### 5.1 Hydrostatics (the foundation of everything)
- For each submerged hull panel: F = −ρ·g·depth·n·A, with depth taken from the **wave surface** rather than a flat sea. Sum force and torque.
- Clip panels at the waterline (the triangle-clipping method from the well-known Kerner "water interaction" approach), so partly submerged panels are handled correctly.
- Breached compartments lose their buoyancy because the floodwater is counted as added weight. This "added weight" method is standard in damage stability.
- **Validation tests:** an intact ship at 52,310 t must float at about 10.5 m draft, level. Metacentric height should land in the historically estimated range (about 0.6–0.9 m).

### 5.2 Flooding network
- Each compartment, and its subdivisions by deck, is a node. It stores its volume-by-height curve (precomputed from the hull), water volume, air pressure (optional, for trapped air) and permeability.
- Edges carry flow: hull breaches (sea ↔ compartment), bulkhead overtopping, doors, hatches, stairwells, ventilation and portholes.
- Flow uses the orifice equation with the discharge coefficient Cd ≈ 0.6, and the levels in each compartment are recalculated after every step.
- Because the water surface stays level in the world while the ship tilts, it moves inside each compartment as she heels and trims. This produces the free-surface effect, and with it capsizing, naturally.
- Pumps and drains are sinks with real capacities. Titanic's pumping capacity was a few hundred tons/hour per pump, which is tiny compared with the inflow.

### 5.3 Hull girder and breakup (the canonical sinking)
- 1D beam split into about 60–100 sections along the length.
- Load: weight w(x) (including floodwater) minus buoyancy b(x), then integrate to get shear V(x) and bending moment M(x).
- Stress at the top (σ = M·y/I) and bottom of each section, compared with the yield and ultimate strength of mild steel and rivet seams. Damage accumulates once stress passes yield.
- **Breakup sequence:** the bow floods and sinks, the stern lifts and hogging stress peaks near the aft expansion joint. The deck and shell then tear from the top down while **the double bottom holds as a hinge**. In Rapier this hinge is a revolute joint with a breaking strength; the joint's limit is the double bottom's ultimate moment. The bow then pulls the stern down until the double bottom fails and the stern settles back, floods, rises vertically and sinks.
- Results are **emergent**, not scripted. A different flooding pattern gives a different break point, or no break at all.
- **As built:**
  - Overload first bends the hull for good (plastic), then a crack runs through the section, tearing plating, and she breaks at the crack.
  - Outside loads (the Pull tool's ropes) enter the same load balance.
  - Working the steel back and forth past yield fatigues it (low-cycle fatigue) until it cracks through.
  - The tools can cut or wrench her apart anywhere: any number of times, up to 24 pieces of at least 6 m.
  - Each piece floats, floods and sinks on its own, and stays hinged to its neighbour until the double bottom tears.

### 5.4 Local damage and deformation
- The hull plating mesh is divided into **damage cells**, roughly one per plate (about 1.8 × 9 m, like the real plates).
- An impact's energy, contact normal and area decide whether it leaves an elastic dent (none), a plastic dent (vertices move and stay moved), a rivet seam opening (a narrow slit, the real iceberg failure mode), or a tear or hole.
- Breach area feeds straight into the flooding network as an orifice on the compartment behind that cell.
- Visuals: GPU vertex displacement from a damage texture, plus normal-map wrinkles, scraped paint and rust, and tear geometry cut with a CSG library (`three-bvh-csg`) for large holes.

### 5.5 Collisions
- Rapier contacts give the impulse and contact point. We convert the impulse into energy absorbed by the damage cells, using a Minorsky-style collision energy relation, a standard ship-collision method.
- Icebergs are heavy, mostly submerged rigid bodies with a hidden underwater spur. That spur is how a glancing blow causes damage below the waterline.
- Grounding on the seabed is supported. The Titanic site sits at about 3,800 m depth, and we can model the impact when the wreck sections hit the bottom.

### 5.6 Propulsion and handling
- Boilers produce steam pressure, which drives the engines; engine telegraph orders give propeller RPM, which gives thrust.
- **Three propellers, modelled the way Titanic's actually worked:**
  - **Port and starboard wing propellers:** each is driven by its own 4-cylinder triple-expansion reciprocating engine and works **both ahead and astern**. Each has its own telegraph, so they can be ordered separately (for example port ahead and starboard astern to pivot).
  - **Centre propeller:** driven by the low-pressure turbine, which runs on exhaust steam from the reciprocating engines. It works **ahead only**. When either wing engine goes astern, the turbine is cut out and the centre propeller stops (it windmills or stays still), so astern thrust comes from the wing propellers alone.
  - The centre propeller sits directly ahead of the rudder. When it stops, the rudder gets much less water flow and steers worse. This historical effect matters for the iceberg manoeuvre and comes out of the physics naturally.
- Propeller thrust and torque come from open-water propeller curves using the real propeller count, diameters and RPM ranges. Wing engine RPM lags behind telegraph orders because the engineers have to respond and the engines need time to change speed.
- The rudder is modelled as a lift and drag foil, which gives a realistic turning circle and the slow response of a 52,000-ton ship.
- Flooded boiler rooms lose steam, and lost power causes the lights to fail.

---

## 6. Sandbox tools

| Tool | Mechanic |
|---|---|
| **Hammer** | Raycast hit with chosen energy; dents plating, can pop rivets, tears bulkheads it reaches (water flows through). On a funnel or mast it batters it off. |
| **Slicer** | Cuts continuously as you drag, wherever the blade goes: a slit in the shell (across bulkheads too), a cut across the deck, or through a funnel or mast. Cut a section right through and it parts at once. |
| **Explosion** | Charge size in kg TNT; deforms and holes every cell in range, tears bulkheads, blows the deck open from above, throws funnels and masts off. Underwater blasts add a bubble-pulse load. Smoke is kept cheap. |
| **Ice rub** | Drag a virtual iceberg spur along the hull; it opens rivet seams along the path, reproducing the 1912 damage. |
| **Flood** | Add water to any compartment at a chosen rate. |
| **Drain** | Remove water at a chosen rate (a "magic pump"). |
| **Pull** | Pliers on a winch: grab any piece of hull, a funnel or a mast. The rope bends the hull (it yields, stays bent, fatigues if worked up and down, then snaps), wrenches weakened sections apart, lifts sliced pieces out, and tears funnels and masts off. The grip clamps (it can be set to rip plating out instead). |
| **Extras** | Open/close watertight doors and portholes, move or add weights, and toggle the cutaway / X-ray view of compartments. |

Every tool goes through the same physics: tools only create damage cells, breaches, forces or water volume, and the simulation does the rest.

---

## 7. World, driving and environment

- **Map:** a large open-ocean region using a floating origin. Presets include the North Atlantic 1912 route (Southampton → Cherbourg → Queenstown → New York, simplified), the iceberg field at 41°46'N 50°14'W, and a free sandbox.
- **Seabed:** low-detail bathymetry, so the wreck can settle at the real depth.
- **Controls:** engine telegraph (Full Ahead → Full Astern per engine), wheel, bridge view, free camera, chase camera and underwater camera.
- **Variables:** date and time (sun, moon, stars), sea state, wind speed and direction, swell, fog density, precipitation, water and air temperature (cosmetic, later used for survival), ice density, time-scale and physics quality.
- **Obstacles:** icebergs and growlers (procedural, sizes chosen by the user), NPC ships with simple AI and their own hydrodynamics (collisions work both ways), naval mines, and torpedoes (with launch tool and wake).
- **Loading imbalance:** shift cargo, coal and water ballast to create a list or capsize.

---

## 7a. Bridge UI and controls

The UI should feel like standing on Titanic's bridge, not like a game menu.

- **On-screen bridge instruments:**
  - **Engine order telegraphs:** brass dials, one for each wing engine, with the period order markings (Full / Half / Slow / Dead Slow Ahead, Stop, Stand By, and the Astern positions). Drag the handle to ring an order. The engine-room reply pointer then follows with a realistic delay, together with the telegraph bell sound.
  - **Ship's wheel:** a spoked wheel you turn with the mouse, with a rudder angle indicator.
  - **Steering option:** 1912 tiller orders ("hard a-starboard" means the bow turns to port) or modern helm orders. Modern helm orders are the default, so nobody gets confused.
  - **Standard instruments:** compass/binnacle, clinometer showing heel, and the watertight door indicator panel with its close-all switch.
- **Keyboard mode:** hide the bridge instruments and steer with keys. W/S step the telegraphs up and down, A/D turn the wheel, and modifier keys address each wing engine separately. The key bindings can be changed.
- **Metrics panel, can be shown or hidden:**
  - Speed (knots), heading, rudder angle, RPM for each propeller
  - Draft fore and aft, heel, trim and GM
  - Water volume and rate in each compartment, shown on a cutaway diagram
  - Hull girder bending moment and stress graph along the ship
  - Time since damage and estimated time until foundering
- Every UI layer can be toggled on its own, including a clean screenshot or cinematic mode with no UI at all.

## 7b. Sound, propeller wash and smoke

- **Steam engine sound:**
  - The sound is made in code with the Web Audio API and follows each engine's RPM: the piston rhythm of the reciprocating engines and the whine of the turbine. This avoids a recording that loops audibly.
  - Each sound comes from its real position in the engine rooms and around the stern. It fades realistically with distance, so it is **only audible when the camera is close enough**: near the stern, low and close to the water, or underwater by the propellers.
  - When the camera is underwater, sound is muffled and propeller cavitation becomes audible.
- **Every sound comes from the simulation.** Sounds are triggered by physics events and their loudness comes from physical quantities, never from scripts. Each is a 3D sound placed in the world. It fades with distance, takes a short delay over long distances (sound travels at about 343 m/s in air), and is muffled underwater or behind the hull.
- **Water:**
  - The hull meeting waves, with loudness following the hull's speed through the water and the sea state. This includes the bow wave hiss and waves slapping against the side.
  - Inrush at each breach, with volume and pitch following the flow rate through that opening. A small leak trickles, a gash roars.
  - Water cascading over bulkhead tops and down stairwells. Each flooding compartment sounds hollow, echoing differently depending on how full it is.
  - Air escaping and bursting out of the hull as compartments flood. Spray and splashes from debris, funnels falling and lifeboats.
  - Rain on the decks and the sea, wind that rises with weather strength, underwater ambience, and bubbles as the ship goes down.
- **Collisions and structure:**
  - Impact sound depends on the materials and how hard they hit: steel on ice (grinding and scraping, as in 1912), steel on steel (ramming), and hitting the seabed.
  - Scraping that lasts as long as the contact and follows the sliding speed.
  - Rivets popping and plates buckling, triggered by damage-cell events.
  - The hull groaning and creaking as bending stress builds, rising to the tearing roar of the breakup.
  - Explosions and torpedo hits with a low rumble that carries well underwater.
  - Things breaking loose: funnels, boilers, crockery and furniture.
- **Horns and whistles:**
  - **Titanic's steam whistles:** a three-tone chime whistle with a deep chord, mounted on the funnels. Funnel numbers and pitch are to be confirmed from sources under the research rule. Blow them by key or from the bridge whistle lanyard. Holding gives a long blast. Steam from the whistle is visible while it sounds.
  - **NPC ship horns:** each ship type and era has its own sound: period steam whistles, diaphragm horns and modern air horns. Size sets pitch, so larger ships sound deeper.
  - NPC ships sound real signals. In fog they give a long blast every 2 minutes. When manoeuvring they give the standard turning signals (1 short blast = turning to starboard, 2 short = turning to port, 3 short = going astern). They also give warning blasts as a collision becomes likely.
  - Echoes come back from icebergs and nearby ships.
- **Ship systems:** funnel steam venting (the loud roar of boilers blowing off steam, as heard after the 1912 collision), telegraph bells, the watertight door alarm bells and doors closing, electrical hum and lights failing, and lifeboat davits and winches.
- **Mixing:** an audio priority system limits how many sounds play at once (around 32 to 48), so the loudest and closest sounds always win. Loudness follows physical levels, with an automatic limiter so explosions don't clip.
- **Propeller wash:**
  - Each turning propeller spins up a stream of white churned water. Its strength follows that propeller's RPM and direction: no wash from the centre propeller when it is stopped, and reversed wash when the wing propellers go astern.
  - The white water combines several effects: foam painted into the ocean foam texture, bubble particles under the surface, and a wake trail behind the ship that slowly fades.
- **Funnel smoke:**
  - Funnels 1–3 give smoke whose density follows boiler firing and steam demand.
  - **Funnel 4 gives no smoke.** It was a dummy funnel used for ventilation.
  - Smoke dies away as flooded boiler rooms are lost.

## 7c. Settings menu

Settings are saved in the browser (localStorage) and can be changed during play from a pause or settings screen.

- **Audio:**
  - Master volume, plus a separate slider for each sound group: engines and machinery, water, collisions and structure, horns and whistles, weather and ambience, people, and UI.
  - Mute when the tab is in the background, audio quality and voice count, and a toggle for the underwater muffling effect.
- **Graphics:**
  - Quality presets (Low, Medium, High, Ultra) plus individual settings: ocean resolution, view distance, shadows, reflections, particles, foam and wash detail, anti-aliasing, resolution scale and a frame-rate cap.
  - Renderer choice: WebGPU, or WebGL2 forced.
- **Physics:**
  - Simulation quality: hull panel count, flooding substeps and girder sections.
  - Default time-scale.
  - Realism sliders: steel and rivet strength, how much the watertight doors leak, and the pumps' capacity.
  - "Historical" preset that resets all of them to the 1912 values.
- **Controls:**
  - Remap keys; mouse sensitivity; invert axes.
  - Helm order style (modern or 1912 tiller orders).
  - Telegraph response delay (realistic or instant).
- **Interface:**
  - Show or hide each part: the bridge instruments, metrics panel, tool bar and compass.
  - UI scale, units (metric or imperial; speed in knots, km/h or mph) and number of decimal places.
- **Accessibility:**
  - Subtitles for important sounds (for example "[Rivets popping — starboard bow]").
  - Colour-blind safe palettes for the stress and flooding views.
  - Reduce camera shake.
- **Camera:** field of view, motion smoothing, and camera height and distance limits.

Every setting has a "reset to default" option.

## 8. Ways the ship can sink (all emergent)

1. **Progressive bow flooding**: the 1912 sinking, with water overtopping bulkheads one by one.
2. **Hogging breakup**: the break between funnels 3 and 4, with the double bottom hinge.
3. **Capsize**: off-centre flooding or weight, low GM, free-surface effect.
4. **Rapid foundering**: massive breach from an explosion or torpedo.
5. **Sagging break**: ship supported at both ends by waves, with weight in the middle.
6. **Stern-first sinking**: aft damage.
7. **Collision**: ramming by an NPC ship, or ramming one.
8. **Downflooding**: open portholes or hatches submerged by heel.

---

## 9. Performance budget (target: 60 fps on a mid-range GPU)

| System | Budget |
|---|---|
| Hydrostatics (~3k panels) | ~1.5 ms (worker thread) |
| Flooding (~60 nodes, ~200 edges) | <0.5 ms (worker) |
| Hull girder (100 sections) | <0.2 ms |
| Rapier (ship pieces + obstacles) | ~1–2 ms |
| Ocean FFT (256² GPU) | ~1 ms GPU |
| Rendering (LOD hull, instanced rivets/portholes) | remainder |

Measured (S2): one full physics step (flooding, pressure integration, girder, Rapier) is ≈ 2.4 ms in the worker; the main thread spends ≈ 0.13 ms per frame on physics. One step is 0.25 s of sim time at most, so one core tops out near 100× real time.

Measured (rendering pass after S1, High preset, 1608×960 at 1.17× on the dev machine): the frame is **fill-rate bound**: render scale 1.17 → 0.6 takes it from ≈106 to ≈181 fps. CPU per frame ≈ 3.9 ms (draw submission ≈ 3.5 ms). Per-feature GPU cost: ocean pixel shader ≈ 2.5 ms (≈ 1.1 ms after sharing the hull-frame lookup between foam and mask), planar reflections ≈ 0.7 ms, sun shadows ≈ 0.4 ms, post-processing ≈ 0.4–1 ms, ship ≈ 0.8 ms. Hence **dynamic resolution** (`render/AdaptiveResolution.ts`, on by default, target 60 fps, floor 60 %), which holds the frame rate on any GPU by trading pixels, and post-processing tiers per preset (`render/PostFX.ts`).

How we stay within budget: LOD on all geometry, instancing for repeated parts (portholes, lifeboats, railings), mesh shaders unavailable on web, so detail comes from normal maps; the quality settings scale panel count and ocean resolution.

---

## 10. Asset pipeline for the full-size Titanic approximation

1. **Phase A (procedural):** generate the hull from the table of offsets. The physics and the hull geometry are then identical, giving exact hydrostatics from day one.
2. **Phase B (procedural superstructure):** generated in code from deck-plan measurements, so no Blender work is needed. Parametric builders cover the deckhouses, funnels (with the dummy 4th funnel), masts, lifeboats and davits, well decks, the bridge, railings and windows. Everything is stored in metres, with the origin at the aft perpendicular and keel. Repeated parts (portholes, railings, windows) are instanced, so drawing them stays cheap.
3. **Phase C (interior):** low-detail interior volumes for every compartment, used for the cutaway view and interior water. Key spaces such as boiler rooms, the Grand Staircase and the engine rooms get more detail later. This is the base for the walkable interior (M10).
4. Textures: Olympic-class livery (black hull, red antifouling, white superstructure, buff funnels with black tops).

---

## 11. Milestones

| # | Milestone | Done when |
|---|---|---|
| **M0** | Project scaffold | Vite + TS + Three WebGPU + Rapier + worker + Tweakpane; ocean plane and sky; `npm run dev` works |
| **M1** | Floating hull | Hull from offsets, exact hydrostatics on waves, validated draft/trim/GM tests |
| **M2** | Compartments & flooding | Bulkheads A–P, flood/drain tools, cutaway view, the 1912 damage scenario reaches the correct bow-down attitude |
| **M3** | Driving & environment | Engines, rudder, telegraph, cameras, weather/time panel (FFT ocean moved to M7) |
| **M4** | Damage system | Damage cells, hammer/slicer/explosion/ice/pull tools, deformation visuals, breaches drive flooding |
| **M5** | Collisions & obstacles | Icebergs, NPC ships, mines, torpedoes, Minorsky collision damage |
| **M6** | Hull girder & breakup | Bending moment model, progressive fracture, double-bottom hinge joint, stern settling and sinking |
| **M7** | Full visual model & sound | Procedural superstructure in full detail, interior volumes, ship lights and lights failing, GPU FFT ocean, underwater rendering, refined smoke/wash/engine sounds (first versions in M3) |
| **M8** | Polish & replay | Scenario presets, **save/load and sharing of scenarios**, **recording sinkings and scrubbing the replay timeline**, quality settings |
| **M9** | Passengers & lifeboats | Agents with schedules, evacuation behaviour and crowd flow on stairs and corridors. Lifeboats are lowered from the davits and float. Survival depends on water temperature and time. Stated capacity is 20 lifeboats for 1,178 people. |
| **M10** | Walkable interior | First-person mode on decks and in interior spaces. Floodwater rises in the room around you, the floor tilts, and lights fail. |
| ~~**M11**~~ | ~~Ship library~~ | **Dropped** (decision 10): the Titanic is the only ship. |

### Re-plan after M4: the ship first

Decision (after M4): only the Titanic itself is worked on until it is right. The work is the ship's physics and its design, kept cheap to run. Everything about the world around the ship waits.

| # | Focus | Done when |
|---|---|---|
| **S1** | Exterior model | Hull profile with well decks, counter stern and flare. Superstructure, funnels, masts, lifeboats and fittings built from researched data. Portholes and windows drawn in shaders, not geometry. One draw call per material. |
| **S2** | Hull girder & breakup (old M6) | Bending moment from weight and buoyancy, progressive fracture, double-bottom hinge, stern settles and sinks. |
| **S3** | Ship detail pass (ship parts of old M7) | Lights and their failure, interior volumes visible through damage, refined smoke and wash. |
| **S4** | Ship-side collision response (part of old M5) | Minorsky collision energy into the damage model; grounding and the iceberg contact as a damage source. |
| **Perf** | Every step | Frame time measured before and after each step. Physics stays inside its budget. |

Deferred until the ship is finished: torpedoes, the FFT ocean, replay/save, passengers and lifeboat launching, the walkable interior. Other ships are dropped (decision 10).

#### S1 — Exterior model (done for now; a higher-fidelity model is on the later list)

Built so far:
- **Data:** `ship/titanic/exterior.ts`, every value tagged [P] primary / [S] secondary / [E] estimate.
  - Deck heights from the 1912 BOT deck table: C 19.84, B 22.58, A 25.32, boat 28.2 m.
  - Island and well lengths: forecastle 125 ft, wells ≈50 ft, bridge deck 550 ft, poop ≈105 ft.
  - Funnels: 24 ft 6 in × 19 ft, 1-in-6 rake, tops ≈164 ft.
  - Lifeboats: 14 × 30 ft and 2 cutters.
  - Masts are scaled from a 1912 photograph (≈71 m).
- **Profile (`ship/HullProfile.ts`):**
  - The black shell runs to B-deck level from stem to stern; the wells have full-height bulwarks.
  - The 550 ft B-deck house is white and flush with the side, up to A deck.
  - Sheer is +9.5 ft forward and +3 ft aft.
- **Hull shader:**
  - Red boot-top, matte black topsides, gilt line, white B-deck band.
  - Six rows of portholes/windows and plating seams, all drawn in the shader. Windows light up at night.
- **Exterior (`render/ship/ExteriorBuilder.ts`):**
  - Planked decks following the sheer; well-deck bulkheads.
  - A-deck promenade with the forward screen; boat-deck slab; nine deckhouses with the staircase domes.
  - Bridge wings; elliptical raked funnels with steam pipes.
  - Masts with crow's nest; lifeboats in davits.
  - Cowl ventilators, cranes, anchor gear, docking bridge.
  - Railings drawn in the shader; one line batch for rigging (funnel guys, shrouds, stays, four-wire aerial).
- **Cost:** 12 draw calls and ≈17k triangles for the whole exterior.
- **Ocean:** the displacement moved to the GPU, with the same Airy sum as the physics. CPU ocean cost went from 1.4–3.4 ms to <0.1 ms per frame.

Measured off the user's scale profile elevation (Michael Brady / oceanlinerdesigns, ≈7 px/m; tagged [D]):
- Funnel centres 182.7 / 147.3 / 111.9 / 76.5 m (≈35.4 m apart); rake ≈8° (7–8.6° measured).
- Masts at 221.4 m and 42 m, tops ≈71.5 m.
- Lifeboats 190 (cutter), 180, 170, 160 m forward and 92, 82, 72.5, 61 m aft.
- Officers' house clears funnel 1; aft staircase dome between funnels 3 and 4; compass platform at 131 m; docking bridge at 1.5 m.
- Cranes: 4 pairs (from the bow photographs).
- Heights checked against the drawing to within ≈1 m: funnel top 50 m, boat deck 28.2 m, black top 22.6 m.

Next (needs the H&W profile, deck-plan and rigging-plan blueprints in this folder, e.g. `reference/`):
- Scale the [E] positions (funnels, houses, boats, vents, masts) off the plans.
- Irregular B-deck window pattern, and the A-deck screen window count.
- Name and port of registry on the bow and stern.

### Progress log

**M0 and M1 are done.**

Verified results:

| Check | Result |
|---|---|
| Box barge: buoyancy and heeled righting arm vs the wall-sided formula at 5°, 10° and 15° | Exact |
| Fitted Titanic hull displacement at 10.54 m | Matches 52,310 long tons (form within 0.5%; mesh agrees with form within 1%) |
| Equilibrium draft | 10.54 m, level trim |
| GM | 0.76 m (target) |
| Heel from 500 t placed 10 m off-centre | 6.95° simulated vs 7.05° analytic |
| Weight placed high (GM −4 m) | Ship lolls to about 48° and can flop to the other side |
| Roll decay | Swings shrink (10° → 6° per half-cycle); no numerical energy gain |
| CPU cost | ~2 ms per physics step, ~3 ms ocean, ~1.5 ms render submit; about 175 fps with the pane in view |

Deviations from the original M0/M1 scope:
- The physics ran on the main thread at first. It moved to a Web Worker in S2 (see below).
- No floating origin yet. It is needed once the ship drives long distances (done in M3).
- The hull is a **fitted parametric form** tuned to the published dimensions and displacement, not yet digitised from the real lines plan. Positions marked "estimate" in `particulars.ts` are placeholders to research.
- Roll damping coefficients are estimates and still need calibrating.

**M2 is done.**

The subdivision data comes from the 1912 British inquiry table. Its 16 compartment lengths add up to exactly 850 ft (the length between perpendiculars). Bulkhead A reaches C deck, B and K–P reach D deck, and C–J reach E deck. Bulkhead D lands at 193 ft from the stem, against the 192 ft given by Encyclopedia Titanica.

| Check | Result |
|---|---|
| Flooding network | Breach inflow matches Torricelli exactly; open doors equalise levels; water spills over bulkhead tops; closed doors hold; water is conserved to 1e-3 m³ |
| Free-surface solver | Matches exact hull-form volumes within 3% (upright); water runs to the low side when heeled |
| 1912 scenario (`npm run scenario`) | Foundered **2 h 39 m** after impact (historical 2 h 40 m); boiler room 6 at 15.1 ft after 10 min (Wilding: ~14 ft). Both were calibration targets for how the damage area is split between compartments. Not tuned: flooding order, boiler room 4 taking water ~01:30, ~4° bow-down trim at 02:00, then a rapid final plunge. |
| Browser | Live physics reproduces the headless run; 60× time scale reaches 59.9× with rendering on |

Deviations and open items for M2:
- **Model simplifications:**
  - Each compartment is a single column of water. Water above the bulkhead deck crosses to the next compartment over a weir 35% as wide as the deck. Deck-by-deck spaces and trapped air are not modelled yet.
  - The damage areas are calibrated, so their total of 8.1 sq ft differs from Wilding's 12 sq ft.
  - The E, F and G deck heights are estimates.
- **Not built yet:**
  - Flooding sounds move to M3, where the audio engine is built.
  - The ship founders intact. The breakup came in S2.
  - There is no seabed yet. It came in S2, with grounding damage.

Notes:
- The bridge UI (§7a) and keyboard controls are built in **M3**. The metrics panel grows with each milestone.
- The **settings menu (§7c)** and the audio engine with volume sliders arrive in **M3**. Each later milestone adds its sounds as it adds the systems that make them:
  - M2: flooding sounds
  - M3: hull and wave sounds, ship whistles
  - M4: damage sounds
  - M5: collision sounds and NPC horns and signals
  - M6: groaning and breakup sounds
- Each milestone ends in something you can run and play with in the browser.

**M3 is done.**

Propulsion and handling are built from Samuel Halpern's analyses on titanicology.com: "Speed and Revolutions" and "She Turned Two Points in 37 Seconds". The second uses Wilding's Olympic trials data.

- **Engines:** two reciprocating engines driven by eleven-order J. W. Ray telegraphs.
  - The engine room answers 4 s after the bell.
  - The rpm ramps at 2.5 rpm/s, with a 12 s pause at zero to reverse the valve gear.
  - Boiler power drops as the boiler rooms flood.
- **Turbine:** runs at 2.22 × the reciprocating rpm. It engages only at Half Ahead or above with both engines ahead, so the centre screw never turns astern.
- **Screws:** wings are 3 blades, 23.5 ft diameter, 35 ft pitch; the centre is 3 blades, 17 ft, 14.5 ft pitch.
- **Rudder:** 402 sq ft, 40° hard over. It sits in the centre screw's slipstream, so it loses grip when the turbine stops.
- **Hull:** Clarke (1983) linear sway/yaw derivatives plus a nonlinear cross-flow term; windage on hull, superstructure and funnels.

| Check (`npm run scenario`) | Simulated | Reference |
|---|---|---|
| Full Ahead, 75 rpm | 21.97 kn | 22.15 kn |
| Half Ahead, 50 rpm | 15.2 kn | 15.7 kn |
| Hard over from ~22 kn: heading change 37 s after the order | 21.3° | 22.5° (two points) |
| Advance at 37 s | 1,345 ft | ≈ 1,300 ft |
| Tactical diameter | 1,215 m (3,986 ft) | ≈ 3,850 ft |
| Speed in the steady turn | 16.3 kn | ≈ 17.4 kn |
| Heel in the turn | inward first, then 3.8° outward (5.9° peak) | ≈ 6° outward |
| 1912 sinking (re-run after the new hydrodynamics) | 2 h 39 m | 2 h 40 m |

Built in M3:
- **Bridge UI:** two Ray telegraphs (bridge handle plus engine-room reply pointer, gongs), the wheel (drag it; 4 turns lock to lock), a helm indicator showing ordered vs actual rudder, compass card, clinometer, revolution counters, speed log, steam and the watertight-door switch.
  - Helm orders can be shown in modern rudder sense or as the 1912 tiller orders ("hard a-starboard" = bow to port).
- **Keyboard:** W/S both telegraphs, R/F port, T/G starboard, A/D wheel (hold), C midships, B whistle (hold), V camera, U bridge, M metrics, Y watertight doors, X cutaway, H hide all, Space pause, Esc settings. Every key can be remapped.
- **Metrics HUD:** ship's time, speed, heading, latitude/longitude, heel, trim, drafts, floodwater, inflow, GM, sea and wind. Units are selectable.
- **Cameras:** orbit, chase, bridge (look around by dragging) and free.
- **Floating origin:** rebases every 5 km. The wave phases absorb the shift, so the sea surface is continuous (checked to 1e-12 m).
- **Weather:** wind (with an optional fully-developed sea from the wind), cloud cover, rain streaks and a star field that fades in after dusk. A "1912 night" preset: moonless, flat calm, clear.
- **Audio (Web Audio, all synthesised):**
  - Engines: four-crank exhaust beats at rpm, turbine whine, screw thrum. Steep fall-off plus an attention boost when the camera looks at the source, so you hear the machinery near the stern and casings.
  - Water: bow wave and hull wash ∝ speed; breach roar ∝ √inflow; cascades over bulkheads.
  - Ambience: sea, wind gusts, rain.
  - Triple-chime whistle with speed-of-sound delay and visible steam; telegraph gongs.
  - Collision and ice-scrape API (used from M4/M5); NPC horn API with COLREG sound signals (used in M5).
  - Underwater low-pass; subtitles; a limiter on the master bus.
- **Effects:** white churn from each turning screw ∝ rpm (forward along the hull when going astern), bow-wave foam, a long fading wake, smoke from funnels 1–3 only (∝ firing and remaining boiler power, carried by the true wind), whistle steam. Particles dim with the light at night.
- **Settings menu (Esc), saved in the browser:** audio per group, graphics preset / resolution / shadows / particles / stars, physics (instant engines, helm-order style, max time scale), key remapping, interface and units, accessibility (subtitles, reduced motion, UI scale), camera FOV and sensitivity.

Deviations and open items for M3:
- **Calibration limits:**
  - The turning circle is ~4% wide and the ship loses ~1 kn more speed in the turn than Wilding's figures.
  - The ship's centre of mass is pushed outward ~120 ft in the first 37 s ("kick"); the trials data doesn't give the transfer at that point, so this is unchecked.
  - Half Ahead is 3% slow. A fixed turbine/reciprocating rpm ratio can't match both speeds exactly.
- **Estimates, not documented:**
  - Engine-room response time, rpm ramp rate and reversing pause.
  - The whistle's pitch: Titanic's three-chime whistles aren't documented; a low A-major chord is used.
  - The turbine's blade count, used for the whine pitch.
- **Sea:** the GPU FFT ocean is deferred to M7. The current spectral ocean is shared exactly by physics and rendering, and its look is adequate. FFT is a visual upgrade that needs a matching CPU sampler for buoyancy, so it belongs with the M7 visual pass.
- **Visual model still placeholder:**
  - The bridge camera sits inside the block wheelhouse. Its view improves with the M7 superstructure.
  - Ship lights at night (portholes, deck lights) are M7; until then the ship is dark on a moonless night.
- **Masts:** the foremast position is still an estimate.

**M4 is done.**

#### M4 — Damage system (done)

Model (`sim/HullDamage.ts`):
- The shell is a grid of plate cells, one per real plate: 30 ft × 6 ft (9.1 × 1.8 m) strakes, 840 cells over both sides.
  - Thickness tapers from 1 in (25.4 mm) amidships to 0.75 in at the ends; sheer and keel strakes are 25% thicker.
  - Each cell knows its compartment.
- **Material:** Titanic's mild steel: yield ≈ 270 MPa, UTS ≈ 431 MPa (NIST NISTIR 6118 metallurgy of recovered plate). Tearing strain falls to 0.10 at −2 °C, below the steel's ductile–brittle transition.
- **Rivets:** hand-driven wrought-iron rivets in the bow and stern fifths, steel hydraulic rivets amidships (Foecke/McCarty, JHU). Seams spring at ε ≈ 0.012 in wrought iron and 0.02 in steel.
- **Energy method:** each impact's energy goes into plastic membrane work E = (2π/3)·σy·t·δ², giving dent depth δ. Strain ε ≈ (2/3)(δ/a)².
  - Past the seam limit, the rivet seams spring open into slits.
  - Past the tear strain, the plate tears and a hole opens.
  - Damage accumulates: repeated blows work-harden and finally break a plate.
- **Leaks:** every opening is a flooding orifice in that cell's compartment at its real height, so damage above the waterline only floods once the ship settles.

Tools (left toolbar, keys 0–7, options panel for each):

| Tool | What it does |
|---|---|
| Hammer | Impacts of set energy and radius; held, it strikes 3 times a second. Dents, then sprung seams, then a tear. |
| Slicer | Drag a cut along the hull: a slit of set width, through any plate. |
| Explosion | Contact or standoff charge. Hole radius ∝ W^⅓ and is larger underwater (water tamping), with a dent ring, an impulse on the ship, a flash, fire, spray/smoke and sound. |
| Ice | Drag along the hull. Rubbing energy per metre springs seams with no large holes, the 1912 failure mode. |
| Flood / Drain | Click a compartment to start or stop a water source or a pump. |
| Pull | Attaches a rope to the hull and drags it toward the cursor. The rope colours with strain and tears the plate out at σu·t·π·d. |

| Check | Result | Reference |
|---|---|---|
| Ice rub, 76 m along the starboard bow at 1.65e5 J/m | 0.77 m² of sprung seams over 6 compartments, no holes | ≈ 12 ft² (1.1 m²) total opening over the first six compartments (Wilding, Hackett & Bedford) |
| 200 kg TNT contact, underwater | 6.4 m hole, 32 m² leak | WWI torpedo/mine holes typically 5–10 m |
| Standoff charge | smaller hole than at contact | — |
| Tests | 28/28 | — |

Visuals (`render/HullDamageView.ts`):
- A 2048×512 damage texture, one half per side:
  - R: hole (alpha-tested, with a torn-steel rim).
  - G: scorch and rust weeping.
  - B: scraped paint.
  - A: open seams.
- Dents move the hull mesh vertices inward (mesh resolution raised to 360 × 56).
- Through a hole you see the unpainted inside of the shell and the water inside.

Deviations and open items for M4:
- Dents are drawn on the shell mesh only, without separate frames or plate edges. Plates fold realistically only when the M6 girder model adds structure.
- The ice energy per metre is calibrated to the total opening, not derived from iceberg mass and closing speed. That comes with the M5 collision model (Minorsky).
- Damage above the waterline isn't yet structural (no loss of girder strength); that's M6.
- Effects (fire, smoke) pause with the simulation.
- On the black topsides, small holes and dents are subtle in daylight. The M7 lighting pass will help.

#### S2 — Hull girder, breakup, seabed, worker (done)

Hull girder (`sim/HullGirder.ts`), checked by `HullGirder.test.ts`:
- 64 stations. The weight curve is 70% section area plus 30% uniform, tilted to the LCG; the solver adds buoyancy per station.
- Shear, bending moment (+ = hogging), deck and keel stress σ = M/Z, utilisation against ultimate strength, and elastic deflection.
- Section moduli are estimates: Z deck 21 m³, keel 27 m³, I 230 m⁴, mild steel 235 MPa yield. Ultimate strength is 1.0 × yield in hogging and 0.85 × in sagging, calibrated so the 1912 run fails near 02:15.
- Holes, deep dents and sprung seams lower the strength of their section, weighted by distance from the neutral axis.
- Intact still-water check: peak utilisation 25% in hogging (deck 73 MPa) at x = 116 m, with 6 cm deflection.

Breakup (`ship/ShipPhysics.ts`):
1. **Hinge:** the girder fails at the nearest watertight bulkhead (between 20% and 80% of the length) once utilisation stays ≥ 1. Bow and stern become two Rapier bodies joined at the keel (hogging) or deck (sagging). The torn section's plastic resisting moment fades as it opens.
2. **Upper hull torn** at 16°: compartments within 30 m of the fracture are opened up, as on the wreck's stern section.
3. **Double bottom parts:** it holds the halves while the sinking bow drags the stern's broken end down and levers it up. It tears progressively (∫ pull / 240 MN dt > 20 s), or at once when it folds to 70° or the pull exceeds 240 MN.
- Masses, LCG and inertia of each piece come from the weight curve. Floodwater and user weights follow their piece. Wind, propellers and the rudder act on the piece that carries them.

| Check (`npm run scenario`) | Result | Reference |
|---|---|---|
| Hull fails | 02:15 in hogging at bulkhead J (x = 113.4 m), trim 12.3° | break between funnels 3 and 4, ≈ 02:18 |
| Upper hull torn | 02:15, trim 17.7° | — |
| Stern levered up before the bottom parts | 85° | survivors: stern rose steeply, near vertical |
| Foundered (all pieces under for 20 s) | 02:18 | 02:20 |

Sinking behaviour:
- Quadratic drag for a ship moving through the water bluff-side first: the pieces sink at about 7–8 m/s, no more than about 12 m/s even end-down: drag of the open, torn wreck in every direction, and added mass (the water a sunken piece carries with it) so that it gathers and sheds speed heavily.
- Steam pressure decays as boiler fires go out (τ ≈ 15 min, faster once broken). The lights follow the dynamo room and steam pressure, flicker, then fail.
- Air and water burst from the surface where deck edges go under, and at each break stage.

Seabed:
- A static Rapier slab under the ship. Depth can be set to 3,800 m (real), 600, 200, 80 or 40 m.
- Strikes are taken from contact impulses (E = J²/2m) and sent into the hull damage model as blows at the contact points.
- A shallower setting never rises through a wreck that is already deeper.
- Tested by `Seabed.test.ts`: the hull settles at 40 m, is damaged by the strike, and isn't flung up when the depth changes under it.

Rendering:
- The hull bends in the vertex shader (deflection texture, with a "Show bending ×" slider). The stern piece is a clone of the ship clipped at the fracture.
- Interior: decks and double-plate bulkheads. The ocean is masked out inside both hull pieces, so no open box of sea shows inside.
- Floodwater is always drawn inside the compartments.

Camera and UI:
- The camera glides to follow, follows the bow or the stern after the break, and dives underwater and surfaces cleanly (underwater fog and backdrop; the surface look comes back on surfacing).
- Hide/Show helm button; the tools bar docks under the metrics panel; graphics presets up to Ultra, with shadow and ocean detail settings.

Performance:
- **Physics in a Web Worker** (`sim/physics.worker.ts`, `sim/PhysicsHost.ts`, `sim/ShipState.ts`).
  - The main thread keeps a mirror `ShipPhysics` that is never stepped, so all UI code reads it unchanged.
  - Commands (tools, telegraphs, reset…) run on the mirror for instant feedback and in the worker. They are numbered, and older worker states are never applied over them.
  - The sim holds when the page stops sending frames (tab hidden). A worker crash is shown as a message.
  - `?physics=main` (or a worker failure) runs the physics on the main thread within a 12 ms frame budget.
- Per-step cost cut from ≈ 3.9 ms to ≈ 2.4 ms: cached flooding levels, a fast path for wave pressure, no per-triangle allocation.

Tests: 36 unit tests and 3 headless scenarios pass.

Open items and limits for S2:
- The thresholds (section moduli, ultimate strength factors, double-bottom endurance) are calibrated estimates, not derived from the midship section.
- After the break each piece is drawn rigid (no bending shown).
- Speed tops out near 100× real time on one core, whatever the time scale set.
- Only one break is modelled. The wreck's bow and stern don't break again on the seabed.

#### Audit and polish pass (after S2)

A full review of the code against this plan. Typecheck, 39 unit tests and the 3 headless scenarios pass.

Physics:
- **Repair after the break crashed the physics.** "Repair hull & pump out" on a broken ship cleared the piece map, and the next step threw. Now `repairHull()` closes breaches and pumps out, but keeps the fracture (a broken hull stays broken). Covered by `Repair.test.ts`.
- **A wreck resting on the seabed was "struck" every step at high time scales.** The strike energy came from the contact impulse, which includes the static support and grows with dt². It is now capped by the kinetic energy of the fastest contact point going down before the step, and needs at least 0.5 m/s. Covered by `Seabed.test.ts`.
- **Downflooding through the sidelights.** Every row of portholes and windows (C–G decks, B windows) is now a set of openings, in ≈15 m runs per side at its true height with sheer. Each run floods once it is under, so ingress climbs as the bow settles. 0.15% of the port area counts as open or failed [E], and only once the hull is breached (ports were shut at sea).
  - 1912 run: trim holds near 4° to 01:50, then the plunge accelerates; hull fails 02:08, founders 2 h 31 m (was 2 h 39 m without sidelights; historical 2 h 40 m).
  - Speed and turning trials are unchanged.
- Wind now acts on each piece after the break (it all went to the bow before).
- A damage-cell table from the worker could be lost when a newer state replaced it before it was applied; it is now carried forward.

Rendering and effects:
- **Bow wave:** a standing white crest at the stem (∝ speed²), stem spray (∝ speed³), shoulder wash and foam shed outward at ≈⅓ of the ship's speed, which leaves diverging Kelvin lines. It has its own particle pool.
- **Air venting:** every flooding compartment breathes out the air its water displaces, through its deck openings. Above water that is a jet at q / A carrying mist and spray; below water it is a boil on the surface, weaker the deeper it escapes.
- **Cutaway (X) is instant:** pre-built transparent twins of each material are swapped in, and the twins are compiled behind the loading screen. Before, the first switch froze for ≈1.3 s and the hull stayed opaque.
- Cutaway breach markers no longer leak GPU buffers and follow the stern piece after the break.
- The explosion flash fades in real time (it stayed lit while paused). Particles clear on "Reset ship".
- Weather changes no longer turn sun shadows back on after they were switched off, and the shadow map is skipped at night.
- Rain stops when paused and never falls faster than real time.

Camera (`render/CameraRig.ts`):
- OrbitControls and the modes steer a virtual camera; the drawn camera follows it.
- Mode switches blend over 0.9 s.
- The followed point is smoothed with a critically damped spring, which removes render-timing jitter and the jump at the break.
- The sea-surface limit is eased, using a smoothed sea level (no bobbing with each wave).
- Above/below water uses hysteresis, so there is no fog or sky flicker at the waterline.
- The chase heading holds when the hull stands on end.
- Keyboard: arrows and PageUp/PageDown (rebindable), Shift+WASD/QE as alternates, Shift + arrows faster.

UI and audio:
- Esc works with any control focused. Hotkeys work after clicking a checkbox or slider, ignore Ctrl/Alt/Cmd shortcuts, and the game pauses while Settings is open.
- Settings are validated on load: enums, ranges and duplicate keys. Shadow/ocean detail no longer reset on reload. Presets refresh the menu.
- The engine-room answer gong sounds with the helm hidden. Scrolling over a telegraph moves one notch per gesture. Wheel drags can't stick.
- The ship's clock runs with simulated time (sun, sky and stars follow; "Clock runs" toggle). The time scale shows rounded in the HUD.
- The sandbox panel scrolls within the window, with a visible scrollbar. The tool bar folds into columns on short windows.
- The key hint line is now a grouped key guide built from the bindings. It folds to a chip (✕, the chip, or K) and moves beside the tool bar or above the helm. When there is no free space it stays a chip until opened.
- "Click to enable sound" prompt. The "WT doors open" box follows the real doors. Hints show the bound keys.
- One-shot sounds start at their position with the right speed-of-sound delay, and camera jumps no longer sweep the pitch.

Still open from the audit:
- The girder failure filter is per step, not per second. Its time constant runs from 0.17 s at 1× to 2.5 s at 60×. Fixing it shifts the calibrated break time, so it needs a re-calibration run.
- Opening ids can drift between worker and main thread after worker-only openings (seabed or pull tears, the break zone), which can mislabel a later leak on the mirror.
- Per-step allocations in the physics hot path (poses, filters, `concat`), worth removing before raising the speed ceiling.
- A wreck lying on the bottom rocks slightly in roll at the 0.25 s step.
- No sound occlusion behind the hull, and no underwater ambience or bubble sounds yet (§7b).
- NPC ships, icebergs as bodies and Minorsky collision damage are still deferred (S4/M5). Every damage source then feeds the same plate, flooding and sidelight model.

#### Session: post-processing, progressive failure, funnels, environment

- **Graphics.** TSL post-processing (`render/PostFX.ts`):
  - bloom with a threshold relative to exposure, and the sun disc capped before bloom;
  - sun shafts via a quarter-resolution radial blur, and lens glare with a star and ghosts;
  - vignette, and MSAA or FXAA by tier.
- **Dynamic resolution.** `render/AdaptiveResolution.ts` keeps the target frame rate; the frame is fill-bound.
- **Sky, clouds and sun.**
  - Clouds and a visible sun in the sky.
  - The environment map is re-rendered into one render target. This removed a ≈ 310 ms freeze at every relight (the stutter at 60×).
- **Underwater.** A "clear" view (the default) with an ROV light that follows the camera, and the realistic view as an option.
- **Structure.**
  - Seabed support loads enter the hull girder, so a ship touching down in shallow water sags or hogs under her own weight.
  - Progressive failure: plastic bending, then a crack that grows from the deck or keel, tearing plating as it goes, then the break at the crack. This replaces the clean static split.
  - The break is at the stress peak, not snapped to a bulkhead.
  - Ragged torn plating on both pieces (`render/ship/TornEdge.ts`).
- **No freeze at the break.**
  - Clipping stays on, with its planes parked far away.
  - The stern copy is made once and kept hidden.
  - The break variants are compiled behind the loading screen. The worst frame at the break went from ≈ 750 ms to ≈ 34 ms.
- **Camera.** An "Auto" follow mode: it follows the piece still afloat, then the wreck site.
- **Superstructure.**
  - The wheelhouse front is flush against the bridge front.
  - The telegraphs stand beside the wheelhouse and at the wings.
  - The forward B- and A-deck promenade openings are tall openings cut out of the side plating, open toward the bow. At their after ends the plating fills the lower corner in a quarter ellipse, as in the Brady elevation (`GeoBuilder.pierced`).
- **Funnels come down** (`render/FunnelFall.ts`).
  - Each funnel is its own group.
  - It is torn off when:
    - the piece carrying it leans past ≈ 32°;
    - water comes over its base at ≈ 14° trim or list;
    - it is dragged down fast, or crushed deep;
    - the hull breaks near it.
  - It pivots about its base, then moves as a free rigid body, its guy wires snapping.
  - It collides with the decks and sides (a capsule against the hull, with impulses and friction), so it lands on deck or goes over the side, splashes, sinks with drag and lies on the seabed.
  - Smoke and whistle steam stop on fallen funnels.
  - Visual only: ≈ 60 t against 50 000 t. The open casing doesn't flood the boiler room yet.
- **Environment.**
  - Persistent in localStorage: weather, sea, time of day, water clarity, and whether the sea follows the wind.
  - Presets (`world/EnvPresets.ts`): very still, calm, a little wavy, moderate, rough, stormy, hurricane, fog bank, and the night of 1912. Any slider change after a preset makes it "Custom".

#### Session: destruction tools

- **Explosion smoke.** The FPS drop came from fill rate: about 176 smoke sprites growing to about 200 m across. Now:
  - a compact fireball;
  - a smoke column of a few puffs, its growth capped at about 6·W^⅓ m, gone in about 10 s;
  - cheap spark fragments;
  - smaller underwater spray.

  Measured: about 177 fps through a 200 kg blast's aftermath (it was about 5).
- **Bulkheads.**
  - Damage cells are broken at every bulkhead, so no cell straddles two compartments.
  - A blow, cut or blast at a bulkhead floods both sides.
  - It also tears the bulkhead (a "rupture", which works like an always-open door), so water runs between the two compartments.
  - A repair removes the ruptures.
- **The whole hull is breakable.**
  - A slit across the plating severs it however narrow it is (`cutY`, and section cuts at the exact stations).
  - Charges and cuts on the deck take strength from the top flange (`deckHits`).
  - Hull blasts near the deck edge buckle the deck too.
  - Cut her through and she breaks there under her own weight (`ToolBreak.test.ts`).
  - Deck holes and cuts are flooding openings, and are marked on the deck.
- **Parts.**
  - The masts are split out like the funnels. The wireless aerial comes down with either mast.
  - The hammer batters a funnel or mast off (about 4 MJ, more for a mast).
  - The slicer cuts one down the way you drag.
  - A blast throws every part within about 1.3·W^⅓ m away from it.
- **Picking.** The tools pick the deck (a ray march against the deck surface) and the funnels and masts, as well as the hull side.


#### Session: real-time breaks, pliers and drag-slicing

- **No wait between break and flood.** Damage marks the girder strength dirty, so it is recomputed on the next step rather than up to 30 ticks later. A station that tools have cut through by ≥ 85 % (`SEVER_BREAK`) parts at once, at that station (anywhere from 8 % to 92 % of the length), and opens fully straight away. A part-cut section seeds the crack to the depth already cut. Every break starts with its gap as wide as the cut or crack (`HullBreak.sev`, synced to the main thread). The structure torn around a break now opens with the hinge angle from the first moment, instead of all at once at 16°, which is what caused the sudden "finally sinking".
- **Pull tool as pliers.** The rope's force acts on the hull girder as a point load on a free beam (inertia relief, vertical and lateral, `LATERAL_CAPACITY` 1.6). If that plus the sea's bending beats the section, she is wrenched apart there. That check runs before plate tear-out. The grip is a 2.5 m bite (≈ 88 MN at 1 in plate). The winch goes up to 600 MN. Ripping out plating tears out a bigger chunk. Hauling a funnel or mast tears it off once the rope load passes 3 MN × its strength.
- **Slicer cuts as you drag.** It cuts along the shell or the deck, and through funnels and masts, wherever the blade goes.
- **Free camera:** forward flies where you look, so you can dive by looking down.
- **Any number of pieces.** `ShipPhysics.breaks[]` holds every fracture, and `hullBreak` is now a getter for the first. Pieces are ordered bow first. A new break splits whichever piece holds x. The forward part keeps the rigid body and the after part gets a new one. The hinge that joined the old piece's after end is re-made on the new body. `buildPiece` trims each buoyancy hull at the bulkhead of a compartment owned by the neighbour. Limits: up to `MAX_PIECES` 24, and no piece shorter than `MIN_PIECE` 6 m. A clean cut (`sev` ≥ 0.97) also frees the double bottom. Severing and pull-ripping work on pieces too: a piece carries the pull alone, without the sea's bending.
- **Sync.** `brks[]` goes worker to main, and the mirror replays the breaks in order (mend and rebuild on a mismatch).
- **Drawing.** Each piece is a clipped clone of the ship (two planes per copy: fore and after ends; parked at the ship's ends). Meshes wholly outside a piece go to layer 31, so they are neither drawn nor shadowed. Five copies are made and warmed at load (worst frame at a break: ≈ 1 s before, ≈ 47 ms now). Five pieces run at ≈ 63 fps against 133 whole. Interpolation is keyed by rigid-body handle. Tools pick every piece's hull and deck in its own frame. Before this, rays hit the first piece's invisible, clipped-off hull, which is why cutting stopped working after the break. FunnelFall, CutawayView, SinkingFx, the camera follow and the ocean mask take a list of pieces. The ocean masks the 4 longest. Hull foam needs the piece to be at the surface (a sunken piece used to paint its white outline on the sea).
- **Pull tool bends the hull.** The grip clamps by default, so it never tears out (it can be switched off to rip plating). Rope forces are point loads in `HullGirder.update(..., ext)`, balanced by the ship's own inertia and the real buoyancy, so lifting the bow bends her with the weight aft. Past 80 % of capacity the bend stays (plastic). Low-cycle fatigue: `fatigue[k]` adds up plastic working, with reversals counted double and one-way bending a quarter. `FATIGUE_LIFE` is 0.03 1/m. Strength is multiplied by `fatigueFactor`, so waving the bow up and down cracks the steel and she snaps. The winch takes ≈ 2 s to reach full force (`WINCH_RAMP`); no instant jerk. Default force is 100 MN. At ≈ 100 MN on the bow she yields without breaking, and pushing her down snaps her (she is weaker in sagging); at ≈ 110 MN or more a steady lift breaks her. Ropes prise hinged pieces apart (×3 on the double bottom), so sliced pieces come away and can be lifted and set down. Test: `PullBend.test.ts`.
- **Also:** a 400 m (and 1,000 m) seabed. Seabed depth, camera dive and follow settings persist (`titanic-sim.world.v1`). Free camera speed scales with depth (up to 3 km/s, ×4 with Shift).

#### Session: audit, everything cuts, groundwork for fluids and soft bodies

- **Everything comes off.** `render/cut/` (`Carve`, `Fittings`, `Debris`): every boat, davit, rail, ventilator, deckhouse, wire, screw, shaft bossing and the rudder is a part that the slicer, charges, hammer and winch cut, hole or tear off. What comes off falls, lands on the decks or on what still stands there, slides as she lists, floats if it is wood and sinks if it is steel. Losing a screw costs its thrust. "Repair hull" and "Reset ship" put all of it back, the funnels too.
- **Bulkheads hold.** Cutting her in two no longer floods compartments whose bulkheads are whole: sawn through one boiler room, both halves float. A cut that lies on a bulkhead opens both sides of it. Test: `Pieces.test.ts`.
- **Model.** Shaft bossings and screw aperture, bow flare above the waterline, stem bar, bower anchors and centre-anchor hawse, decks and rails round the curved stern, window rows straight. Beam checked: 28.19 m = 92 ft 6 in.
- **Frame rate** (1920 × 1080, High, dynamic resolution off, run back to back on the dev machine): whole 135 → 178 fps, 2 pieces 103 → 160, 5 pieces 72 → 110. Draw calls whole 282 → 119; triangles in 5 pieces 3.06 M → 1.24 M (each piece draws only its own stretch: `render/ship/PieceGeometry.ts`).
  - Never use `DynamicDrawUsage`: the WebGPU renderer then sends the whole buffer again in every pass, changed or not. It took ten charges on deck from 94 to 37 fps. `needsUpdate` with update ranges is enough.
  - Never switch `castShadow` of the sun during play: every lit shader is rebuilt (a freeze of 0.3–0.8 s at each dusk). `shadow.autoUpdate` and `shadow.intensity` do the same for nothing.
  - Soft particles cost what they cover on the screen. Each pool is thinned to `MAX_COVER` screens (`Effects.ts`), the ones left being denser: inside the funnel plume 50 → 162 fps.
  - Picking tests only the hull near the ray: 7 ms → 0.4 ms for each mouse move.
- **1912 run:** founders at 02:15 (history: 02:20; before: 02:11). Trials: 15.18 kn at 50 rpm, 21.96 kn at 75 rpm.

**Ready for the water simulation.** All water drawn without simulating it (wake, bow wave, hull foam, screw wash, spray against the side) goes by one switch, `staticWater.on` in `world/ShipWater.ts`. Keep it on for low settings; a simulated sea turns it off and draws its own. Splashes, smoke, steam and air from flooding spaces are not part of it. Buoyancy reads the sea through one function (`WaveField.height`), which is where simulated heights have to be added. About 5 ms of GPU and 3 ms of CPU a frame are used while she is whole, so at 60 fps there is room for the 0.3–0.5 ms wave grid planned below and a good deal more.

**Ready for soft bodies.** `sim/CrumpleField.ts` holds how far every part of her has been pushed out of shape: a lattice of displacements (76 × 16 × 9 nodes, 4–5 m apart) over the whole ship. Plating, decks, houses, rails, cabins, torn edges, bulkheads and floodwater all read it in one place (`render/ship/ShipBend.ts`), at no measurable cost. What has come off keeps the shape it had then. `damage.crush({ x, y, z, dx, dy, dz, depth, radius })` drives her in at a point, and runs through the physics worker like any other damage. It is used now when she strikes the sea floor. The crushing force (130 MN) is calibrated to the 1912 inquiry's estimate that a head-on ramming at full speed would have crushed 80–100 ft of bow.

**Throw (tool 8) and the wrecking ball.** `render/Thrown.ts`: steel balls of 10 t to 20,000 t.
  - Into the side or a deck: a steady crushing force by width (`CRUSH_FORCE`), the ship taking the same force. End on, the bow folds back (5,000 t at 40 m/s: about 27 m) and she stays in one piece with the first two compartments open; only `END_TEAR` of that work tears plating.
  - Pull takes hold of a ball, lodged or not: swung it strikes, dragged through her it ploughs (`plough`). Run hard across the decks it can break her back.
- **Funnels are thin tubes** (`render/FunnelShape.ts`): dented and flattened where struck, folded over where the section is lost, bent double if torn off, stove in again where they land. Ball, hammer and charges all use it. The shape is in the geometry, so cutting and picking see it.
- **The sea closes in where she is crushed** (`Ocean.followCrush`): the hull mask has a column for each side.
- **Camera.** With tools that work by a click, a left drag turns the view. A button released where the page can't see it no longer leaves the view stuck to the mouse. After a break the camera follows a main piece, never a fragment (under 30 % of the longest).

**The surface from below** (`under` in `world/Ocean.ts`): Snell's window. Within 48.6° of straight up the sky, the sun and what stands above the water show through, refracted by the waves; outside it the surface mirrors the dark water. It costs no extra pass.

Still to do for collisions:
  1. Obstacles as bodies in Rapier (the iceberg, a quay, a wreck to ram). Balls are stepped by `Thrown`, on the main thread, and do not touch each other.
  2. The physics still has her uncrushed shape: buoyancy, compartments, the collision hull and the tools' picking on the hull should read `CrumpleField.at`.
  3. Masts, boats and other wreckage are rigid once off; only funnels deform.
  4. For elastic give and progressive folding, step the same lattice as a mass–spring or XPBD body with plastic rest lengths in the worker. Only `data` and `version` need to change for everything to follow. For detail finer than 4 m, use a finer lattice near the contact.

#### Session: light, menu, wreck (December 2026)
- **Look:** physically based sky with lit clouds, sun and moon with phases, both casting shadows; caustics and light shafts under water; procedural plating, rust and planking; contact shadows (High, Ultra). *Brighten night* lifts a moonless night. Presets: Low, Medium, High, Ultra; the first visit picks one for the machine.
- **Loading screen and main menu.** Every shader is compiled behind the loading screen, so nothing hitches later. The menu (`ui/MainMenu.ts`, filmed by `render/MenuCamera.ts`) stands over the running scene: Play, the night of 1912, graphics.
- **One look for the panels** (`ui/theme.ts`). The telegraph faces were unreadable: orders now stand along the rim with 30° each, the order rung is lit, and it is written out below the dial. The sandbox panel has four pages. The horn was about 20 dB too quiet at the usual camera distance, and too low for small speakers.
- **The wreck falls like a wreck.** Spaces still full of air are stove in at depth, halves topple instead of standing on end, pieces are solid to one another up to the fracture, and what still joins them under water parts. Boats float off as the sea reaches them; loose woodwork drifts away. Test: `sim/Wreck.test.ts`.
- **Found by the benchmark:** cut through near a bulkhead, the main thread's copy of the ship broke in a slightly different place from the physics, so it was mended and broken again for every message: 28 ms a frame in 5 pieces. Now 0.09 ms.

#### Where things stand

| Focus | Status |
|---|---|
| S1 Exterior model | Done (procedural). A higher-fidelity model is deferred. |
| S2 Hull girder & breakup | Done: progressive failure (bend, crack, break), seabed, physics worker, and breaking into any number of pieces. |
| S3 Ship detail pass | Mostly done: lights and their failure, interior decks and bulkheads, floodwater, air bursts, funnels and masts coming down. Not yet: refined smoke and propeller wash. |
| S4 Collision response | Done: seabed strikes and thrown weights damage and crumple the hull; funnels crumple and collide with it. Icebergs and mines are physical objects (below). |
| Destruction sandbox | Done: hammer, drag slicer, explosion, pliers pull, thrown weights and wrecking ball; bulkhead tears; deck damage; parts knocked off; cut, wrench or fatigue her into pieces anywhere. |
| Environment & camera | Done: presets and settings persist; free camera dives and flies fast at depth; seabed from 40 m to 3,800 m. |
| Perf | Ongoing. Measured at each step (table in §9). Latest: ≈ 178 fps whole, ≈ 110 fps in 5 pieces at 1080p on the dev machine. |

#### Possible next work (in rough order)

1. **Pieces behave like ships of their own.** Each piece now floats and floods but is only bent by tools, not by the sea. Run the girder per piece, so a piece hogs, sags and cracks under its own flooding and the waves, including breaking again on its own. This also gives secondary breaks when a piece hits the seabed.
2. **Draw cost of many pieces (done in the audit session).** Each piece drew a clipped copy of the whole ship. Meshes wholly outside it are skipped, but the big merged meshes (hull shell, decks) still draw in full: ≈ 2.2× the triangles at 4 pieces. Split those merged meshes into x-chunks (for example 20 m) so each piece draws only its own length.
3. **Ocean mask for every piece.** The sea surface is kept out of the 4 longest pieces only, so it can show inside smaller ones afloat. Choose the pieces near the surface, or move the mask to a depth pre-pass.
4. **Visible deformation.** The girder bend is drawn true to scale (a few degrees at most, hard to see), and plates dent locally. Add crumpled geometry around big blasts and tears: buckled plating, bent frames, ragged edges on cuts. Also add sideways (lateral) bending of the whole girder, which is now only a break check.
5. **More parts that come off (done in the audit session):** lifeboats and davits, deckhouses, the bridge, cranes and ventilators, each detachable like the funnels. Also debris on a break.
6. **Funnels (follow-up):** the open casing of a fallen funnel should flood the boiler room below it. Sound for the fall.
7. **Tuning against sources.** Fatigue life, plastic onset, rope ramp and piece limits are estimates. Section moduli should come from the midship section. The 1912 run founders at 02:23 against the historical 02:20.
8. **Water that reacts to the ship.** Decided and planned in detail: see "Fluid water" below. The next big piece of work.
9. **Higher-fidelity model:** test-fit the MIT-licensed KantLex GLB parts (https://github.com/KantLex/3D-Titanic-Model): superstructure, funnels, masts, boats, perhaps interior rooms. Keep our hull shell, which the physics, waterline, dents and ocean mask are fitted to. The materials need the bend shader, and the smoke and screw positions need re-matching.
10. **Ice and ground, further:** bergs that roll over when they lose ice, ground that keeps the furrow she ploughed.
11. **S3 remainder:** refined funnel smoke and propeller wash.
12. **More speed:** run pieces on separate threads after a break, or move pressure integration to the GPU (compute shader). Either would lift the ≈ 100× ceiling, which many pieces lower.
13. **Deferred world features:** torpedoes, FFT ocean, replay and save, passengers and lifeboats, walkable interior (M5, M7–M10). NPC ships and other ships are dropped (decision 10).

### Fluid water: the detailed plan (built, but for what the session notes list as left)

**What was asked for**
- The water is natural and dynamic everywhere round her. The bow cuts it and pushes it aside: real bow waves, with foam.
- Waves crash into the ship and break against her, with spray, without costing the frame rate.
- The screws make foam and bubbles by cavitation.
- Floodwater comes in through the actual damage and runs where gravity takes it. It does not just appear everywhere below the sea level.
- It is extra work for the higher settings only. Low keeps today's water, and every preset stays playable.

**What was ruled out.** A full 3D fluid (cells, particles or SPH) fine enough for a bow wave needs about 60 million cells over 600 × 200 × 60 m at 0.5 m. Far beyond real time.

**What is ready.** `world/WaterSim.ts` is the slot: a texture (R height, G foam), its middle and its size, and `step`, `shiftOrigin`, `dispose`. `ocean.attach(sim)` raises, lights and whitens the sea with it and switches off the drawn-on bow wave and wake (`staticWater`).

#### A. The sea round her (GPU)
1. **Grid.** A square of about 640 m round the ship, aligned with the world and moved along in whole steps of 32 texels, so nothing swims. 1024² on High and Ultra (0.6 m cells), 512² on Medium, off on Low. Fragment passes that write from one texture to another, so WebGL2 works as well as WebGPU. State: height *h* and surface potential *φ*, 32-bit float. Coarser copies (mips) may be 16-bit. The last 10 % at the edges is damped to zero.
2. **Waves that spread as real ones do.** Each step: φ −= dt·(g·h + P), then h += dt·|k|φ. The operator |k| gives deep-water dispersion (long waves faster than short), and so the true Kelvin wake. It is approximated by a sum over octaves of differences of Gaussians, since ∫dσ/σ²·(1 − e^(−k²σ²/2)) is proportional to |k|. Those are read from a mip pyramid with a few taps a level. Stable from 1/60 s to 0.1 s. At higher time scales take several steps, at most 4 a frame, then let the rest go.
3. **The ship pushes the water.** A pass works out, for 4 layers of depth, what share of each cell is filled by hull, from the hull's half-breadth texture (`hullTex`) and the matrix of each piece. Any attitude works, and so do broken pieces. The change since the last frame is a source of *h*; the deeper the layer, the more it is blurred (mip ∝ depth). Bow wave, shoulder trough, stern wave, and the waves from heaving, pitching, slamming, turning, launching lumps and plunging halves all come out of this one rule.
4. **Waves hit her and come back.** Inside the hull *h* is drawn towards minus the surrounding wave height, which reflects waves off her side and leaves calm water in her lee. Steep water is limited and damped, so it never blows up.
5. **Foam.** Two kinds: white water at the surface that dies in about 8 s (breaking slopes, water thrown against the plating), and the milky aerated wake that lasts about 60 s (from the screws, by thrust). Slight spreading. Written to G; B and A can carry the slopes for finer normals.
6. **Spray.** A small pass reads height and vertical speed at about 64 points round her waterline. It is read back asynchronously, a frame or two late. Where water and plating meet fast, the existing `Effects` spray is thrown, sized by the speed. Green water over the bow when the crest stands above the rail: a sheet of foam on the deck, draining aft.
7. **Other things that disturb it.** Explosions, falling funnels, thrown balls and wreckage are added as impulses. Later icebergs, calving lumps and the boats.
8. **Back to the physics (last, and optional).** The same read-back gives a few hundred heights for the buoyancy, so pieces rock in each other's waves. It must not upset the calibrated resistance and turning circle: feed back only the part her own steady wave does not explain.

#### B. The screws
- Cavitation number at the blade tips: σ = (p₀ + ρgh − p_v) / (½ρV²), from revolutions and depth, which are already known. Below the threshold: thrust falls off (screws racing as the stern lifts), tip-vortex bubble trails, bubbles that rise and turn into the milky wake, and the crackle in the sound.

#### C. Water inside her
- **Amounts stay with `sim/Flooding.ts`** (openings, doors, weirs, spaces). It is tested and calibrated to 1912. Only where the water *is* within a space becomes dynamic.
- **A shallow-water grid over the ship, in her own frame**, about 1.5–2 m cells, one layer for each flooded deck level (the tank top first, then the decks as they flood). Columns joined by pipes (virtual-pipe model), in the physics worker. Gravity is tilted with her, so water runs to the low side and the low end, and surges as she rolls. Walls at the bulkheads; doorways, stairs and torn bulkheads let it through. Sources at each breach, door and weir with exactly the flow the network gives. The volume of each space is corrected to the network's after every step.
- **Drawn** as a surface fitted to the breadth of the hull, with sides down to the deck, in the cutaway and through holes. Jets from breaches are thrown particles by their flow and pressure, with foam where they land, and a sheet where water comes down a stair or over a bulkhead.
- **Falls back** to today's plane-clipped bodies of water when she is tilted past about 30° or a space is nearly full. Cross-fade.
- **Free surface in the stability:** the moving centre of the water goes to `MassModel` in place of the level-surface solution, limited so the slow sinking stays as it is.

#### D. Settings, cost and order
- A setting `water`: `static` or `simulated`, with the grid size, set by the presets and by hand. The loading screen compiles its shaders with the rest.
- Budget: about 2 ms of GPU on High at 1080p on the development machine, 1 ms on Medium, under 0.5 ms of worker time for C. Measure each step; the adaptive resolution must not be what pays for it.
- **Order.** (1) Grid, dispersion and one test impulse, checked against ω² = gk. (2) Ship source: check the Kelvin angle of 19.5° and the length of the stern waves, 2πV²/g (about 82 m at 22 kn). (3) Reflection and lee. (4) Foam. (5) Spray by read-back. (6) Screws. (7) Floodwater grid with volume tests, then jets. (8) Feedback to the physics.
- **Done means:** at full ahead a bow wave and wake like the photographs; a storm sea that bursts on her bow; waves thrown back off her side; each preset within its budget; the 1912 scenario, speed trials and turning circle unchanged.

### Working rule: research before designing
Before building anything whose real appearance or behaviour isn't certain, we search the web and check reputable sources first. That covers telegraph faces, wheelhouse layout, livery details, davit types, engine sounds, lifeboat procedures and so on. Good sources include encyclopedia-titanica, historical society archives, museum collections such as the Ulster Folk Museum and National Maritime Museum, Harland & Wolff drawings, and the British and US inquiry transcripts. Where sources disagree, the choice and its source are noted in the ship data.

### Session: 1912 fixed, ship designer (December 2026)
- **1912 run has its own world:** open ocean (no land), a flat abyssal plain at 3,800 m, engines answering at their real rate. The sandbox's world is set aside (also on disk) and put back on Reset ship or reload. Same path from the main menu, the settings menu and the sandbox panel.
- **The collision, steered as it was:** the berg lies nearly right ahead (z −16 m). The orders go by range: hard a-starboard at 5 s; hard a-port when her stem is 120 m from the ice; engines stopped at 25 m (Barrett: Stop, then the crash); midships when the ice is astern. Before: the ice acted as a rigid wall on her bow, threw her head 46° to port and her whole side scraped down it. Now it is a glancing blow (`GRAZE_1912`: a quarter of the lever arm). She swings about 19° by the impact (history: two points), the ice runs about 70 m down the starboard bow, and her head comes back afterwards. Same six compartments open.
- **Ship designer** (dev only: `/designer.html`, a light page with just her model and the drawings, or `window.__sim.designer` in the game; no button for players, not in the build): see decision 13. Reference drawings stay in the gitignored `references/`, never in the repository. Looks: Line (every edge outlined), Shaded (daylight), Night (her lights). No sea, sky, fog, smoke or post-processing. Sidelights and windows can be picked, dragged, added, deleted and levelled live, then copied out as `openings.ts`. Each opening row is now drawn at one level (`openingHeights`), unless it is marked `exact`.
- **Fitted against Brady's elevations:** the A deck and boat deck now take the hull's full sheer (they were 45 % and level), so forward the A/B window rows and boat deck sit up to 1.3 m higher, as drawn; houses, boats and rails are lifted onto the sheer by `GeoBuilder.lift`. Forward cutters lowered 0.8 m; funnel black tops 17.5 ft; ladder and steam pipe up each funnel's forward face.
- **Nothing left hanging:** deck slabs have undersides (no see-through ceilings); the bridge deck follows its curved front out to the wing cabs (now 2.9–4.9 m abaft the front, Brady), and every promenade stanchion stands on its sill and meets the deck over it. After end: the B-deck promenade runs open round the after house and out aft; the A-deck promenade and boat deck end at 52.6 m, open aft onto the railed after A deck. Forward well cranes refitted to Brady. Stern: TITANIC / LIVERPOOL in the black under the gilt, sidelights round the poop's white band (placed in 3D), rudder arms.

### Seabed, land, icebergs, mines and the 1912 collision
- **Ground is a function of place** (`world/Terrain.ts`): no map and no edge. Islands come from a hashed 4.2 km grid. The physics and the drawing use the same 10 m grid; the drawing makes tiles as needed, within a few ms a frame.
- **Ground contact is ours** (`ship/GroundContact.ts`), not Rapier's heightfield. A heightfield is a skin without thickness: a ship driven into it at speed went 5–9 m through, lost contact and was thrown out again. Points of her skin are tested against the ground instead, solved together with friction, and the ground gives way when overloaded. Run ashore at 22 kn she stops within about 100 m with her bow some 4–5 m up, and lies still.
- **Ice contact** (`sim/Obstacles.ts`): crushing pressure over the plating touched. End on, she folds up by about 20 m (the designers' man in 1912 reckoned 80–100 ft), the first three to five compartments flood and she floats. The ice is cut away where she drives in, and lumps break off.
- **A folded end is crumpled, not cut:** it keeps 45 % of its strength, or the girder took it for severed and the bow fell off.
- **1912** (`sim/Night1912.ts`): the approach, the orders and the turn are simulated. What the ice opened in her is the documented damage, so the sinking keeps its calibrated timeline.
- **Under water at night** there is no light but hers and the lamp. The surface from below refracts what stands above it by following the bent ray through the depth buffer.

### Session: how she goes down, and how she sounds (December 2026)
- **Heavy, not floaty.** A sunken piece carries water along with it (added mass, half its displaced water, `ADDED_MASS`), and a foundered hull drags in every direction (`WRECK_DRAG`). Pieces fall about 7–8 m/s and never much over 12 m/s, even end-down (they reached 18.5 m/s). Heave and pitch drag act strip by strip, so pieces glide and do not fall like a leaf. The seabed contact and the deck-pancake check count the water carried along.
- **The break, as survivors told it.** The double bottom lets go 10–15 s after she breaks (`DOUBLE_BOTTOM_ENDURANCE` 5). Until then the bow dragged the stern under "like a submarine". The way into the stern is choked by wreckage (`STERN_CHOKE`, not for a clean cut by the tools). So the stern settles back nearly level, floats on its own, rises on end and goes about 1.6 min after the break (history: about 2). A torn end drags hardest (`TORN_DRAG`), so the bow falls nose first and planes forward. The stern spins as it sinks, about a turn every 90 s, so it corkscrews down; its decks are pressed in and its sides burst on the way. In the 1912 run they lie about 590 m apart with the bow ahead (the wreck: about 600 m). She founders at 02:23 (history: 02:20).
- **Checked against breaks made by hand** (sawn near the bow or stern, a clean cut amidships, a large blast, three pieces): all behave sensibly. Pieces with intact compartments float; pieces open at both ends sink.
- **Funnel 1 falls before the break** (at 7° by the head with water over its base, not 14°). **Each funnel's smoke dies with its boiler rooms** (1 ← 6 and 5, 2 ← 4 and 3, 3 ← 2 and 1). **On the night of 1912 the ship's clock reads 23:40 at the strike** and runs with the time since. **No stars or rain under water.**
- **Sound, all made in code:** ice scraping, crunching and breaking up; steady steam engines and turbine; screws; the bow cutting the water; one flooding sound for all the breaches (they no longer stack up into a roar). The triple-chime whistle was rebuilt: no crackle or warble as it dies away. Recordings were tried and dropped.

### Session: engines, the fall of the wreck, the camera under water (December 2026)
- **No engines under water.** `ShipPhysics.engineFault()` says why the machinery can't drive her (steam pipes or shafts parted, engines under water, engine room flooded, fires out, lying too far over). The telegraph, `setImmediate`, `setForwardSpeed` and the thrust all obey it. Stored steam still keeps the lights up.
- **Why both halves capsized.** Deep down the side force acted at half the draught (keel height), a flooded hull's pressure couple was top-heavy, and the stern's spin torque went mostly into roll. Now: the drag acts on the whole profile, a flooded piece hangs keel down (`keelDown`), and the spin is the water's (`swirl`).
- **Calibrated, not emergent:** the halves' hanging trim (`BOW_TRIM`, `STERN_TRIM`), the spin for each m/s of fall (`STERN_SPIN`), the glide drag that puts the halves about 600 m apart (`GLIDE_DRAG`), and No. 4 funnel's release at the tear (`WHIP_REACH`).
- **1912 run:** still breaks at 02:22. The stern settles back, rises on end and goes about 2.3 min later (was 1.3); she founders at 02:24. The bow dives at up to 58° and eases to about 28°. The stern turns about once in 2 min. They lie about 630 m apart, upright, some 3 m into the clay.
- **Sea floor:** the bottom under 120 m of water is sediment whatever its shape (`MUD`); a piece lying across a hollow bends down onto it (`sag`, `Crush.bend`).
- **Under water:** free-look camera, bow/stern buttons, outlines and paths (`render/WreckGuide.ts`), bubbles and silt (`render/WreckFx.ts`), a clear view that is never black.
- **Seen from below at night:** the window onto the sky is never darker than the lightened water, and the surface always ripples (`UNDER_RIPPLE`). A note offers real darkness until surfacing (`ui/UnderwaterNote.ts`).
- **Seeing in the dark:** above water, a Night brightness slider is there all night, damaged or not (user decision), folded into ☾ after 10 s. It opens out again as she is first damaged (`ui/NightSlider.ts`).
- **Funnels at night:** spill from the boat deck's lamps at their feet (`funnelBuff`); no floodlights are recorded on her, so none are modelled.
- **Deep wrecks keep their paint:** the light thrown up off the water overflowed below 443 m (`waterLight`) and blacked out the plating. Clamp any `exp` of a world height or depth in a shader.
- **The berg of 1912 can be rammed:** its set damage is only for the glancing blow (`RAMMED`). Steered into, or with the helm left alone, it crushes her like any other.
- **Frame rate:** the sea is drawn in one pass (`forceSinglePass`; three.js drew it twice), and not at all from deeper than one can see.

### Session: screws, their wakes, and the menu's music (December 2026)
- **Cutting a screw** (`render/cut/Screw.ts`, `Fittings.cutScrew`): its groups are the boss and each blade. The slicer cuts across a blade as far in as it came (inside 0.3 R, the whole blade); across the boss, the screw comes off. While at work on a screw it does not slit what shows between the blades.
- **Thrust left** is the blades' second moment of area (the boss pushes nothing). The main thread works it out and sends `propulsion.wreck`, which must reach the worker even from inside another command (`PhysicsHost` NESTED): otherwise Reset left a cut screw without thrust.
- **Out of balance:** load = imbalance × (rpm / Full Ahead)². Under 0.22 it holds. A cracked blade lets go after a dose of 4 load-seconds, a sound one beside two bad ones after 9 [E, compressed]. One blade cleanly gone shakes but holds, as Olympic's did on 24 February 1912 [D].
- **Afterpeak water:** sections close together at the stern, split at the knuckle and at the screw's opening, each capped by itself. Straight between six sections it stood up to 8.7 m outside the hull.
- **Wakes:** a race, a foam wash and tip-vortex bubbles for each screw, by its speed and blades.
- **Score** — MenuMusic streams the overture, title and gameplay movements separately. The title enters during the last shader warm-up. AudioEngine measures horns and collisions after spatial attenuation and eases back music and water during loud events.
- **Menu sea** — WorldSounds keeps a quiet layer of BigSoundBank #2570 “Cliff #1” (CC0) behind the score, controlled by the ambience slider.
- **The sea's ambience** (`public/audio/ocean-waves.mp3`, `WorldSounds`): the same recording, 113-191 s, 110 Hz to 6 kHz, compressed 3:1, a 72 s loop with a 6 s crossfade, played twice over out of step. Level and brightness follow the sea state, level also the eye's height and depth. The synthesised bed it replaces had not been connected to the output since 9a22f31.
- **A living ship** (`audio/ShipAmbience.ts`): waves from the recording washing at the waterline nearest the ear on each side, and a faint breath at each funnel with fires, audible only beside it. Entering, the game measured -63 dBFS; it now measures -35 to -37 at the orbit camera's 210-260 m (the washes along her side a little over the open sea), -30 alongside and -26 right by a funnel under way, against the menu music's -27.
- **Continuous filtered noise is heard as wind** (a first version with noise lapping, draught, steam and fans measured -22 to -14 and was rejected as "a tornado"): water comes from the recording, and anything soft comes as separate events with gaps (`eventLoop`). No steady tones either (they read as music).
- **The speed-of-sound delay is set when a sound begins, never while it plays** (`Emitter.holdDelay`): moved under a held note it scratches like a record.
- **One-shot sounds** go through `WorldSounds.once`: a capped pool, started late by the sound's travel time, plainly panned, taken out of the mixer as they end. Never an HRTF panner or a delay line each (they silenced the game under any tool held down). Start every envelope's gain at 0: a new GainNode stands at 1 until its first scheduled value.
- **Testing beside running dev servers:** build with `write: false`. An index.html written anywhere in the project reloads every open copy.

### Session: dynamic water (December 2026)
- **The sea** (`world/water/`): 512² cells over 640 m, linear waves stepped exactly in wavenumber by WebGPU compute (an FFT axis to a dispatch), at most 64 steps a second. The hull's change in each cell is the source, shallow and deep. This replaces the plan's fragment passes and mip octaves: exact, and about 1 ms of GPU on the development machine (1024² took 6.8 ms: not used). Checked: dispersion 0.996 against the exact solution, bow wave 2.46 m at 22 kn (Noblesse: about 2.4), stern waves about 80 m (2πV²/g: 82).
- **Water in her** (`sim/FloodSurface`, `FloodFlows`): virtual-pipe columns, 9 across, on the main thread (0.17 ms with all sixteen spaces wet), since only the eye uses them. The amounts stay the network's.
- **Screws:** tip cavitation from σ (`sim/Cavitation`), and thrust lost near the surface (whole at the design draught: trials unchanged).
- **Tiers:** `graphics.water`, decision 12. Nothing of it runs on Low or Medium, and WebGL2 falls back to the drawn water.
- **Wreckage is drawn batched** (`cut/DebrisBatches`): 180 scraps were 300 draw calls. Its physics skips what can touch nothing (`Debris.canTouch`): at 60 times speed it was 9 ms a frame.
- **The diagram marks every hole** at its place along and up the box (filled starboard, ring port, bright while it pours).
- **Probing a live game:** never hide `effects.group` or anything else with a light in it. The light count changes, every material recompiles and the game freezes for seconds.
- **Left of the plan:** A6 green water on deck, A8 feedback of the waves to the physics, a deck-by-deck layer in C, WebGL2.

### The sea round a crushed hull
- **The sea's cut-out** (`world/HullCut.ts`) is a signed reach each side, laid from the crushed plating with the folds it is drawn with (`CrumpleField.folded`, which must match ShipBend's `pushed`). As a half-breadth each side it cut up to 100 m² of open sea away beside a bow knocked sideways, and serrated the waterline along the folds.
- **At a hole** the simulated sea is drawn down and whitened, air comes out in bubbles and froth, and every stream starts where the crushed plating has taken the hole.

- **Reflection** off her side is a relaxation of the water inside her toward what cancels the sea's waves (forced by their rate of rise it heaped 1.88 m mounds). It soaks up her own bow wave too (1.72 m of 2.40 left at 22 kn in a 1.2 m sea), so it fades with her speed (`REFLECT_SPEED`).
- **December 2026 polish.** The break opens at a finite speed (`TEAR_RATE`, `FOLD_RATE`: tearing steel takes time; 0.4°/s let the halves overlap, 0.7 does not), so the upper hull parts in about 12 s, not 5. The forepeak is drawn with its level surface (`SMALLEST`), and water that a wave took out of a space comes back evenly (`breath`), not poured at the hole: both jittered. The whistle needs steam and a standing funnel (`Whistle.setSteam`). The mix is brought up by `TRIM` in AudioEngine (it stood 40–50 dB under full scale); groans, splashes and the break have sounds. Hull rivets are drawn as pale heads and rows (HullMaterial). The helm is brass, enamel and mahogany (Bridge.ts).
- **Through the holes** (`render/water/GashWater.ts`): wherever the drawn hole (HullDamageView.openAt) crosses the sea's surface, and at broken ends, a sheet carries the surface over the lip, down a free-fall curve and out on the water inside. The cut-out follows dents too (`inwardAt`): cut as built, a dark dry trench lay round every blast hole.
- **Water in her, seen through them:** a stream may heap a column only `HEAP` fuller than its space (piles stood 4.7 m over the sea), the surface ends where the floor rises clear of it (it climbed the dry stem to 13.9 m), and its walls go in with dented plating (they stood out through it as a dark wedge).
- **Reflection off her side is a relaxation toward minus the sea's wave inside her, never a source by its rate of rise.** As a source it resonated along her length: 1.9 m mounds and solid foam beside an undamaged ship in a moderate sea. Check waterline probes in Hs 1.2 after touching it.
- **A pull on the sea is a pressure (on φ), never a repeated impulse on h.**
- **To see a wreck, use an isolated headless browser** (Chrome, `--headless=new --enable-unsafe-webgpu`, a profile under node_modules/.cache), never the game the user is playing.

### Lit windows
- The A-deck promenade screen is lit at 0.82, close to the rooms' 0.9 (user decision: at 0.05 it read as a dead row). The bridge-wing cabs share its material and stay at 0.05 for the watch. About one porthole in seven is dark on purpose (a cabin turned in).

### Next: dynamic water and a photoreal Ultra (starting next session)
Both are for the higher settings only: no cheap stand-ins on High or Ultra. Low keeps today's water and look, and every preset stays playable.

**1. Dynamic water** (built to the detailed plan in "Fluid water" above, in its order):
- Sea round her (A): a GPU wave grid that she pushes aside, giving real bow waves, a Kelvin wake and stern waves. Waves reflect off her sides and break against her with spray.
- Screws (B): cavitation from the blade-tip cavitation number. Bubble trails and the milky wake when going ahead or astern; thrust drops off when they race.
- Water inside her (C): a shallow-water grid per flooded deck that pours in through the real damage, runs downhill as she tilts, sloshes and spills over bulkheads. Jets from the breaches. The amounts still come from `Flooding.ts`, so the calibrated timeline holds.
- Done means: the 1912 scenario, speed trials and turning circle stay unchanged, and each preset stays within its GPU budget.

**2. Photoreal graphics.** First pass built (December 2026), by tricks rather than modelling (user decision):
- **Sea:** the mirror is read where the waves throw it and smeared upright. It must never choose by the depth of what it shows straight below: that cut it into hard blots. A hull is not a shoal for the surf band.
- **Light:** the baked sky has dark sea below the horizon, which gives paint and steel their form. Contact shade reads pixel centres and its 4 × 4 turns are averaged exactly (so are the underwater shafts' steps).
- **Disguise:** windows have drawn reveals, blinds, curtains and frames; rigging fades by the share of a pixel it covers; boats are lit as curved skins.
- **Lens (High, Ultra):** focus by the orbit target's distance, grading, grain, fringing.
- **Upscaling:** FSR 1 (three's MIT node). FSR 2/3 or TAAU need motion vectors, and three's velocity pass does not see positions moved by shaders (sea, ship's bend, rigging, particles): write those first. FSR 4 ships as signed DirectX DLLs, and its leaked source is not to be used.

What was planned, for what is still open:
- **Anti-aliasing:** no jagged or shimmering edges on rails, rigging, masts or hull lines. Temporal AA, or MSAA plus a resolve, on High and Ultra; keep FXAA for Low. Thin geometry (wires, rails) gets coverage-aware lines so it does not flicker.
- **Materials:** physically based steel with plate seams, rivet rows, weld and paint wear, rust streaks and soot, read as normal and roughness detail. Teak decks with planking and caulking. Glass that reflects. Higher texture resolution on Ultra.
- **Light:** soft shadows of better quality (cascades, contact hardening), ambient occlusion (GTAO), screen-space reflections on the hull and in wet decks, a proper sky and sea reflection, a volumetric smoke and fog look, bloom from her lights.
- **The sea:** finer detail on the surface, foam that follows the new wave grid, subsurface colour in the crests, a better underwater look.
- **Model detail on Ultra:** smoother curves (more segments on the funnels, boats and rails), bevels on hard edges, and the higher-fidelity parts from item 9 of "Possible next work" if they fit.
- **Research first** (working rule above): reference photographs of 1912 Olympic-class plating, paint and decks.
- **Finally:** new screenshots for the README, taken once all of this is in.

### Next: distress calls and a ship that answers (designed, not built)
The sisters that sail on their own (`world/Traffic.ts`, `sim/TrafficAI.ts`) are in. This is the next piece on them, for normal voyages only (not the scenarios). The pieces are mostly there already: the boats have `Evacuation.survivors`, `rescuePoint` and `collect`, written for a rescue craft, and Continue already puts a saved voyage back.
- **Easy to send:** an SOS button beside Menu and Keys on the bottom row, and a key (default P), always at hand in a normal voyage. It says the call on screen and in the subtitles, and the answer comes back the same way (who, how far, how long).
- **Who answers:** the nearest ship that is not holed, broken, aground or already doing something else. If none is at sea, one of the sisters not yet out is sent out 5 to 8 km off, so a call is always answered while a sister is free. If none is free, she says so.
- **What she does** (a `rescue` behaviour on the controller, steered by the navigator): she comes at best speed, and lies off 600 m on one side, using `followStation`. The boats row to a boarding point alongside her (`rescuePoint`), and she counts the people aboard (`board`, then `collect`) and says so as each boat comes up. She stays and watches the ship go down, waits some seconds after the last boat is aboard (but not for ever on a wreck that floats), and then sails away to her own business. If it turns out there was nothing the matter, she stands down.
- **Pure part, with tests:** the phase logic (coming, standing by, leaving, standing down), taking as input her range, whether the ship is lost, whether she is in trouble, and the boats afloat and still to come. A first version of it was written and taken out again unused.
- **Handing her over:** once she has left the sunk ship, the player is offered her ("Take command of her": a card with a countdown he can stop). It saves a voyage for her from her own physics (`captureState`) and loads the page with her as the player's ship (`changeShip` with `continue`).
- **Left over from the first NPC phase, still to do:** the safe-spot chart with a skip, the temporary 24-knot boost, and keeping rescuers away from ships that are aground.

---

## 12. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Hull accuracy depends on digitising offsets by hand | Start with published principal dimensions plus a fitted Olympic-class hull form, then refine from the lines plan |
| Huge scale (269 m ship, km map) causes floating-point jitter | Floating origin; physics in a ship-local frame |
| Breakup tuning is sensitive | Use published structural estimates for section moduli, and expose a "steel quality / rivet strength" slider |
| WebGPU not available on all browsers | Automatic WebGL2 fallback with Gerstner ocean |
| Flooding instability at large time-scales | Substep the flooding solver; clamp flows by available volume |
| Scope creep | Keep strictly to the milestone order; physics before polish |

---

## 13. Decisions made

1. **Target:** desktop Chrome/Edge with WebGPU first; other browsers get the WebGL2 fallback.
2. **Art path:** physics first. The hull shape is accurate from day one, with block superstructure until M7.
3. **Modelling:** procedural, built from deck-plan data. No Blender needed.
4. **Extra features:** passengers and lifeboats, walkable interior, replay and save (M8–M10).
5. **Propulsion:** the centre propeller works ahead only; the wing propellers work ahead and astern.
6. **Sound and effects:** steam engine sound that is audible only close to the stern, white propeller wash, and no smoke from funnel 4.
7. **Bridge UI:** realistic, can be hidden, with keyboard controls as an alternative and a metrics panel that can be shown or hidden.
8. **Sound:** realistic sound for water, collisions and the hull, Titanic's whistles, NPC horns that give real signals, all driven by the physics.
9. **Settings:** a full menu for audio (a slider for each sound group), graphics, physics, controls, interface, accessibility and camera.
10. **One ship only (user decision, after S1):** the Titanic is the only ship that will be modelled. Modelling one ship accurately from 2D references took many iterations, so the ship library (M11), NPC ships and other vessels are dropped. Effort goes into the Titanic's fidelity and into **performance**: every change is measured, and the frame rate is kept stable on mid-range GPUs.
11. **Destruction sandbox (user decision, after S2):** the whole ship is breakable everywhere, as a sandbox to play with, through the same physics. Breakups are real rigid pieces with their own buoyancy and flooding, not voxels. A per-polygon (block-game) break isn't feasible at 1:1 with real flooding. The cap is 24 pieces of at least 6 m, with no wait between a break and its flooding.
12. **Simulated water is for stronger PCs (user decision, December 2026; replaces "Ultra only"):** High and Ultra have it on by default (sea round her, cavitation, water spilling in, the animated compartment strip), with its own setting under custom graphics. Low and Medium keep the present effects as they are.
13. **More ships, later (user decision, December 2026; reopens decision 10):** ships are to be built from pictures with the ship designer (`ui/ShipDesigner.ts`): flat starboard, port, plan, bow and stern views laid over or beside calibrated reference drawings, with live editing. Keep it free of anything Titanic-specific so another ship brings its own hull profile, openings and drawings. NPC ships sharing it need cheap levels of detail; performance first.
