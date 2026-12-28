# Blog posts

Posts live in `src/content/blog/`, one Markdown file per post. Reaperbot (and admins) add posts by opening a pull request against `main`; when an admin merges it, GitHub Pages rebuilds the site and the post is live in about two minutes.

## File name

`src/content/blog/YYYY-MM-DD-short-slug.md` — lowercase, letters, digits and dashes only. The file name (without `.md`) becomes the URL: `/blog/YYYY-MM-DD-short-slug/`.

## Front matter

```markdown
---
title: Week 1 recap — the Hidden Cup draw     # required, 3–120 characters
date: 2027-01-04                              # required, YYYY-MM-DD
summary: One or two sentences for the list and link previews.   # required, max 300 characters
author: Reaperbot                             # optional, default "Reaperbot"
tags: [recap, hidden-cup]                     # optional
cover: /blog/2027-01-04-week-1/cover.webp     # optional: path under public/ or an https URL
coverAlt: The Hidden Cup bracket              # optional, describe the image
draft: false                                  # optional; true hides the post on the live site
---

Body in Markdown: ## headings, lists, **bold**, [links](https://…), > quotes, tables.
```

- Images for a post go in `public/blog/<file-name>/` in the same pull request (webp or jpg, max ~1600 px wide).
- Links to pages on this site start with `/` (for example `/events/#hidden-cup`); the build adds the base path.
- Don't put Discord user IDs, private channel content or anything people said in private channels in a post.
- The build fails (and the PR check goes red) if a required field is missing, so a broken post never goes live.

## Pull request

- Branch: `reaperbot/recap-YYYY-MM-DD`
- Title: `Blog: <post title>`
- Only add files under `src/content/blog/` and `public/blog/`.
