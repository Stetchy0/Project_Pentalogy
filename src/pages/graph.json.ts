import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';

export async function GET() {
  const nodesMap = new Map<string, { id: string; label: string; group: 'character' | 'wiki' }>();
  const edgeSet = new Set<string>();
  const edges: { source: string; target: string }[] = [];

  const toTitleCase = (str: string) =>
    str.trim().replace(/(^|[\s\-_'"(])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());

  const addNode = (url: string, label: string, group: 'character' | 'wiki') => {
    const clean = url.split('#')[0].replace(/\/$/, '').toLowerCase() || '/';
    const formattedLabel = toTitleCase(label);
    const existing = nodesMap.get(clean);
    if (!existing) {
      nodesMap.set(clean, { id: clean, label: formattedLabel, group });
    } else if (existing.label === existing.label.toLowerCase() && formattedLabel !== existing.label) {
      existing.label = formattedLabel;
    }
  };

  const addEdge = (a: string, b: string) => {
    const ca = a.split('#')[0].replace(/\/$/, '').toLowerCase() || '/';
    const cb = b.split('#')[0].replace(/\/$/, '').toLowerCase() || '/';
    if (ca === cb || !nodesMap.has(ca) || !nodesMap.has(cb)) return;
    const key = ca < cb ? `${ca}|||${cb}` : `${cb}|||${ca}`;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      edges.push({ source: ca, target: cb });
    }
  };

  // 1. Load characters from CSV + thumbnails
  const coreCsvPath = path.resolve('./src/data/Character_Core_Data.csv');
  const relCsvPath = path.resolve('./src/data/Character_Relationships_Data.csv');
  const thumbDir = path.resolve('./public/thumbnails');
  const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

  const thumbSet = new Set<string>();
  if (fs.existsSync(thumbDir)) {
    fs.readdirSync(thumbDir).forEach((f) => {
      const p = path.parse(f);
      if (imageExts.has(p.ext.toLowerCase()) && !/\d+$/.test(p.name) && p.name.toLowerCase() !== 'placeholder') {
        thumbSet.add(p.name.trim().toLowerCase());
        addNode('/' + p.name.trim().toLowerCase().replace(/\s+/g, '-'), p.name.trim(), 'character');
      }
    });
  }

  const relRows = fs.existsSync(relCsvPath)
    ? Papa.parse(fs.readFileSync(relCsvPath, 'utf-8'), {
        header: true,
        skipEmptyLines: true,
        transformHeader: (h: string) => h.trim().toLowerCase(),
      }).data
    : [];

  const connectedSet = new Set<string>();
  relRows.forEach((r: any) => {
    if (r.relation?.trim()) {
      if (r.character_a?.trim()) connectedSet.add(r.character_a.trim().toLowerCase());
      if (r.character_b?.trim()) connectedSet.add(r.character_b.trim().toLowerCase());
    }
  });

  const coreRows = fs.existsSync(coreCsvPath)
    ? Papa.parse(fs.readFileSync(coreCsvPath, 'utf-8'), {
        header: true,
        skipEmptyLines: true,
        transformHeader: (h: string) => h.trim().toLowerCase(),
      }).data
    : [];

  coreRows.forEach((r: any) => {
    const n = r.character?.trim();
    if (n && (thumbSet.has(n.toLowerCase()) || connectedSet.has(n.toLowerCase()))) {
      addNode('/' + n.toLowerCase().replace(/\s+/g, '-'), n, 'character');
    }
  });

  // 2. Load wiki pages (excluding Text/ folder so story chapters don't crowd the lore graph)
  const wikiBase = path.resolve('./src/content/wiki');
  const nameToUrl = new Map<string, string>();
  nodesMap.forEach((v) => nameToUrl.set(v.label.toLowerCase(), v.id));

  const wikiFiles: { url: string; filePath: string }[] = [];
  const walkWiki = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (item.name.toLowerCase() === 'text') continue;
        walkWiki(full);
      } else if (item.isFile() && item.name.toLowerCase().endsWith('.md')) {
        const rel = path.relative(wikiBase, full).replace(/\\/g, '/').replace(/\.md$/i, '');
        if (rel.toLowerCase() === 'index') continue;
        const baseName = path.parse(item.name).name.trim();
        const url = '/' + rel.split('/').map((s) => s.trim().toLowerCase().replace(/\s+/g, '-')).join('/');
        addNode(url, baseName, 'wiki');
        nameToUrl.set(baseName.toLowerCase(), url);
        nameToUrl.set(baseName.toLowerCase().replace(/[’']/g, "'"), url);
        wikiFiles.push({ url, filePath: full });
      }
    }
  };
  walkWiki(wikiBase);

  // 3. Add character relationship edges + origin/affiliation edges
  relRows.forEach((r: any) => {
    if (r.relation?.trim() && r.character_a?.trim() && r.character_b?.trim()) {
      const ua = '/' + r.character_a.trim().toLowerCase().replace(/\s+/g, '-');
      const ub = '/' + r.character_b.trim().toLowerCase().replace(/\s+/g, '-');
      addEdge(ua, ub);
    }
  });

  coreRows.forEach((r: any) => {
    const n = r.character?.trim();
    if (!n) return;
    const charUrl = '/' + n.toLowerCase().replace(/\s+/g, '-');
    [r.origin, r.affiliation].forEach((field) => {
      if (!field) return;
      field.split(',').forEach((part: string) => {
        const clean = part.replace(/\[\[|\]\]/g, '').split('|')[0].trim().toLowerCase().replace(/[’']/g, "'");
        const target = nameToUrl.get(clean);
        if (target) addEdge(charUrl, target);
      });
    });
  });

  // 4. Scan Markdown links, [[wikilinks]], and entity mentions across bios & wiki pages
  const sortedTerms = Array.from(nameToUrl.keys())
    .filter((k) => k.length >= 3)
    .sort((a, b) => b.length - a.length);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentionRx = sortedTerms.length > 0 ? new RegExp(`\\b(${sortedTerms.map(esc).join('|')})\\b`, 'gi') : null;

  const scanFile = (sourceUrl: string, filePath: string) => {
    if (!fs.existsSync(filePath)) return;
    const text = fs.readFileSync(filePath, 'utf-8');

    // [[wikilinks]]
    for (const m of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
      const targetName = m[1].split('|')[0].split('#')[0].split('/').pop()?.trim().toLowerCase() || '';
      const targetUrl = nameToUrl.get(targetName);
      if (targetUrl) addEdge(sourceUrl, targetUrl);
    }

    // [label](/url)
    for (const m of text.matchAll(/\[[^\]]+\]\((\/[^)#\s]+)/g)) {
      addEdge(sourceUrl, decodeURIComponent(m[1]));
    }

    // Plain-text entity mentions
    if (mentionRx) {
      for (const m of text.matchAll(mentionRx)) {
        const targetUrl = nameToUrl.get(m[0].toLowerCase());
        if (targetUrl) addEdge(sourceUrl, targetUrl);
      }
    }
  };

  wikiFiles.forEach((wf) => scanFile(wf.url, wf.filePath));

  const biosDir = path.resolve('./src/content/bios');
  if (fs.existsSync(biosDir)) {
    fs.readdirSync(biosDir).forEach((f) => {
      if (f.toLowerCase().endsWith('.md')) {
        const name = path.parse(f).name.trim();
        const url = '/' + name.toLowerCase().replace(/\s+/g, '-');
        scanFile(url, path.join(biosDir, f));
      }
    });
  }

  return new Response(
    JSON.stringify({
      nodes: Array.from(nodesMap.values()),
      edges,
    }),
    {
      headers: { 'Content-Type': 'application/json' },
    }
  );
}