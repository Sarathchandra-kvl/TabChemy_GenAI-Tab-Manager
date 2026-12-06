import { removeWorkspaces } from './workspace_storage.mjs';

// Enable Side Panel on Action Click
chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error(error));

chrome.permissions.onRemoved.addListener(({ origins }) => {
    if (origins?.length) {
        removeWorkspaces(chrome.storage.session, record => Boolean(record.sourceScope)).catch(() => {});
    }
});
