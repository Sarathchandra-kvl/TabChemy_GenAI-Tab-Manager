export function markdownBlocks(text) {
    const blocks = [];
    let code = null;
    let list = null;
    for (const original of text.split(/\r?\n/)) {
        if (code !== null) {
            if (/^\s*```\s*$/.test(original)) {
                blocks.push({ type: 'code', text: code.join('\n') });
                code = null;
            } else {
                code.push(original);
            }
            continue;
        }
        if (/^\s*```[\w-]*\s*$/.test(original)) {
            list = null;
            code = [];
            continue;
        }
        const line = original.trim().replace(/(?<!\\)\\$/, '').trimEnd().replace(/\\([*_])/g, '$1');
        if (!line || /^(?:svg:?|\\+|[-*+]\s*\\*)$/i.test(line)) continue;
        const bullet = /^([-*+]|\d+\.)\s+(.+)$/.exec(line);
        if (bullet) {
            const type = /\d/.test(bullet[1]) ? 'ol' : 'ul';
            if (list?.type !== type) {
                list = { type, items: [] };
                blocks.push(list);
            }
            list.items.push(bullet[2]);
            continue;
        }
        list = null;
        const heading = /^(#{1,6})\s+(.+)$/.exec(line);
        blocks.push(heading
            ? { type: 'h' + Math.min(6, heading[1].length + 1), text: heading[2] }
            : { type: 'p', text: line });
    }
    if (code !== null) blocks.push({ type: 'code', text: code.join('\n') });
    return blocks;
}

function appendInline(document, parent, text) {
    const tokens = /(`([^`]+)`)|(\*\*(.+?)\*\*)|(\*(.+?)\*)|(\[([^\]]+)\]\(([^\s)]+)\))/g;
    let offset = 0;
    for (const match of text.matchAll(tokens)) {
        parent.append(document.createTextNode(text.slice(offset, match.index)));
        offset = match.index + match[0].length;
        if (match[9]) {
            let link;
            try { link = new URL(match[9]); } catch { /* display invalid URLs as text */ }
            if (!link || !['http:', 'https:'].includes(link.protocol) || link.username || link.password) {
                parent.append(document.createTextNode(match[8]));
                continue;
            }
            const anchor = document.createElement('a');
            anchor.href = link.href;
            anchor.target = '_blank';
            anchor.rel = 'noopener noreferrer';
            anchor.textContent = match[8];
            parent.append(anchor);
        } else {
            const node = document.createElement(match[2] ? 'code' : match[4] ? 'strong' : 'em');
            node.textContent = match[2] || match[4] || match[6];
            parent.append(node);
        }
    }
    parent.append(document.createTextNode(text.slice(offset)));
}

export function renderMarkdown(document, parent, text) {
    for (const block of markdownBlocks(text)) {
        const node = document.createElement(block.type === 'code' ? 'pre' : block.type);
        if (block.items) {
            for (const item of block.items) {
                const li = document.createElement('li');
                appendInline(document, li, item);
                node.append(li);
            }
        } else if (block.type === 'code') {
            const code = document.createElement('code');
            code.textContent = block.text;
            node.append(code);
        } else {
            appendInline(document, node, block.text);
        }
        parent.append(node);
    }
}
