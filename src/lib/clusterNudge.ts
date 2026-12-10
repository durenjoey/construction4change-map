import Supercluster from "supercluster";
import type mapboxgl from "mapbox-gl";

/** A drawn circle: where it sits and its radius in pixels. */
export type Disc = { at: [number, number]; r: number };

/**
 * Mapbox clusters a GeoJSON source with this same library, so an index built with the
 * source's clusterRadius and clusterMaxZoom gives the clusters the map draws at a zoom.
 */
export function clusterIndex(points: [number, number][], clusterRadius: number, clusterMaxZoom: number) {
  const index = new Supercluster<Record<string, never>>({ radius: clusterRadius, extent: 512, maxZoom: clusterMaxZoom });
  index.load(
    points.map((coordinates) => ({ type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates } }))
  );
  return index;
}

/** Every cluster and single pin at a zoom, sized by radiusFor. A single pin has a count of 1. */
export function discsAt(index: Supercluster, zoom: number, radiusFor: (count: number) => number): Disc[] {
  return index.getClusters([-180, -85, 180, 85], Math.max(0, Math.floor(zoom))).map((f) => ({
    at: f.geometry.coordinates as [number, number],
    r: radiusFor((f.properties as { point_count?: number }).point_count ?? 1),
  }));
}

/**
 * Pan the map the shortest distance that leaves no disc cut by an edge of the frame.
 * A disc already in view stays whole in view when that is possible, and clear of the
 * avoid box when that is possible too. Set wrap when the map repeats the world sideways.
 */
export function nudgeClear(map: mapboxgl.Map, discs: Disc[], opts: { avoid?: DOMRect | null; wrap?: boolean } = {}) {
  const gap = 4;
  const frame = map.getContainer().getBoundingClientRect();
  const W = frame.width;
  const H = frame.height;
  const world = 512 * 2 ** map.getZoom();
  const pts = discs.flatMap((d) => {
    const p = map.project(d.at);
    return (opts.wrap ? [-world, 0, world] : [0]).map((o) => ({ x: p.x + o, y: p.y, r: d.r }));
  });
  const box = opts.avoid
    ? { l: opts.avoid.left - frame.left - gap, t: opts.avoid.top - frame.top - gap, r: opts.avoid.right - frame.left + gap, b: opts.avoid.bottom - frame.top + gap }
    : null;

  type State = "out" | "in" | "cut";
  const state = (p: { x: number; y: number; r: number }, sx: number, sy: number): State => {
    const x = p.x + sx;
    const y = p.y + sy;
    if (x + p.r <= -gap || x - p.r >= W + gap || y + p.r <= -gap || y - p.r >= H + gap) return "out";
    if (x - p.r >= gap && x + p.r <= W - gap && y - p.r >= gap && y + p.r <= H - gap) return "in";
    return "cut";
  };
  const start = pts.map((p) => state(p, 0, 0));
  if (!start.includes("cut")) return;

  const ok = (sx: number, sy: number, keep: boolean, clearBox: boolean) =>
    pts.every((p, i) => {
      const s = state(p, sx, sy);
      if (s === "cut") return false;
      if (keep && start[i] !== "out" && s !== "in") return false;
      if (clearBox && box && s === "in") {
        const x = p.x + sx;
        const y = p.y + sy;
        if (x + p.r > box.l && x - p.r < box.r && y + p.r > box.t && y - p.r < box.b) return false;
      }
      return true;
    });

  // Shifts to try, nearest first: sideways only, then up and down only, then both.
  const reach = 240;
  const line: number[] = [];
  for (let d = 2; d <= reach; d += 2) line.push(d, -d);
  const both: [number, number][] = [];
  for (let sx = -reach; sx <= reach; sx += 4) for (let sy = -reach; sy <= reach; sy += 4) both.push([sx, sy]);
  both.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
  const tries: [number, number][][] = [line.map((d) => [d, 0]), line.map((d) => [0, d]), both];

  for (const [keep, clearBox] of [[true, true], [true, false], [false, true], [false, false]]) {
    for (const list of tries) {
      const hit = list.find(([sx, sy]) => ok(sx, sy, keep, clearBox));
      if (hit) {
        map.panBy([-hit[0], -hit[1]], { duration: 0 });
        return;
      }
    }
  }
}
