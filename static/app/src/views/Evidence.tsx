import type { Region } from '@core/shared/schema';
import { instructionsFor, removeImage, removeInstruction, submissionProblem } from '@core/shared/draft';
import { X } from 'lucide-react';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { Constellation } from '../components/Constellation';
import { LiveView } from '../components/LiveView';
import { Stage } from '../components/Stage';
import { Actions, Crop, Pin, plural, SweepLink } from '../components/ui';
import { canWatch, stop, watch } from '../lib/live';
import { fromAttachment, useStore } from '../lib/store';

const relationText = { initial: '', follow_up: 'Follow-up to', correction: 'Correcting', restoration: 'Restoring from' };

export function Evidence() {
  const s = useStore();
  const input = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const { draft, loaded, host } = s;
  const add = (files: Iterable<File>) => void s.addFiles(files);

  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (images.length) add(images);
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  });

  // Sharing ends when the visitor stops it, or leaves this step.
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [watching, setWatching] = useState(false);
  useEffect(() => {
    if (!stream) return;
    const ended = () => (setStream(null), setWatching(false));
    stream.getVideoTracks()[0]?.addEventListener('ended', ended);
    return () => stop(stream);
  }, [stream]);
  const share = () => void s.attempt(async () => {
    const next = await watch();
    if (next) (setStream(next), setWatching(true));
  });
  const endShare = () => (setStream(null), setWatching(false));
  const live = watching && stream;
  const freeze = async (blob: Blob, region: Region | null) => {
    const n = draft.images.filter((i) => i.name.startsWith('Live moment')).length + 1;
    await s.addFiles([new File([blob], `Live moment ${n}.png`, { type: 'image/png' })]);
    setWatching(false);
    if (region) useStore.getState().mark(region);
  };

  const drop = {
    onDragOver: (e: DragEvent) => (e.preventDefault(), setDropping(true)),
    onDragLeave: () => setDropping(false),
    onDrop: (e: DragEvent) => (e.preventDefault(), setDropping(false), add(e.dataTransfer.files)),
  };
  const picker = <input ref={input} type="file" accept="image/png,image/jpeg" multiple hidden onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ''))} />;
  const taken = new Set(draft.images.map((i) => i.name));
  const attachments = (loaded?.attachments ?? []).filter((a) => !taken.has(a.name));
  const useAttachment = (a: { id: string; name: string }) => void s.attempt(async () => s.addFiles([await fromAttachment(host!.product, a)]));
  const linked = s.task?.rounds.find((r) => r.round.id === s.linkedRoundId);
  const intro = linked && s.relation !== 'initial' ? `${relationText[s.relation]} round ${linked.round.number}` : null;

  // Watching gets the whole window, so the website stays usable beside its own tab.
  if (live)
    return (
      <div className="watch">
        <div className="watch-bar">
          <h1>Live</h1>
          <p className="muted">Drag across the website to mark what you see.</p>
          {(draft.images.length > 0 || draft.previousMarkers.length > 0) && <button className="link" onClick={() => setWatching(false)}>Back to {draft.markers.length ? plural(draft.markers.length, 'marker') : 'evidence'}</button>}
          <button className="link" onClick={endShare}>Stop sharing</button>
        </div>
        <LiveView stream={live} onFreeze={(b, r) => void freeze(b, r)} />
      </div>
    );

  if (!draft.images.length && !draft.previousMarkers.length)
    return (
      <div className={`sky${dropping ? ' dropping' : ''}`} {...drop}>
        <Constellation />
        <h1 className="display">Point at<br />the problem.</h1>
        <div className="sky-foot">
          <p className="prose">Mark what matters on a screenshot and say what you need. PointFlow drafts the Jira issue, finds the documentation that is out of date, and packs it up for the next person or agent.</p>
          <div className="stack ways">
            <button className="primary" onClick={() => input.current?.click()}>Choose a screenshot</button>
            {canWatch() && <button className="link" onClick={share}>Watch a live website</button>}
          </div>
          <div className="stack from">
            <p className="muted">{attachments.length ? `Or start with one from this ${host?.product === 'jira' ? 'issue' : 'page'}` : 'Or drop or paste one here.'}</p>
            {attachments.slice(0, 3).map((a) => <SweepLink key={a.id} onClick={() => useAttachment(a)}><span className="name">{a.name}</span></SweepLink>)}
          </div>
        </div>
        {picker}
      </div>
    );

  const problem = submissionProblem(draft);
  const mac = /Mac/.test(navigator.platform);
  const hint = draft.markers.length === 0 ? 'Nothing is sent until you submit.' : problem ?? (draft.markers.length > 1 && !matchMedia('(pointer: coarse)').matches ? `Hold ${mac ? '⌘' : 'Ctrl'} and click markers to give several the same instruction.` : null);
  return (
    <div className={`workspace${dropping ? ' dropping' : ''}`} {...drop}>
      <div className="stage-col">
        <h1 className="sr">Mark the evidence</h1>
        <div className="shots" role="group" aria-label="Screenshots">
          {draft.images.map((i) => (
            <span key={i.id}>
              <button className="shot" aria-current={i.id === s.activeImage || undefined} onClick={() => useStore.setState({ activeImage: i.id, selection: [], composerOpen: false })}>{i.name}</button>
              {i.id === s.activeImage && (
                <button className="icon" aria-label={`Remove ${i.name}`} onClick={() => (s.setDraft((d) => removeImage(d, i.id)), useStore.setState({ activeImage: draft.images.find((x) => x.id !== i.id)?.id ?? null, selection: [], composerOpen: false }))}><X size={15} /></button>
              )}
            </span>
          ))}
          {stream && <button className="link now" onClick={() => setWatching(true)}>Back to live</button>}
          {stream && <button className="link" onClick={endShare}>Stop sharing</button>}
          <button className="link" onClick={() => input.current?.click()}>Add screenshot</button>
          {!stream && canWatch() && <button className="link" onClick={share}>Watch a live website</button>}
          {attachments.slice(0, 3).map((a) => <button key={a.id} className="link" onClick={() => useAttachment(a)}>Add {a.name}</button>)}
          {s.activeImage && <button className="link" onClick={() => s.mark({ x: 0, y: 0, w: 1, h: 1 })}>Mark whole screenshot</button>}
          {picker}
        </div>
        {s.activeImage ? <Stage /> : <div className="stage-fit"><p className="title">Pick an earlier marker, or add a new screenshot.</p></div>}
      </div>

      <aside className="side" aria-label="Markers">
        {intro && <h2>{intro}</h2>}
        {!draft.markers.length && s.activeImage && <p className="prose">Drag across the screenshot to mark a region, then say what should happen.</p>}
        {draft.markers.map((m) => {
          const said = instructionsFor(draft, m.number);
          const group = draft.groups.find((g) => g.markers.includes(m.number));
          return (
            <button key={m.number} className="note" onClick={() => useStore.setState({ activeImage: m.imageId, selection: [m.number], composerOpen: true })}>
              <Pin n={m.number} />
              <span className="wrap-text">
                {said.length ? said.map((i) => i.text).join('\n') : <span className="muted">Needs an instruction</span>}
                {group && <span className="muted">{'\n'}Grouped with {group.markers.filter((n) => n !== m.number).join(', ')}</span>}
              </span>
            </button>
          );
        })}
        {draft.previousMarkers.length > 0 && <Earlier />}
      </aside>
      <Actions note={hint}>
        <button className="primary" disabled={!!problem || s.ai?.ready === false} onClick={s.prepare}>Review {draft.markers.length ? plural(draft.markers.length, 'marker') : 'request'}</button>
      </Actions>
    </div>
  );
}

