import { useEffect, useRef } from 'react';
import { air, along, COLORS, rng, swarm, WIND } from './swarm';

// A web page in a browser window, drawn in a box 200 wide and 112 high.
const box = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
interface Part { at: [number, number, number, number]; lines: string[]; solid: string[]; colors: number[] }
/** What the cursor can point at, in reading order. */
const PARTS: Part[] = [
  { at: [12, 21, 78, 24], solid: [box(14, 23, 70, 8, 2)], lines: ['M14 37H82', 'M14 42H62'], colors: [6, 4, 2] },
  { at: [12, 50, 36, 14], solid: [box(14, 52, 32, 10, 5)], lines: [], colors: [0, 0, 4] },
  { at: [102, 21, 86, 43], solid: [], lines: [box(104, 23, 82, 39, 3), 'M110 54L122 44L133 49L146 34L158 40L179 28', 'M110 57H180'], colors: [3, 5, 3] },
  { at: [12, 72, 54, 32], solid: [box(19, 79, 10, 8, 2)], lines: [box(14, 74, 50, 28, 3), 'M19 92H56', 'M19 97H44'], colors: [5, 0, 5] },
  { at: [73, 72, 54, 32], solid: [box(80, 79, 10, 8, 2)], lines: [box(75, 74, 50, 28, 3), 'M80 92H117', 'M80 97H109'], colors: [4, 6, 0] },
  { at: [134, 72, 54, 32], solid: [box(141, 79, 10, 8, 2)], lines: [box(136, 74, 50, 28, 3), 'M141 92H178', 'M141 97H162'], colors: [5, 3, 0] },
];
const FRAME = [box(3, 3, 194, 106, 5), 'M3 15H197', box(34, 6, 110, 6, 3)];
const DOTS = [11, 17, 23];
const ARROW = 'M0 0V22.5L5.6 17.4L9.4 26L13.4 24.2L9.6 15.8H17Z';
/** The app's own marker, standing on its corner, and the numbers that go in it. */
const PIN = 'M0 0V-7A7 7 0 1 1 7 0Z';
const DIGITS = ['M5.4 -8.6L7.6 -10.2V-3.6', 'M4.8 -8.2C4.8 -11 9.4 -11 9.4 -8.2C9.4 -6.2 4.8 -5.4 4.8 -3.6H9.6', 'M4.8 -10H9.4L6.8 -7.6C10.4 -7.6 10 -3.4 7 -3.4C5.8 -3.4 5 -3.9 4.6 -4.6', 'M8.4 -3.6V-10.2L4.4 -5.4H10', 'M9.2 -10.2H5.4L5 -7.3C10.4 -8.6 10.4 -3.4 7 -3.4C5.8 -3.4 5 -3.9 4.6 -4.6', 'M8.8 -10.2C5.6 -9 4.8 -6.8 4.8 -5.6A2.3 2.3 0 1 0 5 -6.8'];
const TOUR = [2, 1, 4, 0, 5, 3];
const STAY = 2.5;
const IDLE = 2.2;

interface Speck { x: number; y: number; hold: number; part: number; edge: boolean; size: number; turn: number; spin: number; color: number; alpha: number; phase: number; delay: number; far: number; side: number }

