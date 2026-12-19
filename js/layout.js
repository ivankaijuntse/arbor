// Tidy and Auto tidy layout.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* ---------- Tidy ----------
   Layout is only applied on request. Tidying a note arranges everything
   that stems from it, keeping the note itself in place:
   - notes with one parent fan out from it (the layout above);
   - notes with several parents are placed as a group. If the group and
     the single-parent notes it stems from hang from one note, they are
     spread out evenly as one shape (five notes all linked to each other
     make a pentagon, whose lines draw a star), and their ordinary
     branches fan outwards, away from it. A group that joins separate
     parts of the tree just sits between its parents.
   Manual Tidy keeps siblings in the order in which they currently sit
   around their parent, evening out the user's arrangement. Auto tidy
   (tidyFresh) ignores current positions instead: it seeds canonically
   from the graph (see seedFreshLayout), siblings take their stored
   order, and every choice prefers the tidier result over the smaller
   move, so toggling it or dragging a branch cannot change the shape it
   settles into. Only the starting root's place and pins stay anchored. */
const TAU = 2 * Math.PI;
/** No parents, children, or oppositions: not Auto tidy's to move, and no
    obstacle to it either, so adding one cannot move existing notes. */
const unconnected = n => !n.parents.length && !n.children.length && !opposedTo(n.id).length;
const freshLoose = k => tidyFresh && unconnected(N(k));
/** The direction a note "grows" in: the average heading from its parents to it (0 without parents). */
function directionInto(n) {
  let x = 0, y = 0;
  for (const pid of n.parents) {
    const p = T(pid), d = Math.hypot(n.x - p.x, n.y - p.y) || 1;
    x += (n.x - p.x) / d; y += (n.y - p.y) / d;
  }
  return x || y ? Math.atan2(y, x) : 0;
}
function orderAround(kids, origin, start) {
  const angle = new Map(kids.map(k => {
    const a = Math.atan2(T(k).y - origin.y, T(k).x - origin.x) - start;
    return [k, (a % TAU + TAU) % TAU];
  }));
  kids.sort((a, b) => angle.get(a) - angle.get(b));
}
/** Fan out id's single-parent descendants around it, heading in its own direction unless told
    otherwise. Returns the notes it placed. */
function fanOut(id, heading) {
  const n = T(id);
  const base = heading !== undefined ? heading : directionInto(n), c = Math.cos(base), s = Math.sin(base);
  const placed = [];
  for (const p of layoutSubtree(id, !n.parents.length).pts) {
    placed.push(p.id);
    if (p.id === id) continue;
    const q = T(p.id);
    q.x = n.x + p.x * c - p.y * s;
    q.y = n.y + p.x * s + p.y * c;
  }
  return placed;
}
/** Put a note with several parents between them: as close to their midpoint as it can sit while
    staying clear of each parent and of the notes in avoid. With two parents it stays the same
    distance from both, on whichever side of the line joining them has room, preferring the side
    the parents point towards. */
function placeBetweenParents(id, avoid = []) {
  const n = T(id), ps = n.parents.map(T), rj = radius(id);
  const mx = ps.reduce((a, p) => a + p.x, 0) / ps.length, my = ps.reduce((a, p) => a + p.y, 0) / ps.length;
  // The way the parents themselves point (zero if they don't agree or have no parents).
  let hx = 0, hy = 0;
  for (const p of ps) if (p.parents.length) { const a = directionInto(p); hx += Math.cos(a); hy += Math.sin(a); }
  const hl = Math.hypot(hx, hy);
  if (hl) { hx /= hl; hy /= hl; }
  // The axis to search along: across the line between two parents, or the parents' heading for more.
  let ax, ay;
  if (ps.length === 2 || !hl) { ax = -(ps[1].y - ps[0].y); ay = ps[1].x - ps[0].x; }
  else { ax = hx; ay = hy; }
  const al = Math.hypot(ax, ay);
  if (al) { ax /= al; ay /= al; } else { ax = 0; ay = 1; }
  if (ax * hx + ay * hy < 0 || (!hl && ay < 0)) { ax = -ax; ay = -ay; }   // + is the preferred side
  const others = avoid.filter(o => o !== id && !n.parents.includes(o)).map(T);
  const clearAt = (x, y) => ps.every(p => Math.hypot(x - p.x, y - p.y) >= radius(p.id) + rj + MIN_EDGE)
    && others.every(o => Math.hypot(x - o.x, y - o.y) >= radius(o.id) + rj + GAP);
  // Nearest clear spot on each side; the preferred side wins unless the other is much closer.
  const nearest = sign => { let t = 0; while (t < 1e5 && !clearAt(mx + sign * ax * t, my + sign * ay * t)) t += 4; return t; };
  const tp = nearest(1), tn = nearest(-1);
  const lean = !tidyFresh && hl ? Math.abs(ax * hx + ay * hy) : 0;   // how strongly the parents favour the + side
  const t = tn * (1 + lean) < tp ? -tn : tp;
  n.x = mx + ax * t; n.y = my + ay * t;
}
/** The direction pointing away from every line at a note that is already in place. */
function awayFromLinks(id, placed) {
  const n = T(id);
  let x = 0, y = 0;
  for (const k of [...n.parents, ...n.children]) {
    if (!placed(k)) continue;
    const o = T(k), d = Math.hypot(n.x - o.x, n.y - o.y) || 1;
    x += (n.x - o.x) / d; y += (n.y - o.y) / d;
  }
  return Math.hypot(x, y) > 0.2 ? Math.atan2(y, x) : directionInto(n);
}
/** Place a group of notes with several parents. When the group, together with the single-parent
    notes it stems from ("hubs"), hangs from one note in place, they are all arranged as one shape
    in which notes k lines apart sit k lengths apart, so that notes all linked to each other spread
    round a circle. When the group joins separate parts of the tree, only its own notes move: each
    goes between its parents, and nothing else is disturbed. The same happens when the shape
    would leave the hubs' own branches overlapping other notes. Returns the notes it moved. */
