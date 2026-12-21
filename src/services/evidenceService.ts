import { type KV, UserError } from './ports';

const CHUNK = 200_000; // characters; Forge storage caps a value at 240 KiB
export const MAX_ASSET_CHARS = 460_000; // base64; keeps one upload inside Forge's 500 KB request limit

interface AssetMeta {
  mediaType: 'image/png' | 'image/jpeg';
  chunks: number;
}
export interface Asset {
  mediaType: 'image/png' | 'image/jpeg';
  base64: string;
}

const sniff = (b64: string): Asset['mediaType'] | null =>
  b64.startsWith('iVBORw0KGgo') ? 'image/png' : b64.startsWith('/9j/') ? 'image/jpeg' : null;

/** Stores only the crops a user approved. Full screenshots stay in the browser unless the user opts in. */
export class EvidenceService {
  constructor(private kv: KV) {}
  private key = (accountId: string, id: string) => `asset:${accountId}:${id}`;

  async save(accountId: string, id: string, base64: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new UserError('Invalid image id.');
    if (typeof base64 !== 'string' || base64.length > MAX_ASSET_CHARS) throw new UserError('That crop is too large. Mark a smaller region.');
    const mediaType = sniff(base64);
    if (!mediaType || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new UserError('Only PNG and JPEG images are supported.');
    const key = this.key(accountId, id);
    const chunks = Math.ceil(base64.length / CHUNK);
    await Promise.all(Array.from({ length: chunks }, (_, i) => this.kv.set(`${key}:${i}`, base64.slice(i * CHUNK, (i + 1) * CHUNK))));
    await this.kv.set<AssetMeta>(key, { mediaType, chunks });
  }

  async load(accountId: string, id: string): Promise<Asset> {
    const key = this.key(accountId, id);
    const meta = await this.kv.get<AssetMeta>(key);
    if (!meta) throw new UserError('That image is no longer stored.', 'not_found');
    const parts = await Promise.all(Array.from({ length: meta.chunks }, (_, i) => this.kv.get<string>(`${key}:${i}`)));
    if (parts.some((p) => p === undefined)) throw new UserError('That image is incomplete.', 'not_found');
    return { mediaType: meta.mediaType, base64: parts.join('') };
  }

  async extension(accountId: string, id: string): Promise<'png' | 'jpg'> {
    return (await this.kv.get<AssetMeta>(this.key(accountId, id)))?.mediaType === 'image/jpeg' ? 'jpg' : 'png';
  }

  async exists(accountId: string, id: string): Promise<boolean> {
    return (await this.kv.get(this.key(accountId, id))) !== undefined;
  }
}