function build() {
  const r = rng(23);
  const probe = document.createElement('canvas').getContext('2d')!;
  const specks: Speck[] = [];
  /** `hold` is the x that stretches with the window, so round things stay round. */
  const add = (x: number, y: number, part: number, colors: number[], alpha: number, edge: boolean, hold = x) =>
    specks.push({
      x, y, hold, part, edge, size: edge ? 1.6 + r() * 1.5 : 2 + r() * 2.6, turn: r() * 6.3, spin: (r() - 0.5) * 1.6, alpha, phase: r() * 6.3,
      color: r() < 0.8 ? colors[Math.floor(r() * colors.length)] : Math.floor(r() * COLORS.length),
      delay: (x / 200) * 0.3 + r() * 0.3, far: 0.7 + r() * 1.2, side: (r() - 0.5) * 1.6,
    });
  const draw = (d: string, step: number, part: number, colors: number[], hold?: number) => {
    for (const p of along(d, step)) add(p.x + (r() - 0.5) * 0.6, p.y + (r() - 0.5) * 0.6, part, colors, 0.65 + r() * 0.35, true, hold);
  };
  const fill = (d: string, [x, y, w, h]: number[], count: number, part: number, colors: number[], alpha: number) => {
    const shape = new Path2D(d);
    for (let i = 0; i < count; i++) {
      const [px, py] = [x + r() * w, y + r() * h];
      if (probe.isPointInPath(shape, px, py)) add(px, py, part, colors, alpha * (0.6 + r() * 0.4), false);
    }
  };
  for (const d of FRAME) draw(d, 0.62, -1, [0, 5, 0]);
  for (const [i, x] of DOTS.entries()) draw(`M${x - 1.7} 9A1.7 1.7 0 1 1 ${x - 1.7} 9.01`, 0.35, -1, [[6], [2], [3]][i], x);
  PARTS.forEach(({ at, lines, solid, colors }, i) => {
    for (const d of lines) draw(d, 0.62, i, colors);
    for (const d of solid) {
      draw(d, 0.5, i, colors);
      fill(d, at, Math.round(at[2] * at[3] * 0.34), i, colors, 0.75);
    }
    fill(box(at[0], at[1], at[2], at[3], 2), at, Math.round(at[2] * at[3] * 0.045), i, colors, 0.3);
  });
  const arrow = new Path2D(ARROW);
  const cursor = along(ARROW, 0.3).map((p) => ({ x: p.x, y: p.y, edge: true }));
  while (cursor.length < 520) {
    const [x, y] = [r() * 17, r() * 26];
    if (probe.isPointInPath(arrow, x, y)) cursor.push({ x, y, edge: false });
  }
  const loose = () => ({ turn: r() * 6.3, spin: (r() - 0.5) * 1.8, size: 1.7 + r() * 1.5, color: [2, 6, 2, 4][Math.floor(r() * 4)] });
  return {
    specks, blow: air(r),
    cursor: cursor.map((p) => ({ ...p, ...loose() })),
    covers: (x: number, y: number) => x > -1 && y > -1 && x < 18 && y < 27 && probe.isPointInPath(arrow, x, y),
    pins: DIGITS.map((d) => [...along(PIN, 0.5), ...along(d, 0.45)].map((p) => ({ x: p.x, y: p.y, ...loose() }))),
    ring: Array.from({ length: 46 }, (_, i) => ({ angle: (i / 46) * 6.283, ...loose() })),
  };
}

/**
 * Decorative, shown while the model works: a cursor looks around a web page and marks what it points at.
 * It follows the visitor's own cursor when that moves. It does not show progress.
 */
