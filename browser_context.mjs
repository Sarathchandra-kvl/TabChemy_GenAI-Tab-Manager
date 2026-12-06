import { extractPage } from './content_extractor.js';

export const API_URL = 'http://localhost:8000';
const length = text => Array.from(text).length;
const clip = (text, limit) => Array.from(text).slice(0, limit).join('');
const credential = /\b(?:gsk_|tvly-|sk-|AIza)[A-Za-z0-9_-]{16,}\b/g;
const redactText = text => text.replace(credential, '[redacted]')
    .replace(/\b(Bearer\s+)[\w.~+/-]{12,}={0,2}/gi, '$1[redacted]')
    .replace(/https?:\/\/[^\s<>"']+/gi, candidate => sanitizeUrl(candidate) || '[redacted URL]');

export function sanitizeUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        return '';
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname === 'chromewebstore.google.com' ||
        (url.hostname === 'chrome.google.com' && /^\/webstore(?:\/|$)/.test(url.pathname))) return '';
    const parts = url.pathname.split('/');
    let redactNext = false;
    const path = parts.map(part => {
        let decoded = part;
        try { decoded = decodeURIComponent(part); } catch { /* keep encoded form */ }
        const sensitive = redactNext ||
            /^(?:gsk_|tvly-|sk-|AIza)[\w-]{16,}$|^[\w-]{12,}\.[\w-]{12,}\.[\w-]{12,}$|^[\w+=-]{32,}$/.test(decoded);
        redactNext = /^(?:access[-_]?token|token|apikey|api[-_]?key|password|secret|sessions?)$/i.test(decoded);
        return sensitive ? 'redacted' : part;
    }).join('/');
    const clean = url.origin + path;
    return clean.length <= 2048 ? clean : url.origin + '/';
}

export function tabInventory(tabs) {
    return tabs.filter(tab => !tab.incognito && Number.isInteger(tab.id)).map(tab => {
        const url = sanitizeUrl(tab.url);
        return {
            id: tab.id,
            title: clip(redactText(tab.title || (url ? new URL(url).hostname : 'Restricted tab')), 300),
            domain: url ? new URL(url).hostname : 'Unavailable',
            originalUrl: url ? tab.url : null,
            url,
        };
    });
}

export async function previewSources(tabs, limits, executeScript) {
    const seenLines = new Set();
    let remaining = limits.total_chars;
    let included = 0;
    const preview = [];
    for (const tab of tabs) {
        const source = {
            id: 'source-' + (preview.length + 1),
            title: tab.title,
            url: tab.url,
            content: '',
            extraction_status: 'failed',
        };
        preview.push(source);

        if (!tab.url) {
            source.extraction_status = 'restricted';
            continue;
        }
        if (included >= limits.max_sources || remaining <= 0) {
            source.extraction_status = 'over_budget';
            continue;
        }

        let extracted;
        try {
            [{ result: extracted } = {}] = await executeScript({
                target: { tabId: tab.id },
                func: extractPage,
                args: [Math.min(limits.per_source_chars, remaining)],
            });
        } catch {
            continue;
        }
        if (!extracted || extracted.url !== tab.originalUrl || typeof extracted.content !== 'string') continue;

        let available = Math.min(limits.per_source_chars, remaining);
        let truncated = extracted.truncated;
        const lines = [];
        const raw = redactText(extracted.content);
        for (const line of raw.split('\n').map(value => value.trim()).filter(Boolean)) {
            const key = line.toLowerCase();
            if (seenLines.has(key)) continue;
            const separator = lines.length ? 1 : 0;
            if (available <= separator) {
                truncated = true;
                break;
            }
            const portion = clip(line, available - separator).trimEnd();
            lines.push(portion);
            seenLines.add(portion.toLowerCase());
            available -= length(portion) + separator;
            if (portion !== line) {
                truncated = true;
                break;
            }
        }
        source.content = lines.join('\n');
        source.extraction_status = source.content
            ? (truncated ? 'truncated' : 'ok')
            : (raw.trim() ? 'duplicate' : 'empty');
        if (source.content) {
            remaining -= length(source.content);
            included++;
        }
    }
    return preview;
}