function placeGroup(group, rootId, region, settled, allowShape = true) {
  const inGroup = new Set(group);
  const hubs = new Set();
  for (const j of group) for (const p of T(j).parents)
    if (p !== rootId && region.has(p) && settled.has(p) && T(p).parents.length === 1 && !fanSkip.has(p)) hubs.add(p);
  const hangsFrom = new Set();
  for (const k of [...hubs, ...group]) for (const p of T(k).parents) if (!hubs.has(p) && !inGroup.has(p)) hangsFrom.add(p);
  const shape = allowShape && hangsFrom.size === 1;
  if (!shape) hubs.clear();
  const saved = shape ? new Map([...region].map(k => [k, [T(k).x, T(k).y]])) : null;
  const free = [...hubs];
  const avoid = [...settled, ...Object.keys(space.nodes).filter(k => !region.has(k) && !freshLoose(k))];
  if (!shape) {
    // Just one note, between its parents; the rest wait until its branches are fanned out.
    const j = group.find(j => T(j).parents.every(p => !inGroup.has(p))) || group[0];
    placeBetweenParents(j, avoid);
    fanSkip.add(j);
    return [j];
  }
  // Start each shared note between its parents, parents first.
  const left = new Set(group);
  while (left.size) {
    const j = [...left].find(j => T(j).parents.every(p => !left.has(p))) || left.values().next().value;
    left.delete(j);
    placeBetweenParents(j, avoid);
    avoid.push(j); free.push(j);
  }
  const freeSet = new Set(free);
  // Ordinary branches of the hubs are fanned out again afterwards, so they are not in the way.
  const tails = new Set(), stack = [...hubs].flatMap(h => fanChildren(h).filter(c => !freeSet.has(c)));
  while (stack.length) { const t = stack.pop(); tails.add(t); stack.push(...fanChildren(t).filter(c => !freeSet.has(c))); }
  const fixed = k => !freeSet.has(k) && !tails.has(k) && (settled.has(k) || !region.has(k)) && !freshLoose(k);
  const obstacles = Object.keys(space.nodes).filter(fixed);
  const links = k => [...T(k).parents, ...T(k).children];
  const linked = (a, b) => T(a).parents.includes(b) || T(b).parents.includes(a);
  const edgeLen = (a, b) => radius(a) + radius(b) + MIN_EDGE;
  // The group's notes and the notes in place that they link to ("anchors").
  const anchors = [...new Set(free.flatMap(k => links(k).filter(fixed)))];
  const members = free.concat(anchors), memberSet = new Set(members);
  // Steps between notes, counting lines among the group's notes.
  const steps = new Map(free.map(i => {
    const d = new Map([[i, 0]]), q = [i];
    while (q.length) { const a = q.shift(); for (const b of links(a)) if (memberSet.has(b) && !d.has(b)) { d.set(b, d.get(a) + 1); q.push(b); } }
    return [i, d];
  }));
  let unit = 0, count = 0;
  for (const a of members) for (const b of links(a)) if (memberSet.has(b)) { unit += edgeLen(a, b); count++; }
  unit = count ? unit / count : 100;
  const pos = k => T(k);
  // Each note in turn moves to the weighted average of the spots its constraints want it at.
  const relax = (rounds, constraints) => {
    for (let it = 0; it < rounds; it++) for (const i of free) {
      const n = T(i);
      let sx = 0, sy = 0, sw = 0;
      constraints(i, (k, d, w) => {
        const o = pos(k);
        let dx = n.x - o.x, dy = n.y - o.y, l = Math.hypot(dx, dy);
        if (l < 1e-6) { dx = Math.cos(it + radius(i)); dy = Math.sin(it + radius(i)); l = 1; }
        sx += w * (o.x + d * dx / l); sy += w * (o.y + d * dy / l); sw += w;
      });
      if (sw) { n.x = sx / sw; n.y = sy / sw; }
    }
  };
  // 1. A fully connected group can trap a note at its centre during relaxation.
  //    Place it directly on a regular polygon, keeping the anchor fixed.
  if (anchors.length === 1 && count === members.length * (members.length - 1)) {
    const a = T(anchors[0]), first = T(free[0]);
    const heading = tidyFresh ? -Math.PI / 2 : Math.atan2(first.y - a.y, first.x - a.x);
    const step = TAU / members.length;
    free.forEach((id, i) => {
      const angle = heading + Math.PI + (i + 1) * step;
      T(id).x = a.x + unit * (Math.cos(heading) + Math.cos(angle));
      T(id).y = a.y + unit * (Math.sin(heading) + Math.sin(angle));
    });
  } else relax(400, (i, want) => {
    // Other shapes use stress layout: k steps apart means k units apart.
    for (const k of members) {
      const h = steps.get(i).get(k);
      if (k !== i && h) want(k, h * unit, 1 / (h * h));
    }
  });
  // 2. Size: scale the group about its anchors until no line in it is shorter than usual.
  let grow = 0;
  for (const i of free) for (const k of links(i)) if (memberSet.has(k)) {
    grow = Math.max(grow, edgeLen(i, k) / (Math.hypot(T(i).x - T(k).x, T(i).y - T(k).y) || 1));
  }
  if (grow) {
    const c = anchors.length ? anchors : free;
    const cx = c.reduce((a, k) => a + T(k).x, 0) / c.length, cy = c.reduce((a, k) => a + T(k).y, 0) / c.length;
    for (const i of free) { const n = T(i); n.x = cx + (n.x - cx) * grow; n.y = cy + (n.y - cy) * grow; }
  }
  // 3. Room: push apart anything still too close, without otherwise changing the shape.
  relax(150, (i, want) => {
    const n = T(i);
    for (const k of free.concat(obstacles)) {
      if (k === i) continue;
      const m = linked(i, k) ? edgeLen(i, k) : radius(i) + radius(k) + 2 * GAP;
      if (Math.hypot(n.x - T(k).x, n.y - T(k).y) < m) want(k, m, 1);
    }
  });
  for (const k of free) fanSkip.add(k);
  if (shape) {
    // Try fanning out the hubs' own branches; if they would land on other notes, give up the shape.
    const placed = k => settled.has(k) || !region.has(k) || inGroup.has(k);
    const fanned = [];
    for (const k of free) for (const p of fanOut(k, awayFromLinks(k, placed))) if (p !== k) fanned.push(p);
    const moved = [...new Set(free.concat(fanned))], movedSet = new Set(moved);
    const everyone = obstacles.filter(k => !movedSet.has(k)).concat(moved);
    const clash = moved.some(a => everyone.some(b => a !== b &&
      Math.hypot(T(a).x - T(b).x, T(a).y - T(b).y) < radius(a) + radius(b)));
    if (clash) {
      for (const [k, [x, y]] of saved) { T(k).x = x; T(k).y = y; }
      for (const k of free) fanSkip.delete(k);
      return placeGroup(group, rootId, region, settled, false);
    }
  }
  return free;
}
/** Keep every path to a shared note together. What remains is a collection
    of independent trees that can be rotated and moved without splitting a tie. */