export function Explorer() {
  const slot = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const { specks, blow, cursor, covers, pins, ring } = build();
    const heat = PARTS.map(() => 0);
    const mouse = { x: 0, y: 0, at: -Infinity, pressed: false };
    const pos = { x: NaN, y: NaN };
    let before = 0;
    let stop = 0;
    let arrived = false;
    let since = 0;
    let click = { x: 0, y: 0, t: -9 };

    const move = (e: PointerEvent) => Object.assign(mouse, { x: e.clientX, y: e.clientY, at: performance.now(), pressed: mouse.pressed || e.type === 'pointerdown' });
    addEventListener('pointermove', move);
    addEventListener('pointerdown', move);

    const end = swarm(ref.current!, (f) => {
      const { t, still, triangle } = f;
      const dt = Math.min(0.05, t - before);
      before = t;
      blow(f, () => 0.4);
      const s = slot.current!.getBoundingClientRect();
      const u = Math.min(s.height / 112, s.width / 200);
      const wide = Math.min(1.45, Math.max(1, s.width / (200 * u)));
      const x0 = s.left - f.left;
      const y0 = s.top - f.top + (s.height - 112 * u) / 2;
      const fine = Math.min(1.1, Math.max(0.5, u / 4.2));
      const size = Math.max(u, 2.1); // the cursor and markers stay readable on a phone

      // Where the cursor is going: after the visitor's own, or on to the next part of the page.
      const mine = !still && performance.now() - mouse.at < IDLE * 1000;
      const [px, py, pw, ph] = PARTS[TOUR[stop % TOUR.length]].at;
      const goal = mine ? { x: mouse.x - f.left, y: mouse.y - f.top } : { x: x0 + (px + pw * 0.56) * wide * u, y: y0 + (py + ph * 0.5) * u };
      if (still || Number.isNaN(pos.x)) Object.assign(pos, still ? goal : { x: x0 + 215 * wide * u, y: y0 + 100 * u });
      const pull = 1 - Math.exp(-dt * (mine ? 20 : 4.6));
      if (t > 1.1) {
        pos.x += (goal.x - pos.x) * pull;
        pos.y += (goal.y - pos.y) * pull;
      }
      if (mine) {
        arrived = false;
        if (mouse.pressed) click = { ...goal, t };
      } else if (!arrived && Math.hypot(goal.x - pos.x, goal.y - pos.y) < 3 * u) {
        arrived = true;
        since = t;
        click = { ...goal, t };
      } else if (arrived && t - since > STAY) {
        arrived = false;
        stop++;
      }
      mouse.pressed = false;
      const [cx, cy] = [(pos.x - x0) / u, (pos.y - y0) / u];
      const over = !mine && !arrived && !still ? -1 : PARTS.findIndex(({ at: [x, y, w, h] }) => cx >= x * wide && cx <= (x + w) * wide && cy >= y && cy <= y + h);
      heat.forEach((h, i) => (heat[i] = still ? Number(i === over) : h + (Number(i === over) - h) * (1 - Math.exp(-dt * 9))));

      for (const p of specks) {
        const join = Math.min(1, Math.max(0, t / 1.4 - p.delay));
        const away = (1 - join) ** 3;
        let x = x0 + (p.hold * wide + p.x - p.hold) * u;
        let y = y0 + p.y * u;
        if (away) {
          const reach = 90 * u * away;
          x += (WIND.x * p.far - WIND.y * p.side) * reach;
          y += (WIND.y * p.far + WIND.x * p.side) * reach;
        }
        if (covers((x - pos.x) / size, (y - pos.y) / size)) continue;
        // The page gives way around the cursor and brightens near it.
        const [dx, dy] = [x - pos.x, y - pos.y];
        const d = Math.hypot(dx, dy) || 1;
        const near = Math.max(0, 1 - d / (24 * size)) ** 2;
        x += (dx / d) * near * 5 * size;
        y += (dy / d) * near * 5 * size;
        const h = p.part < 0 ? 0 : heat[p.part];
        const swell = (still ? 1 : 1 + 0.12 * Math.sin(t * 2.2 + p.phase)) + h * 0.35 + near * 0.5;
        triangle(h > 0.5 && p.edge ? 2 : p.color, Math.min(1, p.alpha * (0.72 + h * 0.6) + near * 0.4), x, y, p.size * fine * swell, p.turn + (still ? 0 : t * p.spin), 0.1 + away * 5);
      }

      // The marker stands on the top left corner of whatever is pointed at.
      heat.forEach((h, i) => {
        if (h < 0.04) return;
        const [x, y] = PARTS[i].at;
        const grown = size * (0.7 + 0.3 * h);
        for (const p of pins[i]) triangle(2, h, x0 + x * wide * u + p.x * grown, y0 + y * u + p.y * grown, p.size * 0.85 * fine, p.turn + (still ? 0 : t * p.spin), 0);
      });

      const age = (t - click.t) / 0.8;
      if (age > 0 && age < 1 && !still)
        for (const p of ring) {
          const reach = (3 + 24 * (1 - (1 - age) ** 3)) * size;
          triangle(p.color, 1 - age, click.x + Math.cos(p.angle) * reach, click.y + Math.sin(p.angle) * reach, p.size * fine, p.turn + t * p.spin, 0);
        }

      const press = age > 0 && age < 0.35 ? 1 - 0.14 * Math.sin((age / 0.35) * Math.PI) : 1;
      const shown = still ? 1 : Math.min(1, Math.max(0, (t - 0.7) / 0.5));
      for (const p of cursor) triangle(p.color, shown * (p.edge ? 1 : 0.6), pos.x + p.x * size * press, pos.y + p.y * size * press, p.size * fine, p.turn + (still ? 0 : t * p.spin), 0);
    });
    return () => {
      end();
      removeEventListener('pointermove', move);
      removeEventListener('pointerdown', move);
    };
  }, []);
  return (
    <div ref={slot} className="explorer" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
