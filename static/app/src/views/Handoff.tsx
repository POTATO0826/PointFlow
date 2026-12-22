import { handoffStatus } from '@core/services/exportService';
import type { ExportBundle, ExportMode } from '@core/shared/schema';
import { strToU8, zipSync } from 'fflate';
import { useEffect, useState } from 'react';
import { Actions, Check } from '../components/ui';
import { call } from '../lib/api';
import { useStore } from '../lib/store';

async function zip(bundle: ExportBundle): Promise<Blob> {
  const images = await Promise.all(bundle.assets.map(async (a) => [a.path, (await call('loadCrop', { assetId: a.assetId })).base64] as const));
  const files: Record<string, Uint8Array> = {};
  for (const [name, text] of Object.entries(bundle.files)) files[`${bundle.name}/${name}`] = strToU8(text);
  for (const [name, base64] of images) files[`${bundle.name}/${name}`] = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Blob([zipSync(files) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Some hosts block the clipboard API inside frames.
    const area = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('Your browser blocked copying. Download the bundle instead.');
  }
}

export function Handoff() {
  const s = useStore();
  const [mode, setMode] = useState<ExportMode>('quick');
  const [screenshots, setScreenshots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  // Kept so the file can be saved with a direct click if the browser drops the first download.
  const [file, setFile] = useState<{ url: string; name: string } | null>(null);
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);
  const { task, rounds } = s.task!;
  const shown = mode === 'full' ? rounds : rounds.slice(-1);
  const status = handoffStatus(shown, rounds);
  const hasShots = shown.some((r) => r.round.contextShots.length);

  const run = async (use: (b: ExportBundle) => Promise<string>) => {
    setBusy(true);
    setDone(null);
    setFile(null);
    const message = await s.attempt(async () => use(await call('exportTask', { taskId: task.id, mode, screenshots, siteUrl: s.host?.siteUrl })));
    setDone(message ?? null);
    void s.refresh().catch(() => {});
    setBusy(false);
  };
  const download = () => run(async (b) => {
    const ready = { url: URL.createObjectURL(await zip(b)), name: `${b.name}.zip` };
    setFile(ready);
    const link = Object.assign(document.createElement('a'), { href: ready.url, download: ready.name });
    document.body.append(link);
    link.click();
    link.remove();
    // The page is never told whether the browser kept the file.
    return `${ready.name} is ready. Not in your downloads? Save it again.`;
  });
  // One paste-able document: the handoff first, then everything it refers to.
  const copyText = () => run(async (b) => {
    const order = ['handoff.md', ...Object.keys(b.files).filter((f) => !['handoff.md', 'index.md'].includes(f))];
    await copy(order.map((f) => `<!-- ${f} -->\n${b.files[f]}`).join('\n\n'));
    return 'Copied. Images are only in the download.';
  });

  // With a single round there is nothing to tell apart, so its number would only be noise here. The export keeps it.
  const line = (text: string) => shown.length > 1 ? text : text.replace(/^Round \d+: (.)/, (_, first: string) => first.toUpperCase());
  const groups = [['Completed', status.completed], ['Pending', status.pending], ['Failed', status.failed], ['Uncertain', status.uncertain], ['Needs a person', status.approval]] as const;
  return (
    <div className="page">
      <div className="body">
        <h1 className="title">Hand off this task.</h1>
        <div className="split">
          <div className="stack" style={{ gap: 36 }}>
            {groups.filter(([, items]) => items.length).map(([title, items]) => (
              <section key={title} className="stack tight">
                <h2>{title}</h2>
                {items.map((i, n) => <p key={n} className="wrap-text">{line(i)}</p>)}
              </section>
            ))}
          </div>
          <div className="stack">
            <h2>What goes in the bundle</h2>
            <Check type="radio" name="mode" checked={mode === 'quick'} onChange={() => setMode('quick')}>Quick<span className="muted"><br />The latest round, its findings and marked regions</span></Check>
            <Check type="radio" name="mode" checked={mode === 'full'} onChange={() => setMode('full')}>Full history<span className="muted"><br />{rounds.length === 1 ? 'The round' : `All ${rounds.length} rounds`}, answers, decisions and outcomes</span></Check>
            {hasShots && <Check checked={screenshots} onChange={() => setScreenshots(!screenshots)}>Add the full screenshots</Check>}
            <p className="prose">Open Knowledge Format is plain Markdown. Another person or agent can continue from it without this conversation.</p>
          </div>
        </div>
      </div>
      <Actions note={done ?? 'A snapshot. It will not follow later changes in Jira or Confluence.'}>
        {file && <a className="link" href={file.url} download={file.name}>Save again</a>}
        <button className="link" disabled={busy} onClick={() => void copyText()}>Copy as text</button>
        <button className="primary" disabled={busy} onClick={() => void download()}>{busy ? 'Preparing' : 'Download bundle'}</button>
      </Actions>
    </div>
  );
}
