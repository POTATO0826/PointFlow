import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPiProvider } from '../src/agent/piProvider';
import { PNG, analysis, round } from './helpers';

/** Runs the real Pi agent loop and Anthropic client against a local server that speaks the streaming protocol. */
let server: Server | undefined;
const realFetch = globalThis.fetch;
afterEach(() => { server?.close(); vi.unstubAllGlobals(); });

async function claude(replies: (object | { status: number; body: object })[]) {
  const requests: any[] = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', () => {
      requests.push(JSON.parse(raw));
      const reply: any = replies[Math.min(requests.length, replies.length) - 1];
      if (reply.status) return void res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${requests.length}`, name: 'submit_analysis', input: {} } });
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply) } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  vi.stubGlobal('fetch', (url: any, init: any) => realFetch(String(url?.url ?? url).replace('https://api.anthropic.com', base), init));
  return requests;
}
const input = () => ({ round: { ...round(), id: 'R1', taskId: 'T1', number: 1, submittedAt: '', submittedBy: 'x' }, crops: [{ marker: 1, asset: { mediaType: 'image/png' as const, base64: PNG } }], contextShots: [], history: [], answers: [], decisions: [] });
const provider = () => createPiProvider({ apiKey: 'test', model: 'claude-opus-5-5' });

describe('Pi runtime', () => {
  it('sends the crop and instructions, and returns validated output', async () => {
    const requests = await claude([analysis()]);
    expect((await provider().analyse(input())).taskSummary).toBe(analysis().taskSummary);
    expect(requests).toHaveLength(1);
    const content = requests[0].messages.find((m: any) => m.role === 'user').content;
    expect(content.find((b: any) => b.type === 'image').source).toMatchObject({ media_type: 'image/png', data: PNG });
    expect(JSON.stringify(content)).toContain('Export does nothing in Safari');
    // Pi adds an inert placeholder of its own. Nothing here can reach Jira or Confluence.
    expect(requests[0].tools.map((t: any) => t.name).filter((n: string) => !n.startsWith('__pi_'))).toEqual(['submit_analysis']);
    expect(requests[0].max_tokens).toBe(16_000);
    expect(requests[0].model).toBe('claude-opus-5-5');
  });
  it('gives the model its mistake and lets it correct itself', async () => {
    const requests = await claude([analysis({ observations: [{ marker: 9, observation: 'invented' }] }), analysis()]);
    expect((await provider().analyse(input())).observations[0].marker).toBe(1);
    expect(JSON.stringify(requests[1].messages)).toContain('Unknown marker 9');
  });
  it('gives up after a few invalid answers instead of accepting one', async () => {
    const requests = await claude([analysis({ observations: [] })]);
    await expect(provider().analyse(input())).rejects.toThrow(/did not return a usable result/);
    expect(requests.length).toBeLessThanOrEqual(5);
  });
  it('explains a rejected key without leaking the response', async () => {
    await claude([{ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }]);
    await expect(provider().analyse(input())).rejects.toThrow('The AI key was rejected. An admin needs to update ANTHROPIC_API_KEY.');
  });
  it('refuses a model that Pi does not know', () => expect(() => createPiProvider({ apiKey: 'x', model: 'nope' })).toThrow(/not a model/));
});
