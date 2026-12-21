import { useEffect, useRef } from 'react';
import { air, along, COLORS, rng, swarm, WIND } from './swarm';

// Someone in profile, chin on their hand. Drawn in a box 112 wide and 152 high, facing left.
const HEAD = 'M66 56C74 48 80 38 79 26C78 11 65 3 50 4C37 5 28 12 26.5 23C26 27 27 29 25.5 32C24.5 35 22 38 19.5 41.5C18.5 43.5 20 44.8 23 45C22.8 46.5 21.4 47.4 21.4 49C21.5 50.3 22.8 50.8 23.6 51C22.6 51.8 21.9 52.8 22.3 54.4C22.7 56 24.2 56.2 24.2 57.8C23 60.5 23.6 64 27 65.4C33 67.6 42 65 48 60.5C49.5 66 49 72 47 78L80 84C72 76 67 68 66 56Z';
const HAIR = 'M30 14C38 20 50 18 55 24C57 28 57 32 59 36L64 48L66 56C74 48 80 38 79 26C78 11 65 3 50 4C40 4.7 33 9 30 14Z';
const BODY = 'M48 70C40 78 30 84 25 96C21 108 20 124 20 152H112C113 126 108 102 92 90C82 84 72 80 68 66Z';
const HAND = 'M17 72C15 67 19 64 24 65.5C28 66.5 33 66 36 63L45.5 46.5C47.5 43.2 52.4 45.8 50.8 49.6L45 65C47.5 69 47.5 76 44 82L42 90L55 152H25L23 90C19 85 18.5 78 17 72Z';
const FACE_LINES = ['M29.5 34.5C32 36.4 35.5 36.2 38 34.2', 'M28 28.5C31.5 26 36 26 40 28', 'M23.6 51C26 51.6 28 51 29.5 50', 'M60 34C64 29 69.5 32.5 67.5 38C66.5 41.5 63.5 42 62.5 46', 'M30 14C38 20 50 18 55 24C57 28 57 32 59 36'];
const HAND_LINES = ['M17.5 72.5C23 71 30 71.5 35 73', 'M19.5 78.5C24.5 77 31 77.5 35.5 79', 'M22 84.5C26.5 83 32 83.5 36 85'];
const SLEEVE = 'M92 92C84 104 74 122 55 138';

/** What is on their mind, in a 40-unit box: a question, a marker, an idea. */
const THOUGHTS = [
  ['M9 13C9 -1 32 -1 32 12C32 21 20.5 20 20.5 29', 'M20.5 35.5A2.2 2.2 0 1 1 20.4 35.5'],
  ['M6 36V19A15 15 0 1 1 21 34H8Z', 'M17 15L22 11V27'],
  ['M14 27C14 22 8 20 8 13C8 -1 33 -1 33 13C33 20 27 22 27 27Z', 'M15 31H26', 'M17 35H24', 'M17 14L20.5 18L24 14'],
];
const MIND = [52, 24];
const THOUGHT_AT = [-24, 2];
const EACH = 3.6;
const COUNT = 210;

const FACE = [2, 6, 2, 4, 2];
const DARK = [0, 1, 4, 5];
const CLOTH = [3, 5, 3, 0];

interface Speck { x: number; y: number; z: number; size: number; turn: number; spin: number; color: number; alpha: number; phase: number; delay: number; far: number; side: number; mind: number; shed: number }

function build() {
  const r = rng(11);
  const [head, hair, body, hand] = [HEAD, HAIR, BODY, HAND].map((d) => new Path2D(d));
  const probe = document.createElement('canvas').getContext('2d')!;
  const inside = (p: Path2D, x: number, y: number) => probe.isPointInPath(p, x, y);
  const specks: Speck[] = [];
  const add = (x: number, y: number, palette: number[], alpha: number, edge: boolean) => {
    const low = Math.max(0, (y - 104) / 48); // the figure dissolves towards the bottom
    if (r() < low * 0.75) return;
    specks.push({
      x, y, z: (r() - 0.5) * (edge ? 0.02 : 0.16), size: edge ? 1.7 + r() * 1.6 : 2 + r() * 3, turn: r() * 6.3, spin: (r() - 0.5) * 1.6,
      color: r() < 0.78 ? palette[Math.floor(r() * palette.length)] : Math.floor(r() * COLORS.length),
      alpha: alpha * (1 - low * 0.75), phase: r() * 6.3, delay: (y / 152) * 0.35 + r() * 0.3, far: 0.7 + r() * 1.2, side: (r() - 0.5) * 1.6,
      mind: y < 60 && !inside(hand, x, y) ? Math.hypot(x - MIND[0], y - MIND[1]) : Infinity,
      shed: r() < low ? 0.3 + r() * 0.4 : 0,
    });
  };
  const outline = (d: string, step: number, palette: (x: number, y: number) => number[], keep: (x: number, y: number) => boolean = () => true) => {
    for (const p of along(d, step)) if (keep(p.x, p.y)) add(p.x + (r() - 0.5) * 0.7, p.y + (r() - 0.5) * 0.7, palette(p.x, p.y), 0.8 + r() * 0.2, true);
  };
  // Nearer parts hide the outlines behind them.
  outline(HAND, 0.3, () => FACE);
  outline(HEAD, 0.3, (x, y) => (inside(hair, x, y) || y < 13 || x > 66 ? DARK : FACE), (x, y) => !inside(hand, x, y) && !(y > 64 && inside(body, x, y)));
  outline(BODY, 0.36, () => CLOTH, (x, y) => !inside(hand, x, y) && !inside(head, x, y) && y < 150);
  for (const d of FACE_LINES) outline(d, 0.3, () => FACE, (x, y) => !inside(hand, x, y));
  for (const d of HAND_LINES) outline(d, 0.4, () => FACE);
  outline(SLEEVE, 0.45, () => CLOTH, (x, y) => !inside(hand, x, y));
  for (let i = 0; i < 9000 && specks.length < 3900; i++) {
    const [x, y] = [r() * 114, r() * 152];
    if (inside(hand, x, y)) add(x, y, FACE, 0.4 + r() * 0.4, false);
    else if (inside(hair, x, y)) add(x, y, DARK, 0.45 + r() * 0.5, false);
    else if (inside(head, x, y)) add(x, y, FACE, 0.18 + r() * 0.3, false);
    else if (inside(body, x, y) && r() < 0.6) add(x, y, CLOTH, 0.2 + r() * 0.35, false);
  }
  // Every thought uses the same specks, so one can turn into the next.
  const thoughts = THOUGHTS.map((paths) => {
    const points = paths.flatMap((d) => along(d, 0.25));
    return Array.from({ length: COUNT }, (_, i) => points[Math.floor((i / COUNT) * points.length)]);
  });
  const notions = Array.from({ length: COUNT }, () => ({ jx: (r() - 0.5) * 1.1, jy: (r() - 0.5) * 1.1, turn: r() * 6.3, spin: (r() - 0.5) * 2, size: 1.8 + r() * 1.7, color: r() < 0.6 ? 2 : Math.floor(r() * COLORS.length), late: r() * 0.35, bend: (r() - 0.5) * 2, out: r() }));
  return { specks, thoughts, notions, blow: air(r) };
}
const ease = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2);
const unit = (k: number) => Math.min(1, Math.max(0, k));

