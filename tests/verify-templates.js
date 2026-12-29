#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const KIT_FILES = [
    'resume-cv.html',
    'business-invoices.html',
    'planners-printables.html',
    'invitations-cards.html',
    'social-media.html',
    'flyers-posters.html',
    'menus-pricelists.html',
    'media-kits-cards.html',
    'animated-stickers.html'
];

let failures = 0;
let checks = 0;

function pass(msg) {
    checks++;
    console.log(`  PASS  ${msg}`);
}

function fail(msg) {
    checks++;
    failures++;
    console.error(`  FAIL  ${msg}`);
}

function assertEq(actual, expected, label) {
    if (actual === expected) pass(`${label} (${actual})`);
    else fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function assertNear(actual, expected, label) {
    if (Math.abs(actual - expected) < 0.005) pass(`${label} (${actual.toFixed(2)})`);
    else fail(`${label}: expected ${expected.toFixed(2)}, got ${actual.toFixed(2)}`);
}

function stripTags(html) {
    return String(html || '')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&pound;/g, '£')
        .replace(/&euro;/g, '€')
        .replace(/&nbsp;/g, ' ')
        .replace(/&mdash;/g, '—')
        .replace(/&bull;/g, '•')
        .trim();
}

function parseMoney(str) {
    const cleaned = stripTags(str).replace(/[^0-9.\-]/g, '');
    const v = parseFloat(cleaned);
    return Number.isFinite(v) ? v : 0;
}

function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function extractTemplates(htmlSrc) {
    const list = [];
    const re = /\{\s*id:\s*'([^']+)',\s*name:\s*'([^']+)'[\s\S]*?html:\s*`([\s\S]*?)`\s*\}/g;
    let m;
    while ((m = re.exec(htmlSrc)) !== null) {
        list.push({ id: m[1], name: m[2], html: m[3] });
    }
    return list;
}

function checkBusinessInvoices(srcOverride) {
    console.log('\n[1/4] Business & Invoices Initial Math Verification');
    const src = srcOverride || fs.readFileSync(path.join(ROOT, 'business-invoices.html'), 'utf8');
    const templates = extractTemplates(src);
    assertEq(templates.length, 9, 'business-invoices template count');

    let calcCount = 0;
    for (const tpl of templates) {
        if (!tpl.html.includes('data-calc-table="true"')) {
            pass(`${tpl.id} (${tpl.name}): no summed calc-table (standalone pricing tiers)`);
            continue;
        }
        calcCount++;
        const rowRe = /<tr>([\s\S]*?)<\/tr>/g;
        let rm;
        let subtotal = 0;
        let rowIdx = 0;
        while ((rm = rowRe.exec(tpl.html)) !== null) {
            const rowHtml = rm[1];
            const qm = rowHtml.match(/data-col="qty"[^>]*>([\s\S]*?)<\/td>/);
            const rtm = rowHtml.match(/data-col="rate"[^>]*>([\s\S]*?)<\/td>/);
            const am = rowHtml.match(/data-col="amount"[^>]*>([\s\S]*?)<\/td>/);
            if (!qm || !rtm) continue;
            rowIdx++;
            const qty = parseMoney(qm[1]);
            const rate = parseMoney(rtm[1]);
            const expectedLine = round2(qty * rate);
            subtotal = round2(subtotal + expectedLine);
            if (am) {
                const shownLine = parseMoney(am[1]);
                assertNear(shownLine, expectedLine, `${tpl.id} row #${rowIdx} (${qty} x ${rate})`);
            }
        }
        if (rowIdx === 0) fail(`${tpl.id} has data-calc-table="true" but 0 parsed rows`);

        const getSum = (attr) => {
            const m = tpl.html.match(new RegExp(`data-sum="${attr}"[^>]*>([\\s\\S]*?)<\\/`));
            return m ? parseMoney(m[1]) : null;
        };

        const taxPct = getSum('tax-pct') || 0;
        const expectedTax = round2(subtotal * (taxPct / 100));
        const expectedTotal = round2(subtotal + expectedTax);

        const shownSub = getSum('subtotal');
        const shownTax = getSum('tax');
        const shownTot = getSum('total');

        if (shownSub !== null) assertNear(shownSub, subtotal, `${tpl.id} (${tpl.name}) Subtotal`);
        if (shownTax !== null) assertNear(shownTax, expectedTax, `${tpl.id} (${tpl.name}) Tax (${taxPct}%)`);
        if (shownTot !== null) assertNear(shownTot, expectedTotal, `${tpl.id} (${tpl.name}) Total`);

        if (tpl.id === 'inv-saas') {
            assertNear(shownSub, 6050.00, 'Clean SaaS Invoice P0-2 Subtotal === $6,050.00');
            assertNear(shownTax, 484.00, 'Clean SaaS Invoice P0-2 Tax === $484.00');
            assertNear(shownTot, 6534.00, 'Clean SaaS Invoice P0-2 Total Due === $6,534.00');
        }
    }
    assertEq(calcCount, 8, 'business-invoices calc-table template count');
}

