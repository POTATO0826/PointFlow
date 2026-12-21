import type { DocPage, DocReviewState, Passage } from '../shared/schema';
import type { LoadedContext } from './jiraService';
import { type AtlassianClient, UserError, path } from './ports';
import { clip, keywords, storageToBlocks } from './text';

export type SearchResult =
  | { outcome: 'found'; pages: DocPage[]; passages: Passage[] }
  | { outcome: 'no_match' }
  | { outcome: 'no_access'; reason: string };

const MAX_PAGES = 6;
const MAX_PASSAGES = 16;

export class ConfluenceService {
  constructor(private client: AtlassianClient) {}

  async context(pageId: string, siteUrl: string): Promise<LoadedContext> {
    const res = await this.client.confluence(path`/wiki/api/v2/pages/${pageId}?body-format=storage`);
    if (res.status >= 400) throw new UserError('You do not have access to that page, or it no longer exists.', 'forbidden');
    const page = await res.json();
    const list = await this.client.confluence(path`/wiki/api/v2/pages/${pageId}/attachments?limit=50`);
    const attachments = list.status < 400 ? ((await list.json()).results ?? []) : [];
    return {
      comments: [],
      hiddenComments: 0,
      context: {
        product: 'confluence',
        id: String(page.id),
        key: String(page.id),
        title: clip(page.title, 500),
        url: siteUrl && page._links?.webui ? `${siteUrl}/wiki${page._links.webui}` : '',
        text: clip(storageToBlocks(page.body?.storage?.value ?? '').join('\n'), 8000),
      },
      attachments: attachments
        .filter((a: any) => /^image\/(png|jpe?g)$/.test(a.mediaType))
        .map((a: any) => ({ id: `${page.id}:${a.id}`, name: a.title, size: a.fileSize })),
    };
  }

  async attachment(ref: string): Promise<{ mediaType: string; base64: string }> {
    const [pageId, id] = ref.split(':');
    if (!pageId || !id) throw new UserError('Attachment not found.', 'not_found');
    const res = await this.client.confluence(path`/wiki/rest/api/content/${pageId}/child/attachment/${id}/download`);
    if (res.status >= 400) throw new UserError('Confluence would not return that attachment.', 'forbidden');
    const base64 = await res.base64();
    if (base64.length > 4_700_000) throw new UserError('That attachment is over 3.5 MB. Download it and add it as a file instead.');
    return { mediaType: res.contentType, base64 };
  }

  /** Searches as the signed-in user, so Confluence itself leaves out pages they cannot open. */
  async search(terms: string[], currentPageId?: string): Promise<SearchResult> {
    const clean = terms.map((t) => t.replace(/["\\]/g, ' ').trim()).filter((t) => t.length > 1).slice(0, 5);
    if (!clean.length) throw new UserError('Add at least one search term.');
    const cql = `type = page AND (${clean.map((t) => `text ~ "${t}"`).join(' OR ')})`;
    const res = await this.client.confluence(path`/wiki/rest/api/search?limit=${MAX_PAGES}&cql=${cql}`);
    if (res.status === 401 || res.status === 403) return { outcome: 'no_access', reason: 'Your account cannot search Confluence on this site.' };
    if (res.status === 404) return { outcome: 'no_access', reason: 'PointFlow is not connected to Confluence on this site. Ask an admin to connect it.' };
    if (res.status >= 400) throw new UserError(`Confluence answered ${res.status}. Try again.`, 'unavailable');
    const ids: string[] = ((await res.json()).results ?? []).map((r: any) => r.content?.id).filter(Boolean);
    // The page the user started from is always checked, whatever the search returned.
    if (currentPageId && !ids.includes(currentPageId)) ids.unshift(currentPageId);
    if (!ids.length) return { outcome: 'no_match' };

    const loaded = await Promise.all(ids.map((id) => this.page(id)));
    const words = keywords(clean);
    const pages: DocPage[] = [];
    const scored: { pageId: string; text: string; score: number; order: number }[] = [];
    for (const item of loaded) {
      if (!item) continue;
      pages.push(item.page);
      item.blocks.forEach((text, order) => {
        const hay = text.toLowerCase();
        const score = words.filter((w) => hay.includes(w)).length;
        if (score) scored.push({ pageId: item.page.id, text: clip(text, 1200), score, order });
      });
    }
    const passages = scored
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, MAX_PASSAGES)
      .map(({ pageId, text }, i) => ({ id: `p${i + 1}`, pageId, text }));
    return passages.length ? { outcome: 'found', pages: pages.filter((p) => passages.some((x) => x.pageId === p.id)), passages } : { outcome: 'no_match' };
  }

  private async page(id: string): Promise<{ page: DocPage; blocks: string[] } | null> {
    const res = await this.client.confluence(path`/wiki/api/v2/pages/${id}?body-format=storage`);
    if (res.status >= 400) return null;
    const p = await res.json();
    return {
      page: { id: String(p.id), title: p.title, version: p.version?.number ?? 0, url: p._links?.webui ? `/wiki${p._links.webui}` : '' },
      blocks: storageToBlocks(p.body?.storage?.value ?? ''),
    };
  }

  /** Access can be revoked after a review was stored. Drop titles and passages the reader can no longer open. */
  async withoutRevoked(docs: DocReviewState | null): Promise<DocReviewState | null> {
    if (!docs?.pages.length) return docs;
    const checks = await Promise.all(
      docs.pages.map(async (p) => {
        try {
          return (await this.client.confluence(path`/wiki/api/v2/pages/${p.id}`)).status < 400;
        } catch {
          return false;
        }
      }),
    );
    const open = new Set(docs.pages.filter((_, i) => checks[i]).map((p) => p.id));
    if (open.size === docs.pages.length) return docs;
    return {
      ...docs,
      pages: docs.pages.filter((p) => open.has(p.id)),
      passages: docs.passages.filter((p) => open.has(p.pageId)),
      suggestions: docs.suggestions.filter((s) => open.has(s.pageId)),
      note: null,
      withheld: docs.pages.length - open.size,
    };
  }
}
