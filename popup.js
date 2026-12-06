import { API_URL, createContextPicker } from './browser_context.mjs';
import { renderMarkdown } from './chat_format.mjs';
import { readWorkspace, removeWorkspaces, saveWorkspace, workspaceKey } from './workspace_storage.mjs';

document.addEventListener('DOMContentLoaded', () => {
    const chatContainer = document.getElementById('chat-container');
    const panelContent = document.querySelector('.panel-content');
    const userInput = document.getElementById('user-input');
    const sendBtn = document.getElementById('send-btn');
    const welcomeSection = document.getElementById('welcome-section');
    const mode = document.getElementById('intent-select');
    const workspaceStorage = chrome.storage.session;
    let workspaceOwner = crypto.randomUUID();
    const contextPicker = createContextPicker(document, chrome, fetch, scope => {
        removeWorkspaces(workspaceStorage, record => record.sourceScope === scope).catch(() => {});
    });
    let sessionId = null;
    let activeRequest = null;
    let chatRevision = 0;

    document.querySelectorAll('.suggestion-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            userInput.value = chip.dataset.input;
            mode.value = chip.dataset.intent || '';
            userInput.focus();
        });
    });

    document.getElementById('new-chat-btn').addEventListener('click', async () => {
        const previous = sessionId;
        const previousOwner = workspaceOwner;
        workspaceOwner = crypto.randomUUID();
        const revision = ++chatRevision;
        activeRequest?.abort();
        activeRequest = null;
        sessionId = null;
        sendBtn.disabled = false;
        userInput.value = '';
        mode.value = '';
        chatContainer.replaceChildren();
        welcomeSection.hidden = false;
        panelContent.scrollTop = 0;
        contextPicker.clear();
        userInput.focus();
        removeWorkspaces(workspaceStorage, record => record.owner === previousOwner).catch(() => {
            if (revision === chatRevision) appendMessage('Old workspaces could not be cleared. They will expire automatically.', 'error');
        });
        if (!previous) return;
        try {
            const response = await post('/sessions/reset', { session_id: previous });
            if (!response.ok) throw new Error('Reset failed');
        } catch {
            if (revision === chatRevision) {
                appendMessage('The new chat is separate. The server could not confirm deletion of the old chat.', 'error');
            }
        }
    });

    sendBtn.addEventListener('click', sendMessage);
    userInput.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) sendMessage();
    });

    function post(path, payload, signal) {
        return fetch(API_URL + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal,
        });
    }

    async function sendMessage() {
        const text = userInput.value.trim();
        if (!text || activeRequest) return;
        const sources = contextPicker.sourcesForSend();
        if (sources === null) {
            appendMessage('Preview the selected sources before sending.', 'error');
            document.getElementById('source-preview-button').focus();
            return;
        }
        const revision = chatRevision;
        const scope = contextPicker.sourceScope();
        const owner = workspaceOwner;
        const intent = mode.value;
        const controller = new AbortController();
        activeRequest = controller;
        sendBtn.disabled = true;
        welcomeSection.hidden = true;
        appendMessage(text, 'user');
        userInput.value = '';
        mode.value = '';
        const loadingId = showLoading(intent);
        try {
            if (!sessionId) {
                const session = await post('/sessions', {}, controller.signal);
                const data = await session.json().catch(() => null);
                if (revision !== chatRevision) return;
                if (!session.ok || !data?.session_id) {
                    appendMessage(data?.detail || 'A conversation could not be started.', 'error');
                    return;
                }
                sessionId = data.session_id;
            }
            const response = await post('/chat', {
                message: text, sources, intent: intent || null,
                session_id: sessionId, source_scope: scope,
            }, controller.signal);
            const data = await response.json().catch(() => null);
            if (revision !== chatRevision) return;
            if (!response.ok || !data || data.kind === 'error') {
                const detail = typeof data?.detail === 'string' && data.detail
                    ? data.detail
                    : 'Tabchemy could not complete the request. Please try again.';
                appendMessage(detail, 'error');
                return;
            }
            if (data.kind === 'dashboard') {
                if (data.action !== 'open_workspace' || data.workspace?.schema_version !== 1) {
                    appendMessage('The backend did not return a compatible workspace.', 'error');
                    return;
                }
                const workspaceScope = data.sources?.length ? scope : null;
                const canOpen = () => revision === chatRevision &&
                    (!workspaceScope || workspaceScope === contextPicker.sourceScope());
                if (!canOpen()) {
                    appendMessage('The source selection changed. Preview it again to create a workspace.', 'error');
                    return;
                }
                let id;
                try {
                    id = await saveWorkspace(workspaceStorage, data.workspace, owner, workspaceScope);
                } catch {
                    if (revision === chatRevision) {
                        appendMessage('The workspace could not be saved in this browser session.', 'error');
                    }
                    return;
                }
                if (!canOpen()) {
                    await workspaceStorage.remove(workspaceKey(id)).catch(() => {});
                    return;
                }
                await showWorkspace(id, canOpen);
            } else if (typeof data.response === 'string') {
                appendMessage(data.response, 'agent');
            }
        } catch {
            if (revision === chatRevision) {
                appendMessage('Could not reach Tabchemy. Start the local API to chat, or open the sample from New chat.', 'error');
            }
        } finally {
            removeLoading(loadingId);
            if (activeRequest === controller) {
                activeRequest = null;
                sendBtn.disabled = false;
            }
        }
    }

    async function showWorkspace(id, canOpen) {
        const bubble = appendMessage('', 'agent');
        const status = document.createElement('p');
        status.setAttribute('role', 'status');
        const button = document.createElement('button');
        button.className = 'button';
        button.type = 'button';
        button.textContent = 'Open workspace';
        bubble.append(status, button);

        async function open() {
            button.disabled = true;
            status.classList.remove('workspace-open-error');
            status.textContent = 'Opening workspace…';
            try {
                const record = canOpen() ? await readWorkspace(workspaceStorage, id) : null;
                if (!record || !canOpen()) {
                    status.textContent = 'This workspace is no longer available. It may have expired, been deleted, or lost source access.';
                    status.classList.add('workspace-open-error');
                    return;
                }
                const url = chrome.runtime.getURL('workspace.html') + '#' + id;
                await chrome.tabs.create({ url, active: true });
                status.textContent = 'Workspace opened in a new tab.';
            } catch {
                status.textContent = 'Could not open the workspace in Chrome. Select Open workspace to try again.';
                status.classList.add('workspace-open-error');
            } finally {
                button.disabled = false;
            }
        }

        button.addEventListener('click', open);
        await open();
    }

    function appendMessage(text, sender) {
        const row = document.createElement('div');
        row.className = `message-row ${sender}`;
        if (sender === 'agent') {
            const avatar = document.createElement('div');
            avatar.className = 'avatar';
            const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            icon.setAttribute('aria-hidden', 'true');
            icon.setAttribute('focusable', 'false');
            icon.setAttribute('class', 'avatar-icon');
            icon.setAttribute('viewBox', '0 0 24 24');
            const bolt = document.createElementNS(icon.namespaceURI, 'path');
            bolt.setAttribute('fill', 'none');
            bolt.setAttribute('stroke', 'currentColor');
            bolt.setAttribute('stroke-width', '2');
            bolt.setAttribute('d', 'M13 10V3L4 14h7v7l9-11h-7z');
            icon.append(bolt);
            avatar.append(icon);
            row.append(avatar);
        }
        const bubble = document.createElement('div');
        bubble.className = `bubble ${sender === 'user' ? 'user' : 'agent'}`;
        if (sender === 'agent') renderMarkdown(document, bubble, text);
        else bubble.textContent = text;
        row.append(bubble);
        chatContainer.append(row);
        panelContent.scrollTop = panelContent.scrollHeight;
        return bubble;
    }

    function showLoading(intent) {
        const progress = {
            analysis: 'Reading selected sources…',
            research: 'Researching the web…',
            dashboard: 'Building your workspace…',
        };
        const row = appendMessage(progress[intent] || 'Preparing a reply…', 'agent').parentElement;
        row.classList.add('loading');
        row.id = 'loading-' + crypto.randomUUID();
        row.setAttribute('role', 'status');
        return row.id;
    }

    function removeLoading(id) {
        const el = document.getElementById(id);
        if (el) el.remove();
    }

});