function groupPaths(region) {
  const core = new Set();
  const todo = [...region].filter(k => T(k).parents.length > 1);
  while (todo.length) {
    const k = todo.pop();
    if (core.has(k)) continue;
    core.add(k);
    for (const p of T(k).parents) if (region.has(p)) todo.push(p);
  }
  return core;
}

/** Divide open angles between fixed ties. At a root, fill the widest
    remaining interval first. Elsewhere keep a compact outward fan. */
function branchSlots(n, fixed, count) {
  if (!fixed.length) {
    const step = TAU / count;
    const slots = Array.from({ length: count }, (_, i) =>
      ({ angle: i * step - Math.PI / 2, turn: Math.min(Math.PI / 3, 0.45 * step) }));
    return { start: -Math.PI / 2 - step / 2, slots };
  }
  const angles = fixed.map(k => Math.atan2(T(k).y - n.y, T(k).x - n.x)).sort((a, b) => a - b);
  const gaps = angles.map((a, i) => ({
    start: a, width: (angles[i + 1] ?? angles[0] + TAU) - a, count: 0,
  }));
  const step = gap => gap.width / (gap.count + 1);
  const widest = () => gaps.reduce((best, g) => step(g) > step(best) + 1e-9 ? g : best);
  if (n.parents.length) {
    const gap = widest();
    gap.count = count;
  } else {
    for (let i = 0; i < count; i++) widest().count++;
  }
  const slots = [];
  for (const gap of gaps) {
    if (!gap.count) continue;
    const spacing = n.parents.length
      ? Math.min(step(gap), MAX_STEP, FAN_ARC / Math.max(1, gap.count - 1)) : step(gap);
    const middle = gap.start + gap.width / 2;
    for (let i = 0; i < gap.count; i++) {
      const angle = middle + (i - (gap.count - 1) / 2) * spacing;
      const turn = Math.min(Math.PI / 3, 0.45 * (gap.count === 1 ? step(gap) : spacing));
      slots.push({ angle, turn });
    }
  }
  return { start: angles[0], slots };
}

/** Slide a whole branch along a ray. Each pair of bubbles rules out one
    interval of distances along it, so the first free distance is exact. */
function branchDistance(origin, pts, obstacles, c, s, min) {
  const blocked = [];
  for (const o of obstacles) {
    const dx = o.x - origin.x, dy = o.y - origin.y;
    const along = dx * c + dy * s, across = dy * c - dx * s;
    for (const p of pts) {
      const r = p.r + o.r + GAP, offset = across - p.y;
      if (Math.abs(offset) >= r) continue;
      const half = Math.sqrt(r * r - offset * offset);
      const d = along - p.x;
      if (d + half > min) blocked.push([d - half, d + half]);
    }
  }
  blocked.sort((a, b) => a[0] - b[0]);
  for (const [lo, hi] of blocked) {
    if (lo >= min) break;
    if (hi > min) min = hi + 0.01;
  }
  return min;
}

function fitBranch(origin, pts, slot, obstacles) {
  const min = radius(origin.id) + pts[0].r + MIN_EDGE;
  let best;
  // Prefer the evenly spaced angle. Try small turns before accepting a long
  // branch. Staying inside each slot keeps siblings in the same order.
  for (const i of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
    const turn = i * slot.turn / 4, penalty = Math.abs(turn) * min;
    if (best && min + penalty >= best.cost - 1e-6) break;
    const c = Math.cos(slot.angle + turn), s = Math.sin(slot.angle + turn);
    const d = branchDistance(origin, pts, obstacles, c, s, min);
    const cost = d + penalty;
    if (!best || cost < best.cost - 1e-6) best = { c, s, d, cost };
  }
  const { c, s, d } = best;
  for (const p of pts) {
    const n = T(p.id);
    n.x = origin.x + (d + p.x) * c - p.y * s;
    n.y = origin.y + (d + p.x) * s + p.y * c;
    obstacles.push({ x: n.x, y: n.y, r: p.r });
  }
}

/** A path between two groups can cross a previously settled bubble.
    Keep the root and earlier paths fixed and clear only actual conflicts. */
