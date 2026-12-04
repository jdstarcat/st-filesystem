// Filesystem — a SillyTavern server plugin that gives your character a few
// folders of their own: notes they can read and write, a library of books they
// read a part at a time, lorebook text files, and saved web pages.
//
// Everything lives in one folder inside SillyTavern's data folder:
//   data/filesystem/notes      — notes (.txt), read and written by extensions
//   data/filesystem/library    — books (.txt or .pdf) you put there
//   data/filesystem/lorebooks  — text files (.txt, .md, .pdf) you put there
//   data/filesystem/webpages   — saved web pages (.html) you put there
//
// Only notes can be written, and only inside the notes folder. Nothing outside
// these four folders can be read.
//
// Endpoints (all under /api/plugins/filesystem):
//   GET  /notes/list            GET  /notes/read?name=     POST /notes/write {name, content}
//   GET  /library/list          GET  /library/read?name=&chunk=     GET /library/find?name=&q=
//   GET  /lorebooks/list        GET  /lorebooks/read?name=&chunk=
//   GET  /webpages/list         GET  /webpages/read?name=&chunk=

import path from 'node:path';
import fs from 'node:fs/promises';

const PLUGIN_NAME = 'filesystem';

export const info = {
    id: 'filesystem',
    name: 'Filesystem',
    description: 'Notes, a library, lorebook files and saved web pages for your character, kept in data/filesystem.',
};

const BASE_DIR = path.resolve(globalThis.DATA_ROOT ?? './data', 'filesystem');
const NOTES_DIR = path.join(BASE_DIR, 'notes');
const LIBRARY_DIR = path.join(BASE_DIR, 'library');
const LOREBOOKS_DIR = path.join(BASE_DIR, 'lorebooks');
const WEBPAGES_DIR = path.join(BASE_DIR, 'webpages');

const MAX_NOTE_BYTES = 50 * 1024;         // 50 KB per note
const MAX_PDF_BYTES = 25 * 1024 * 1024;   // 25 MB
const MAX_WEBPAGE_BYTES = 5 * 1024 * 1024; // 5 MB of raw HTML
const CHUNK_SIZE = 10_000;                // characters per part sent to the AI

/** Note names: letters, numbers, spaces, - and _, optionally one subfolder ("Folder/Note"). No dots, so no "..". */
function safeNoteName(name) {
    return typeof name === 'string' && /^(?:[\w\- ]{1,64}\/)?[\w\- ]{1,64}$/.test(name);
}

/** Resolves name inside dir, or returns null if it would land outside it. */
function inside(dir, name) {
    if (typeof name !== 'string' || !name) return null;
    const full = path.resolve(dir, name);
    return full.startsWith(dir + path.sep) ? full : null;
}

async function listRecursive(dir, prefix, extensions) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const results = [];
    for (const entry of entries) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            results.push(...await listRecursive(path.join(dir, entry.name), rel, extensions));
        } else if (extensions.some(ext => entry.name.toLowerCase().endsWith(ext))) {
            results.push(rel);
        }
    }
    return results;
}

async function pdfText(filePath) {
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: await fs.readFile(filePath) });
    try {
        return (await parser.getText()).text;
    } finally {
        await parser.destroy();
    }
}

// The text of one file, cached (one file at a time) so a big PDF isn't
// re-parsed for every part.
let textCache = { key: '', text: '' };
async function fileText(filePath, stat) {
    const key = `${filePath}|${stat.mtimeMs}|${stat.size}`;
    if (textCache.key === key) return textCache.text;
    let text;
    if (filePath.toLowerCase().endsWith('.pdf')) {
        if (stat.size > MAX_PDF_BYTES) throw new Error(`PDF too large (${(stat.size / 1024 / 1024).toFixed(1)} MB, max ${MAX_PDF_BYTES / 1024 / 1024} MB)`);
        text = await pdfText(filePath);
    } else {
        text = await fs.readFile(filePath, 'utf-8');
    }
    textCache = { key, text };
    return text;
}

function part(text, chunkStr) {
    const chunk = Math.max(0, parseInt(chunkStr ?? '0', 10) || 0);
    const total = Math.max(1, Math.ceil(text.length / CHUNK_SIZE));
    return { chunk, total_chunks: total, content: text.slice(chunk * CHUNK_SIZE, (chunk + 1) * CHUNK_SIZE) };
}

function fail(res, err, what) {
    console.error(`[${PLUGIN_NAME}] ${what} error:`, err);
    return res.status(500).json({ error: err.message });
}

