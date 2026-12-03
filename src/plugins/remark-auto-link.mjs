import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { visit } from 'unist-util-visit';

function buildEntityDictionary() {
  const entries = new Map();

  const coreCsvPath = path.resolve('./src/data/Character_Core_Data.csv');
  if (fs.existsSync(coreCsvPath)) {
    const coreData = Papa.parse(fs.readFileSync(coreCsvPath, 'utf-8'), {
      header: true,
      skipEmptyLines: true,
    }).data;

    coreData.forEach((row) => {
      const name = row.character?.trim();
      if (name && name.length >= 2) {
        const url = '/' + name.toLowerCase().replace(/\s+/g, '-');
        entries.set(name.toLowerCase(), { term: name, url });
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
        if (relPath.toLowerCase() === 'index') continue;

        const baseName = path.parse(item.name).name.trim();
        if (baseName.length < 2) continue;

        const slugSegments = relPath.split('/').map((s) =>
          s.trim().toLowerCase().replace(/\s+/g, '-')
        );
        const url = '/' + slugSegments.join('/');

        const straightName = baseName.replace(/[’']/g, "'");
        if (!entries.has(straightName.toLowerCase())) {
          entries.set(straightName.toLowerCase(), { term: straightName, url });
        }
        const curlyName = baseName.replace(/'/g, '’');
        if (!entries.has(curlyName.toLowerCase())) {
          entries.set(curlyName.toLowerCase(), { term: curlyName, url });
        }
      }
    }
  };
  walkWiki(wikiBase);

  return Array.from(entries.values()).sort((a, b) => b.term.length - a.term.length);
}

// Collect normalized text snippets of all files inside src/content/wiki/Text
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

const dictionary = buildEntityDictionary();
const textSignatures = buildTextSignatures();
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const combinedRegex =
  dictionary.length > 0
    ? new RegExp(`\\b(${dictionary.map((d) => escapeRegex(d.term)).join('|')})\\b`, 'gi')
    : null;

const urlLookup = new Map(dictionary.map((d) => [d.term.toLowerCase(), d.url]));

export function remarkAutoLink() {
  return (tree, file) => {
    const filePath = (file.path || file.history?.[0] || '').replace(/\\/g, '/').toLowerCase();
    let isTextDoc = filePath.includes('/wiki/text/') || filePath.includes('/content/text/');

    // Fallback check when Astro 5 omits file.path in Remark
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