function settlePaths(roots, region, core, obstacles) {
  for (const k of region) {
    if (!core.has(k)) continue;
    const n = T(k), r = radius(k);
    const hit = !roots.has(k) && obstacles.find(o => Math.hypot(n.x - o.x, n.y - o.y) < r + o.r + GAP - 1e-6);
    if (hit) {
      const away = Math.atan2(n.y - hit.y, n.x - hit.x);
      let best;
      for (let i = 0; i < 12; i++) {
        const angle = away + i * TAU / 12, c = Math.cos(angle), s = Math.sin(angle);
        const d = branchDistance(n, [{ x: 0, y: 0, r }], obstacles, c, s, 0);
        if (!best || d < best.d - 1e-6) best = { d, c, s };
      }
      n.x += best.d * best.c;
      n.y += best.d * best.s;
    }
    obstacles.push({ x: n.x, y: n.y, r });
  }
}

/** A crossing is inside both lines, beyond the bubbles at their ends.
    Shared endpoints, touches and collinear lines don't count. */
function tiesCross({ a, b }, { a: c, b: d }) {
  if (a === c || a === d || b === c || b === d) return false;
  const x = b.x - a.x, y = b.y - a.y, u = d.x - c.x, v = d.y - c.y;
  const det = x * v - y * u;
  if (Math.abs(det) < 1e-8) return false;
  const t = ((c.x - a.x) * v - (c.y - a.y) * u) / det;
  const s = ((c.x - a.x) * y - (c.y - a.y) * x) / det;
  if (t <= 0 || t >= 1 || s <= 0 || s >= 1) return false;
  const len = Math.hypot(x, y), other = Math.hypot(u, v);
  return t * len > a.r && (1 - t) * len > b.r && s * other > c.r && (1 - s) * other > d.r;
}

function lineCovers({ a, b }, p) {
  if (p === a || p === b) return false;
  const x = b.x - a.x, y = b.y - a.y, dx = p.x - a.x, dy = p.y - a.y;
  const dot = dx * x + dy * y, len2 = x * x + y * y;
  return dot > 0 && dot < len2 && (dx * y - dy * x) ** 2 < p.r ** 2 * len2;
}

/* Mathematical tidiness: one comparable number for a layout. Crossings and
   overlaps dominate; covered notes, long lines and (when `before` positions
   are given) movement count for less. 100 is a layout with nothing to fix;
   the score only falls as problems accumulate, so layouts of the same space
   can be compared before and after Tidy. */
function layoutScore(before = null, ignoreLoose = false) {
  // Pairwise checks: refuse huge spaces instead of freezing the tab.
  const ids = Object.keys(space.nodes).filter(k => !ignoreLoose || !unconnected(N(k)));
  const nodeCount = ids.length;
  const edgeCount = ids.reduce((k, id) => k + N(id).children.length, 0) + space.oppositions.length;
  if (nodeCount > 2000 || edgeCount > 4000) return { score: null, crossings: null, overlaps: null, crowded: null, covered: null, meanLength: 0, movement: 0 };
  const points = new Map(ids.map(k => [k, layoutCircle(T(k))]));
  const edges = [];
  for (const [id, a] of points) for (const c of N(id).children) edges.push({ a, b: points.get(c) });
  for (const [p, c] of space.oppositions) {
    if (!N(p).parents.includes(c) && !N(c).parents.includes(p)) edges.push({ a: points.get(p), b: points.get(c) });
  }
  let crossings = 0, length = 0;
  const coveredNotes = new Set();
  for (let i = 0; i < edges.length; i++) {
    length += Math.hypot(edges[i].b.x - edges[i].a.x, edges[i].b.y - edges[i].a.y);
    for (let j = i + 1; j < edges.length; j++) if (tiesCross(edges[i], edges[j])) crossings++;
    for (const p of points.values()) if (lineCovers(edges[i], p)) coveredNotes.add(p.id);
  }
  const covered = coveredNotes.size;
  let overlaps = 0, crowded = 0;
  const list = [...points.values()];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const d2 = (list[i].x - list[j].x) ** 2 + (list[i].y - list[j].y) ** 2;
    if (d2 < (list[i].r + list[j].r) ** 2) overlaps++;            // bubbles actually intersect
    else if (d2 < (list[i].r + list[j].r + GAP) ** 2) crowded++;  // visible gap, under clearance
  }
  let movement = 0;
  if (before) for (const [id, p] of points) {
    const was = before.get(id);
    if (was) movement += Math.hypot(p.x - was.x, p.y - was.y);
  }
  const meanLength = edges.length ? length / edges.length : 0;
  const penalty = crossings * 6 + overlaps * 10 + crowded * 2 + covered * 3
    + Math.max(0, meanLength - 3 * MIN_EDGE) / MIN_EDGE
    + (before ? movement / (50 * MIN_EDGE) : 0);
  return { score: Math.max(0, Math.round(100 / (1 + penalty / 25))), crossings, overlaps, crowded, covered, meanLength, movement };
}
function spaceStats() {
  const nodes = Object.values(space.nodes);
  const depth = new Map();
  const queue = nodes.filter(n => !n.parents.length).map(n => [n.id, 0]);
  for (let qi = 0; qi < queue.length; qi++) {
    const [id, d] = queue[qi];
    if ((depth.get(id) ?? -1) >= d) continue;
    depth.set(id, d);
    for (const c of N(id).children) queue.push([c, d + 1]);
  }
  const words = nodes.reduce((k, n) => k + (n.title + ' ' + n.text).trim().split(/\s+/).filter(Boolean).length, 0);
  return {
    notes: nodes.length,
    branches: nodes.reduce((k, n) => k + n.children.length, 0),
    oppositions: space.oppositions.length,
    roots: nodes.filter(n => !n.parents.length).length,
    leaves: nodes.filter(n => !n.children.length).length,
    shared: nodes.filter(n => n.parents.length > 1).length,
    depth: depth.size ? [...depth.values()].reduce((a, b) => Math.max(a, b), 0) + 1 : 0,
    words,
    ...layoutScore(),
  };
}

