/** Route points carry world coordinates. Optional y, floor, label and id are retained. */
export function isRoutePoint(point) {
  return Boolean(point && Number.isFinite(point.x) && Number.isFinite(point.z));
}

export const EXACT_ROUTE_LIMIT = 12;
