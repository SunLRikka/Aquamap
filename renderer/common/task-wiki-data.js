import { taskSpawnKey } from './fieldfix-contract.js';

async function readSnapshot(fetcher, filename) {
  try {
    const result = await fetcher(`app://data/${filename}`);
    return result.ok ? await result.json() : {};
  } catch {
    return {};
  }
}

export async function loadTaskWikiData(fetcher = globalThis.fetch) {
  const [items, spawns] = await Promise.all([
    readSnapshot(fetcher, 'task-items.json'),
    readSnapshot(fetcher, 'task-spawn-images.json'),
  ]);
  return { items: items?.items || {}, points: spawns?.points || {} };
}

/** Apply opt-in offline metadata after the main process has merged its quest overlays. */
export function applyTaskWikiData(dump, { items = {}, points = {} } = {}) {
  dump.items ||= {};
  dump.wikiItems = items;
  for (const [id, item] of Object.entries(items)) {
    if (!dump.items[id] && item.name) dump.items[id] = item.name;
  }
  for (const task of dump.tasks || []) {
    for (const objective of task.objectives || []) {
      for (const point of objective.spots || []) {
        const source = points[taskSpawnKey(point.map, task.id, objective.id, point)];
        if (!source || (point.markerId && point.markerId !== source.markerId)) continue;
        point.markerId ||= source.markerId;
        point.imageUrls ||= source.images.map(image => `app://data/task-shots/${image}`);
        point.imageUrl ||= point.imageUrls[0];
      }
    }
  }
  return dump;
}

export function taskWikiItemIcon(item) {
  return /^[a-f0-9]{24}\.webp$/.test(item?.icon || '') ? `app://data/item-icons/${item.icon}` : null;
}
