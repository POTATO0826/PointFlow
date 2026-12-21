import { useState } from 'react';
import { openFull } from '../lib/api';
import { Pointer } from './ui';

/** The small section on a Jira issue. PointFlow itself needs room, so this only opens it. */
export function Launcher() {
  const [failed, setFailed] = useState(false);
  const open = () => { setFailed(false); openFull().catch(() => setFailed(true)); };
  return (
    <main className="launcher">
      <p><Pointer />Point at the problem on a screenshot.</p>
      <button className="primary" onClick={open}>Open PointFlow</button>
      {failed && <p role="alert">PointFlow could not open. Reload this page and try again.</p>}
    </main>
  );
}