/**
 * Decorative: someone thinking, shown while the model works. The person keeps still; light spreads
 * through the head and thoughts take shape beside it. It does not show progress.
 */
export function Thinker() {
  const slot = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const { specks, thoughts, notions, blow } = build();
    return swarm(ref.current!, (f) => {
      const { t, still, triangle } = f;
      blow(f, () => 0.4);
      const s = slot.current!.getBoundingClientRect();
      // The body runs on a little behind the heading, where it has already thinned out.
      const unitPx = Math.min((s.height + 30) / 128, s.width / 150);
      const x0 = s.left - f.left + Math.max(40 * unitPx, s.width * 0.62 - 56 * unitPx);
      const y0 = s.top - f.top;
      const fine = Math.min(1.1, Math.max(0.55, unitPx / 3.9));

      const beat = still || t < 1.8 ? -1 : (t - 1.8) % 1.8;
      for (const p of specks) {
        const join = unit(t / 1.5 - p.delay);
        const away = (1 - join) ** 3;
        let x = x0 + p.x * unitPx * (1 + p.z * 0.04);
        let y = y0 + p.y * unitPx;
        let alpha = p.alpha;
        let stretch = 0.15 + away * 5;
        // A ring of light leaves the middle of the head and fades before it reaches the face.
        const lit = beat < 0 || p.mind > 46 ? 0 : Math.exp(-(((p.mind - beat * 30) / 4.5) ** 2)) * (1 - beat / 1.8);
        alpha += lit * 0.8;
        if (away) {
          const reach = 100 * unitPx * away;
          x += (WIND.x * p.far - WIND.y * p.side) * reach;
          y += (WIND.y * p.far + WIND.x * p.side) * reach;
        }
        if (p.shed && !still && join === 1) {
          // Lifted off by the air at the lower edge, then back in place.
          const life = (t * p.shed + p.phase) % 1.6;
          if (life < 1) {
            const drift = life * life * 34 * unitPx;
            x += WIND.x * drift;
            y += WIND.y * drift;
            alpha *= 1 - life;
            stretch += life * 2.5;
          } else alpha *= (life - 1) / 0.6;
        }
        const swell = still ? 1 : 1 + 0.12 * Math.sin(t * 2.2 + p.phase) + lit * 0.9;
        triangle(p.color, Math.min(1, alpha), x, y, p.size * fine * swell, p.turn + (still ? 0 : t * p.spin), stretch);
      }

      // Thoughts: the first one streams out of the head, the others grow out of the one before.
      const since = still ? 2 : t - 1.7;
      if (since <= 0) return;
      const n = Math.floor(since / EACH);
      const into = since - n * EACH;
      const next = thoughts[n % thoughts.length];
      const last = n ? thoughts[(n - 1) % thoughts.length] : null;
      const size = 1.06 * unitPx;
      const [tx, ty] = [x0 + THOUGHT_AT[0] * unitPx, y0 + THOUGHT_AT[1] * unitPx];
      notions.forEach((p, i) => {
        const k = ease(unit(into / 1.15 - p.late));
        const from = last ? { x: tx + last[i].x * size, y: ty + last[i].y * size } : { x: x0 + (30 + p.out * 34) * unitPx, y: y0 + (8 + p.out * 10) * unitPx };
        const to = { x: tx + next[i].x * size, y: ty + next[i].y * size };
        const swirl = Math.sin(k * Math.PI) * p.bend * 13 * unitPx;
        const x = from.x + (to.x - from.x) * k + swirl + p.jx * size;
        const y = from.y + (to.y - from.y) * k - Math.abs(swirl) * 0.5 + p.jy * size;
        triangle(p.color, last ? 0.95 : k, x, y, p.size * fine, p.turn + (still ? 0 : t * p.spin), Math.sin(k * Math.PI) * 2);
      });
    });
  }, []);
  return (
    <div ref={slot} className="thinker" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
