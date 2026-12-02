import { ORION_STATION } from "./orion-station";
import { SOLARIS_DOCK } from "./solaris-dock";
import type { MapDef } from "./types";

/**
 * All selectable maps. To add an arena, create `src/maps/<id>.ts` exporting a
 * `MapDef` and append it here; the setup screen lists every entry.
 */
export const MAPS: readonly MapDef[] = [ORION_STATION, SOLARIS_DOCK];

export const DEFAULT_MAP_ID = ORION_STATION.id;

/** Find a map by id, falling back to the default map. */
export function getMap(id: string): MapDef {
  return MAPS.find(m => m.id === id) ?? ORION_STATION;
}
