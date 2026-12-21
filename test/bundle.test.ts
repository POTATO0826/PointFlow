import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/** Loads the exact file Forge uploads. Guards against dependencies that work from source but not once bundled. */
describe('deployed bundle', () => {
  it('loads cleanly and exports the handlers named in the manifest', () => {
    execFileSync('node', ['scripts/build-backend.mjs']);
    const out = execFileSync('node', ['--unhandled-rejections=strict', '-e', `const m = require('./dist/index.js'); setTimeout(() => console.log(typeof m.handler, typeof m.agentWorker), 300)`], { encoding: 'utf8' });
    expect(out.trim()).toBe('function function');
  });
});
