#!/usr/bin/env node
'use strict';

/**
 * Automated End-to-End Social PNG Export Test (all 14 Social Media templates)
 * Uses Node.js built-ins + local Chrome/Edge headless over DevTools Protocol (CDP).
 * Fails with exit code 1 if ANY of the 14 Social templates fails to download a valid 1440x1440 PNG.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const EXPECTED_SOCIAL_IDS = [
    'sm-carousel-cover',
    'sm-3step-guide',
    'sm-before-after',
    'sm-flash-sale',
    'sm-product-launch',
    'sm-webinar-promo',
    'sm-editorial-quote',
    'sm-client-review',
    'sm-we-are-hiring',
    'sm-podcast-episode',
    'sm-myth-fact',
    'sm-giveaway',
    'sm-stat-spotlight',
    'sm-team-welcome'
];

function findBrowserBinary() {
    const candidates = [
        process.env.CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    ].filter(Boolean);
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function startStaticServer() {
    const MIME = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.ico': 'image/x-icon'
    };
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
            let full = path.join(ROOT, rel);
            if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
                if (fs.existsSync(full + '.html')) full = full + '.html';
            }
            if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
                res.writeHead(404);
                res.end('Not found');
                return;
            }
            const ext = path.extname(full).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            fs.createReadStream(full).pipe(res);
        });
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, port: server.address().port });
        });
    });
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.json();
}

function parsePngDimensions(filePath) {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 24) throw new Error('File too small to be PNG');
    const sig = buf.subarray(0, 8);
    const expectedSig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    if (!sig.equals(expectedSig)) throw new Error('Invalid PNG signature');
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return { size: buf.length, width, height };
}

async function createCdpClient(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    const consoleErrors = [];

    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
        } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
            const text = (msg.params.args || []).map(a => a.value || a.description || '').join(' ');
            consoleErrors.push(text);
        } else if (msg.method === 'Runtime.exceptionThrown') {
            const ex = msg.params && msg.params.exceptionDetails;
            consoleErrors.push(ex ? (ex.text || JSON.stringify(ex)) : 'Unhandled page exception');
        }
    });

    function send(method, params = {}) {
        return new Promise((resolve, reject) => {
            const id = nextId++;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params }));
        });
    }

    async function evaluate(expression) {
        const res = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.text || 'Evaluation error');
        }
        return res.result ? res.result.value : undefined;
    }

    return { ws, send, evaluate, consoleErrors };
}

async function waitForFile(dir, prefix, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const files = fs.readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith('.png') && !f.endsWith('.crdownload'));
        if (files.length > 0) {
            const full = path.join(dir, files[0]);
            const st = fs.statSync(full);
            if (st.size > 1000) return full;
        }
        await sleep(150);
    }
    return null;
}

async function main() {
    const browserBin = findBrowserBinary();
    if (!browserBin) {
        console.error('FAIL: No Chrome/Edge binary found to run Social PNG export test.');
        process.exit(1);
    }
    if (typeof WebSocket === 'undefined') {
        console.error('FAIL: Node.js 22+ with global WebSocket is required.');
        process.exit(1);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jetpap-social-png-'));
    const dlDir = path.join(tmpDir, 'downloads');
    const profileDir = path.join(tmpDir, 'profile');
    fs.mkdirSync(dlDir, { recursive: true });
    fs.mkdirSync(profileDir, { recursive: true });

    const { server, port } = await startStaticServer();
    const debugPort = 9333 + Math.floor(Math.random() * 500);
    const chrome = spawn(browserBin, [
        '--headless=new',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--window-size=1440,1080',
        'about:blank'
    ], { stdio: 'ignore' });

    let cdp = null;
    let failed = 0;

    try {
        // Wait for CDP endpoint
        let target = null;
        for (let i = 0; i < 40; i++) {
            try {
                const list = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
                target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
                if (target) break;
            } catch (_) {}
            await sleep(250);
        }
        if (!target) throw new Error('Timed out waiting for headless browser CDP target');

        cdp = await createCdpClient(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Browser.setDownloadBehavior', {
            behavior: 'allow',
            downloadPath: dlDir,
            eventsEnabled: true
        });

        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/social-media` });
        // Wait for gallery cards and html2canvas to be ready
        for (let i = 0; i < 60; i++) {
            const ready = await cdp.evaluate(`Boolean(document.querySelectorAll('.tpl-showcase-card').length === 14 && typeof window.html2canvas === 'function')`);
            if (ready) break;
            await sleep(250);
        }

        const cardsInfo = await cdp.evaluate(`
            Array.from(document.querySelectorAll('.tpl-showcase-card')).map((el, idx) => ({
                idx,
                name: (el.querySelector('h2') || {}).textContent || ''
            }))
        `);
        if (!Array.isArray(cardsInfo) || cardsInfo.length !== 14) {
            throw new Error(`Expected 14 Social cards, found ${cardsInfo ? cardsInfo.length : 0}`);
        }

        console.log(`\nRunning automated 1440x1440 PNG export test across all ${cardsInfo.length} Social templates:\n`);

        for (const card of cardsInfo) {
            // Clear downloads folder before each export
            for (const f of fs.readdirSync(dlDir)) fs.unlinkSync(path.join(dlDir, f));
            const errStart = cdp.consoleErrors.length;

            await cdp.evaluate(`document.querySelectorAll('.tpl-showcase-card')[${card.idx}].click()`);
            await sleep(200);
            await cdp.evaluate(`document.getElementById('studio-png-btn').click()`);

            const downloaded = await waitForFile(dlDir, 'Jetpap_sm-', 15000);
            const toastState = await cdp.evaluate(`({
                text: (document.getElementById('toast-msg') || {}).textContent || '',
                isError: document.getElementById('toast').classList.contains('error')
            })`);
            await cdp.evaluate(`document.getElementById('studio-close-btn').click()`);
            await sleep(120);

            const newErrors = cdp.consoleErrors.slice(errStart);
            if (!downloaded || toastState.isError || newErrors.length > 0) {
                failed++;
                console.error(`  FAIL  [${card.idx + 1}/14] ${card.name} — file=${downloaded || 'NONE'} toast="${toastState.text}" errors=${JSON.stringify(newErrors)}`);
                continue;
            }

            try {
                const info = parsePngDimensions(downloaded);
                if (info.width !== 1440 || info.height !== 1440) {
                    failed++;
                    console.error(`  FAIL  [${card.idx + 1}/14] ${card.name} — expected 1440x1440, got ${info.width}x${info.height}`);
                } else {
                    console.log(`  PASS  [${card.idx + 1}/14] ${card.name.padEnd(32)} ${path.basename(downloaded)} (${info.width}x${info.height}, ${(info.size / 1024).toFixed(1)} KB)`);
                }
            } catch (parseErr) {
                failed++;
                console.error(`  FAIL  [${card.idx + 1}/14] ${card.name} — ${parseErr.message}`);
            }
        }

        console.log(`\nSocial PNG E2E Summary: ${cardsInfo.length - failed}/${cardsInfo.length} passed, ${failed} failed.`);
    } finally {
        if (cdp && cdp.ws) { try { cdp.ws.close(); } catch (_) {} }
        try { chrome.kill(); } catch (_) {}
        try { server.close(); } catch (_) {}
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }

    if (failed > 0) process.exit(1);
}

main().catch(err => {
    console.error('FATAL:', err);
    process.exit(1);
});