/** Compare small, local alternatives to the normal layout. Keep the original
    positions on a tie. A fixed work budget makes large spaces predictable. */
function reduceCrossings(region, roots, core, starts) {
  if (region.size === roots.size) return;
  const points = new Map(Object.keys(space.nodes).filter(k => !freshLoose(k)).map(k => [k, layoutCircle(T(k))]));
  const edges = [];
  for (const [id, a] of points) for (const c of N(id).children) edges.push({ a, b: points.get(c) });
  for (const [p, c] of space.oppositions) {
    if (!N(p).parents.includes(c) && !N(c).parents.includes(p)) edges.push({ a: points.get(p), b: points.get(c) });
  }
  if (edges.length < 2) return;
  const movable = p => region.has(p.id) && !roots.has(p.id) && !N(p.id).pinned;
  edges.forEach((e, i) => { e.index = i; e.local = movable(e.a) || movable(e.b); });
  let budget = 1_500_000;

  // Translate independent branches together. A shared descendant stays attached
  // to its other parents and is evaluated through all its incident lines.
  function branch(p) {
    const out = [p];
    for (const n of out) for (const c of T(n.id).children) if (!core.has(c)) out.push(points.get(c));
    return out;
  }
  // A new direction must keep the same sibling order on the next Tidy.
  function staysInFan(p, x, y) {
    if (tidyFresh || core.has(p.id)) return true;
    const parent = T(T(p.id).parents[0]);
    const start = starts.get(parent.id) ?? directionInto(parent) - Math.PI;
    const angle = (x, y) => ((Math.atan2(y - parent.y, x - parent.x) - start) % TAU + TAU) % TAU;
    const a = angle(p.x, p.y), b = angle(x, y);
    if (Math.abs(a - b) > Math.PI / 2) return false;
    for (const id of parent.children) if (id !== p.id && !core.has(id)) {
      const t = angle(T(id).x, T(id).y);
      if ((a - t) * (b - t) <= 0) return false;
    }
    return true;
  }
  const moved = new Set();
  function improve(e, f) {
    let best;
    function tryOffsets(list, offsets, swap = []) {
      const moving = new Set([...list, ...swap]);
      for (const p of moving) if (moved.has(p)) return;
      const changed = edges.filter(l => moving.has(l.a) || moving.has(l.b));
      const affected = new Set(changed);
      const work = (changed.length + moving.size) * (points.size + edges.length);
      if (work > budget) { budget = 0; return; }
      function crossings() {
        let count = 0;
        for (const line of changed) for (const other of edges) {
          // Count a pair of affected lines only once.
          if (other.index >= line.index && affected.has(other)) continue;
          if (tiesCross(line, other)) count++;
        }
        return count;
      }
      function clear() {
        for (const p of moving) {
          for (const q of points.values()) {
            if (p !== q && (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < (p.r + q.r + GAP - 1e-6) ** 2) return false;
          }
          for (const line of edges) if (lineCovers(line, p)) return false;
        }
        for (const line of changed) for (const q of points.values()) if (lineCovers(line, q)) return false;
        return true;
      }
      const before = crossings();
      const lengthBefore = tidyFresh
        ? changed.reduce((sum, l) => sum + Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y), 0) : 0;
      for (const [dx, dy] of offsets) {
        budget -= work;
        if (budget < 0) return;
        // Manual Tidy prefers the smaller move; Auto tidy prefers shorter lines.
        let cost = (dx * dx + dy * dy) * moving.size;
        if (!tidyFresh && best && best.gain >= before && best.cost <= cost + 1e-6) continue;
        if (!staysInFan(list[0], list[0].x + dx, list[0].y + dy)) continue;
        for (const p of list) { p.x += dx; p.y += dy; }
        for (const p of swap) { p.x -= dx; p.y -= dy; }
        // Delta, not total, so candidates moving different groups compare fairly.
        if (tidyFresh) cost = changed.reduce((sum, l) => sum + Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y), 0) - lengthBefore;
        if (!tiesCross(e, f) && clear()) {
          const gain = before - crossings();
          if (gain > 0 && (!best || gain > best.gain || (gain === best.gain && cost < best.cost - 1e-6))) {
            best = { gain, cost, positions: [...moving].map(p => ({ p, x: p.x, y: p.y })) };
          }
        }
        for (const p of moving) { p.x = T(p.id).x; p.y = T(p.id).y; }
      }
    }
    for (const [line, other] of [[e, f], [f, e]]) for (const p of [line.a, line.b]) {
      if (!movable(p) || moved.has(p) || budget < 0) continue;
      const group = branch(p);
      // Nearby shared junctions may trade positions. Keep their fans intact.
      if (line === e && core.has(p.id)) for (const q of [other.a, other.b]) {
        const dx = q.x - p.x, dy = q.y - p.y;
        if (!movable(q) || !core.has(q.id) || Math.hypot(dx, dy) > p.r + q.r + 2 * MIN_EDGE) continue;
        tryOffsets(group, [[dx, dy]], branch(q));
      }
      // Sample three distances in twelve directions relative to the other
      // line. A successful move locks these notes for the rest of this pass.
      const heading = Math.atan2(other.b.y - other.a.y, other.b.x - other.a.x);
      const offsets = [];
      for (const d of [MIN_EDGE, 2 * MIN_EDGE, 3 * MIN_EDGE]) for (let i = 0; i < 12; i++) {
        const angle = heading + i * TAU / 12;
        offsets.push([d * Math.cos(angle), d * Math.sin(angle)]);
      }
      tryOffsets(group, offsets);
    }
    if (best) for (const { p, x, y } of best.positions) {
      moved.add(p);
      p.x = T(p.id).x = x;
      p.y = T(p.id).y = y;
    }
  }
  for (const e of edges) if (e.local) for (const f of edges) {
    if (--budget <= 0) return;
    if (f.index <= e.index && f.local) continue;
    if (tiesCross(e, f)) {
      budget -= points.size + edges.length;
      improve(e, f);
    }
  }
}