export async function init(router) {
    for (const dir of [NOTES_DIR, LIBRARY_DIR, LOREBOOKS_DIR, WEBPAGES_DIR]) {
        await fs.mkdir(dir, { recursive: true });
    }
    console.log(`[${PLUGIN_NAME}] Ready. Folders are in ${BASE_DIR}`);

    // ── Notes ────────────────────────────────────────────────────────────────

    router.get('/notes/list', async (_req, res) => {
        try {
            const notes = (await listRecursive(NOTES_DIR, '', ['.txt'])).map(f => f.slice(0, -4)).sort();
            return res.json({ notes });
        } catch (err) { return fail(res, err, 'notes list'); }
    });

    router.get('/notes/read', async (req, res) => {
        try {
            const { name } = req.query;
            if (!safeNoteName(name)) return res.status(400).json({ error: 'Invalid note name. Use letters, numbers, spaces, hyphens and underscores (max 64 characters), with at most one folder.' });
            const filePath = path.join(NOTES_DIR, `${name}.txt`);
            const content = await fs.readFile(filePath, 'utf-8').catch(() => null);
            if (content === null) return res.status(404).json({ error: `Note "${name}" not found` });
            return res.json({ name, content });
        } catch (err) { return fail(res, err, 'notes read'); }
    });

    router.post('/notes/write', async (req, res) => {
        try {
            const { name, content } = req.body ?? {};
            if (!safeNoteName(name)) return res.status(400).json({ error: 'Invalid note name. Use letters, numbers, spaces, hyphens and underscores (max 64 characters), with at most one folder.' });
            if (typeof content !== 'string') return res.status(400).json({ error: 'content must be a string' });
            if (Buffer.byteLength(content, 'utf-8') > MAX_NOTE_BYTES) return res.status(413).json({ error: `Note too large (max ${MAX_NOTE_BYTES / 1024} KB)` });
            const filePath = path.join(NOTES_DIR, `${name}.txt`);
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            await fs.writeFile(filePath, content, 'utf-8');
            return res.json({ ok: true, name });
        } catch (err) { return fail(res, err, 'notes write'); }
    });

    // ── Library (books, read a part at a time) ───────────────────────────────

    const isBook = name => /\.(txt|pdf)$/i.test(String(name ?? ''));

    router.get('/library/list', async (_req, res) => {
        try {
            return res.json({ books: (await listRecursive(LIBRARY_DIR, '', ['.txt', '.pdf'])).sort() });
        } catch (err) { return fail(res, err, 'library list'); }
    });

    router.get('/library/read', async (req, res) => {
        try {
            const { name, chunk } = req.query;
            const filePath = inside(LIBRARY_DIR, name);
            if (!filePath || !isBook(name)) return res.status(400).json({ error: 'Invalid book name. Use a name exactly as /library/list shows it.' });
            const stat = await fs.stat(filePath).catch(() => null);
            if (!stat) return res.status(404).json({ error: `Book "${name}" not found in library` });
            return res.json({ name, ...part(await fileText(filePath, stat), chunk) });
        } catch (err) { return fail(res, err, 'library read'); }
    });

    // Finds the part where some text starts (a book title, chapter heading or
    // phrase), so a reader can jump there. A heading-like line beats a passing
    // mention, and the first part (usually contents pages) counts against a match.
    router.get('/library/find', async (req, res) => {
        try {
            const { name, q } = req.query;
            if (!q || String(q).trim().length < 2) return res.status(400).json({ error: 'q (at least 2 characters) is required' });
            const filePath = inside(LIBRARY_DIR, name);
            if (!filePath || !isBook(name)) return res.status(400).json({ error: 'Invalid book name. Use a name exactly as /library/list shows it.' });
            const stat = await fs.stat(filePath).catch(() => null);
            if (!stat) return res.status(404).json({ error: `Book "${name}" not found in library` });
            const text = await fileText(filePath, stat);
            const totalChunks = Math.max(1, Math.ceil(text.length / CHUNK_SIZE));

            const needle = String(q).trim();
            const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'gi');
            let best = null;
            let count = 0;
            let m;
            while ((m = re.exec(text)) && count < 5000) {
                count++;
                const lineStart = text.lastIndexOf('\n', m.index) + 1;
                let lineEnd = text.indexOf('\n', m.index);
                if (lineEnd < 0) lineEnd = text.length;
                const line = text.slice(lineStart, lineEnd).trim();
                const chunk = Math.floor(m.index / CHUNK_SIZE);
                let score = 0;
                if (line.length <= needle.length + 25) score += 2;          // heading-like line
                if (line.toLowerCase() === needle.toLowerCase()) score += 1; // exactly the title
                if (chunk === 0 && totalChunks > 3) score -= 2;             // contents pages
                if (!best || score > best.score) best = { score, index: m.index, chunk, line };
            }
            if (!best) return res.json({ name, q: needle, found: false, total_chunks: totalChunks });
            const snippet = text.slice(Math.max(0, best.index - 80), best.index + 200).replace(/\s+/g, ' ').trim();
            return res.json({ name, q: needle, found: true, chunk: best.chunk, total_chunks: totalChunks, line: best.line, snippet, matches: count });
        } catch (err) { return fail(res, err, 'library find'); }
    });

    // ── Lorebook files ───────────────────────────────────────────────────────

    router.get('/lorebooks/list', async (_req, res) => {
        try {
            return res.json({ lorebooks: (await listRecursive(LOREBOOKS_DIR, '', ['.txt', '.md', '.pdf'])).sort() });
        } catch (err) { return fail(res, err, 'lorebooks list'); }
    });

    router.get('/lorebooks/read', async (req, res) => {
        try {
            const { name, chunk } = req.query;
            const filePath = inside(LOREBOOKS_DIR, name);
            if (!filePath || !/\.(txt|md|pdf)$/i.test(name)) return res.status(400).json({ error: 'Invalid file name. Use a .txt, .md or .pdf name exactly as /lorebooks/list shows it.' });
            const stat = await fs.stat(filePath).catch(() => null);
            if (!stat) return res.status(404).json({ error: `Lorebook file "${name}" not found` });
            return res.json({ name, ...part(await fileText(filePath, stat), chunk) });
        } catch (err) { return fail(res, err, 'lorebooks read'); }
    });

    // ── Saved web pages (save a page from your browser as .html, drop it in) ──

    router.get('/webpages/list', async (_req, res) => {
        try {
            return res.json({ pages: (await listRecursive(WEBPAGES_DIR, '', ['.html', '.htm'])).sort() });
        } catch (err) { return fail(res, err, 'webpages list'); }
    });

    router.get('/webpages/read', async (req, res) => {
        try {
            let { name, chunk } = req.query;
            if (!name) return res.status(400).json({ error: 'name is required' });
            // Tolerates an inexact name (missing extension, wrong case, partial match).
            let filePath = inside(WEBPAGES_DIR, name);
            let stat = filePath ? await fs.stat(filePath).catch(() => null) : null;
            if (!stat) {
                const pages = await listRecursive(WEBPAGES_DIR, '', ['.html', '.htm']);
                const needle = String(name).toLowerCase();
                const match = pages.find(p => p.toLowerCase() === needle)
                    ?? pages.find(p => path.basename(p, path.extname(p)).toLowerCase() === needle)
                    ?? pages.find(p => p.toLowerCase().includes(needle));
                if (match) {
                    name = match;
                    filePath = inside(WEBPAGES_DIR, name);
                    stat = filePath ? await fs.stat(filePath).catch(() => null) : null;
                }
            }
            if (!stat) return res.status(404).json({ error: `Web page "${name}" not found` });
            if (stat.size > MAX_WEBPAGE_BYTES) return res.status(413).json({ error: `File too large (${(stat.size / 1024 / 1024).toFixed(1)} MB, max 5 MB)` });
            const text = extractReadableText(await fs.readFile(filePath, 'utf-8'));
            return res.json({ name, ...part(text, chunk) });
        } catch (err) { return fail(res, err, 'webpages read'); }
    });
}

// Dependency-free HTML-to-text: drops script/style blocks, strips tags, decodes
// the common entities and collapses whitespace. Good enough for an article or
// a saved page; not a real HTML parser.
function extractReadableText(html) {
    let out = String(html ?? '');
    out = out.replace(/<!--[\s\S]*?-->/g, ' ');
    out = out.replace(/<(script|style|noscript|svg|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    out = out.replace(/<br\s*\/?>/gi, '\n');
    out = out.replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n\n');
    out = out.replace(/<[^>]+>/g, ' ');
    out = out
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&mdash;/gi, '—')
        .replace(/&ndash;/gi, '–')
        .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(parseInt(code, 10)));
    out = out.replace(/[ \t]+/g, ' ');
    out = out.replace(/\n[ \t]+/g, '\n');
    out = out.replace(/\n{3,}/g, '\n\n');
    return out.trim();
}

export async function exit() {
    console.log(`[${PLUGIN_NAME}] Exiting`);
}
