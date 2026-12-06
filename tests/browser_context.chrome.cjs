const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const workspaceFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'workspace_fixture.json'), 'utf8'));
const fixture = String.raw`
<!doctype html><title>Design system launch notes</title>
<nav>REMOVE_NAV</nav><main>
<h1>Launch review</h1><p>Share the <strong>design system</strong> with partner teams.</p>
<p>Share the <strong>design system</strong> with partner teams.</p>
<ul><li>Review identity assets<ul><li>Check motion variants</li></ul></li></ul>
<table><tr><th>Component kit</th><td>Ready</td></tr></table>
<p>Read https://example.com/article?token=INLINE_SECRET#fragment</p>
<form><label>REMOVE_FORM_LABEL<input type=password value="REMOVE_PASSWORD"></label></form>
<p hidden>REMOVE_HIDDEN</p><p aria-hidden="true">REMOVE_ARIA</p>
<p style="display:none">REMOVE_CSS</p><p style="visibility:hidden">REMOVE_VISIBILITY</p>
<p style="opacity:0">REMOVE_OPACITY</p><div class="advertisement"><p>REMOVE_AD</p></div>
<div data-private><p>REMOVE_PRIVATE</p></div><p contenteditable>REMOVE_EDITABLE</p>
<details><summary>Draft decisions</summary><p>REMOVE_CLOSED_DETAILS</p></details>
<script>window.example = 'REMOVE_SCRIPT'</script>
</main><footer>REMOVE_FOOTER</footer>`;

