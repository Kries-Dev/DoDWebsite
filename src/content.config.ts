import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// Blog posts: one Markdown file per post in src/content/blog/.
// Reaperbot (and admins) add posts through pull requests. See BLOG.md for the format.
const blog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),
  schema: z.object({
    title: z.string().min(3).max(120),
    date: z.coerce.date(),
    summary: z.string().max(300),
    author: z.string().default('Reaperbot'),
    tags: z.array(z.string()).default([]),
    cover: z.string().optional(), // path under /blog/... or an https URL
    coverAlt: z.string().default(''),
    draft: z.boolean().default(false),
  }),
});

export const collections = { blog };
