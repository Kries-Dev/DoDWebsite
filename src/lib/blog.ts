import { getCollection, type CollectionEntry } from 'astro:content';

export type Post = CollectionEntry<'blog'>;

/** Published posts, newest first. Drafts only show in `astro dev`. */
export async function getPosts(): Promise<Post[]> {
  const all = await getCollection('blog', (p) => import.meta.env.DEV || !p.data.draft);
  return all.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

export const postDate = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const readMinutes = (body = '') => Math.max(1, Math.round(body.split(/\s+/).length / 220));

/** Posts are published as the clan; the tool that drafted them isn't shown to readers. */
export const displayAuthor = (author: string) => (/reaperbot/i.test(author) ? 'Deities of Death' : author);

/** Cover image for a post, falling back to the DoD reaper. */
export const coverOf = (cover?: string) => cover ?? '/blog/dod-reaper.webp';
