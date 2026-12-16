/**
 * Render layers. Every camera that draws the scene sees MAIN; the main camera (and the sun's shadow, which
 * takes the main camera's layers) also sees DETAIL, which the sea's mirror does not: the reflection is drawn at
 * reduced resolution and smeared by the waves, so rigging, rails and what is only a few pixels across cost a
 * draw there and show nothing. LOD and CUT are seen by no camera (too small on screen to draw; outside this hull
 * piece's length).
 */
export const LAYER = {
  MAIN: 0,
  DETAIL: 1,
  LOD: 30,
  CUT: 31,
} as const;

export const MASK = {
  MAIN: 1 << LAYER.MAIN,
  DETAIL: 1 << LAYER.DETAIL,
  LOD: 1 << LAYER.LOD,
  CUT: 1 << LAYER.CUT,
} as const;
