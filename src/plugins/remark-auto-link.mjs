import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { visit } from 'unist-util-visit';

function buildEntityDictionary() {
  const entries = new Map();
  const shortLookup = new Map();

  const register = (key, term, url) => {
    const k = key.trim().toLowerCase();
    if (!k) return;
    if (!shortLookup.has(k)) shortLookup.set(k, url);
    if (term && term.length >= 2 && !entries.has(k)) {
      entries.set(k, { term, url });
    }
  };

  const coreCsvPath = path.resolve('./src/data/Character_Core_Data.csv');
  if (fs.existsSync(coreCsvPath)) {
    const coreData = Papa.parse(fs.readFileSync(coreCsvPath, 'utf-8'), {
      header: true,
      skipEmptyLines: true,
    }).data;

    coreData.forEach((row) => {
      const name = row.character?.trim();
      if (name) {
        const url = '/' + name.toLowerCase().replace(/\s+/g, '-');
        register(name, name, url);
      }
    });
  }

  const wikiBase = path.resolve('./src/content/wiki');
  const walkWiki = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory()) {
        walkWiki(fullPath);
      } else if (item.isFile() && item.name.toLowerCase().endsWith('.md')) {
        const relPath = path.relative(wikiBase, fullPath).replace(/\\/g, '/').replace(/\.md$/i, '');
        if (relPath.toLowerCase() === 'index') {
          register('index', null, '/');
          continue;
        }

        const baseName = path.parse(item.name).name.trim();
        const slugSegments = relPath.split('/').map((s) =>
          s.trim().toLowerCase().replace(/\s+/g, '-')
        );
        const url = '/' + slugSegments.join('/');

        register(relPath, null, url);
        const straightName = baseName.replace(/[’']/g, "'");
        const curlyName = baseName.replace(/'/g, '’');
        register(straightName, straightName, url);
        register(curlyName, curlyName, url);
        register(baseName.replace(/[’']/g, ''), null, url);
      }
    }
  };
  walkWiki(wikiBase);

  return {
    sortedEntities: Array.from(entries.values()).sort((a, b) => b.term.length - a.term.length),
    shortLookup,
  };
}

function buildTextSignatures() {
  const sigs = new Set();
  const textBase = path.resolve('./src/content/wiki/Text');
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(fullPath);
      } else if (item.isFile() && item.name.toLowerCase().endsWith('.md')) {
        const raw = fs.readFileSync(fullPath, 'utf-8');
        const clean = raw.replace(/[#*_`>\-\[\]()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (clean.length >= 15) sigs.add(clean);
      }
    }
  };
  walk(textBase);
  return sigs;
}

const { sortedEntities: dictionary, shortLookup } = buildEntityDictionary();
const textSignatures = buildTextSignatures();
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const combinedRegex =
  dictionary.length > 0
    ? new RegExp(`\\b(${dictionary.map((d) => escapeRegex(d.term)).join('|')})\\b`, 'gi')
    : null;

const urlLookup = new Map(dictionary.map((d) => [d.term.toLowerCase(), d.url]));

const slugifyHeading = (h) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');

export function remarkAutoLink() {
  return (tree, file) => {
    const filePath = (file.path || file.history?.[0] || '').replace(/\\/g, '/').toLowerCase();
    let isTextDoc = filePath.includes('/wiki/text/') || filePath.includes('/content/text/');

    if (!isTextDoc && textSignatures.size > 0) {
      let plainPreview = '';
      visit(tree, 'text', (n) => {
        if (plainPreview.length < 160) plainPreview += ' ' + n.value;
      });
      const normPreview = plainPreview.replace(/\s+/g, ' ').trim().slice(0, 120);
      if (normPreview.length >= 15) {
        for (const sig of textSignatures) {
          if (normPreview.startsWith(sig.slice(0, 40)) || sig.startsWith(normPreview.slice(0, 40))) {
            isTextDoc = true;
            break;
          }
        }
      }
    }

    // 1. Convert Obsidian [[wikilinks]] in AST (or unwrap to plain text if inside Text folder)
    visit(tree, 'text', (node, index, parent) => {
      if (!parent || index === undefined) return;
      if (['inlineCode', 'code'].includes(parent.type)) return;

      const text = node.value;
      const wikiRx = /\[\[([^\]]+)\]\]/g;
      let match;
      let lastIndex = 0;
      const newNodes = [];

      while ((match = wikiRx.exec(text)) !== null) {
        const inner = match[1];
        let rawTarget = inner.trim();
        let label = '';

        if (inner.includes('|')) {
          const parts = inner.split('|');
          rawTarget = parts[0].trim();
          label = parts.slice(1).join('|').trim();
        } else {
          label = (rawTarget.split('/').pop() || rawTarget).replace(/#.*$/, '').trim();
        }

        if (match.index > lastIndex) {
          newNodes.push({ type: 'text', value: text.slice(lastIndex, match.index) });
        }

        if (isTextDoc || ['link', 'heading'].includes(parent.type)) {
          newNodes.push({ type: 'text', value: label });
        } else {
          let pagePart = rawTarget;
          let anchor = '';
          if (rawTarget.includes('#')) {
            const hashIdx = rawTarget.indexOf('#');
            pagePart = rawTarget.slice(0, hashIdx).trim();
            anchor = '#' + slugifyHeading(rawTarget.slice(hashIdx + 1));
          }

          let url = anchor;
          if (pagePart) {
            const cleanKey = pagePart.replace(/^content\//i, '').replace(/^Characters\/Bios\//i, '').trim().toLowerCase();
            const shortKey = cleanKey.split('/').pop() || cleanKey;
            const resolved = shortLookup.get(cleanKey) || shortLookup.get(shortKey);
            url = resolved
              ? resolved + anchor
              : '/' + cleanKey.split('/').map((s) => s.replace(/\s+/g, '-')).join('/') + anchor;
          }

          newNodes.push({
            type: 'link',
            url,
            children: [{ type: 'text', value: label }],
          });
        }

        lastIndex = match.index + match[0].length;
      }

      if (newNodes.length > 0) {
        if (lastIndex < text.length) {
          newNodes.push({ type: 'text', value: text.slice(lastIndex) });
        }
        parent.children.splice(index, 1, ...newNodes);
        return index + newNodes.length;
      }
    });

    if (isTextDoc) {
      visit(tree, 'link', (node, index, parent) => {
        if (parent && index !== undefined && Array.isArray(node.children)) {
          parent.children.splice(index, 1, ...node.children);
          return index;
        }
      });
      return;
    }

    if (!combinedRegex) return;

    let selfUrl = '';
    if (filePath.includes('/src/content/bios/')) {
      const name = path.parse(filePath).name.trim().toLowerCase().replace(/\s+/g, '-');
      selfUrl = '/' + name;
    } else if (filePath.includes('/src/content/wiki/')) {
      const rel = filePath.split('/src/content/wiki/')[1]?.replace(/\.md$/i, '') || '';
      selfUrl =
        rel.toLowerCase() === 'index'
          ? '/'
          : '/' +
            rel
              .split('/')
              .map((s) => s.trim().toLowerCase().replace(/\s+/g, '-'))
              .join('/');
    }

    const linkedUrlsOnPage = new Set();
    if (selfUrl) linkedUrlsOnPage.add(selfUrl);

    visit(tree, 'link', (node) => {
      if (node.url) {
        const cleanUrl = node.url.split('#')[0].replace(/\/$/, '').toLowerCase();
        if (cleanUrl) linkedUrlsOnPage.add(cleanUrl);
      }
    });

    // 2. Auto-link first plain-text mention of any known page/character
    visit(tree, 'text', (node, index, parent) => {
      if (!parent || index === undefined) return;
      if (['link', 'heading', 'inlineCode', 'code'].includes(parent.type)) return;

      const text = node.value;
      combinedRegex.lastIndex = 0;
      let match;
      let lastIndex = 0;
      const newNodes = [];

      while ((match = combinedRegex.exec(text)) !== null) {
        const matchedText = match[0];
        const targetUrl = urlLookup.get(matchedText.toLowerCase());

        if (!targetUrl || linkedUrlsOnPage.has(targetUrl.toLowerCase())) {
          continue;
        }

        if (match.index > lastIndex) {
          newNodes.push({ type: 'text', value: text.slice(lastIndex, match.index) });
        }

        newNodes.push({
          type: 'link',
          url: targetUrl,
          children: [{ type: 'text', value: matchedText }],
        });

        linkedUrlsOnPage.add(targetUrl.toLowerCase());
        lastIndex = match.index + matchedText.length;
      }

      if (newNodes.length > 0) {
        if (lastIndex < text.length) {
          newNodes.push({ type: 'text', value: text.slice(lastIndex) });
        }
        parent.children.splice(index, 1, ...newNodes);
        return index + newNodes.length;
      }
    });
  };
}
