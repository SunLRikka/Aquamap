const test = require('node:test');
const assert = require('node:assert/strict');

const planner = import('../renderer/common/route-planner.js');
const point = (x, z, extra) => ({ x, z, ...extra });
const distance = (a, b) => Math.hypot(b.x - a.x, b.z - a.z);

function exhaustive(from, tasks, terminal) {
  if (!tasks.length) return terminal(from);
  return Math.min(...tasks.map((to, i) => distance(from, to)
    + exhaustive(to, tasks.filter((_, j) => j !== i), terminal)));
}

function nearestNeighbor(start, tasks, end) {
  const remaining = [...tasks];
  let from = start, length = 0;
  while (remaining.length) {
    const i = remaining.reduce((best, to, index) =>
      distance(from, to) < distance(from, remaining[best]) ? index : best, 0);
    const [to] = remaining.splice(i, 1);
    length += distance(from, to);
    from = to;
  }
  return length + distance(from, end);
}

const approximately = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('Held–Karp matches exhaustive open, fixed-end and nearest-extract distances', async () => {
  const { planRoute } = await planner;
  const start = point(0, 0), end = point(-3, 7);
  const tasks = [[2, 7], [10, 1], [1, 1], [-2, 8], [9, 11], [3, -3]].map(([x, z]) => point(x, z));
  const extracts = [point(9, 8, { group: 'extract_pmc' }), point(-7, 0, { group: 'extract_shared' })];
  for (const options of [{ end: null }, { end }, { extracts }]) {
    const plan = planRoute({ start, tasks, ...options });
    const terminal = options.end === null ? () => 0 : options.end ? from => distance(from, end)
      : from => Math.min(...extracts.map(to => distance(from, to)));
    assert.equal(plan.method, 'exact');
    assert.equal(plan.points[0], start);
    assert.deepEqual(new Set(plan.tasks), new Set(tasks));
    approximately(plan.totalDistance, exhaustive(start, tasks, terminal));
    if (options.extracts) approximately(distance(plan.tasks.at(-1), plan.end), terminal(plan.tasks.at(-1)));
    else assert.equal(plan.end, options.end);
  }
});

test('deduplication retains first local point, different heights and distinct points sharing a task id', async () => {
  const { planRoute } = await planner;
  const start = point(0, 0, { y: 8 });
  const a = point(3, 4, { y: 2, id: 'same' });
  const above = point(3, 4, { y: 9, id: 'same' });
  const b = point(7, 4, { id: 'same' });
  const end = point(8, 4, { group: 'extract_scav', available: false });
  const tasks = [a, { ...a, id: 'duplicate' }, above, b, { ...start }, { ...end }, { x: NaN, z: 0 }, null];
  const plan = planRoute({ start, tasks, end });
  assert.equal(plan.end, end);
  assert.equal(plan.points.at(-1), end);
  assert.deepEqual(new Set(plan.tasks), new Set([a, above, b]));
  assert.deepEqual(planRoute({ start, tasks, end }), plan);
  assert.ok(plan.legs.some(leg => leg.distance === 0 && Math.abs(leg.heightDelta) === 7));
  assert.ok(plan.legs.some(leg => leg.distance === 5 && leg.heightDelta === leg.to.y - start.y));
  assert.equal(plan.legs.at(-1).heightDelta, null);
  assert.equal(planRoute({ start: point('0', 0) }), null);
});

test('auto selection handles factions, disabled exits, stable ties and a missing destination', async () => {
  const { planRoute } = await planner;
  const start = point(0, 0);
  const disabled = point(0, 0, { group: 'extract_pmc', available: false });
  const pmc = point(4, 0, { group: 'extract_pmc' });
  const shared = point(-4, 0, { faction: 'pmc/scav' });
  const scav = point(2, 0, { group: 'extract_scav' });
  const extracts = [disabled, pmc, shared, scav];
  assert.equal(planRoute({ start, extracts }).end, pmc);
  assert.equal(planRoute({ start, extracts, faction: 'Scav' }).end, scav);
  assert.equal(planRoute({ start, extracts: [shared, pmc] }).end, shared);
  assert.equal(planRoute({ start, extracts: [pmc], faction: 'scav' }).end, null);
  const task = point(4, 0, { label: 'task' });
  const coincident = planRoute({ start, tasks: [task], extracts });
  assert.deepEqual(coincident.tasks, [task]);
  assert.deepEqual(coincident.points, [start, pmc]);
  assert.deepEqual(planRoute({ start, tasks: [task], end: start }).points, [start, task, start]);
});

test('12 stops use exact sorting, 13 use deterministic 2-opt that improves the nearest-neighbor seed', async () => {
  const { planRoute } = await planner;
  const { EXACT_ROUTE_LIMIT } = await import('../renderer/common/route-planner-contract.js');
  const start = point(0, 0), end = point(0, 1);
  const tasks = Array.from({ length: EXACT_ROUTE_LIMIT + 1 }, (_, i) => point(i + 1, i % 2));
  const exact = planRoute({ start, tasks: tasks.slice(0, EXACT_ROUTE_LIMIT), end });
  assert.equal(exact.method, 'exact');
  const plan = planRoute({ start, tasks, end });
  assert.equal(plan.method, 'heuristic');
  assert.ok(plan.totalDistance < nearestNeighbor(start, tasks, end));
  assert.equal(plan.points.at(-1), end);
  assert.deepEqual(new Set(plan.tasks), new Set(tasks));
  assert.deepEqual(planRoute({ start, tasks, end }), plan);
});

test('filters conditional and unavailable live extracts even when nearer', async () => {
  const { planRoute } = await planner;
  const start = point(0, 0);
  const extracts = [point(1, 0, { group: 'extract_shared', status: 'unavailable' }),
    point(2, 0, { group: 'extract_shared', status: 'conditional' }),
    point(8, 0, { group: 'extract_shared', status: 'available' })];
  assert.equal(planRoute({ start, extracts }).points.at(-1), extracts[2]);
});


test('手动排查点以稳定键去重，脚下、多目标共坐标和终点重叠均保留', async () => {
  const { planRoute } = await planner;
  const { taskSpawnKey } = await import('../renderer/common/fieldfix-contract.js');
  const start = { x: 20, y: 8, z: 14 };
  const end = { x: 75, y: 8, z: 14 };
  const spot = (taskId, objectiveId, point) => ({ ...point, spawnKey: taskSpawnKey('a', taskId, objectiveId, point) });
  const distinct = [spot('t1', 'o1', start), spot('t1', 'o1', end), spot('t2', 'o2', end)];
  const plan = planRoute({ start, tasks: [...distinct, distinct[0]], end });
  assert.deepEqual(new Set(plan.tasks.map(point => point.spawnKey)), new Set(distinct.map(point => point.spawnKey)));
  assert.equal(plan.points.length, 5);
  const moved = planRoute({ start: { ...start, x: 32 }, tasks: distinct.filter(p => p !== distinct[0]), end });
  assert.equal(moved.totalDistance, 43);
  assert.equal(moved.tasks.length, 2);
});
