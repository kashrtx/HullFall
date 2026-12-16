# Hullfall: 3D Sinking Ship Sandbox

**[▶ Play it in your browser](https://hullfall.netlify.app/)** (desktop Chrome or Edge, nothing to install)

![Titanic in the last of the afternoon sun, her funnels mirrored in the sea](docs/images/hero.webp)

A physics-driven sandbox in the browser where you sail, wreck and sink a full-size ship modelled on RMS Titanic. Nothing is scripted. She floats on the waves, floods compartment by compartment, and bends, cracks and breaks under her own weight. When you take the tools to her, the same physics decides what happens.

You can play out a version of the 1912 night, or take her apart: slice her into pieces, blow the funnels off, lift the bow with a winch and work it up and down until the hull snaps, then follow the pieces down to the seabed.

> **Not a replica, and not a historical record.** Hullfall combines procedural geometry and water with sampled and synthesized audio. The ship is an approximation built from published dimensions and general reference drawings; many details are estimated or simplified, and some are missing. The physics uses simplified engineering models with tuned values, not a validated engineering or forensic analysis. How she floods, breaks and sinks here is a plausible outcome of those models, not a reconstruction of what happened in 1912. Treat it as a game.

| | |
|---|---|
| ![Full ahead, the bow wave breaking white along her plating](docs/images/full-ahead.webp) | ![Low under the counter stern, the ensign flying, her funnels mirrored in the sea](docs/images/stern.webp) |
| **Full ahead**: 22 knots, pushing up her own bow wave | **Full size**, from the ensign at her stern to the stem |
| ![Lights along the promenade reflected in the moonlit Atlantic](docs/images/moon.webp) | ![Down by the bow at night, stern lifting, lights still burning](docs/images/sinking.webp) |
| **Moonlight**, with the moon's real phases | **She sinks by the physics**, compartment by compartment |
| ![The broken hull disappearing into the sea](docs/images/breakup.webp) | ![Close along her bow: plates, lap seams and rows of rivets](docs/images/riveted-hull.webp) |
| **She breaks under her own weight**, and you can follow her down | **Riveted steel**: plates, laps and rivet rows |
| ![Titanic passing a pinnacle iceberg](docs/images/iceberg.webp) | ![From the air at speed, trailing a white wake](docs/images/wake.webp) |
| **Icebergs**, solid above the water and below it | **A simulated sea** that carries her wake |
| ![View forward of the bridge and its recessed promenade](docs/images/bridge.webp) | ![Three bronze propellers under the counter stern](docs/images/propellers.webp) |
| **A Deck** beneath the bridge wings | **Below the waterline** with the triple screws and rudder |

![Her silhouette against the setting sun, mirrored in a calm sea](docs/images/sunset.webp)

*Captured in Hullfall at 1600 × 900 with High graphics, native resolution and drawn water. The sinking sequence uses enlarged breaches.*

The full design, progress log and roadmap are in [PLAN.md](PLAN.md).

## Run it on your computer

Requires Node.js 20+ and desktop Chrome or Edge (WebGPU; other browsers fall back to WebGL2).

```powershell
npm install
```

```powershell
npm run dev
```

Then open http://localhost:5173.

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm test` | Physics tests: hydrostatics against analytic results, flooding, damage, breakup, pull bending, the tuning against published Titanic figures |
| `npm run scenario` | Headless trials: the model's 1912 sinking timeline, speed trials and turning circle (about 2 min) |
| `npm run build` | Typecheck and production build into `dist/` |

The ship physics runs in a Web Worker on its own CPU core, so high time scales don't slow the frame rate (the panel's "Achieved ×" shows the real speed). To run the physics on the main thread for comparison, open http://localhost:5173/?physics=main. The app also falls back to the main thread by itself if a worker can't be created.

## What's in it

### The ship
- **A full-size approximation of Titanic**, generated in code from published dimensions and general reference drawings (simplified and partly estimated): hull from a table of offsets, well decks, counter stern, superstructure, open promenades, bridge and wheelhouse, four funnels (the fourth a dummy), masts and rigging, lifeboats, portholes and windows.
- **Interior:** 16 watertight compartments laid out after the 1912 British inquiry figures, with decks, bulkheads and floodwater you can see in the cutaway (X-ray) view.
- **Machinery** arranged like Titanic's: two reciprocating engines driving the wing screws (ahead and astern), and a low-pressure turbine driving the centre screw (ahead only). They are tuned to roughly match the published trial figures: 22 kn at 75 rpm. Boilers lose steam as they flood, and the lights dim and fail.

### Ship traffic

Choose **Command** on the main menu to sail RMS Titanic, RMS Olympic (1911) or HMHS Britannic. Changing command starts a fresh voyage with a loading transition. The 1912 scenario always uses Titanic.

Britannic has a 94 ft beam, higher transverse bulkheads and an estimated 0.9 m of clearance before impact dents reach her inner machinery-space skin. The ward porthole option increases the effective open area on E and F decks when submerged. The six-forward-breach test uses still water, closed doors and secured ports. Other damage patterns can sink her.

Open **World → Ship traffic** and choose either remaining sister. Set the approach, gap and engine order, then select **Spawn / reposition ship**. Try Head-on with Full engines for a collision, or Port with Stopped engines for a stationary target. Aim the same destruction tools at either liner. The tool readout names the selected hull.

Each liner has its own machinery, flooding, structural damage and breakable fittings. These are period interpretations of Olympic before her refit and Britannic in hospital service. They share the class hull lines, compartment layout and machinery model. The powered davits are visual fittings. Contacts between ships use a sampled hull envelope. The fleet runs up to one of each sister, with extra CPU and GPU cost per ship. The 1912 voyage keeps traffic out.

**Keep on reload** remembers the lineup and spawn orders on this device. Resetting the sandbox or reloading restores fresh ships in formation. Damage and the progress of a voyage are temporary.

### Anchoring and water on deck

**Drop anchor** on the helm orders both engines to Stop. The chain pays out gradually, up to 330 m. In shallow water the anchor takes up slack, holds or drags under load. Beyond reach, only hydrodynamic drag slows the ship. **Weigh anchor** recovers the chain. Restart the engines manually.

Water can wash over the weather decks, run downhill as the ship heels and drain through deck openings. The model uses a coarse grid with simplified drainage and deck geometry. Simulated water draws the moving sheet, breach jets and bulkhead cascades. WebGPU adds the interactive sea grid. Propellers throw spray as blades enter and leave the water, and a fully exposed disk stops generating fresh wash.

### Physics
- **Buoyancy** comes from pressure integrated over the hull against the actual wave surface, so she heaves, rolls and pitches in any sea.
- **Flooding:** water pours in through holes, flows through open doors and torn bulkheads, spills over bulkhead tops, and runs to the low end as she trims and lists.
- **Hull strength:** the hull is treated as one long beam (the hull girder), with shear, bending and stress along it.
  - **Overload:** she bends for good, then a crack runs through the deck or keel and she breaks at the crack.
  - **After the break:** the double bottom holds as a hinge for a while, then tears.
  - **Fatigue:** working the hull up and down past yield fatigues the steel until it cracks through.
- **Breaks anywhere, into any number of pieces** (up to 24, at least 6 m each). Every piece floats, floods, sinks and can be cut again, and the water comes in the moment she parts.
- **Funnels and masts** come down when she lists, breaks or goes under, or when you knock them off. They pivot, snap their guy wires, hit the decks, go over the side and sink.
- **The wreck:** spaces still full of air are crushed by the pressure as she goes down. The bow dives steeply and eases to a slant, the stern winds down in a slow corkscrew, and both come round deck up. They trail bubbles, throw up silt where they land, and bed into the clay under their own weight. The seabed lies anywhere from 40 m to 3,800 m (about the depth of the real wreck).
- **Lifeboats float off** when the sea reaches them, and loose woodwork drifts away with the wind.
- **Icebergs** are solid, above the water and below it, with ledges that reach out under the surface.
  - **A glancing blow** opens seams along her side.
  - **Head-on at full speed** her bow folds up by some 20 m, the first three to five compartments flood, and the ice is gouged and breaks. Small bergs she smashes.
- **Running aground:** she ploughs into the shore, her bottom is scraped and torn, and she stays there.
- **The 1912 scenario:** an approximation of the iceberg damage floods the bow; in the current model she breaks near the after expansion joint and founders at about 02:24 (the real ship sank at about 02:20). The outcome comes from the simplified models and can differ from run to run and from history.

### Destruction tools
| Tool | What it does |
|---|---|
| **Hammer** | Dents plating, pops rivets, tears bulkheads (water flows through). Batters funnels and masts off. |
| **Slicer** | Cuts as you drag, wherever the blade goes: the hull, the deck, through funnels and masts. Cut a section through and it parts at once. |
| **Explosion** | A charge in kg of TNT. Holes and deforms the plating, blows the deck open, throws funnels and masts. Underwater blasts too. Sets off mines. |
| **Ice** | Drag an iceberg spur along the hull to open rivet seams, like 1912. |
| **Flood / Drain** | Add or pump out water in any compartment. |
| **Pull** | Pliers on a winch. Lift the bow and the weight aft bends the whole hull. Wave it up and down and she snaps. Haul sliced-off pieces out and set them down elsewhere, or tear off funnels and masts. |
| **Throw** | Throws a steel ball (10 t to 20,000 t) where you click. The bow or side crumples round it, a funnel is flattened and folds over, decks and houses are holed. Grab a ball with **Pull**, even one lodged in her, and swing it as a wrecking ball. |
| **Place** | Puts an iceberg or a mine where you click, drags it elsewhere, or removes it. |

The hammer, slicer, explosion, pull and throw tools also work on icebergs: chip them, cut them in two, blow them up or tow them.

### World and presentation
- **The night of 14 April 1912, 23:40** (button in the panel and in Settings → World), a loose re-creation of the approach: she steams towards the iceberg at 22½ knots, the lookout rings, the bridge turns her away, and the ice opens six compartments along her starboard bow. Then the sinking takes its course. Take the wheel and you can try to miss it.
- **Seabed:** flat, or hills, ridges and canyons, from smooth to rugged, with rocks and sediment. Wrecks settle on the slopes.
- **Land:** islands, a coast or a strait, with cliffs, beaches and forest, or none at all. New islands appear for as long as you keep sailing.
- **Icebergs and mines** are up to you: ahead of her, by hand, scattered at random, or turning up as she sails. What you place is still there at your next visit, if you want it to be.
- **Main menu** over the living scene: play, the night of 1912, or pick the graphics preset. All shaders are compiled behind the loading screen, so play doesn't stutter later.
- **Ocean** with a wave spectrum shared by visuals and physics, a bow wave, wake and foam, and an underwater view with an ROV-style light, where the surface refracts the sky and the ship above it. On a moonless night the water is black, and her lights and the stars show through the surface.
- **Sky and weather:** sun and moon from date, time and latitude, both casting shadows; the moon's phases; clouds lit by either; fog, rain and stars. *Brighten night* makes a moonless night easier to watch; all night its slider is in the bottom right corner while you are above the water (after a few seconds it folds into the ☾ button). Presets from glassy calm to hurricane, plus the night of 1912. Your environment and seabed settings are remembered between visits.
- **Graphics presets:** Low, Medium, High and Ultra, with one suggested for your machine. Bloom, sun shafts, glare and contact shadows on the higher ones, and on High and Ultra a cinematic lens (focus, film colour, grain). AMD FSR 1 upscaling and dynamic resolution hold the frame rate.
- **Cameras:** orbit, chase, bridge and free. Once she breaks, go to the bow or the stern, or fly freely: close to a piece on its way down the free camera falls along with it. Outlines and dashed paths show where each half is and where it will land.
- **Simulated water (High and Ultra, WebGPU):** her hull pushes the sea aside into a real bow wave, Kelvin wake and stern waves, which wash back off her side and are dented by blasts and falling wreckage. Blade tips cavitate by their speed and depth. The sea's surface carries on through holes at the waterline and broken ends, over the lip and down to the water inside. Where it rushes in it is drawn down and foams, and the air driven out rises in bubbles and froth. Water jets in through the damage, pours over bulkheads and sloshes to the low side, in the cutaway and in the animated compartment diagram. Low and Medium keep the lighter effects.
- **Screws:** each makes its own wash, wake and tip-vortex bubbles while it turns and has blades to do it with. The slicer takes them off blade by blade (across the boss, the whole screw). One torn and still driven fast shakes out of balance and throws its blades.
- **Music** — Departure opens on the loading screen and swells into Grand Staircase as the main menu appears. Promenade accompanies the voyage. Adjust the score on the menu or in Settings → Audio.
- **Ambience:** the open sea swells and draws back even in a flat calm, waves wash along her side as you come near, and right by a funnel you can just hear its smoke breathe. Under water the sea is muffled overhead and fades as you go down.
- **Sound:** engines, screws, bow wave, flooding, ice crunching and scraping, the whistle and telegraph gongs, all driven by the physics. Steel groans as the hull nears its limit and crashes as it parts; funnels and wreckage hit the sea with a splash. The whistle needs steam: it weakens as the boilers die and is silent once they are cold or it is under water. Recorded layers follow the ship’s motion and damage. The original piano and strings score “North Atlantic” fades in during play. The waves grow louder and brighter with the sea state and as you come down to the water, and fade as you dive.

## Controls

Press **Play**. (Browsers start sound only after a click or a key.)

| Key | Action |
|---|---|
| W / S | Both telegraphs one notch ahead / astern |
| R / F, T / G | Port, starboard telegraph ahead / astern |
| A / D (hold) | Turn the wheel: bow to port / starboard |
| C | Wheel to midships |
| B (hold) | Horn (while there is steam, and the forward funnel stands above the water) |
| V | Camera: orbit → chase → bridge → free (switches glide, never jump) |
| Z | Free camera on / off. In it W / A / S / D fly, E / Q go up / down, Shift is faster, drag looks round and the wheel moves along the view (R / F and T / G still work the telegraphs) |
| [ / ] | Go to the bow / the stern |
| N | Wreck outlines and paths on / off |
| L | Under water: real darkness instead of the brightened view, until you surface |
| Arrow keys, PageUp / PageDown | Move the camera: fly where you look in free mode; orbit/zoom/tilt in orbit; swing in chase; look in bridge. Shift + arrows = faster |
| Shift + W / A / S / D, Shift + Q / E | Same as the arrows and PageDown / PageUp (WASD alone stays on the telegraphs and wheel) |
| Y | Watertight doors switch |
| X | Cutaway view |
| U / M / H | Show/hide bridge controls / metrics / all panels |
| 0–9 | Tools: camera (no tool), hammer, slicer, explosion, ice, flood, drain, pull, throw, place |
| K | Fold / unfold the key guide |
| Space | Pause |
| Esc | Settings (audio, graphics, physics, key remapping, units, accessibility, camera). The simulation pauses while it is open. "Main menu" is at the bottom. |

- **Mouse:** drag to orbit, right-drag to pan, scroll to zoom. With a tool active the left button uses the tool; right-drag orbits and middle-drag pans. With explosion, flood, drain and throw a click uses the tool and a left drag still orbits.
- **Bridge controls** (bottom): a mahogany panel with two brass engine telegraphs, the wheel, helm indicator, compass and clinometer. Click or scroll on a telegraph to give an order. The red pointer shows the engine room’s reply. A focused dial also accepts arrow keys and Home for Stop. Drag the wheel to steer or double-click it for midships.
- **Screw indicators** under the telegraphs and wheel show drive and blade condition separately. Both wing engines must be running ahead at an average of at least 45 rpm to engage the centre turbine. Coasting means the shaft is still turning without drive. A lost blade can leave the shaft unbalanced at rest and vibrating under load.
- **Compartment strip** (top): water in every compartment. A red outline marks a holed compartment; a red line means water is spilling over the bulkhead.
- **Sandbox panel** (right): pause, the speed of time, a new ship and full ahead at once on top, then four pages:
  - **Damage:** the 1912 damage, repair, doors, cutaway, flooding one compartment, hull strength, weights.
  - **Sky & sea:** weather presets, time of day, moon, wind and waves.
  - **World:** ship traffic, seabed, land, icebergs and mines.
  - **More:** camera and performance.

## Performance

The target is 60 fps on a mid-range GPU. On the development machine (RTX 30 class), with the ship whole at 1920 × 1080: about 200 fps on Low, 170 on Medium, 145 on High and 95 on Ultra. At higher resolutions FSR 1 upscaling takes up the slack: Ultra at 2560 × 1440 goes from 75 to about 110 fps when dynamic resolution is aiming at 120. One full physics step takes 1 to 2 ms in the worker. If it is slow, pick a lower preset under **Graphics** in the main menu. Measurements are logged in [PLAN.md](PLAN.md) §9.

## What's next

From the roadmap in [PLAN.md](PLAN.md):
- **More fluid water:** green water over the bow and her pieces rocking in each other's waves (the rest of "Fluid water" in PLAN.md is in).
- Pieces that bend and break again on their own under the sea's loads.
- Further out: a higher-detail model, replay and save, passengers, and a walkable interior.

## Layout

```
src/
  main.ts                   app start-up and the frame loop: scene, physics host, cameras, tools, panels
  core/math.ts              vector/quaternion helpers, constants (sim code has no three.js dependency)
  ship/titanic/             particulars, subdivision, machinery, exterior data (approximate; published vs estimated values labelled)
  ship/HullForm.ts          parametric Olympic-class hull + table of offsets + form hydrostatics
  ship/HullMesh.ts          offsets → closed triangle meshes
  ship/HullProfile.ts       visible deck-edge line: islands, wells, sheer, promenade openings
  ship/ShipPhysics.ts       rigid pieces, hydro, mass, flooding, girder, breaks, pulls (headless)
  ship/GroundContact.ts     hull against hilly ground, slopes and shores
  ship/ShipEntity.ts        physics + visuals + render interpolation; one clipped copy per piece
  sim/Hydrostatics.ts       pressure integration over the hull mesh (clipped at the free surface)
  sim/Hydrodynamics.ts      damping, resistance, cross-flow drag
  sim/MassModel.ts          weights → mass, COM, inertia
  sim/Compartments.ts       compartment volumes + free-surface solver
  sim/Flooding.ts           flooding network (orifices, weirs, doors, bulkhead tears)
  sim/HullGirder.ts         weight/buoyancy curves, shear, bending, plastic bend, fatigue, deflection
  sim/HullDamage.ts         plate cells, dents, seams, tears, cuts, blasts, deck damage → openings
  sim/Obstacles.ts          icebergs and mines: contact, crushing, calving, blasts
  sim/IceShape.ts           shape of an iceberg, shared by physics and drawing
  sim/Night1912.ts          a scripted approximation of the approach, the orders and the collision of 14 April 1912
  sim/Propulsion.ts         engines, turbine, propeller thrust, rudder
  sim/physics.worker.ts     the simulation loop on its own thread
  sim/PhysicsHost.ts        main-thread side: commands out, state in, main-thread fallback
  sim/ShipState.ts          worker messages; mirrors the worker's state (pieces, breaks) on the main thread
  sim/*.test.ts, *.scenario.ts  tests and headless trials
  render/ship/              exterior and interior builders, hull material, bend shader, torn plating
  render/ShipVisuals.ts     ship assembly: hull livery, superstructure, funnels, masts, screws, rudder
  render/FunnelFall.ts      funnels and masts coming down (hinge, free body, collisions)
  render/HullDamageView.ts  damage texture + dented hull vertices
  render/CutawayView.ts     x-ray view with bulkheads, floodwater and breach markers
  render/Effects.ts         wash, wake, foam, smoke, steam, explosions, sparks, spray
  render/SinkingFx.ts       air bursts as the hull goes under
  render/TerrainView.ts     seabed and land, drawn in tiles as you go
  render/ObstacleView.ts    icebergs and mines
  render/PostFX.ts          bloom, sun shafts, glare, lens, anti-aliasing, FSR 1 upscaling
  render/water/              simulated water on screen: floodwater, spills, water through holes, cavitation
  world/water/               the simulated sea round her (WebGPU compute)
  render/ContactShade.ts    soft shadows where things meet (High, Ultra)
  render/WaterShafts.ts     light shafts under water
  render/Textures.ts        plating, rust, planks: made in code
  render/MenuCamera.ts      the shots behind the main menu
  render/AdaptiveResolution.ts  dynamic resolution
  render/CameraRig.ts       orbit / chase / bridge / free cameras
  world/Waves.ts            wave spectrum (one source of truth for visuals and physics)
  world/Ocean.ts            camera-centred ocean, foam, refraction, hull mask
  world/Terrain.ts          seabed and land: one endless function of place, and the grid the hull touches
  world/WorldObjects.ts     placing icebergs and mines, and remembering them
  world/Environment.ts      sun and moon, fog, lighting
  world/Sky.ts              sky and clouds
  world/WaterLight.ts       light in and under the water
  world/WaterSim.ts         where a fluid simulation of the water will plug in
  world/EnvPresets.ts       weather presets + persistence
  world/Weather.ts          stars, rain
  audio/                    Web Audio engine, ship sounds, world sounds
  ui/                       loading screen, main menu, bridge, HUD, compartment strip, damage tools, sandbox panel, settings, theme
```

## License

Hullfall is a fan-made game. It is not affiliated with or endorsed by any company or organisation connected with RMS Titanic, and it does not claim to be historically or technically exact.

Copyright 2026 KashRTX. Licensed under the [Apache License 2.0](LICENSE).

The original score uses CC0 instrument recordings. See [audio source notes](public/audio/CREDITS.txt) for the sample licenses.

The libraries it uses keep their own licenses: three.js and Tweakpane (MIT), Rapier (Apache 2.0).
