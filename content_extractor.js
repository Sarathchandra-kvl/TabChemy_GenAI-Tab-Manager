export function extractPage(maxChars) {
    // Chrome serializes this function for main-frame injection.
    const omitted = [
        'script', 'style', 'noscript', 'template', 'iframe', 'object', 'svg', 'canvas',
        'nav', 'aside', 'footer', 'form', 'label', 'input', 'textarea', 'select', 'button', 'dialog',
        '[role="navigation"]', '[role="search"]', '[role="complementary"]',
        '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]', '[role="dialog"]',
        '[contenteditable]', '[hidden]', '[aria-hidden="true"]', '[inert]',
        '[data-private]', '[data-sensitive]', '[data-secret]', '[data-ad]', '[data-ad-slot]',
        '.ad', '.ads', '.advertisement', '.cookie-banner', '.cookie-consent',
        '.sr-only', '.visually-hidden', '.comments',
        'details:not([open]) > :not(summary)',
    ].join(',');
    const root = document.querySelector('main, [role="main"]') || document.querySelector('article') || document.body;
    const isHidden = element => {
        const style = getComputedStyle(element);
        return style.display === 'none' || style.visibility !== 'visible' ||
            style.contentVisibility === 'hidden' || style.opacity === '0' ||
            style.clipPath === 'inset(50%)' || style.clip === 'rect(0px, 0px, 0px, 0px)';
    };
    for (let element = root; element; element = element.parentElement) {
        if (element.matches(omitted) || isHidden(element)) {
            return { url: location.href, content: '', truncated: false };
        }
    }
    if (!root) return { url: location.href, content: '', truncated: false };

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
        if (node.nodeType === Node.ELEMENT_NODE && (node.matches(omitted) || isHidden(node))) {
            return NodeFilter.FILTER_REJECT;
        }
        return node.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    });

    const normalize = text => text.replace(/\s+/g, ' ').trim();
    const redact = text => text
        .replace(/\b(?:gsk_|tvly-|sk-|AIza)[A-Za-z0-9_-]{16,}\b/g, '[redacted]')
        .replace(/\b(Bearer\s+)[\w.~+/-]{12,}={0,2}/gi, '$1[redacted]');
    const groups = new Map();
    let scanned = 0;
    let remaining = maxChars * 4;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (++scanned > 10000 || remaining <= 0) break;
        const parent = node.parentElement;
        if (parent.closest('details:not([open])') && !parent.closest('summary')) continue;
        const block = parent.closest('h1,h2,h3,h4,h5,h6,p,li,tr,blockquote,pre,dt,dd');
        const owner = parent.closest('tr,li') || block || parent.closest('div,section,article,main') || root;
        const cell = owner.tagName === 'TR' ? parent.closest('th,td') : owner;
        if (!cell) continue;
        const fragment = node.data.slice(0, remaining);
        remaining -= fragment.length;
        if (!groups.has(owner)) groups.set(owner, new Map());
        const cells = groups.get(owner);
        if (!cells.has(cell)) cells.set(cell, []);
        cells.get(cell).push(fragment);
    }

    const seen = new Set();
    const lines = [];
    let size = 0;
    let truncated = scanned > 10000 || remaining <= 0;
    for (const [owner, cells] of groups) {
        const line = redact([...cells.values()]
            .map(parts => normalize(parts.join('')))
            .filter(Boolean)
            .join(' | '));
        const key = line.toLowerCase();
        if (!line || seen.has(key)) continue;
        seen.add(key);
        const prefix = /^H[1-6]$/.test(owner.tagName) ? '#'.repeat(Number(owner.tagName[1])) + ' ' :
            owner.tagName === 'LI' ? '- ' : '';
        const chars = Array.from(prefix + line);
        const available = maxChars - size - (lines.length ? 1 : 0);
        if (available <= 0) {
            truncated = true;
            break;
        }
        lines.push(chars.slice(0, available).join('').trimEnd());
        size += Math.min(available, chars.length) + (lines.length > 1 ? 1 : 0);
        if (chars.length > available) {
            truncated = true;
            break;
        }
    }

    return { url: location.href, content: lines.join('\n'), truncated };
}
