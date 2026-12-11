/** Local map UI contract: per-spot keys are scoped to the map and source task. */
export function taskSpawnKey(mapId, taskId, objectiveId, point) {
  return JSON.stringify([mapId, taskId, objectiveId, point.x, point.y ?? null, point.z]);
}

export const DOLL_CATEGORIES = Object.freeze(['PMC', 'Scav', 'Boss', '商人']);