export function createContextPicker(doc, browser, request = fetch, onScopeRevoked = () => {}) {
    const list = doc.getElementById('source-list');
    const count = doc.getElementById('source-count');
    const selectAll = doc.getElementById('source-select-all');
    const refresh = doc.getElementById('source-refresh');
    const previewButton = doc.getElementById('source-preview-button');
    const status = doc.getElementById('source-status');
    const results = doc.getElementById('source-preview');
    let inventory = [];
    let selected = new Set();
    let reviewed = null;
    let sourceScope = null;
    let revision = 0;
    let busy = false;

    function invalidate() {
        revision++;
        reviewed = null;
        if (sourceScope) onScopeRevoked(sourceScope);
        sourceScope = null;
        results.replaceChildren();
        const eligible = inventory.filter(tab => tab.url);
        count.textContent = selected.size + ' selected';
        selectAll.checked = eligible.length > 0 && selected.size === eligible.length;
        selectAll.indeterminate = selected.size > 0 && selected.size < eligible.length;
        selectAll.disabled = eligible.length === 0;
        previewButton.disabled = busy || selected.size === 0;
        status.textContent = selected.size ? 'Preview these sources before sending.' : 'Send without sources, or select tabs to include.';
    }

    async function loadTabs() {
        refresh.disabled = true;
        selected.clear();
        invalidate();
        try {
            inventory = tabInventory(await browser.tabs.query({}));
            const rows = inventory.map(tab => {
                const row = doc.createElement('label');
                row.className = 'source-row';
                const checkbox = doc.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.disabled = !tab.url;
                checkbox.dataset.tabId = tab.id;
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) selected.add(tab.id);
                    else selected.delete(tab.id);
                    invalidate();
                });
                const text = doc.createElement('span');
                const title = doc.createElement('span');
                title.textContent = tab.title;
                const domain = doc.createElement('small');
                domain.textContent = tab.domain;
                text.append(title, domain);
                row.append(checkbox, text);
                return row;
            });
            list.replaceChildren(...rows);
            invalidate();
        } catch {
            inventory = [];
            list.replaceChildren();
            invalidate();
            status.textContent = 'Tabs could not be listed. Try refreshing the tab list.';
        } finally {
            refresh.disabled = false;
        }
    }

    selectAll.addEventListener('change', () => {
        selected = new Set(selectAll.checked ? inventory.filter(tab => tab.url).map(tab => tab.id) : []);
        for (const checkbox of list.querySelectorAll('input')) {
            checkbox.checked = selected.has(Number(checkbox.dataset.tabId));
        }
        invalidate();
    });
    refresh.addEventListener('click', loadTabs);
    browser.permissions.onRemoved?.addListener(invalidate);

    previewButton.addEventListener('click', async () => {
        if (busy || !selected.size) return;
        busy = true;
        invalidate();
        const version = revision;
        const chosen = inventory.filter(tab => selected.has(tab.id));
        const origins = [...new Set(chosen.map(tab => {
            const url = new URL(tab.url);
            return url.protocol + '//' + url.hostname + '/*';
        }))];
        status.textContent = 'Preparing a local preview…';
        try {
            // Request site access directly from the preview gesture.
            await browser.permissions.request({ origins });
            if (revision !== version) return;
            const response = await request(API_URL + '/context-limits');
            if (!response.ok) throw new Error('Context limits unavailable');
            const limits = await response.json();
            if (revision !== version) return;
            const preview = await previewSources(chosen, limits, options => {
                if (revision !== version) return [];
                return browser.scripting.executeScript(options);
            });
            if (revision !== version) return;
            const included = preview.filter(source => source.content);
            const labels = {
                ok: 'Included', truncated: 'Included, shortened', duplicate: 'Duplicate content excluded',
                failed: 'Unavailable or page changed', restricted: 'Restricted page',
                empty: 'No readable content', over_budget: 'Context limit reached',
            };
            results.replaceChildren(...preview.map(source => {
                const item = doc.createElement('details');
                const label = doc.createElement('summary');
                label.textContent = source.title + ' — ' + labels[source.extraction_status];
                item.append(label);
                if (source.content) {
                    const linkText = doc.createElement('small');
                    linkText.textContent = source.id + ' · ' + source.url;
                    const content = doc.createElement('pre');
                    content.textContent = source.content;
                    item.append(linkText, content);
                }
                return item;
            }));
            reviewed = included;
            sourceScope = included.length ? crypto.randomUUID() : null;
            const chars = included.reduce((total, source) => total + length(source.content), 0);
            status.textContent = included.length + ' of ' + chosen.length + ' sources included · ' +
                Math.ceil(chars / 3) + ' estimated text tokens. Send to share this preview.';
        } catch {
            if (revision === version) status.textContent = 'Preview failed. Check that Tabchemy is running and try again.';
        } finally {
            busy = false;
            previewButton.disabled = selected.size === 0;
        }
    });

    loadTabs();
    return {
        sourcesForSend: () => selected.size ? reviewed : [],
        sourceScope: () => sourceScope,
        clear() {
            selected.clear();
            for (const checkbox of list.querySelectorAll('input')) checkbox.checked = false;
            invalidate();
        },
    };
}
