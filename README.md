# Hullfall: 3D Sinking Ship Sandbox

**[▶ Play it in your browser](https://hullfall.netlify.app/)** (desktop Chrome or Edge, nothing to install)

![The three sisters, Britannic, Olympic and Titanic, at sea in the evening light](docs/images/golden-three-sisters.webp)

A physics-driven sandbox in the browser where you sail, wreck and sink full-size ships modelled on the three Olympic-class sisters: **RMS Titanic**, **RMS Olympic** (as built in 1911) and **HMHS Britannic** (in her hospital-ship service). Sail any one of them, put the others on the sea beside her, and ram, slice or blow up whichever you like. Nothing is scripted. She floats on the waves, floods compartment by compartment, and bends, cracks and breaks under her own weight. When you take the tools to her, the same physics decides what happens.

You can play out a version of the 1912 night, or take her apart: slice her into pieces, blow the funnels off, lift the bow with a winch and work it up and down until the hull snaps, then follow the pieces down to the seabed.

> **Not a replica, and not a historical record.** Hullfall combines procedural geometry and water with sampled and synthesized audio. The ships are approximations built from published dimensions and general reference drawings; many details are estimated or simplified, and some are missing. The physics uses simplified engineering models with tuned values, not a validated engineering or forensic analysis. How she floods, breaks and sinks here is a plausible outcome of those models, not a reconstruction of what happened in 1912. Treat it as a game.

## The three sisters

| | |
|---|---|
| ![RMS Olympic at dusk, the low sun warm on her funnels and plating](docs/images/olympic-dusk-glow.webp) | ![HMHS Britannic against an ember sky, her hospital lamps lit](docs/images/britannic-ember.webp) |
| **Olympic** as built in 1911, in the last of the sun | **Britannic** at dusk, hospital lamps and red crosses lit |
| ![Olympic in silhouette against the afterglow](docs/images/olympic-ember.webp) | ![Britannic in the evening light, white hull and green band glowing](docs/images/britannic-dusk-glow.webp) |
| **Afterglow**: a sky lit by the sun and moon from date, time and latitude | **Hospital ship**: white hull, green band, gantry davits |
| ![Olympic in the morning, smoke trailing from her funnels](docs/images/olympic-morning.webp) | ![Britannic pitching into a hurricane sea under a grey sky](docs/images/storm-bow-down.webp) |
| **Morning** with Olympic | **Heavy weather**: she rides a simulated sea, from glassy calm to hurricane |
| ![Olympic's stern at dusk, ensign flying](docs/images/olympic-stern-dusk.webp) | ![Titanic, Olympic and Britannic together under the evening sky](docs/images/dusk-three-sisters.webp) |
| **Olympic's counter stern** | **Together**: sail one, put the others on the sea beside her |

## Titanic

| | |
|---|---|
| ![Titanic at full ahead at dusk, her bow wave breaking white](docs/images/titanic-full-ahead-dusk.webp) | ![Along Titanic's plating at speed, portholes lit and foam streaming aft](docs/images/titanic-along-hull.webp) |
| **Full ahead**: 22 knots, pushing up her own bow wave | **Riveted steel**, portholes lit, the sea streaming past |
| ![Titanic bearing down on the iceberg on the night of 14 April 1912](docs/images/titanic-1912-iceberg.webp) | ![Titanic passing a pinnacle iceberg at dusk](docs/images/titanic-iceberg-dusk.webp) |
| **The night of 1912**: the iceberg dead ahead | **Icebergs**, solid above the water and below it |
| ![Titanic down by the head, stern lifting, lights still burning](docs/images/titanic-sinking.webp) | ![Titanic's stern standing up out of the sea, screws in the air, lifeboats nearby](docs/images/titanic-stern-plunge.webp) |
| **She sinks by the physics**, compartment by compartment | **She breaks under her own weight**: the stern rises with her screws clear of the sea |
| ![Under the counter stern at full ahead, tip vortices spiralling off the screws](docs/images/underwater-screws.webp) | ![Titanic silhouetted against the afterglow](docs/images/titanic-ember.webp) |
| **Below the waterline**: the screws cavitating at full ahead | **Dusk** over the North Atlantic |

*Captured in Hullfall with simulated water, most on Ultra graphics with the lens effects off, rendered at 3840 × 2160 and reduced to 1920 × 1080. The 1912 sinking was run at up to 60× time.*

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
| `npm run scenario` | Headless trials: the model's 1912 sinking timeline, the iceberg of 1912 and the mine of 1916 on each sister, speed trials and turning circle (about 4 min) |
| `npm run build` | Typecheck and production build into `dist/` |

The ship physics runs in a Web Worker on its own CPU core, so high time scales don't slow the frame rate (the panel's "Achieved ×" shows the real speed). To run the physics on the main thread for comparison, open http://localhost:5173/?physics=main. The app also falls back to the main thread by itself if a worker can't be created.

## What's in it

### The ships
- **Full-size approximations of Titanic, Olympic and Britannic**, generated in code from published dimensions and general reference drawings (simplified and partly estimated): hull from a table of offsets, well decks, counter stern, superstructure, open promenades, bridge and wheelhouse, four funnels (the fourth a dummy), masts and rigging, lifeboats, portholes and windows.
- **Interior:** 16 watertight compartments laid out after the 1912 British inquiry figures, with decks, bulkheads and floodwater you can see in the cutaway (X-ray) view.
- **Machinery** arranged like Titanic's: two reciprocating engines driving the wing screws (ahead and astern), and a low-pressure turbine driving the centre screw (ahead only). They are tuned to roughly match the published trial figures: 22 kn at 75 rpm. Boilers lose steam as they flood, and the lights dim and fail.

### The three sisters

Choose **New voyage** on the main menu to sail RMS Titanic, RMS Olympic (1911) or HMHS Britannic, and pick the waters, the weather and the time of day; the ship on the menu changes to the one you choose. **Continue** picks up your last voyage where you left it, damage and all. Change ship at any time from the settings menu.

- **Olympic** as built in 1911: her open forward A deck promenade, B deck windows in her own bays, and her own running gear.
- **Britannic** in hospital service: white hull with the green band and red crosses, gantry davits with boats in tiers, and at night the green lamps along her promenade and her lit crosses.

Britannic has a 94 ft beam, higher transverse bulkheads and an estimated 0.9 m of clearance before impact dents reach her inner machinery-space skin. The ward porthole option increases the effective open area on E and F decks when submerged. The six-forward-breach test uses still water, closed doors and secured ports. Other damage patterns can sink her.

Put the other sisters on the sea with the **Place** tool: click the sea and drag the way her bow should point, drag a ship to move her, or click one to set her speed and course. Or open **World → Ship traffic**, choose a sister, the approach, gap and engine order, and **Spawn / reposition ship** (Head-on with Full engines makes a collision); **Keep on reload** remembers the lineup on this device. Aim the same destruction tools at any of them. Click any ship with no tool in hand for her condition at a glance: integrity, buoyancy left, plating open to the sea, hull girder load, flooding, screws and funnels.

### Ships that sail on their own (AI)

The other sisters are not only scenery. Turn on **World → Ship traffic → Ships that appear on their own** and the sea fills with Olympic and Britannic (one of each at most), steering themselves with a navigator of their own:

- **Keeping off the land.** Each looks ahead for shoals and shores and turns away in time, and slows as the room runs out.
- **The rule of the road.** She gives way to a ship on her starboard bow or head-on, stands on to one on her port bow, turns the way that takes her furthest off, and stops or goes astern when there is no room. (A ship that is steaming at you at 22 knots cannot always be avoided: a liner needs about a kilometre to stop and turns in about 1,200 m.)
- **Choosing a way to sail.** *Off*, *A few*, *Busy*, or *Sail together*, where they join you on your quarters and keep station on you through your turns. Ships that wander too far off, or cannot get on, are taken out of the sea again; ships you place yourself are only ever taken away by you.
- **Orders for any ship at sea.** Choose a ship in **Ship traffic** and tell her to **mind her own business**, **follow me** (in a vee on your quarters, in line astern, abreast, or in echelon either side: pick the formation), **ram me**, or **hold her course**. A ship sent to ram makes for where you will be, backs off and lines up if you are abeam and close instead of circling, runs in at 22 knots, and gives up and goes about her business once your ship is sinking, broken or ashore.
- **Hurt ships stop.** One that is holed, broken or aground stops steering and lies where she is; the destruction tools work on all of them.
- **A camera on any ship at sea.** A small **Ships** pill at the bottom of the screen lists every other ship, with its distance. Click one, or press **Tab** (Shift+Tab goes back), to put the camera on her and look round freely; Tab through to your own ship to come back.

**Ships against ships.** A bow driven into another ship's side crushes in like a knife and stays embedded; 45,000 tons does not bounce. Kept going, it shoves the other ship sideways through the water, pushing up a wave along her side. The riveted seams either side of the gash unzip fore and aft while the bow bears on them. Funnels can come down from the shock or a heavy list. Hulls close abeam draw together, as Olympic drew in HMS Hawke in 1911. Turning screws slice the plating they meet and lose their blade tips doing it, as they do against ice or the seabed; a mine touched by a blade goes off.

Each liner has its own machinery, flooding, structural damage and breakable fittings. These are period interpretations of Olympic before her refit and Britannic in hospital service. They share the class hull lines, compartment layout and machinery model. The powered davits are visual fittings. Contacts between ships use spheres along each hull and the other hull's real sections, with the crushing force growing as the bow goes deeper. Each extra sister runs her physics on her own worker thread and is drawn in less detail with distance. The 1912 voyage keeps traffic out.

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
- **What if her sisters had met that iceberg?** Choose the ship for the night of 1912 and put a sister on the same course against the same ice, with the same damage to her outer plating. Olympic as built in 1911 was Titanic's twin below the waterline: she floods the same six spaces and founders the same way. Britannic, built after the disaster, has an inner skin along her boiler and engine rooms and higher bulkheads: the ice floods only her forepeak and first three holds, and she stays afloat, down by the head. (`npm run scenario` runs all three.) A ship that lives through the night, by missing the ice or by staying afloat, is seen in to New York on the day she would have arrived.
- **The morning of 1916:** 21 November, 08:12, the Kea Channel. A mine laid by U-73 goes off against Britannic's starboard bow: she lurches and rolls, the forepeak and first three holds open, water runs aft to boiler room 6, and the door to boiler room 5 is jammed. Captain Bartlett turns her for Kea to beach her, her engines kept running: two boats lowered without orders are drawn into her screws as they lift clear astern. Her lower-deck ports were open to air the wards: as she lists to starboard the sea comes in at them, and she founders in about 55 minutes (09:07 in 1916). At 269 m long in 120 m of water, her bow strikes the bottom while her stern is still afloat; the bow buckles, but she goes down whole and settles on her starboard side. With her ports shut she floats. Put Titanic or Olympic in her place (no inner skin, lower bulkheads) and they go in about 45 minutes. A ship that lives through it reaches Mudros. Calibrated like 1912: the mine's openings are set down (DAMAGE_1916), the rest is the physics.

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
| **Place** | Puts a sister ship, an iceberg or a mine where you click. Drag to aim a ship's bow or move anything placed; click a ship to set her speed and course. |

The hammer, slicer, explosion, pull and throw tools also work on icebergs: chip them, cut them in two, blow them up or tow them.

### World and presentation
- **The morning of 21 November 1916** (on the main menu, with any sister and her ports open or shut; also in the panel and in Settings → World): Britannic and the mine in the Kea Channel, as above.
- **The night of 14 April 1912, 23:40** (on the main menu, with Titanic or either sister in her place; also in the panel and in Settings → World), a loose re-creation of the approach: she steams towards the iceberg at 22½ knots, the lookout rings, the bridge turns her away, and the ice opens six compartments along her starboard bow. Then the sinking takes its course. Take the wheel and you can try to miss it.
- **Seabed:** flat, or hills, ridges and canyons, from smooth to rugged, with rocks and sediment. Wrecks settle on the slopes.
- **Land:** islands, a coast or a strait, with cliffs, beaches and forest, or none at all. New islands appear for as long as you keep sailing.
- **Icebergs and mines** are up to you: ahead of her, by hand, scattered at random, or turning up as she sails. What you place is still there at your next visit, if you want it to be.
- **Main menu** over the living scene: continue, a new voyage, the night of 1912, a short tutorial, or the graphics preset. The loading screen shows the sisters in a different order each visit. All shaders are compiled behind the loading screen, so play doesn't stutter later.
- **Ocean** with a wave spectrum shared by visuals and physics, a bow wave, wake and foam, and an underwater view with an ROV-style light, where the surface refracts the sky and the ship above it. On a moonless night the water is black, and her lights and the stars show through the surface.
- **Sky and weather:** sun and moon from date, time and latitude, both casting shadows; the moon's phases; clouds lit by either; fog, rain and stars. *Brighten night* makes a moonless night easier to watch; all night its slider is in the bottom right corner while you are above the water (after a few seconds it folds into the ☾ button). Presets from glassy calm to hurricane, plus the night of 1912. Your environment and seabed settings are remembered between visits.
- **Graphics presets:** Low, Medium, High and Ultra, with one suggested for your machine. Bloom, sun shafts, glare and contact shadows on the higher ones, and on High and Ultra a cinematic lens (focus, film colour, grain). AMD FSR 1 upscaling and dynamic resolution hold the frame rate.
- **Cameras:** orbit, chase, bridge and free. Once she breaks, go to the bow or the stern, or fly freely: close to a piece on its way down the free camera falls along with it. Outlines and dashed paths show where each half is and where it will land.
- **Simulated water (High and Ultra, WebGPU):** her hull pushes the sea aside into a real bow wave, Kelvin wake and stern waves, which wash back off her side and are dented by blasts and falling wreckage. Blade tips cavitate by their speed and depth. The sea's surface carries on through holes at the waterline and broken ends, over the lip and down to the water inside. Where it rushes in it is drawn down and foams, and the air driven out rises in bubbles and froth. Water jets in through the damage, pours over bulkheads and sloshes to the low side, in the cutaway and in the animated compartment diagram. Low and Medium keep the lighter effects.
- **Screws:** each makes its own wash, wake and tip-vortex bubbles while it turns and has blades to do it with. The slicer takes them off blade by blade (across the boss, the whole screw). One torn and still driven fast shakes out of balance and throws its blades.
- **Music** — Departure opens on the loading screen and swells into Grand Staircase as the main menu appears. At sea the score moves through Horizon, Headlands, Promenade and Westward. Mist accompanies rain and fog, while Squall signals heavy seas, high winds or rapid flooding. Night Watch accompanies historical voyages. Narrow Passage builds quietly when the projected course puts ice or a mine within 16 seconds of contact. Last Light takes over at evacuation, breakup or foundering. Adjust the score on the menu or in Settings → Audio.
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
| Tab / Shift+Tab | Camera on the next / previous ship at sea (your own ship is in the list too) |
| K | Fold / unfold the key guide |
| Space | Pause (the game also pauses by itself, and goes quiet, when its window is out of focus: a setting) |
| Esc | Settings (audio, graphics, physics, key remapping, units, accessibility, camera). The simulation pauses while it is open. "Main menu" is at the bottom. |

- **Mouse:** drag to orbit, right-drag to pan, scroll to zoom. With a tool active the left button uses the tool; right-drag orbits and middle-drag pans. With explosion, flood, drain and throw a click uses the tool and a left drag still orbits.
- **Bridge controls** (bottom): a mahogany panel with two brass engine telegraphs, the wheel, helm indicator, compass and clinometer. Click or scroll on a telegraph to give an order. The red pointer shows the engine room’s reply. A focused dial also accepts arrow keys and Home for Stop. Drag the wheel to steer or double-click it for midships.
- **Screw indicators** under the telegraphs and wheel show drive and blade condition separately. Both wing engines must be running ahead at an average of at least 45 rpm to engage the centre turbine. Coasting means the shaft is still turning without drive. A lost blade can leave the shaft unbalanced at rest and vibrating under load.
- **Compartment strip** (top): water in every compartment. A red outline marks a holed compartment; a red line means water is spilling over the bulkhead.
- **Sandbox panel** (right): pause, the speed of time, a new ship and full ahead at once on top, then four pages:
  - **Damage:** the 1912 damage, repair, doors, cutaway, flooding one compartment, hull strength, weights.
  - **Sky & sea:** weather presets, time of day, moon, wind and waves.
  - **World:** ship traffic (ships that appear on their own, placing ships, and telling each what to do), seabed, land, icebergs and mines.
  - **More:** camera and performance.

## Performance

The target is 60 fps on a mid-range GPU. On the development machine (RTX 30 class), with the ship whole at 1920 × 1080: about 200 fps on Low, 170 on Medium, 145 on High and 95 on Ultra. At higher resolutions FSR 1 upscaling takes up the slack: Ultra at 2560 × 1440 goes from 75 to about 110 fps when dynamic resolution is aiming at 120. One full physics step takes 1 to 2 ms in the worker. If it is slow, pick a lower preset under **Graphics** in the main menu. Measurements are logged in [PLAN.md](PLAN.md) §9.

## What's next

From the roadmap in [PLAN.md](PLAN.md):
- **More fluid water:** green water over the bow and her pieces rocking in each other's waves (the rest of "Fluid water" in PLAN.md is in).
- **Distress calls:** an SOS button, a healthy ship that answers and takes your boats aboard, watches you go down and sails away, and then hands you command of her. The design is written up in [PLAN.md](PLAN.md); it is not built yet.
- Other ships sounding their horns as they pass, a chart of safe water with a skip, and a short burst of 24 knots to reach a rescue in time.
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
  sim/TrafficAI.ts          the navigator of a ship that sails herself: land and shoals, the rule of the road, station keeping, ramming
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
  world/Fleet.ts            the other liners: one physics world each, their helm and telegraph
  world/Traffic.ts          which ships are at sea on their own, and what each is doing (business, follow, ram)
  world/WorldObjects.ts     placing icebergs and mines, and remembering them
  world/Environment.ts      sun and moon, fog, lighting
  world/Sky.ts              sky and clouds
  world/WaterLight.ts       light in and under the water
  world/WaterSim.ts         where a fluid simulation of the water will plug in
  world/EnvPresets.ts       weather presets + persistence
  world/Weather.ts          stars, rain
  audio/                    Web Audio engine, ship sounds, world sounds
  ui/ShipFocus.ts           the list of ships and the camera on any of them
  ui/                       loading screen, main menu, bridge, HUD, compartment strip, damage tools, sandbox panel, settings, theme
```

## License

Hullfall is a fan-made game. It is not affiliated with or endorsed by any company or organisation connected with RMS Titanic, RMS Olympic or HMHS Britannic, and it does not claim to be historically or technically exact.

Copyright 2026 KashRTX. Licensed under the [Apache License 2.0](LICENSE).

The original score uses CC0 instrument recordings. See [audio source notes](public/audio/CREDITS.txt) for the sample licenses.

The libraries it uses keep their own licenses: three.js and Tweakpane (MIT), Rapier (Apache 2.0).
