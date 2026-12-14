# Hullfall: 3D Sinking Ship Sandbox

**[▶ Play it in your browser](https://hullfall.netlify.app/)** (desktop Chrome or Edge, nothing to install)

![Titanic at sunset, her lights reflected in a flat calm sea](docs/images/sunset.webp)

A physics-driven sandbox in the browser where you sail, wreck and sink RMS Titanic at 1:1 scale. Nothing is scripted. She floats on the waves, floods compartment by compartment, and bends, cracks and breaks under her own weight. When you take the tools to her, the same physics decides what happens.

You can replay the 1912 night, or take her apart: slice her into pieces, blow the funnels off, lift the bow with a winch and work it up and down until the hull snaps, then follow the pieces down to the seabed.

| | |
|---|---|
| ![Titanic from the bow in daylight, mirrored in still water](docs/images/bow.webp) | ![The ship broken in two at dusk, steam pouring from her](docs/images/breaking.webp) |
| **1:1 scale**, built in code from published plans | **She breaks under her own weight**, and each piece floats or sinks by itself |
| ![The bow folded up like an accordion behind a steel ball](docs/images/crumpled-bow.webp) | ![A funnel folded over after being struck](docs/images/funnel.webp) |
| **The hull crumples**: a 5,000-tonne ball, head-on | **Funnels buckle** and fold over where they are hit |

![The hull seen from below the surface, with waves overhead](docs/images/underwater.webp)

*Dive under her: the sky and the ship above show through the waves, bent by the water. Every picture here is straight from the game.*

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
| `npm test` | Physics tests: hydrostatics against analytic results, flooding, damage, breakup, pull bending, the Titanic calibration |
| `npm run scenario` | Headless trials: the 1912 sinking timeline, speed trials and turning circle (about 2 min) |
| `npm run build` | Typecheck and production build into `dist/` |

The ship physics runs in a Web Worker on its own CPU core, so high time scales don't slow the frame rate (the panel's "Achieved ×" shows the real speed). To run the physics on the main thread for comparison, open http://localhost:5173/?physics=main. The app also falls back to the main thread by itself if a worker can't be created.

## What's in it

### The ship
- **Titanic at 1:1**, built in code from published dimensions and deck plans: hull from a table of offsets, well decks, counter stern, superstructure, open promenades, bridge and wheelhouse, four funnels (the fourth a dummy), masts and rigging, lifeboats, portholes and windows.
- **Interior:** 16 watertight compartments from the 1912 British inquiry data, with decks, bulkheads and floodwater you can see in the cutaway (X-ray) view.
- **Machinery** as Titanic's actually worked: two reciprocating engines driving the wing screws (ahead and astern), and a low-pressure turbine driving the centre screw (ahead only). They are calibrated to the trials: 22 kn at 75 rpm. Boilers lose steam as they flood, and the lights dim and fail.

### Physics
- **Buoyancy** comes from pressure integrated over the hull against the actual wave surface, so she heaves, rolls and pitches in any sea.
- **Flooding:** water pours in through holes, flows through open doors and torn bulkheads, spills over bulkhead tops, and runs to the low end as she trims and lists.
- **Hull strength:** the hull is treated as one long beam (the hull girder), with shear, bending and stress along it.
  - **Overload:** she bends for good, then a crack runs through the deck or keel and she breaks at the crack.
  - **After the break:** the double bottom holds as a hinge for a while, then tears.
  - **Fatigue:** working the hull up and down past yield fatigues the steel until it cracks through.
- **Breaks anywhere, into any number of pieces** (up to 24, at least 6 m each). Every piece floats, floods, sinks and can be cut again, and the water comes in the moment she parts.
- **Funnels and masts** come down when she lists, breaks or goes under, or when you knock them off. They pivot, snap their guy wires, hit the decks, go over the side and sink.
- **Seabed** from 40 m to the real 3,800 m. Pieces strike it and are damaged.
- **Icebergs** are solid, above the water and below it, with ledges that reach out under the surface.
  - **A glancing blow** opens seams along her side, like the real one.
  - **Head-on at full speed** her bow folds up by some 20 m, the first three to five compartments flood, and the ice is gouged and breaks. Small bergs she smashes.
- **Running aground:** she ploughs into the shore, her bottom is scraped and torn, and she stays there.
- **The 1912 scenario:** the iceberg damage floods the bow, she breaks near the after expansion joint at about 02:09, and founders at 02:11 (historically 02:20).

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
- **Re-enact 14 April 1912, 23:40** (button in the panel and in Settings → World): she steams towards the iceberg at 22½ knots, the lookout rings, the bridge turns her away, and the ice opens six compartments along her starboard bow. Then the sinking takes its course. Take the wheel and you can try to miss it.
- **Seabed:** flat, or hills, ridges and canyons, from smooth to rugged, with rocks and sediment. Wrecks settle on the slopes.
- **Land:** islands, a coast or a strait, with cliffs, beaches and forest, or none at all. New islands appear for as long as you keep sailing.
- **Icebergs and mines** are up to you: ahead of her, by hand, scattered at random, or turning up as she sails. What you place is still there at your next visit, if you want it to be.
- **Ocean** with a wave spectrum shared by visuals and physics, a bow wave, wake and foam, and an underwater view with an ROV-style light, where the surface refracts the sky and the ship above it. On a moonless night the water is black, and her lights and the stars show through the surface.
- **Sky and weather:** sun from date, time and latitude; clouds, fog, rain and stars. Presets from glassy calm to hurricane, plus the night of 1912. Your environment and seabed settings are remembered between visits.
- **Post-processing:** bloom, sun shafts and lens glare. Dynamic resolution holds the frame rate.
- **Cameras:** orbit, chase, bridge and free. The free camera dives underwater, flies fast at depth, and can auto-follow the piece still afloat.
- **Sound:** synthesised engines, screws, flooding, impacts, ice scraping, the whistle and telegraph gongs, all driven by the physics.

