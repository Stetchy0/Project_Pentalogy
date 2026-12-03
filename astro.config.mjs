import { defineConfig } from 'astro/config';
import { remarkAutoLink } from './src/plugins/remark-auto-link.mjs';

export default defineConfig({
  markdown: {
    remarkPlugins: [remarkAutoLink],
  },
});
