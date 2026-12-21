import { instructionsFor, removeImage, removeInstruction, submissionProblem } from '@core/shared/draft';
import { X } from 'lucide-react';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { Constellation } from '../components/Constellation';
import { Stage } from '../components/Stage';
import { Crop, plural } from '../components/ui';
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

  if (!draft.images.length && !draft.previousMarkers.length)
    return (
      <div className={`hero${dropping ? ' dropping' : ''}`} {...drop}>
        <div>
          <h1 className="display">Point at the problem.</h1>
          <p className="prose">Mark what matters on a screenshot and say what you need. PointFlow drafts the Jira issue, finds the documentation that is out of date, and packs it all up for the next person or agent.</p>
          <button className="primary" onClick={() => input.current?.click()}>Choose a screenshot</button>
          <div className="sources">
            {attachments.length > 0 ? (
              <>
                <p className="muted">Or start from one attached to this {host?.product === 'jira' ? 'issue' : 'page'}:</p>
                {attachments.slice(0, 5).map((a) => <button key={a.id} className="link" onClick={() => useAttachment(a)}>{a.name}</button>)}
              </>
            ) : <p className="muted">You can also drop or paste one here.</p>}
          </div>
          {picker}
        </div>
        <Constellation />
      </div>
    );

  const problem = submissionProblem(draft);
  return (
    <div className={`workspace${dropping ? ' dropping' : ''}`} {...drop}>
      <div className="stage-col">
        <div className="shots" role="tablist" aria-label="Screenshots">
          {draft.images.map((i) => (
            <span key={i.id} className="row" style={{ gap: 0, flexWrap: 'nowrap' }}>
              <button role="tab" aria-selected={i.id === s.activeImage} onClick={() => useStore.setState({ activeImage: i.id, selection: [], composerOpen: false })}>{i.name}</button>
              {i.id === s.activeImage && (
                <button className="icon" aria-label={`Remove ${i.name}`} onClick={() => (s.setDraft((d) => removeImage(d, i.id)), useStore.setState({ activeImage: draft.images.find((x) => x.id !== i.id)?.id ?? null, selection: [], composerOpen: false }))}><X size={15} /></button>
              )}
            </span>
          ))}
          <button className="link" onClick={() => input.current?.click()}>Add screenshot</button>
          {attachments.slice(0, 3).map((a) => <button key={a.id} className="link muted" onClick={() => useAttachment(a)}>Add {a.name}</button>)}
          {s.activeImage && <button className="link" onClick={() => s.mark({ x: 0, y: 0, w: 1, h: 1 })}>Mark whole screenshot</button>}
          {picker}
        </div>
        {s.activeImage ? <Stage /> : (
          <div className="stage-fit"><p className="prose quiet">Pick an earlier marker on the right, or add a new screenshot to mark.</p></div>
        )}
      </div>

      <aside className="side" aria-label="Markers">
        <div className="side-scroll">
          {intro && <p className="label" style={{ paddingBottom: 12 }}>{intro}</p>}
          {!draft.markers.length && s.activeImage && <p className="prose quiet">Drag across the screenshot to mark a region. Nothing is sent until you submit.</p>}
          {draft.markers.map((m) => {
            const said = instructionsFor(draft, m.number);
            const group = draft.groups.find((g) => g.markers.includes(m.number));
            return (
              <button key={m.number} className="marker-row" onClick={() => useStore.setState({ activeImage: m.imageId, selection: [m.number], composerOpen: true })}>
                <span className={`chip${s.selection.includes(m.number) ? ' on' : ''}`}>{m.number}</span>
                <span className="wrap-text">
                  {said.length ? said.map((i) => i.text).join('\n') : <span className="muted">Needs an instruction</span>}
                  {group && <span className="muted">{'\n'}Grouped with {group.markers.filter((n) => n !== m.number).join(', ')}</span>}
                </span>
              </button>
            );
          })}
          {draft.previousMarkers.length > 0 && <Earlier />}
        </div>
        <div className="side-foot">
          {draft.markers.length > 1 && <p className="muted">{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}-click markers to give several the same instruction.</p>}
          {problem && draft.markers.length > 0 && <p>{problem}</p>}
          <button className="primary" disabled={!!problem || s.ai?.ready === false} onClick={s.prepare}>Review {draft.markers.length ? plural(draft.markers.length, 'marker') : 'request'}</button>
        </div>
      </aside>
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
    <div style={{ paddingTop: 24 }}>
      <p className="muted">From earlier rounds</p>
      {rows.map(({ m, round }) => {
        const said = instructionsFor(draft, m.number);
        return (
          <div key={m.number} className="marker-row">
            <span className="chip">{m.number}</span>
            <div className="stack" style={{ gap: 8 }}>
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