const requests = [];
const server = http.createServer(async (request, response) => {
    const resource = request.url.split('?')[0];
    if (['/context-limits', '/chat', '/sessions', '/sessions/reset'].includes(resource)) {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        requests.push({ resource, method: request.method, postData: Buffer.concat(chunks).toString() });
        response.setHeader('Content-Type', 'application/json');
        response.setHeader('Access-Control-Allow-Origin', '*');
        if (resource === '/sessions/reset') {
            response.writeHead(204).end();
            return;
        }
        const bodies = {
            '/context-limits': { per_source_chars: 900, total_chars: 1600, max_sources: 50 },
            '/sessions': { session_id: randomUUID() },
            '/chat': { kind: 'chat', response: 'svg\n- **Mock reply**\\\n- \\\n- <img id="unexpected-markup"> [bad](javascript:example)' },
        };
        if (resource === '/chat' && JSON.parse(requests.at(-1).postData).intent === 'dashboard') {
            bodies['/chat'] = {
                kind: 'dashboard', action: 'open_workspace', response: 'Your workspace is ready.',
                sources: [{ id: 'source-1' }],
                workspace: {
                    ...workspaceFixture,
                    references: [{ id: 'source-1', title: '<img id="workspace-injection">Orchard fixture', url: 'https://example.com/orchard' }],
                },
            };
        }
        response.end(JSON.stringify(bodies[resource]));
        return;
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(request.url.startsWith('/chosen') ? fixture :
        '<!doctype html><title>Motion references</title><main><p>NEVER_SEND_ME</p></main>');
});

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function run() {
    const chrome = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter(Boolean)
        .map(directory => path.join(directory, 'Google', 'Chrome', 'Application', 'chrome.exe'))
        .find(file => fs.existsSync(file));
    assert(chrome, 'Install Chrome to run the Windows extension regression test.');
    const systemTemp = fs.realpathSync(os.tmpdir());
    const temporary = fs.mkdtempSync(path.join(systemTemp, 'gentab-context-'));
    const extension = path.join(temporary, 'extension');
    fs.mkdirSync(extension);
    for (const filename of [
        'manifest.json', 'background.js', 'popup.html', 'popup.css', 'popup.js',
        'browser_context.mjs', 'content_extractor.js', 'chat_format.mjs',
        'workspace.html', 'workspace.css', 'workspace.mjs', 'workspace_renderer.mjs', 'workspace_storage.mjs',
        'theme.css', 'sample_workspace.mjs', 'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png', 'icons/tabchemy.svg',
    ]) {
        const target = path.join(extension, filename);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(root, filename), target);
    }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://localhost:' + server.address().port;
    const contextScript = path.join(extension, 'browser_context.mjs');
    const contextSource = fs.readFileSync(contextScript, 'utf8');
    assert(contextSource.includes("'http://localhost:8000'"));
    fs.writeFileSync(contextScript, contextSource.replace("'http://localhost:8000'", JSON.stringify(origin)));
    const panelHtml = path.join(extension, 'popup.html');
    const panelSource = fs.readFileSync(panelHtml, 'utf8');
    assert(panelSource.includes('<script type="module"'));
    fs.writeFileSync(panelHtml, panelSource.replace('<script type="module"', '<script src="fixture-spy.js"></script><script type="module"'));
    fs.writeFileSync(path.join(extension, 'fixture-spy.js'), `
        window.gentabInjectionCount = 0;
        window.gentabOrigins = [];
        const runScript = chrome.scripting.executeScript.bind(chrome.scripting);
        chrome.scripting.executeScript = (...args) => {
            window.gentabInjectionCount++;
            return runScript(...args);
        };
        chrome.permissions.request = async ({ origins }) => {
            window.gentabOrigins = origins;
            return true;
        };
        const createTab = chrome.tabs.create.bind(chrome.tabs);
        chrome.tabs.create = async options => {
            if (window.failWorkspaceOpen && options.url.includes('/workspace.html#')) {
                window.failWorkspaceOpen = false;
                throw new Error('Simulated tab creation failure');
            }
            return createTab(options);
        };
    `);
    let child;
    try {
        child = spawn(chrome, [
            '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
            '--disable-background-networking', '--disable-component-update',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
            '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
            '--user-data-dir=' + path.join(temporary, 'profile'), 'about:blank',
        ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
        let index = 0;
        let buffer = '';
        const pending = new Map();
        child.stdio[3].on('error', () => {});
        child.stdio[4].setEncoding('utf8').on('data', chunk => {
            buffer += chunk;
            let boundary;
            while ((boundary = buffer.indexOf('\0')) !== -1) {
                const message = JSON.parse(buffer.slice(0, boundary));
                buffer = buffer.slice(boundary + 1);
                if (pending.has(message.id)) {
                    pending.get(message.id)(message);
                    pending.delete(message.id);
                }
            }
        });

        function command(method, params = {}, sessionId) {
            return new Promise((resolve, reject) => {
                const id = ++index;
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error('Timed out: ' + method));
                }, 15000);
                pending.set(id, message => {
                    clearTimeout(timer);
                    if (message.error) reject(new Error(method + ': ' + message.error.message));
                    else resolve(message.result);
                });
                child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
            });
        }

        async function evaluate(session, expression) {
            const value = await command('Runtime.evaluate', {
                expression, awaitPromise: true, returnByValue: true,
            }, session);
            assert(!value.exceptionDetails, value.exceptionDetails?.exception?.description);
            return value.result.value;
        }

        async function until(check, message) {
            try {
                for (let trial = 0; trial < 80; trial++) {
                    if (await check()) return;
                    await delay(100);
                }
            } catch (error) {
                throw new Error(message, { cause: error });
            }
            assert.fail(message);
        }

        async function screenshot(session, filename, width, height) {
            if (!process.env.TABCHEMY_SCREENSHOT_DIR) return;
            await command('Emulation.setDeviceMetricsOverride', {
                width, height, deviceScaleFactor: 1, mobile: false,
            }, session);
            const view = await command('Page.captureScreenshot', { format: 'png' }, session);
            fs.writeFileSync(path.join(process.env.TABCHEMY_SCREENSHOT_DIR, filename), Buffer.from(view.data, 'base64'));
        }

        const { id } = await command('Extensions.loadUnpacked', { path: extension });
        await command('Target.createTarget', { url: origin + '/chosen?token=URL_SECRET#anchor' });
        await command('Target.createTarget', { url: origin + '/other' });
        await command('Target.createTarget', { url: 'chrome://version/' });
        await until(async () => {
            const { targetInfos } = await command('Target.getTargets');
            return targetInfos.some(tab => tab.title === 'Design system launch notes') &&
                targetInfos.some(tab => tab.title === 'Motion references');
        }, 'Synthetic source tabs did not load.');
        const { targetId } = await command('Target.createTarget', { url: 'chrome-extension://' + id + '/popup.html' });
        const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
        const page = expression => evaluate(sessionId, expression);
        await until(() => page('document.querySelector("#source-list")?.textContent.includes("Design system launch notes")'),
            'The tab picker did not initialize.');
        assert.equal(await page('document.title'), 'Tabchemy');
        assert.equal(requests.length, 0);
        assert.equal(await page('window.gentabInjectionCount'), 0);
        assert.equal(await page('document.querySelector("#source-count").textContent'), '0 selected');
        assert(await page('[...document.querySelectorAll(".source-row input")].some(input => input.disabled)'));
        await page('document.querySelector("#sample-link").click()');
        let sampleTarget;
        await until(async () => {
            const { targetInfos } = await command('Target.getTargets');
            sampleTarget = targetInfos.find(tab => tab.url.endsWith('/workspace.html#sample'));
            return Boolean(sampleTarget);
        }, 'The built-in sample did not open.');
        const sampleSession = (await command('Target.attachToTarget', {
            targetId: sampleTarget.targetId, flatten: true,
        })).sessionId;
        const sample = expression => evaluate(sampleSession, expression);
        await until(() => sample('document.querySelector("#workspace-title")?.textContent === "Studio launch brief"'),
            'The sample workspace did not render.');
        assert.equal(requests.length, 0);
        assert(await sample('!document.querySelector("#sample-badge").hidden && document.querySelector("#delete-workspace").hidden'));
        await screenshot(sampleSession, 'tabchemy-workspace.png', 1260, 1030);
        await command('Target.closeTarget', { targetId: sampleTarget.targetId });
        await page('document.querySelector("#source-select-all").click()');
        assert.equal(await page('document.querySelector("#source-count").textContent'), '2 selected');
        await page('document.querySelector("#source-select-all").click()');
        await page(`[...document.querySelectorAll('.source-row')].find(row =>
            row.textContent.includes('Design system launch notes')).querySelector('input').click()`);
        await page('document.querySelector("#user-input").value = "Summarize this fixture"; document.querySelector("#send-btn").click()');
        assert.equal(requests.length, 0);
        await page('document.querySelector("#new-chat-btn").click()');
        await page(`[...document.querySelectorAll('.source-row')].find(row =>
            row.textContent.includes('Design system launch notes')).querySelector('input').click()`);
        await page('document.querySelector("#user-input").value = "Summarize the launch notes"');
        await page('document.querySelector("#source-preview-button").click()');
        await until(() => page('document.querySelector("#source-preview pre")?.textContent.includes("Launch review")'),
            'The selected page was not extracted.');
        const preview = await page('document.querySelector("#source-preview pre").textContent');
        assert.match(preview, /# Launch review/);
        assert.match(preview, /- Review identity assets/);
        assert.match(preview, /- Check motion variants/);
        assert.match(preview, /Component kit \| Ready/);
        assert.equal(preview.match(/Share the design system/g).length, 1);
        assert.doesNotMatch(preview, /REMOVE_|NEVER_SEND_ME|INLINE_SECRET/);
        assert.deepEqual(await page('window.gentabOrigins'), ['http://localhost/*']);
        assert.equal(await page('window.gentabInjectionCount'), 1);
        assert.deepEqual(requests.map(request => request.method), ['GET']);
        await page('document.querySelector("#source-preview details").open = true');
        await page('document.querySelector(".panel-content").scrollTop = 0');
        await screenshot(sessionId, 'tabchemy-panel.png', 448, 880);
        await page('document.querySelector("#send-btn").click()');
        const chats = () => requests.filter(request => request.resource === '/chat');
        await until(() => chats().length === 1, 'No chat request was sent.');
        const payload = JSON.parse(chats()[0].postData);
        assert.equal(payload.sources.length, 1);
        assert.equal(payload.sources[0].title, 'Design system launch notes');
        assert.equal(payload.sources[0].url, origin + '/chosen');
        assert.equal(payload.sources[0].content, preview);
        assert.equal(payload.sources[0].id, 'source-1');
        assert(payload.session_id && payload.source_scope);
        assert.doesNotMatch(JSON.stringify(payload), /URL_SECRET|Motion references|NEVER_SEND_ME/);
        await until(() => page('document.querySelector("#chat-container").textContent.includes("Mock reply")'),
            'The synthetic chat reply did not render.');
        assert(await page('!document.querySelector("#unexpected-markup, a[href^=javascript]")'));
        assert.equal(await page('document.querySelectorAll(".message-row.agent li").length'), 2);
        assert.equal(await page('document.querySelector(".message-row.agent strong").textContent'), 'Mock reply');
        assert(await page('!document.querySelector(".message-row.agent .bubble").textContent.includes("svg")'));
        await page('document.querySelector("#source-select-all").click()');
        await page('document.querySelector("#user-input").value = "Summarize the new selection"; document.querySelector("#send-btn").click()');
        assert.equal(chats().length, 1);
        await page('document.querySelector("#source-select-all").click(); document.querySelector("#send-btn").click()');
        await until(() => chats().length === 2, 'Chat with zero selected sources did not send.');
        const followUp = JSON.parse(chats()[1].postData);
        assert.deepEqual(followUp.sources, []);
        assert.equal(followUp.source_scope, null);
        assert.equal(followUp.session_id, payload.session_id);
        await page('document.querySelector("#new-chat-btn").click()');
        await until(() => requests.some(request => request.resource === '/sessions/reset'), 'Old session was not reset.');
        assert.equal(JSON.parse(requests.find(request => request.resource === '/sessions/reset').postData).session_id, payload.session_id);
        assert.equal(await page('document.querySelectorAll(".message-row").length'), 0);
        await page('document.querySelector("#user-input").value = "Hello"; document.querySelector("#send-btn").click()');
        await until(() => chats().length === 3, 'The new conversation did not send.');
        assert.notEqual(JSON.parse(chats()[2].postData).session_id, payload.session_id);
        await until(() => page('!document.querySelector("#send-btn").disabled'), 'The greeting did not finish.');
        await page(`[...document.querySelectorAll('.source-row')].find(row =>
            row.textContent.includes('Design system launch notes')).querySelector('input').click()`);
        await page('document.querySelector("#source-preview-button").click()');
        await until(() => page('Boolean(document.querySelector("#source-preview pre"))'), 'The workspace source was not previewed.');
        await page(`
            document.querySelector('#intent-select').value = 'dashboard';
            document.querySelector('#user-input').value = 'Make an orchard workspace';
            document.querySelector('#send-btn').click();
        `);
        let workspaceTarget;
        await until(async () => {
            const { targetInfos } = await command('Target.getTargets');
            workspaceTarget = targetInfos.find(tab => tab.url.startsWith('chrome-extension://' + id + '/workspace.html#'));
            return Boolean(workspaceTarget);
        }, 'The workspace viewer did not open.');
        const workspaceSession = (await command('Target.attachToTarget', {
            targetId: workspaceTarget.targetId, flatten: true,
        })).sessionId;
        const view = expression => evaluate(workspaceSession, expression);
        await until(() => view('document.querySelector("h1").textContent === "Orchard field notes"'), 'Workspace failed to render.');
        const openButton = '[...document.querySelectorAll(".bubble button")].at(-1)';
        const openStatus = expression => page(`${openButton}?.previousElementSibling.textContent.${expression}`);
        await until(() => openStatus('includes("opened in a new tab")'), 'The panel did not confirm tab creation.');
        assert.equal(await view('document.querySelectorAll("[data-component-id]").length'), 12);
        assert.equal(await view('document.querySelectorAll("svg[aria-hidden=true]").length'), 3);
        assert(await view('!document.querySelector("#workspace-injection")'));
        assert.equal(await view('document.querySelector(".source-links a").rel'), 'noopener noreferrer');
        assert.equal(await view('document.querySelector(".source-links a").hostname'), 'example.com');
        await view(`document.querySelector('[aria-label="Sort by Crates"]').click()`);
        assert.equal(await view('document.querySelector("[data-component-id=fruit-inventory] tbody tr").firstChild.textContent'), 'Plums');
        await view(`
            const filter = document.querySelector('input[type=search]');
            filter.value = 'pear';
            filter.dispatchEvent(new Event('input'));
        `);
        assert.equal(await view('document.querySelectorAll("[data-component-id=fruit-inventory] tbody tr").length'), 1);
        await view('document.querySelector(".checklist input").click(); document.querySelector(".accordion summary").click()');
        assert(await view('document.querySelector(".checklist input").checked && document.querySelector(".accordion").open'));
        assert(await view(`fetch(${JSON.stringify(origin + '/context-limits')}).then(() => false, () => true)`));
        await command('Emulation.setDeviceMetricsOverride', {
            width: 390, height: 800, deviceScaleFactor: 1, mobile: false,
        }, workspaceSession);
        assert.equal(await view('getComputedStyle(document.querySelector(".workspace-grid")).gridTemplateColumns.split(" ").length'), 1);
        await view('document.querySelector("#delete-workspace").click()');
        await until(() => view('!document.querySelector("#workspace-components").children.length'), 'Deleted workspace remained visible.');
        await command('Target.closeTarget', { targetId: workspaceTarget.targetId });
        await page(`${openButton}.click()`);
        await until(() => openStatus('includes("no longer available")'), 'The panel did not report a deleted workspace.');
        await page(`
            window.failWorkspaceOpen = true;
            document.querySelector('#intent-select').value = 'dashboard';
            document.querySelector('#user-input').value = 'Make another orchard workspace';
            document.querySelector('#send-btn').click();
        `);
        await until(() => openStatus('includes("Could not open the workspace in Chrome")'),
            'The panel reported success or hid the Chrome error.');
        assert.equal(await page(`${openButton}.textContent`), 'Open workspace');
        const chatCount = chats().length;
        await page(`${openButton}.click()`);
        await until(() => openStatus('includes("opened in a new tab")'), 'Retry did not open the saved workspace.');
        let reopened;
        await until(async () => {
            const { targetInfos } = await command('Target.getTargets');
            reopened = targetInfos.find(tab => tab.url.startsWith('chrome-extension://' + id + '/workspace.html#'));
            return Boolean(reopened);
        }, 'The retry viewer did not open.');
        const retrySession = (await command('Target.attachToTarget', { targetId: reopened.targetId, flatten: true })).sessionId;
        await until(() => evaluate(retrySession, 'document.querySelector("h1").textContent === "Orchard field notes"'),
            'The retry viewer did not render the saved workspace.');
        await command('Target.closeTarget', { targetId: reopened.targetId });
        await page(`${openButton}.click()`);
        await until(async () => {
            const { targetInfos } = await command('Target.getTargets');
            return targetInfos.some(tab => tab.url === reopened.url && tab.targetId !== reopened.targetId);
        }, 'The button did not reopen the same workspace after the viewer closed.');
        assert.equal(chats().length, chatCount);
        console.log('PASS: credential-free sample, browser context and session regressions, and workspace rendering, automatic opening, error, retry, reopening and deletion.');
        await Promise.race([command('Browser.close').catch(() => {}), delay(750)]);
    } finally {
        if (child && child.exitCode === null) child.kill();
        if (child) {
            for (const stream of child.stdio) stream?.destroy();
            child.unref();
        }
        server.close();
        const resolved = fs.realpathSync(temporary);
        if (path.dirname(resolved) === systemTemp && path.basename(resolved).startsWith('gentab-context-')) {
            await delay(500);
            try { fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5 }); }
            catch (error) { console.warn('Could not remove the temporary Chrome profile:', error.code); }
        }
    }
}

run().catch(error => {
    server.close();
    console.error(error);
    process.exitCode = 1;
});
