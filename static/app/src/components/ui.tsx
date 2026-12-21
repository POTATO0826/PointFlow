import type { InputHTMLAttributes, ReactNode } from 'react';
import { useEffect } from 'react';
import { useStore } from '../lib/store';

export const Logo = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <defs>
      <linearGradient id="pf" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0.35" stopColor="#8052ff" />
        <stop offset="1" stopColor="#15846e" />
      </linearGradient>
    </defs>
    <path d="M3 1v17l5.2-4.6L18 13z" fill="url(#pf)" />
  </svg>
);

export const Check = ({ children, type = 'checkbox', ...input }: { children: ReactNode } & InputHTMLAttributes<HTMLInputElement>) => (
  <label className="check">
    <input type={type} {...input} />
    <span>{children}</span>
  </label>
);

/** Crop of a submitted marker, fetched once and only when shown. */
export function Crop({ assetId, marker }: { assetId: string | undefined; marker: number }) {
  const url = useStore((s) => (assetId ? s.crops[assetId] : undefined));
  const load = useStore((s) => s.loadCrop);
  useEffect(() => void (assetId && load(assetId)), [assetId, load]);
  return url ? <img className="crop" src={url} alt={`Marked region ${marker}`} /> : null;
}

export const markerList = (ns: number[]) => (ns.length === 1 ? `Marker ${ns[0]}` : `Markers ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`);
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
