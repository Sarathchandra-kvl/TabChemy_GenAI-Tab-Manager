document.addEventListener('DOMContentLoaded', loadHistory);
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.analysisHistory) loadHistory();
});

async function loadHistory() {
    const { analysisHistory = [] } = await chrome.storage.local.get('analysisHistory');
    const history = Array.isArray(analysisHistory) ? analysisHistory : [];
    const list = document.getElementById('historyList');
    const content = document.getElementById('content');

    function show(item) {
        const timestamp = document.createElement('p');
        timestamp.className = 'timestamp';
        timestamp.textContent = new Date(item.timestamp).toLocaleString();
        const text = document.createElement('pre');
        text.textContent = item.text;
        content.replaceChildren(timestamp, text);
    }

    list.replaceChildren(...history.map(item => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'history-item';
        button.textContent = 'Plan from ' + new Date(item.timestamp).toLocaleTimeString();
        button.addEventListener('click', () => show(item));
        return button;
    }));
    if (history.length) show(history[0]);
    else content.textContent = 'No legacy analysis is available.';
}