/** Visit shared descendants just once, even when they join separate roots. */
function tidyPositions(id, roots = new Set([id])) {
  const region = new Set(roots);
  for (const k of region) for (const c of T(k).children) region.add(c);
  const core = groupPaths(region);
  const obstacles = Object.keys(space.nodes).filter(k => !region.has(k) && !freshLoose(k))
    .map(k => ({ x: T(k).x, y: T(k).y, r: radius(k) }));
  const starts = new Map();
  if (!core.size && roots.size === 1 && !obstacles.length) {
    fanOut(id);
    starts.set(id, -Math.PI / 2);
    reduceCrossings(region, roots, roots, starts);
    return;
  }
  const hasGroups = core.size > 0;
  for (const root of roots) core.add(root);

  const fans = [], trees = new Map();
  for (const k of core) {
    const n = T(k), kids = n.children.filter(c => !core.has(c));
    if (!kids.length) continue;
    // Measure before moving the parent, while the user's sibling order is intact.
    for (const c of kids) trees.set(c, layoutSubtree(c, false).pts);
    fans.push({ n, kids, origin: { x: n.x, y: n.y } });
  }
  if (hasGroups) {
    fanSkip = new Set([...region].filter(k => !core.has(k)));
    try { arrangeGroups(id, region, roots); }
    finally { fanSkip = null; }
  }
  settlePaths(roots, region, core, obstacles);
  for (const { n, kids, origin } of fans) {
    const fixed = n.parents.concat(n.children.filter(c => core.has(c)));
    const { start, slots } = branchSlots(n, fixed, kids.length);
    starts.set(n.id, start);
    if (!tidyFresh) orderAround(kids, origin, start);
    kids.forEach((c, i) => fitBranch(n, trees.get(c), slots[i], obstacles));
  }
  reduceCrossings(region, roots, core, starts);
}

function arrangeGroups(id, region, roots) {
  const settled = new Set(), waiting = new Set(), queue = [...roots], heading = new Map();
  let noteOrder;
  while (queue.length || waiting.size) {
    if (queue.length) {
      const q = queue.shift();
      for (const p of fanOut(q, heading.get(q))) {
        settled.add(p);
        for (const c of T(p).children) if (T(c).parents.length > 1 && !settled.has(c)) waiting.add(c);
      }
      continue;
    }
    // Equally ready groups can compete for the same hub. Their positions after
    // Tidy may reverse their angular order, so break ties by stored note order.
    const candidates = [...waiting];
    if (candidates.length > 1) {
      noteOrder ??= new Map(Object.keys(space.nodes).map((k, i) => [k, i]));
      candidates.sort((a, b) => noteOrder.get(a) - noteOrder.get(b));
    }
    const group = new Set(candidates);
    for (let changed = true; changed;) {
      changed = false;
      for (const j of group) if (T(j).parents.some(p => region.has(p) && !settled.has(p) && !group.has(p))) { group.delete(j); changed = true; }
    }
    if (!group.size) group.add(candidates[0]);
    // ...and of those, just the first and the ones linked to it, so that unrelated shared notes
    // are placed one at a time, each after the branches of the one before have been fanned out.
    const first = group.values().next().value, linkedGroup = new Set([first]), todo = [first];
    while (todo.length) {
      const a = todo.pop();
      for (const b of [...T(a).parents, ...T(a).children]) if (group.has(b) && !linkedGroup.has(b)) { linkedGroup.add(b); todo.push(b); }
    }
    for (const j of [...group]) if (!linkedGroup.has(j)) group.delete(j);
    for (const j of group) { waiting.delete(j); }
    const moved = placeGroup([...group], id, region, settled);
    for (const j of group) if (moved.includes(j)) settled.add(j); else waiting.add(j);
    const placed = k => settled.has(k) || !region.has(k);
    for (const m of moved) heading.set(m, awayFromLinks(m, placed));
    queue.push(...moved);   // fan out their ordinary branches, away from the group
  }
}
const layoutCircle = n => ({ id: n.id, x: n.x, y: n.y, r: radius(n.id) });
function overlapsRoot(a, b) {
  return a.id !== b.id && (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < (a.r + b.r - 1e-6) ** 2;
}

/** The closest clear point is either directly away from one bubble or at
    the intersection of two clearance circles. A clear ray bounds the search. */
function clearRoot(n, circles) {
  const r = n.r;
  let best = branchDistance(n, [{ x: 0, y: 0, r }], circles, 1, 0, 0);
  let x = n.x + best, y = n.y;
  const nearby = circles.filter(o => Math.hypot(o.x - n.x, o.y - n.y) <= best + r + o.r + GAP);
  function consider(px, py) {
    const d = Math.hypot(px - n.x, py - n.y);
    if (d >= best - 1e-6 || nearby.some(o =>
      (px - o.x) ** 2 + (py - o.y) ** 2 < (r + o.r + GAP - 1e-6) ** 2)) return;
    best = d; x = px; y = py;
  }
  for (const [i, a] of nearby.entries()) {
    const ra = r + a.r + GAP;
    const angle = Math.atan2(n.y - a.y, n.x - a.x);
    consider(a.x + ra * Math.cos(angle), a.y + ra * Math.sin(angle));
    for (let j = 0; j < i; j++) {
      const b = nearby[j], rb = r + b.r + GAP;
      const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
      if (!d2 || d2 > (ra + rb) ** 2 || d2 < (ra - rb) ** 2) continue;
      const d = Math.sqrt(d2);
      const along = (ra * ra - rb * rb + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, ra * ra - along * along));
      const mx = a.x + along * dx / d, my = a.y + along * dy / d;
      consider(mx - h * dy / d, my + h * dx / d);
      consider(mx + h * dy / d, my - h * dx / d);
    }
  }
  n.x = x; n.y = y;
  T(n.id).x = x; T(n.id).y = y;
}

