import { renderWorkspace } from './workspace_renderer.mjs';
import { readWorkspace, removeWorkspaces, workspaceKey } from './workspace_storage.mjs';
import sampleWorkspace from './sample_workspace.mjs';

const storage = chrome.storage.session;
const id = location.hash.slice(1);
const key = workspaceKey(id);
const title = document.getElementById('workspace-title');
const description = document.getElementById('workspace-description');
const intro = document.getElementById('workspace-intro');
const status = document.getElementById('workspace-status');
const components = document.getElementById('workspace-components');
const deleteButton = document.getElementById('delete-workspace');
const sampleBadge = document.getElementById('sample-badge');
let timer;
let revoked = false;

function clear(message) {
    revoked = true;
    clearTimeout(timer);
    title.textContent = '';
    description.textContent = '';
    document.title = 'Tabchemy workspace';
    components.replaceChildren();
    intro.hidden = true;
    deleteButton.hidden = true;
    status.hidden = false;
    status.textContent = message;
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && key && Object.hasOwn(changes, key) && !changes[key].newValue) {
        clear('This workspace is no longer available.');
    }
});

deleteButton.addEventListener('click', async () => {
    try {
        await storage.remove(key);
        clear('Workspace deleted.');
    } catch {
        status.hidden = false;
        status.textContent = 'Could not delete the workspace. Try again.';
    }
});

async function open() {
    if (location.hash === '#sample') {
        display(sampleWorkspace);
        sampleBadge.hidden = false;
        return;
    }
    if (!key) return clear('Open a generated workspace from the Tabchemy side panel.');
    try {
        await removeWorkspaces(storage);
        const record = await readWorkspace(storage, id);
        if (revoked || !record) {
            return clear('This workspace expired or was deleted.');
        }
        // The renderer receives validated data and has no network access.
        display(record.workspace);
        deleteButton.hidden = false;
        timer = setTimeout(() => {
            clear('This workspace expired.');
            storage.remove(key).catch(() => {});
        }, Math.max(0, record.expiresAt - Date.now()));
    } catch {
        clear('This workspace could not be displayed.');
    }
}

function display(workspace) {
    renderWorkspace(components, workspace);
    title.textContent = workspace.title;
    description.textContent = workspace.description;
    document.title = workspace.title + ' · Tabchemy';
    intro.hidden = false;
    status.hidden = true;
}

open();