function checkPlannersMoney() {
    console.log('\n[2/4] Planners & Printables Financial Verification');
    const src = fs.readFileSync(path.join(ROOT, 'planners-printables.html'), 'utf8');
    const templates = extractTemplates(src);
    assertEq(templates.length, 9, 'planners-printables template count');

    const budget = templates.find(t => t.id === 'track-monthly-budget');
    if (!budget) {
        fail('track-monthly-budget template missing');
    } else {
        const incomes = [...budget.html.matchAll(/data-bud-type="income"[^>]*>([\s\S]*?)<\/td>/g)].map(m => parseMoney(m[1]));
        const expenses = [...budget.html.matchAll(/data-bud-type="expense"[^>]*>([\s\S]*?)<\/td>/g)].map(m => parseMoney(m[1]));
        const sumInc = round2(incomes.reduce((a, b) => a + b, 0));
        const sumExp = round2(expenses.reduce((a, b) => a + b, 0));
        const net = round2(sumInc - sumExp);
        const expectedRate = sumInc > 0 ? ((net / sumInc) * 100).toFixed(1) + '% Saved' : '0.0% Saved';

        const getBud = (attr, val) => {
            const m = budget.html.match(new RegExp(`${attr}="${val}"[^>]*>([\\s\\S]*?)<\\/`));
            return m ? stripTags(m[1]) : null;
        };

        assertNear(parseMoney(getBud('data-bud-sum', 'income')), sumInc, 'Monthly Budget KPI Total Income');
        assertNear(parseMoney(getBud('data-bud-sub', 'income')), sumInc, 'Monthly Budget Table Total Income');
        assertNear(parseMoney(getBud('data-bud-sum', 'expense')), sumExp, 'Monthly Budget KPI Total Expenses');
        assertNear(parseMoney(getBud('data-bud-sub', 'expense')), sumExp, 'Monthly Budget Table Total Expenses');
        assertNear(parseMoney(getBud('data-bud-sum', 'net')), net, 'Monthly Budget Net Savings');
        assertEq(getBud('data-bud-rate', 'true'), expectedRate, 'Monthly Budget Savings Rate');

        // Also check Savings Allocation checklist items sum to net savings
        const allocAmounts = [...budget.html.matchAll(/class="pl-check-text"[^>]*>[^<]*\$([0-9,]+(?:\.[0-9]{2})?)/g)].map(m => parseMoney(m[1]));
        const sumAlloc = round2(allocAmounts.reduce((a, b) => a + b, 0));
        assertNear(sumAlloc, net, 'Monthly Budget Savings Allocation items sum === Net Savings');
    }

    const savings = templates.find(t => t.id === 'track-savings-goal');
    if (!savings) {
        fail('track-savings-goal template missing');
    } else {
        const filledMatch = src.match(/const filled = i <= (\d+)/);
        const filledBlocks = filledMatch ? parseInt(filledMatch[1], 10) : -1;
        const shownCount = parseInt(stripTags((savings.html.match(/data-sav-count="true"[^>]*>([\s\S]*?)<\//) || [])[1]), 10);
        const shownPct = stripTags((savings.html.match(/data-sav-pct="true"[^>]*>([\s\S]*?)<\//) || [])[1]);
        assertEq(shownCount, filledBlocks, 'Savings Tracker initial filled block count');
        assertEq(shownPct, `${Math.round((filledBlocks / 20) * 100)}%`, 'Savings Tracker initial completion %');

        const depRows = [...savings.html.matchAll(/data-sav-deposit="true"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*data-sav-balance="true"[^>]*>([\s\S]*?)<\/td>/g)];
        if (depRows.length === 0) {
            fail('Savings Tracker deposit rows not tagged with data-sav-deposit / data-sav-balance');
        } else {
            let running = 0;
            depRows.forEach((m, idx) => {
                const dep = parseMoney(m[1]);
                const shownBal = parseMoney(m[2]);
                running = round2(running + dep);
                assertNear(shownBal, running, `Savings Tracker deposit log row #${idx + 1} running balance`);
            });
        }
    }
}

function checkExportSafetyAndSyntax() {
    console.log('\n[3/4] All 9 Kits JS Syntax, Export Error Handling (Rule #4) & html2canvas CSS Guard');
    for (const file of KIT_FILES) {
        const src = fs.readFileSync(path.join(ROOT, file), 'utf8');

        // Check JS syntax of every inline <script> block
        const scripts = [...src.matchAll(/<script>([\s\S]*?)<\/script>/g)];
        if (scripts.length === 0) {
            fail(`${file}: no inline script found`);
        } else {
            scripts.forEach((m, idx) => {
                try {
                    new Function(m[1]);
                    pass(`${file} inline script[${idx}] syntax OK`);
                } catch (err) {
                    fail(`${file} inline script[${idx}] syntax error: ${err.message}`);
                }
            });
        }

        // Check Rule #4 error logging and error toast class
        assertEq(src.includes('[Jetpap Export Error]'), true, `${file} logs structured [Jetpap Export Error]`);
        assertEq(src.includes('.toast.error'), true, `${file} styles red error toast (.toast.error)`);

        // Check html2canvas-breaking CSS functions absent in all html2canvas kits
        if (src.includes('html2canvas')) {
            assertEq(/color-mix\s*\(/i.test(src), false, `${file} contains zero color-mix() calls`);
            assertEq(/repeating-conic-gradient\s*\(/i.test(src), false, `${file} contains zero repeating-conic-gradient() calls`);
        }
    }
}

function selfTestRegressionGuard() {
    console.log('\n[4/4] Self-Test: Confirm Mismatch ($7,800) Triggers Failure');
    const origSrc = fs.readFileSync(path.join(ROOT, 'business-invoices.html'), 'utf8');
    const brokenSrc = origSrc.replace('data-sum="subtotal">$6,050.00<', 'data-sum="subtotal">$7,800.00<');
    const prevFailures = failures;
    const origErr = console.error;
    const origLog = console.log;
    let caughtMismatch = false;
    console.error = (msg) => { if (String(msg).includes('inv-saas')) caughtMismatch = true; };
    console.log = () => {};
    checkBusinessInvoices(brokenSrc);
    const deltaFail = failures - prevFailures;
    failures = prevFailures;
    console.error = origErr;
    console.log = origLog;
    if (caughtMismatch && deltaFail > 0) {
        pass(`Self-test confirmed synthetic $7,800 mismatch triggers ${deltaFail} failure(s)`);
    } else {
        fail('Self-test did NOT catch synthetic $7,800 mismatch!');
    }
}

checkBusinessInvoices();
checkPlannersMoney();
checkExportSafetyAndSyntax();
selfTestRegressionGuard();

console.log(`\nSummary: ${checks} checks run, ${failures} failed.`);
if (failures > 0) process.exit(1);