/** Reserve clear roots before moving any conflicts. Manual Tidy only
    separates the selected root's cluster. Opposition already places its
    temporary children, and fixed shared branches are never real roots. */
function separateRoots(id, main) {
  if (id && N(id).parents.length) return [];
  const region = id && space.oppositions.length ? new Set(subtreeIds(id, T)) : null;
  const roots = Object.values(tidyNodes || space.nodes).filter(n =>
    !freshLoose(n.id) && !N(n.id).parents.length && (n.id === id || !n.parents.length || (region && !region.has(n.id)))).map(layoutCircle);
  roots.sort((a, b) => (b.id === main) - (a.id === main));
  const cluster = new Set();
  if (id) {
    cluster.add(roots.find(n => n.id === id));
    for (const n of cluster) for (const o of roots) if (!cluster.has(o) && overlapsRoot(n, o)) cluster.add(o);
    if (cluster.size === 1) return [];
  }
  const pinned = [], moved = [];
  // Pinned roots are reserved first and never move; free roots move around them.
  for (const n of roots) if (N(n.id).pinned) pinned.push(n);
  for (const n of roots) {
    if (N(n.id).pinned) continue;
    if ((!id || cluster.has(n)) && pinned.some(o => overlapsRoot(n, o))) moved.push(n);
    else pinned.push(n);
  }
  if (id && moved.length) {
    // A manual pass leaves other trees' branches in place. Don't cover them.
    const local = new Set([id, ...moved.map(n => n.id)]);
    for (const k of local) for (const c of T(k).children) local.add(c);
    for (const n of Object.values(space.nodes)) if (n.parents.length && !local.has(n.id)) pinned.push(layoutCircle(n));
  }
  for (const n of moved) {
    clearRoot(n, pinned);
    pinned.push(n);
  }
  return moved.map(n => n.id);
}

/** Run the same fan and shape rules for both kinds of line. Only coordinates
    come back from the temporary graph, never its parent or child lists. */
function runTidy(id = null, fixed = null) {
  const pinnedIds = Object.values(space.nodes).filter(n => n.pinned).map(n => n.id);
  const pinned = new Set(pinnedIds);
  const pinAt = new Map(pinnedIds.map(pid => [pid, [N(pid).x, N(pid).y]]));
  if (pinned.size) fixed = new Set([...(fixed || []), ...pinned]);
  const main = mainRootId();
  if (space.oppositions.length || fixed?.size) tidyNodes = layoutGraph(id || main, fixed, pinned);
  try {
    // A chain of mutual ties can put the starting root below the selection.
    // Orient those ties from the starting root so it stays anchored.
    if (id && main && T(main).parents.length && subtreeIds(id, T).includes(main)) {
      tidyNodes = layoutGraph(main, fixed, pinned);
      if (subtreeIds(main, T).includes(id)) id = main;
    }
    const moved = separateRoots(id, main);
    if (id) tidyPositions(id, new Set([id, ...moved]));
    else {
      const tops = Object.values(tidyNodes || space.nodes).filter(n => !n.parents.length && n.children.length);
      tops.sort((a, b) => (b.id === main) - (a.id === main));
      if (tops.length) tidyPositions(tops[0].id, new Set(tops.map(t => t.id)));
    }
    if (tidyNodes) for (const n of Object.values(tidyNodes)) {
      N(n.id).x = n.x; N(n.id).y = n.y;
    }
  } finally {
    tidyNodes = null;
  }
  // Pins never move, even when constraints conflict. Descendants shift by
  // the pin's snap-back delta, keeping the layout computed around it rather
  // than re-fanning (which would rearrange manually placed subtrees).
  for (const pid of pinnedIds) {
    const [x, y] = pinAt.get(pid), dx = x - N(pid).x, dy = y - N(pid).y;
    if (!dx && !dy) continue;
    const seen = new Set([pid]), queue = [pid];
    while (queue.length) {
      const id = queue.pop();
      N(id).x += dx; N(id).y += dy;
      for (const c of N(id).children) if (!seen.has(c) && !pinned.has(c)) { seen.add(c); queue.push(c); }
    }
  }
}
/* ---------- Auto tidy ----------
   A per-space switch. While it is on, every change to the shape of the
   space (adding, linking, unlinking, detaching or deleting notes, moving
   a bubble, finishing a title) is followed by a tidy, as part of the same
   undo step. */
const autoTidyOn = () => !readOnly() && !!store.autoTidy[space.id];
/** Canonical starting positions for Auto tidy, from the graph alone: the
    starting root stays where it is (so the space does not jump), other
    roots line up beside it in stored order with room for their trees, and
    every other note seeds on a ring around its root in breadth-first
    order. Pins keep their places. Seeding first means the result depends
    only on the graph, never on where notes happened to sit: toggling
    Auto tidy off and on, or dragging a branch, cannot change the shape
    it settles into. */
