const PREFIX = 'gentab-workspace:';
export const WORKSPACE_TTL_MS = 30 * 60_000;
const MAX_WORKSPACES = 12;
const MAX_BYTES = 100_000;

export function workspaceKey(id) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
        ? PREFIX + id
        : null;
}

export async function readWorkspace(storage, id) {
    const key = workspaceKey(id);
    if (!key) return null;
    const record = (await storage.get(key))[key];
    return record?.expiresAt > Date.now() ? record : null;
}

export async function removeWorkspaces(storage, predicate = () => false, now = Date.now(), limit = MAX_WORKSPACES) {
    const records = await storage.get(null);
    const expired = [];
    const kept = [];
    for (const [key, record] of Object.entries(records)) {
        if (!key.startsWith(PREFIX)) continue;
        if (!Number.isFinite(record?.expiresAt) || record.expiresAt <= now || predicate(record)) expired.push(key);
        else kept.push([key, record.expiresAt]);
    }
    kept.sort((a, b) => b[1] - a[1]);
    const remove = [...expired, ...kept.slice(limit).map(([key]) => key)];
    if (remove.length) await storage.remove(remove);
}

export async function saveWorkspace(storage, workspace, owner, sourceScope) {
    if (workspace?.schema_version !== 1 ||
        new TextEncoder().encode(JSON.stringify(workspace)).length > MAX_BYTES) {
        throw new Error('Workspace payload is invalid.');
    }
    const id = crypto.randomUUID();
    const now = Date.now();
    await removeWorkspaces(storage, () => false, now, MAX_WORKSPACES - 1);
    await storage.set({ [workspaceKey(id)]: {
        workspace, owner, sourceScope, expiresAt: now + WORKSPACE_TTL_MS,
    } });
    return id;
}
