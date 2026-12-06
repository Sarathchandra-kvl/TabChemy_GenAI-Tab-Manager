import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewSources, sanitizeUrl, tabInventory } from '../browser_context.mjs';

test('URL sanitation drops credentials, query, fragment, and secret-like path segments', () => {
    assert.equal(sanitizeUrl('https://name:secret@example.com/token/hidden?q=private#fragment'),
        'https://example.com/token/redacted');
    assert.equal(sanitizeUrl('https://chromewebstore.google.com/detail/example'), '');
    assert.equal(sanitizeUrl('file:///private/local.html'), '');
    assert.equal(sanitizeUrl('chrome://extensions/'), '');
});

test('preview skips restricted tabs, reports failures, and excludes navigated tabs', async () => {
    const tabs = tabInventory([
        { id: 1, url: 'chrome://extensions/', title: 'Restricted' },
        { id: 2, url: 'https://example.com/failed', title: 'Failed' },
        { id: 3, url: 'https://example.com/before', title: 'Changed' },
        { id: 4, url: 'https://example.com/private', incognito: true },
    ]);
    const attempted = [];
    const preview = await previewSources(tabs, { per_source_chars: 100, total_chars: 100, max_sources: 50 },
        async request => {
            const id = request.target.tabId;
            attempted.push(id);
            if (id === 2) throw new Error('Permission denied');
            return [{ result: { url: 'https://example.com/after', content: 'New site content' } }];
        });
    assert.deepEqual(attempted, [2, 3]);
    assert.deepEqual(preview.map(source => source.extraction_status), ['restricted', 'failed', 'failed']);
    assert(preview.every(source => !source.content));
});

test('preview deduplicates lines, budgets across tabs, and keeps stable IDs', async () => {
    const tabs = tabInventory([1, 2, 3].map(id => ({ id, url: 'https://example.com/' + id })));
    const clips = ['Same\n🌿📊', 'same\nText goes here', 'Excluded'];
    const attempted = [];
    const result = await previewSources(tabs, { per_source_chars: 8, total_chars: 9, max_sources: 50 },
        async request => {
            const id = request.target.tabId;
            attempted.push(id);
            return [{ result: { url: tabs[id - 1].originalUrl, content: clips[id - 1] } }];
        });
    assert.deepEqual(attempted, [1, 2]);
    assert.deepEqual(result.map(({ id, content, extraction_status }) => [id, content, extraction_status]), [
        ['source-1', 'Same\n🌿📊', 'ok'], ['source-2', 'Te', 'truncated'], ['source-3', '', 'over_budget'],
    ]);
});
