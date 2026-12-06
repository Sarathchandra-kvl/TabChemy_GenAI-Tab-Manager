import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdownBlocks } from '../chat_format.mjs';

test('removes stray backslashes and SVG labels and keeps Markdown list items', () => {
    const text = ['svg', '- **A direct answer**' + '\\', '- \\', '', '- \\*Additional evidence\\*', '\\'].join('\n');
    assert.deepEqual(markdownBlocks(text), [{ type: 'ul', items: ['**A direct answer**', '*Additional evidence*'] }]);
});

test('groups lists and headings without rewriting fenced snippets', () => {
    const text = ['## Result', '', '1. First', '2. Second', '', '```html', 'svg', '\\', '<img src="x">', '```', '', 'An answer.'].join('\n');
    assert.deepEqual(markdownBlocks(text), [
        { type: 'h3', text: 'Result' },
        { type: 'ol', items: ['First', 'Second'] },
        { type: 'code', text: 'svg\n\\\n<img src="x">' },
        { type: 'p', text: 'An answer.' },
    ]);
});
