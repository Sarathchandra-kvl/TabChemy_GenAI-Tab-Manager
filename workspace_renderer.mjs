function element(parent, tag, text, className) {
    const node = parent.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
}

function safeLink(value) {
    try {
        const url = new URL(value);
        const host = url.hostname;
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
            !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(host) ||
            /\.(?:local|localhost|internal|lan|test|invalid|arpa)$/i.test(host)) return null;
        return url.href;
    } catch {
        return null;
    }
}

function sourceList(parent, references, ids) {
    const list = element(parent, 'ul', undefined, 'source-links');
    for (const id of ids) {
        const reference = references.get(id);
        if (!reference) continue;
        const item = element(list, 'li');
        const url = safeLink(reference.url);
        if (!url) {
            item.textContent = reference.title + ' · ' + id;
            continue;
        }
        const link = element(item, 'a', reference.title + ' · ' + id);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
    }
}

function table(parent, props) {
    const interactions = props.interactions || [];
    const status = element(parent, 'p', '', 'table-status');
    status.setAttribute('aria-live', 'polite');
    let filter = null;
    if (interactions.includes('filter')) {
        const label = element(parent, 'label', 'Filter rows', 'filter');
        filter = element(label, 'input');
        filter.type = 'search';
        filter.autocomplete = 'off';
    }
    const region = element(parent, 'div', undefined, 'table-scroll');
    region.tabIndex = 0;
    region.setAttribute('role', 'region');
    region.setAttribute('aria-label', props.title);
    const grid = element(region, 'table');
    element(grid, 'caption', props.title, 'visually-hidden');
    const row = element(element(grid, 'thead'), 'tr');
    const body = element(grid, 'tbody');
    let active = -1;
    let ascending = true;
    const headers = props.columns.map((label, index) => {
        const header = element(row, 'th');
        header.scope = 'col';
        if (interactions.includes('sort')) {
            const button = element(header, 'button', label, 'sort');
            button.type = 'button';
            button.setAttribute('aria-label', 'Sort by ' + label);
            button.addEventListener('click', () => {
                ascending = active === index ? !ascending : true;
                active = index;
                draw();
            });
        } else header.textContent = label;
        return header;
    });
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const number = /^-?\d+(?:\.\d+)?$/;
    function draw() {
        const query = filter?.value.trim().toLocaleLowerCase() || '';
        const rows = props.rows.filter(values => !query || values.some(value => value.toLocaleLowerCase().includes(query)));
        if (active >= 0) rows.sort((a, b) => {
            const left = a[active], right = b[active];
            const order = number.test(left) && number.test(right)
                ? Number(left) - Number(right) : collator.compare(left, right);
            return ascending ? order : -order;
        });
        headers.forEach((header, index) => {
            if (index === active) header.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
            else header.removeAttribute('aria-sort');
        });
        body.replaceChildren();
        for (const values of rows) {
            const line = element(body, 'tr');
            for (const value of values) element(line, 'td', value);
        }
        if (interactions.length) status.textContent = rows.length + ' of ' + props.rows.length + ' rows';
    }
    filter?.addEventListener('input', draw);
    draw();
}

function svgElement(parent, tag, attributes, text) {
    const node = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
}

const formatNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });

