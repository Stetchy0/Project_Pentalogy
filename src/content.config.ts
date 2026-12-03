import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';

const bios = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/bios' }),
});

const wiki = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/wiki' }),
});

export const collections = { bios, wiki };
