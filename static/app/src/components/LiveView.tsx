import type { Region } from '@core/shared/schema';
import { type CSSProperties, type PointerEvent, useEffect, useRef, useState } from 'react';
import { still } from '../lib/live';

/**
 * Shows the shared tab as it is now. Dragging across it freezes that moment and marks the region;
 * a plain click only freezes it. Nothing is kept apart from the moments the visitor freezes.
 */
export function LiveView({ stream, onFreeze }: { stream: MediaStream; onFreeze: (picture: Blob, region: Region | null) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState(0);
  const [drag, setDrag] = useState<{ x: number; y: number; to: { x: number; y: number }; picture: Promise<Blob> } | null>(null);
  useEffect(() => {
    video.current!.srcObject = stream;
    void video.current!.play().catch(() => {});
  }, [stream]);

  const measure = () => setRatio(video.current!.videoWidth / video.current!.videoHeight || 0);
  const at = (e: PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const unit = (v: number) => Math.min(1, Math.max(0, v));
    return { x: unit((e.clientX - r.left) / r.width), y: unit((e.clientY - r.top) / r.height) };
  };
  const region = drag && { x: Math.min(drag.x, drag.to.x), y: Math.min(drag.y, drag.to.y), w: Math.abs(drag.to.x - drag.x), h: Math.abs(drag.to.y - drag.y) };
  const resume = () => (setDrag(null), void video.current?.play().catch(() => {}));
  return (
    <div className="live" style={{ '--ratio': ratio || 1.6 } as CSSProperties}>
      <div
        className="live-frame"
        onPointerDown={(e) => {
          if (e.button || !ratio) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = at(e);
          setDrag({ ...p, to: p, picture: still(video.current!) });
          video.current!.pause();
        }}
        onPointerMove={(e) => drag && setDrag({ ...drag, to: at(e) })}
        onPointerCancel={resume}
        onPointerUp={() => {
          if (!drag || !region) return;
          const marked = region.w > 0.01 && region.h > 0.01 ? region : null;
          void drag.picture.then((p) => onFreeze(p, marked)).catch(resume);
        }}
      >
        <video ref={video} muted playsInline aria-label="Live view of the tab you are sharing" onLoadedMetadata={measure} onResize={measure} />
        {region && region.w > 0 && <div className="region drawing" style={{ left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.w * 100}%`, height: `${region.h * 100}%` }} />}
      </div>
    </div>
  );
}
