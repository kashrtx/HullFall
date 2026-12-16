/**
 * The water the ship moves, drawn without simulating it: the wake, bow wave, hull foam and her own waves in the
 * sea shader (world/Ocean.ts), and the screw wash and bow crest (render/Effects.ts). Spray is thrown either way:
 * over a simulated sea it goes by that sea's height along her waterline.
 *
 * One switch for all of it. It stays the choice for low settings; a simulated sea around the ship turns it off
 * and draws its own instead. Splashes, smoke, steam, explosions and air from flooding spaces are not part of it.
 */
export const staticWater = { on: true };
