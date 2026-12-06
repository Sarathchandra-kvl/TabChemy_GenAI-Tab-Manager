import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removeWorkspaces, saveWorkspace, workspaceKey, WORKSPACE_TTL_MS } from '../workspace_storage.mjs';

function sessionStorage(initial = {}) {
    const records = { ...initial };
    return {
        records,
        async get() { return { ...records }; },
        async set(values) { Object.assign(records, values); },
        async remove(keys) { for (const key of [].concat(keys)) delete records[key]; },
    };
}

test('workspace handles are local UUID4 values and expire', async () => {
    const storage = sessionStorage({ preference: true });
    const id = await saveWorkspace(storage, { schema_version: 1 }, 'chat-1', 'scope-1');
    assert(workspaceKey(id));
    assert.equal(workspaceKey('http://localhost:8000/chat'), null);
    assert.equal(storage.records[workspaceKey(id)].sourceScope, 'scope-1');
    await removeWorkspaces(storage, () => false, Date.now() + WORKSPACE_TTL_MS + 1);
    assert.deepEqual(storage.records, { preference: true });
});

test('workspace retention caps records and supports scoped deletion', async () => {
    const storage = sessionStorage();
    for (let index = 0; index < 16; index++) {
        await saveWorkspace(storage, { schema_version: 1 }, 'chat-1', index % 2 ? null : 'scope-1');
    }
    assert.equal(Object.keys(storage.records).length, 12);
    await removeWorkspaces(storage, record => record.sourceScope === 'scope-1');
    assert(Object.values(storage.records).every(record => record.sourceScope === null));
    await removeWorkspaces(storage, record => record.owner === 'chat-1');
    assert.deepEqual(storage.records, {});
});
