function mapIds(objective) {
  const ids = [...(objective.maps || []), ...(objective.zones || []).map(point => point.map),
    ...(objective.spots || []).map(point => point.map)];
  return new Set(ids.map(map => typeof map === 'string' ? map : map?.id).filter(Boolean));
}

function questItemId(objective) {
  const item = objective.questItem ?? objective.item;
  return typeof item === 'string' ? item : item?.id;
}

const dependenciesByTask = new WeakMap();

export function questItemDependencies(task) {
  if (!task) return new Map();
  const cached = dependenciesByTask.get(task);
  if (cached) return cached;
  const objectives = task.objectives || [];
  const pickups = objectives.filter(objective => objective?.id && objective.type === 'findQuestItem' && questItemId(objective));
  const dependencies = new Map();
  for (const objective of objectives) {
    if (!objective?.id || !['plantQuestItem', 'plantItem'].includes(objective.type)) continue;
    const item = questItemId(objective);
    const maps = mapIds(objective);
    if (!item || !maps.size) continue;
    const prerequisites = pickups.filter(pickup => {
      if (questItemId(pickup) !== item) return false;
      const pickupMaps = mapIds(pickup);
      return pickupMaps.size > 0 && [...pickupMaps].every(map => !maps.has(map));
    });
    if (prerequisites.length) dependencies.set(objective.id, prerequisites);
  }
  dependenciesByTask.set(task, dependencies);
  return dependencies;
}

export function pendingQuestItemPickups(task, objectiveId, completed) {
  return (questItemDependencies(task).get(objectiveId) || []).filter(pickup => !completed?.has(pickup.id));
}

export function blockedQuestObjectives(tasks, completed) {
  const blocked = new Set();
  for (const task of tasks) {
    for (const [id, prerequisites] of questItemDependencies(task)) {
      if (prerequisites.some(pickup => !completed?.has(pickup.id))) blocked.add(id);
    }
  }
  return blocked;
}

export function questItemPickupMaps(pickups) {
  return [...new Set(pickups.flatMap(pickup => [...mapIds(pickup)]))];
}
