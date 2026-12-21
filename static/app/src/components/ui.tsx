import { Check as Tick } from 'lucide-react';
import type { CSSProperties, InputHTMLAttributes, ReactNode } from 'react';
import { useEffect } from 'react';
import { useStore } from '../lib/store';
import { HAND } from './hand';

/** The mark on the drop line: the hand from the start page, or a cursor while PointFlow does the looking. */
export const Pointer = ({ cursor = false }: { cursor?: boolean }) => (
  <svg width="28" height="28" viewBox="0 0 100 100" aria-hidden="true">
    <defs>
      <linearGradient id="pf" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0.4" stopColor="#8052ff" />
        <stop offset="1" stopColor="#15846e" />
      </linearGradient>
    </defs>
    {cursor ? <path d="M26 10V84L45 67L58 96L72 90L59 62H84Z" fill="url(#pf)" /> : <path d={`${HAND}Z`} transform="rotate(180 50 50) translate(7 0)" fill="url(#pf)" />}
  </svg>
);

export const Pin = ({ n }: { n: number }) => <span className="pin" role="img" aria-label={`Marker ${n}`}>{n}</span>;

/** The bottom edge of every step. The last child is the step's one filled button. */
export const Actions = ({ note, children }: { note?: ReactNode; children: ReactNode }) => (
  <footer className="actions">{note && <p className="muted" role="status">{note}</p>}{children}</footer>
);

export const Check = ({ children, type = 'checkbox', ...input }: { children: ReactNode } & InputHTMLAttributes<HTMLInputElement>) => (
  <label className="check">
    <input type={type} {...input} />
    <span>{children}</span>
  </label>
);

/*
 * Motion adapted from Skiper UI by @gurvinder-singh02 (https://skiper-ui.com, https://gxuri.me).
 * Free versions, used with attribution: 40 Animated Link (inspired by cursor.com), 58 Text roll navigation,
 * 53 Expand on hover, 87 Scroll with fade, 37 Animated number. Rebuilt in CSS, with keyboard focus and reduced motion.
 */
/** Letters roll up from the middle outwards when the control is hovered or focused. */
export const TextRoll = ({ children }: { children: string }) => (
  <>
    <span className="sr">{children}</span>
    <span className="roll" aria-hidden="true">
      {[...children].map((l, i) => <i key={i} data-l={l} style={{ '--i': Math.abs(i - (children.length - 1) / 2) } as CSSProperties}>{l}</i>)}
    </span>
  </>
);
const Arrow = () => (
  <svg className="arrow" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M1 9.2 9.3.8m0 0v8.4m0-8.4H1" />
  </svg>
);
/** Leaves PointFlow for Jira or Confluence. */
export const OutLink = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" className="link out" onClick={onClick}>{children}<Arrow /></button>
);
/** A starting point on the main page. The fill slides across as you reach for it. */
export const SweepLink = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" className="sweep" onClick={onClick}>{children}<Arrow /></button>
);

/** One of a few answers. The chosen one carries a tick, so colour is not the only sign. */
export const Choice = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-pressed={on} onClick={onClick}>{on && <Tick size={16} aria-hidden="true" />}{children}</button>
);

/** Crop of a submitted marker, fetched once and only when shown. */
export function Crop({ assetId, marker }: { assetId: string | undefined; marker: number }) {
  const url = useStore((s) => (assetId ? s.crops[assetId] : undefined));
  const load = useStore((s) => s.loadCrop);
  useEffect(() => void (assetId && load(assetId)), [assetId, load]);
  return url ? <img className="crop" src={url} alt={`Marked region ${marker}`} /> : null;
}

/** Marker, picture, and what is said about it. */
export const Exhibit = ({ n, picture, children }: { n: number; picture: ReactNode; children: ReactNode }) => (
  <div className="exhibit"><Pin n={n} /><div>{picture}</div><div className="stack tight">{children}</div></div>
);

export const markerList = (ns: number[]) => (ns.length === 1 ? `Marker ${ns[0]}` : `Markers ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`);
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
