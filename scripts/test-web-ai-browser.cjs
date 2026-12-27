const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.WANZI_PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const origin = process.env.WANZI_AI_BROWSER_ORIGIN || 'http://127.0.0.1:4173';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error('只允许本机独立验收站点。');
const artifacts = path.join(root, 'artifacts', 'ai-browser');
fs.mkdirSync(artifacts, { recursive: true });
const owner = '11111111-1111-4111-8111-111111111111';
const conversation = '22222222-2222-4222-8222-222222222222';
const identifier = '33333333-3333-4333-8333-333333333333';
const report = { boundary: '真实 Chromium 与生产构建；登录、同步、AI API 和模型均使用虚构替身，不调用外部模型', checks: [], layouts: [], pageErrors: [] };

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push(error.message));
    let turns = [];
    let conversations = [];
    let available = true;
    let submitted = 0;
    const quota = { month: '2026-12', limit: 1000000, used: 0, reserved: 0, pending: 0, available: 1000000, resetsAt: '2027-01-01T00:00:00+08:00', activeTurn: null };
    await page.route('**/wanzi-api/**', async route => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname.replace('/wanzi-api/v1', '');
      const method = request.method();
      const json = async payload => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
      if (pathname === '/web/session') return json({ userId: owner, csrfToken: 'offline-csrf', expiresAt: '2099-01-01T00:00:00Z' });
      if (pathname === '/sync/pull') return json({ entries: [], cursor: 0, hasMore: false });
      if (pathname === '/web/ai/config') return json({ available, blocked: false, textOnly: true });
      if (pathname === '/web/ai/quota') return json(quota);
      if (pathname === '/web/ai/conversations' && method === 'GET') return json({ conversations, hasMore: false });
      if (pathname === '/web/ai/conversations' && method === 'POST') {
        conversations = [{ id: conversation, title: '虚构测试对话', updatedAt: '2026-12-25T00:00:00Z' }];
        return json(conversations[0]);
      }
      if (pathname === '/web/ai/conversations/' + conversation && method === 'DELETE') { turns = []; conversations = []; return route.fulfill({ status: 204 }); }
      if (pathname === '/web/ai/conversations/' + conversation) return json({ turns, hasMore: false });
      if (pathname.endsWith('/turns') && method === 'POST') {
        submitted += 1;
        const body = request.postDataJSON();
        assert.equal(request.headers()['x-wanzi-user'], owner);
        assert.equal(request.headers()['x-wanzi-csrf'], 'offline-csrf');
        assert.deepEqual(Object.keys(body).sort(), ['question', 'requestId']);
        turns = [{ id: identifier, conversation_id: conversation, question: body.question, answer: '', state: 'running', stage: '查找相关记录', sources: [], filters: { type: 'all', startDate: null, endDate: null }, used: 0, version: 1, errorCode: '', coverage: {}, createdAt: '2026-12-25T00:00:00Z' }];
        return json(turns[0]);
      }
      if (pathname.endsWith('/events')) {
        await new Promise(resolve => setTimeout(resolve, 300));
        const complete = { ...turns[0], state: 'completed', stage: '回答完成', answer: '这是依据虚构记录生成的测试回答。[来源1]\n' + '用于检查长文字、换行和来源展示。'.repeat(10), version: 2, used: 240, sources: [{ id: 'diary:2026-12-23', type: 'diary', date: '2026-12-23', title: '虚构旅行', revision: 1, status: 'current' }], coverage: { total: 1, read: 1, imageOnly: 0, complete: true } };
        turns = [complete]; quota.used = 240; quota.available -= 240;
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'id: 2\nevent: snapshot\ndata: ' + JSON.stringify(complete) + '\n\n' });
      }
      if (pathname === '/web/ai/turns/' + identifier) return json(turns[0]);
      if (pathname.startsWith('/web/ai/sources/')) return json({ entry: { id: 'diary:2026-12-23', date: '2026-12-23', title: '虚构旅行', content: '这是一条专用于本地验收的虚构日记。', type: 'diary', revision: 1 } });
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"message":"unexpected fixture path"}}' });
    });
    await page.goto(origin + '/assistant');
    await page.getByRole('heading', { name: '最近，你想回顾些什么？' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '同意并开启', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '关闭 AI 授权', exact: true }).count(), 0);
    assert.equal(await page.locator('.ai-consent, .ai-filters, input[type="date"], select').count(), 0);
    assert.equal(submitted, 0);
    await page.screenshot({ path: path.join(artifacts, 'assistant-default-empty.png'), fullPage: true });
    await page.getByLabel('向日记助手提问').fill('请总结本月的虚构旅行');
    await page.getByRole('button', { name: '发送问题', exact: true }).click();
    await page.getByText(/已确认 240 token/).waitFor();
    assert.equal(submitted, 1);
    report.checks.push('默认可用，无授权卡片或筛选栏；打开页面不生成，直接提问后只收到一次生成请求');
    await page.getByRole('button', { name: /\[来源1\]/ }).click();
    await page.getByRole('dialog').getByText('这是一条专用于本地验收的虚构日记。').waitFor();
    await page.getByRole('button', { name: '关闭原文', exact: true }).click();
    report.checks.push('来源只读预览及关闭后回到原会话');
    await page.getByLabel('向日记助手提问').fill('尚未发送的虚构问题');
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    assert.equal(await page.getByLabel('向日记助手提问').inputValue(), '尚未发送的虚构问题');
    await page.getByLabel('向日记助手提问').fill('');
    report.checks.push('取消离开时保留未发送问题');
    await page.reload();
    await page.getByText(/已确认 240 token/).waitFor();
    assert.equal(submitted, 1);
    report.checks.push('刷新保留会话及回答，不再次生成');
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 375, height: 812 }, { width: 390, height: 844 }, { width: 430, height: 740 }, { width: 375, height: 600 }]) {
      await page.setViewportSize(viewport);
      const geometry = await page.evaluate(() => {
        const input = document.querySelector('#ai-question').getBoundingClientRect();
        const send = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '发送问题').getBoundingClientRect();
        return { width: innerWidth, documentWidth: document.documentElement.scrollWidth, input: { left: input.left, right: input.right, bottom: input.bottom }, send: { left: send.left, right: send.right, bottom: send.bottom } };
      });
      assert.ok(geometry.documentWidth <= viewport.width + 1, JSON.stringify(geometry));
      assert.ok(geometry.input.left >= 0 && geometry.input.right <= viewport.width + 1, JSON.stringify(geometry));
      assert.ok(geometry.send.right <= viewport.width + 1, JSON.stringify(geometry));
      assert.ok(geometry.send.bottom <= viewport.height + 1, JSON.stringify(geometry));
      await page.screenshot({ path: path.join(artifacts, 'assistant-' + viewport.width + 'x' + viewport.height + '.png'), fullPage: true });
      report.layouts.push({ viewport, geometry });
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: path.join(artifacts, 'assistant-dark.png'), fullPage: true });
    await page.getByRole('button', { name: '☰ 聊天记录', exact: true }).click();
    await page.getByRole('button', { name: '删除当前对话', exact: true }).click();
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.getByRole('button', { name: '收起', exact: true }).click();
    await page.getByText('最近，你想回顾些什么？').waitFor();
    report.checks.push('窄屏会话抽屉、删除确认及删除后的空态');
    quota.used = quota.limit; quota.available = 0;
    await page.reload();
    await page.getByLabel('向日记助手提问').fill('额度用尽后的问题');
    assert.equal(await page.getByRole('button', { name: '发送问题', exact: true }).isDisabled(), true);
    report.checks.push('额度用尽禁止发送');
    available = false;
    await page.reload();
    await page.getByRole('status').filter({ hasText: 'AI 助手尚未开通' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '发送问题', exact: true }).isDisabled(), true);
    report.checks.push('无 Key 的未开通状态不调用模型');
    assert.deepEqual(report.pageErrors, []);
    await context.close();
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify(report, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