## Controls

Click once in the page (or press a key) to start the sound; browsers need a gesture first.

| Key | Action |
|---|---|
| W / S | Both telegraphs one notch ahead / astern |
| R / F, T / G | Port, starboard telegraph ahead / astern |
| A / D (hold) | Turn the wheel: bow to port / starboard |
| C | Wheel to midships |
| B (hold) | Whistle |
| V | Camera: orbit → chase → bridge → free (switches glide, never jump) |
| Arrow keys, PageUp / PageDown | Move the camera: fly where you look in free mode; orbit/zoom/tilt in orbit; swing in chase; look in bridge. Shift + arrows = faster |
| Shift + W / A / S / D, Shift + Q / E | Same as the arrows and PageDown / PageUp (WASD alone stays on the telegraphs and wheel) |
| Y | Watertight doors switch |
| X | Cutaway view |
| U / M / H | Show/hide bridge controls / metrics / all panels |
| 0–9 | Tools: camera (no tool), hammer, slicer, explosion, ice, flood, drain, pull, throw, place |
| K | Fold / unfold the key guide |
| Space | Pause |
| Esc | Settings (audio, graphics, physics, key remapping, units, accessibility, camera). The simulation pauses while it is open. |

- **Mouse:** drag to orbit, right-drag to pan, scroll to zoom. With a tool active the left button uses the tool; right-drag orbits and middle-drag pans. With explosion, flood, drain and throw a click uses the tool and a left drag still orbits.
- **Bridge controls** (bottom): click an order on a telegraph or scroll over it; drag the wheel, and double-click it for midships.
- **Compartment strip** (top): water in every compartment. A red outline marks a holed compartment; a red line means water is spilling over the bulkhead.
- **Sandbox panel** (right):
  - Environment presets and sliders.
  - Hull strength readout, and a "Show bending ×" slider to exaggerate the bend.
  - Wreck & seabed depth, flooding and damage, the 1912 scenario.
  - Time scale, reset, and "Start under way".

## Performance

The target is 60 fps on a mid-range GPU. On the development machine she runs at about 133 fps whole and about 63 fps in five pieces, with the worst frame at a break around 47 ms. One full physics step takes about 2.4 ms in the worker. Measurements are logged in [PLAN.md](PLAN.md) §9.

## What's next

From the roadmap in [PLAN.md](PLAN.md):
- Pieces that bend and break again on their own under the sea's loads.
- Cheaper drawing of many pieces.
- Visible crumpling around blasts and tears.
- Lifeboats, deckhouses and other parts that come off.
- Water that reacts to the ship: cavitation at the screws, sloshing in flooded compartments, and a GPU wave grid so the hull and falling pieces push water aside.
- Further out: a higher-detail model, replay and save, passengers and lifeboats, and a walkable interior.

## Layout

```
src/
  main.ts                   app start-up and the frame loop: scene, physics host, cameras, tools, panels
  core/math.ts              vector/quaternion helpers, constants (sim code has no three.js dependency)
  ship/titanic/             particulars, subdivision, machinery, exterior data (sources cited; published vs estimated labelled)
  ship/HullForm.ts          parametric Olympic-class hull + table of offsets + form hydrostatics
  ship/HullMesh.ts          offsets → closed triangle meshes
  ship/HullProfile.ts       visible deck-edge line: islands, wells, sheer, promenade openings
  ship/ShipPhysics.ts       rigid pieces, hydro, mass, flooding, girder, breaks, pulls (headless)
  ship/GroundContact.ts     hull against hilly ground, slopes and shores
  ship/ShipEntity.ts        physics + visuals + render interpolation; one clipped copy per piece
  sim/Hydrostatics.ts       exact pressure integration over the hull (clipped at the free surface)
  sim/Hydrodynamics.ts      damping, resistance, cross-flow drag
  sim/MassModel.ts          weights → mass, COM, inertia
  sim/Compartments.ts       compartment volumes + free-surface solver
  sim/Flooding.ts           flooding network (orifices, weirs, doors, bulkhead tears)
  sim/HullGirder.ts         weight/buoyancy curves, shear, bending, plastic bend, fatigue, deflection
  sim/HullDamage.ts         plate cells, dents, seams, tears, cuts, blasts, deck damage → openings
  sim/Obstacles.ts          icebergs and mines: contact, crushing, calving, blasts
  sim/IceShape.ts           shape of an iceberg, shared by physics and drawing
  sim/Night1912.ts          the approach, the orders and the collision of 14 April 1912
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
  render/PostFX.ts          bloom, sun shafts, glare, anti-aliasing
  render/AdaptiveResolution.ts  dynamic resolution
  render/CameraRig.ts       orbit / chase / bridge / free cameras
  world/Waves.ts            wave spectrum (one source of truth for visuals and physics)
  world/Ocean.ts            camera-centred ocean, foam, refraction, hull mask
  world/Terrain.ts          seabed and land: one endless function of place, and the grid the hull touches
  world/WorldObjects.ts     placing icebergs and mines, and remembering them
  world/Environment.ts      sun position, sky, clouds, fog, lighting
  world/EnvPresets.ts       weather presets + persistence
  world/Weather.ts          stars, rain
  audio/                    Web Audio engine, ship sounds, world sounds
  ui/                       bridge, HUD, compartment strip, damage tools, sandbox panel, settings
```

## License

Copyright 2026 KashRTX. Licensed under the [Apache License 2.0](LICENSE).

The libraries it uses keep their own licenses: three.js and Tweakpane (MIT), Rapier (Apache 2.0).
