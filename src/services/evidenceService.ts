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

/** The type the bytes themselves show. A declared type is never trusted. */
export const sniff = (b64: string): Asset['mediaType'] | null =>
  b64.startsWith('iVBORw0KGgo') ? 'image/png' : b64.startsWith('/9j/') ? 'image/jpeg' : null;

const TAKEN = 'A different image is already stored under this id. Mark the region again to upload it as a new image.';

/**
 * Stores only the crops a user approved. Full screenshots stay in the browser unless the user opts in.
 *
 * A stored crop never changes, because rounds, analysis retries, Jira attachments and exports read it again later.
 * Chunks are created atomically, in order, and never overwritten; the record that makes a crop visible comes last.
 * So the same bytes can be retried, different bytes under a used id are refused, racing uploads cannot mix chunks,
 * and an interrupted upload stays invisible until the same bytes finish it. Keys are unchanged from earlier
 * versions, so their crops load and are protected too. Ids belong to the account, not a task, and an unfinished
 * or unused upload stays stored.
 */
export class EvidenceService {
  constructor(private kv: KV) {}
  private key = (accountId: string, id: string) => `asset:${accountId}:${id}`;

  async save(accountId: string, id: string, base64: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new UserError('Invalid image id.');
    if (typeof base64 !== 'string' || base64.length > MAX_ASSET_CHARS) throw new UserError('That crop is too large. Mark a smaller region.');
    const mediaType = sniff(base64);
    if (!mediaType || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new UserError('Only PNG and JPEG images are supported.');
    const key = this.key(accountId, id);
    const parts = Array.from({ length: Math.ceil(base64.length / CHUNK) }, (_, i) => base64.slice(i * CHUNK, (i + 1) * CHUNK));

    const stored = await this.kv.get<AssetMeta>(key);
    if (stored) return this.sameAs(key, stored, mediaType, parts);
    // Two different uploads part ways at their first differing chunk, and only one of them can create it.
    for (const [i, part] of parts.entries())
      if (!(await this.kv.create(`${key}:${i}`, part)) && (await this.kv.get<string>(`${key}:${i}`)) !== part) throw new UserError(TAKEN, 'conflict');
    if (await this.kv.create<AssetMeta>(key, { mediaType, chunks: parts.length })) return;
    // Someone published first. That is only fine if it was these very bytes.
    const published = await this.kv.get<AssetMeta>(key);
    if (!published) throw new UserError('The image could not be stored. Try again.', 'unavailable');
    await this.sameAs(key, published, mediaType, parts);
  }

  private async sameAs(key: string, meta: AssetMeta, mediaType: Asset['mediaType'], parts: string[]): Promise<void> {
    if (meta.mediaType === mediaType && meta.chunks === parts.length) {
      const stored = await Promise.all(parts.map((_, i) => this.kv.get<string>(`${key}:${i}`)));
      if (stored.every((s, i) => s === parts[i])) return;
    }
    throw new UserError(TAKEN, 'conflict');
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

  /** True once an upload has finished. One that is still being written, or was interrupted, does not count. */
  async exists(accountId: string, id: string): Promise<boolean> {
    return (await this.kv.get(this.key(accountId, id))) !== undefined;
  }
}