function chart(parent, props, type) {
    const figure = element(parent, 'figure');
    const svg = svgElement(figure, 'svg', {
        viewBox: type === 'pie_chart' ? '0 0 300 220' : '0 0 520 240',
        class: 'chart', 'aria-hidden': 'true',
    });
    if (type === 'pie_chart') {
        const length = 2 * Math.PI * 76;
        const total = props.points.reduce((sum, point) => sum + point.value, 0);
        let offset = 0;
        svgElement(svg, 'circle', { cx: 150, cy: 108, r: 76, class: 'pie-track' });
        props.points.forEach((point, index) => {
            const arc = point.value / total * length;
            if (arc > 0) svgElement(svg, 'circle', {
                cx: 150, cy: 108, r: 76, class: 'pie-segment palette-' + (index % 6),
                'stroke-dasharray': arc + ' ' + length, 'stroke-dashoffset': -offset,
                transform: 'rotate(-90 150 108)',
            });
            offset += arc;
        });
        svgElement(svg, 'text', { x: 150, y: 115, class: 'pie-label', 'text-anchor': 'middle' }, formatNumber.format(total));
    } else {
        const values = props.points.map(point => point.value);
        const low = Math.min(0, ...values);
        const high = Math.max(0, ...values) || (low ? 0 : 1);
        const step = 448 / props.points.length;
        const x = index => 58 + (index + .5) * step;
        const y = value => 18 + (high - value) * 180 / (high - low);
        const labels = Array.from(new Set([low, 0, high]));
        for (const label of labels) {
            svgElement(svg, 'line', { x1: 58, y1: y(label), x2: 506, y2: y(label), class: 'chart-line' });
            svgElement(svg, 'text', { x: 50, y: y(label) + 4, 'text-anchor': 'end', class: 'chart-label' },
                new Intl.NumberFormat(undefined, { notation: 'compact' }).format(label));
        }
        if (type === 'line_chart') {
            svgElement(svg, 'polyline', {
                points: values.map((value, index) => x(index) + ',' + y(value)).join(' '), class: 'series-line',
            });
            values.forEach((value, index) => svgElement(svg, 'circle', { cx: x(index), cy: y(value), r: 4, class: 'series-point' }));
        } else {
            values.forEach((value, index) => svgElement(svg, 'rect', {
                x: x(index) - step * .31, y: Math.min(y(value), y(0)),
                width: step * .62, height: Math.abs(y(value) - y(0)), rx: 3, class: 'series-bar',
            }));
        }
        const interval = Math.ceil(props.points.length / 6);
        props.points.forEach(({ label }, index) => {
            if (index % interval === 0) svgElement(svg, 'text', {
                x: x(index), y: 224, 'text-anchor': 'middle', class: 'chart-label',
            }, Array.from(label).slice(0, 9).join(''));
        });
    }
    if (type === 'pie_chart') {
        const legend = element(figure, 'ul', undefined, 'chart-legend');
        props.points.forEach((point, index) => {
            const item = element(legend, 'li');
            element(item, 'span', undefined, 'swatch palette-' + (index % 6)).setAttribute('aria-hidden', 'true');
            element(item, 'span', point.label + ' · ' + formatNumber.format(point.value));
        });
    }
    const details = element(figure, 'details', undefined, 'chart-data');
    element(details, 'summary', 'View chart data');
    table(details, {
        title: props.title + ' data', columns: ['Label', 'Value'],
        rows: props.points.map(point => [point.label, formatNumber.format(point.value)]),
    });
}

function checklist(parent, props) {
    const list = element(parent, 'ul', undefined, 'checklist');
    for (const item of props.items) {
        const label = element(element(list, 'li'), 'label');
        const control = element(label, 'input');
        control.type = 'checkbox';
        control.checked = item.checked;
        control.dataset.itemId = item.id;
        element(label, 'span', item.label);
    }
}

function timeline(parent, props) {
    const list = element(parent, 'ol', undefined, 'timeline');
    for (const item of props.items) {
        const entry = element(list, 'li');
        element(entry, 'p', item.date_label, 'date-label');
        element(entry, 'h3', item.title);
        element(entry, 'p', item.text, 'prose');
    }
}

function accordions(parent, props) {
    for (const item of props.items) {
        const details = element(parent, 'details', undefined, 'accordion');
        element(details, 'summary', item.title);
        element(details, 'p', item.text, 'prose');
    }
}

const renderers = {
    heading: (parent, props) => element(parent, props.level === 3 ? 'h3' : 'h2', props.text),
    text: (parent, props) => element(parent, 'p', props.text, 'prose'),
    metric: (parent, props) => {
        element(parent, 'h2', props.label);
        element(parent, 'p', props.value, 'metric-value');
        if (props.detail) element(parent, 'p', props.detail, 'metric-detail');
    },
    table,
    comparison_table: table,
    bar_chart: chart,
    line_chart: chart,
    pie_chart: chart,
    checklist,
    timeline,
    accordion: accordions,
    sources: (parent, props, _, references, ids) => sourceList(parent, references, ids),
};

export function renderWorkspace(container, workspace) {
    if (workspace?.schema_version !== 1 || !Array.isArray(workspace.components) ||
        !Array.isArray(workspace.references) || workspace.components.length > 16 ||
        workspace.components.some(component => !Object.hasOwn(renderers, component.type))) {
        throw new Error('Unsupported workspace document.');
    }
    const references = new Map(workspace.references.map(reference => [reference.id, reference]));
    for (const component of workspace.components) {
        const card = element(container, 'section', undefined, 'component ' + (component.span === 'full' ? 'full' : 'half'));
        card.dataset.componentId = component.id;
        card.dataset.componentType = component.type;
        if (component.props.title) element(card, 'h2', component.props.title);
        renderers[component.type](card, component.props, component.type, references, component.source_ids);
        if (component.type !== 'sources' && component.source_ids.length) {
            sourceList(card, references, component.source_ids);
        }
    }
    if (references.size && !workspace.components.some(component => component.type === 'sources')) {
        const card = element(container, 'section', undefined, 'component full');
        element(card, 'h2', 'Sources');
        sourceList(card, references, workspace.source_ids);
    }
}