/** Markers from earlier rounds keep their number and picture, and can be pointed at again. */
function Earlier() {
  const { task, draft, setDraft } = useStore();
  const [open, setOpen] = useState<number | null>(null);
  const [text, setText] = useState('');
  const rows = task!.rounds.flatMap((r) => r.round.markers.map((m) => ({ m, round: r.round })));
  const save = (n: number) => {
    if (text.trim()) setDraft((d) => ({ ...d, instructions: [...d.instructions, { id: crypto.randomUUID(), text: text.trim(), markers: [n] }] }));
    setText('');
    setOpen(null);
  };
  return (
    <div style={{ paddingTop: 12 }}>
      <p className="muted">From earlier rounds</p>
      {rows.map(({ m, round }) => {
        const said = instructionsFor(draft, m.number);
        return (
          <div key={m.number} className="note">
            <Pin n={m.number} />
            <div className="stack tight">
              <Crop assetId={round.assets.find((a) => a.marker === m.number)?.assetId} marker={m.number} />
              {said.map((i) => (
                <span key={i.id} className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  <span className="wrap-text">{i.text}</span>
                  <button className="icon" aria-label="Remove instruction" onClick={() => setDraft((d) => removeInstruction(d, i.id))}><X size={15} /></button>
                </span>
              ))}
              {open === m.number ? (
                <div className="field">
                  <textarea autoFocus rows={2} value={text} placeholder="What should change now?" aria-label={`New instruction for marker ${m.number}`} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), save(m.number))} />
                  <button className="link" style={{ justifySelf: 'start' }} onClick={() => save(m.number)}>Save</button>
                </div>
              ) : <button className="link" onClick={() => (setOpen(m.number), setText(''))}>Point at this again</button>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