function seedFreshLayout() {
  const main = mainRootId();
  const anchor = main ? N(main) : { x: 0, y: 0 };
  // Unconnected notes are not Auto tidy's to move: they keep the place
  // the user put them and take no slot in the root row.
  const roots = Object.values(space.nodes).filter(n => !n.parents.length && !unconnected(n))
    .sort((a, b) => (b.id === main) - (a.id === main));
  const ext = new Map(roots.map(n => [n.id, Math.max(radius(n.id), layoutSubtree(n.id, true).ext)]));
  let x = anchor.x;
  const rootAt = new Map();
  roots.forEach((n, i) => {
    if (i) x += ext.get(roots[i - 1].id) + ext.get(n.id) + 4 * GAP;
    rootAt.set(n.id, { x, y: anchor.y });
    if (!n.pinned) { n.x = x; n.y = anchor.y; }
  });
  const seen = new Set(roots.map(n => n.id));
  const queue = roots.map(n => [n.id, n.id, 0]);
  let index = 0;
  while (queue.length) {
    const [id, root, depth] = queue.shift();
    for (const c of N(id).children) {
      if (seen.has(c)) continue;
      seen.add(c);
      queue.push([c, root, depth + 1]);
      const n = N(c);
      if (n.pinned) continue;
      const at = rootAt.get(root) || anchor;
      const angle = -Math.PI / 2 + index++ * 2.399963;   // golden angle: even, order-stable spread
      const d = 240 + depth * 180;
      n.x = at.x + d * Math.cos(angle);
      n.y = at.y + d * Math.sin(angle);
    }
  }
  // Notes no root reaches (a cycle of shared notes) seed around the anchor.
  // Unconnected notes are not seeded at all: a seeded spot would make them
  // obstacles that push connected branches when one is added.
  for (const n of Object.values(space.nodes)) {
    if (seen.has(n.id) || n.pinned || unconnected(n)) continue;
    const angle = -Math.PI / 2 + index++ * 2.399963;
    n.x = anchor.x + 300 * Math.cos(angle);
    n.y = anchor.y + 300 * Math.sin(angle);
  }
}
/** Auto tidy's layout: seed canonically, tidy, then tidy again from the
    result while it keeps improving the layout score, keeping the best
    pass. Perfectly tidy beats not moving existing notes, in regular
    Auto tidy as much as when it is switched on. */
function freshTidy() {
  tidyFresh = true;
  const loose = Object.values(space.nodes).filter(unconnected).map(n => [n.id, n.x, n.y]);
  try {
    seedFreshLayout();
    let best = null, bestPenalty = Infinity;
    for (let pass = 0; pass < 3; pass++) {
      runTidy(null, null);
      const s = layoutScore(null, true);   // loose notes must not sway the pass choice
      const penalty = s.score === null ? 0
        : s.crossings * 6 + s.overlaps * 10 + s.crowded * 2 + s.covered * 3
          + Math.max(0, s.meanLength - 3 * MIN_EDGE) / MIN_EDGE;
      const positions = new Map(Object.values(space.nodes).map(n => [n.id, [n.x, n.y]]));
      if (penalty < bestPenalty - 1e-9) { bestPenalty = penalty; best = positions; }
      else break;
    }
    if (best) for (const [id, [x, y]] of best) { N(id).x = x; N(id).y = y; }
    for (const [id, x, y] of loose) { N(id).x = x; N(id).y = y; }
  } finally { tidyFresh = false; }
}
function autoTidy() {
  if (!autoTidyOn()) return;
  freshTidy();
}
function updateAutoTidySwitch() { $('#autoTidyBtn').setAttribute('aria-checked', String(shareSettings(space).autoTidy)); }
function canTidy(id) {
  const n = N(id);
  if (n.children.length || opposedTo(id).some(other => !isAncestor(other, id))) return true;
  if (n.parents.length) return false;
  const circle = layoutCircle(n);
  return Object.values(space.nodes).some(o => !o.parents.length && overlapsRoot(circle, layoutCircle(o)));
}
function tidy(id) {
  if (!editable() || !N(id) || !canTidy(id)) return;
  checkpoint();
  runTidy(id);
  commit();
}

/** A free spot for a new branch of pid: the middle of the widest gap around it. */
function branchSpot(pid) {
  const p = N(pid);
  const angles = [...p.children, ...p.parents].map(o => Math.atan2(N(o).y - p.y, N(o).x - p.x));   // every line at p
  let a = -Math.PI / 2;
  if (angles.length === 1) a = angles[0] + Math.PI;
  else if (angles.length > 1) {
    angles.sort((x, y) => x - y);
    let widest = -1;
    angles.forEach((a0, i) => {
      const a1 = i + 1 < angles.length ? angles[i + 1] : angles[0] + TAU;
      if (a1 - a0 > widest) { widest = a1 - a0; a = a0 + (a1 - a0) / 2; }
    });
  }
  const d = radius(pid) + 32 + MIN_EDGE + 24;
  return { x: p.x + Math.cos(a) * d, y: p.y + Math.sin(a) * d };
}

/* =====================================================================
   Rendering
   ===================================================================== */
let rafPending = false, lastFrame = null, lastEnd = 0;
let slowFrames = 0, fastMotion = false, motionTimer;
function requestFrame() {
  if (rafPending) return;
  rafPending = true;
  // Don't count time spent waiting for another gesture as slow rendering.
  if (performance.now() - lastEnd > 24) lastFrame = null;
  requestAnimationFrame(frame);
}
function restoreMotion() {
  fastMotion = false;
  slowFrames = 0;
  svg.classList.remove('fast-motion');
}
function frame(now) {
  rafPending = false;
  slowFrames = lastFrame !== null && now - lastFrame > 32 ? slowFrames + 1 : 0;
  lastFrame = now;
  if (!fastMotion && slowFrames >= 3) {
    fastMotion = true;
    svg.classList.add('fast-motion');
  }
  if (fastMotion) {
    clearTimeout(motionTimer);
    motionTimer = setTimeout(restoreMotion, 350);
  }
  for (const id of movingIds) {
    const t = targets.get(id), d = disp.get(id);
    if (!d || !t) { movingIds.delete(id); continue; }
    const dx = t.x - d.x, dy = t.y - d.y;
    if (reduceMotion || fastMotion || (Math.abs(dx) < 0.4 && Math.abs(dy) < 0.4)) {
      d.x = t.x; d.y = t.y;
      movingIds.delete(id);
    } else { d.x += dx * 0.2; d.y += dy * 0.2; }
  }
  draw();
  lastEnd = performance.now();
  if (movingIds.size) requestFrame();
}

function el(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
