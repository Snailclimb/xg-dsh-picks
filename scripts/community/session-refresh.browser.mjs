import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const modulePath = process.env.DSH_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : "playwright-core");
const address = new URL(process.argv[2] ?? "http://127.0.0.1:3233");
assert.equal(address.hostname, "127.0.0.1", "The regression uses only a loopback preview");
const base = address.origin;
const plugin = 'featherhunter-dsh-prompt';
const root = '11111111-1111-4111-8111-111111111111';
const date = '2026-11-14T00:00:00.000Z';
const a = { id: 'test-viewer-a', name: '测试甲', image: null };
const b = { id: 'test-viewer-b', name: '测试乙', image: null };

function visible(id, body, rootId = null) {
  return { id, rootId, body, createdAt: date, updatedAt: date, status: 'visible',
    revision: 1, replyTo: rootId ? { id: root, name: '评论作者' } : null,
    experience: null, author: { name: '评论作者', image: null } };
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const replies = Array.from({ length: 4 }, (_, i) =>
      visible('22222222-2222-4222-8222-22222222222' + i, '分页回复 ' + i, root));
    const thread = { ...visible(root, '旧讨论'), replies: replies.slice(0, 3), replyCount: 4, nextReplyCursor: 'more' };
    const sessionRelease = Promise.withResolvers();
    const meRelease = Promise.withResolvers();
    let viewer = a, fail = false;
    let holdSession = { started: () => {}, release: sessionRelease.promise };
    let publicReads = 0, discussionReads = 0, personalReads = 0;
    await context.route('**/api/account/session', async route => {
      if (route.request().frame().page() === page && holdSession) {
        const { started, release } = holdSession;
        holdSession = undefined;
        started();
        await release;
      }
      await route.fulfill(fail ? { status: 503, json: { error: 'UNAVAILABLE' } } :
        { json: { viewer, loginAvailable: true, favoriteIds: viewer === a ? [plugin] : [] } });
    });
    await page.route('**/api/plugins/' + plugin + '/community', route => {
      publicReads++;
      return route.fulfill({ json: { rating: { average: null, count: 0 }, comments: [thread], visibleCount: 5, nextCursor: null } });
    });
    await page.route('**/api/plugins/' + plugin + '/me?**', async route => {
      if (++personalReads === 1) await meRelease.promise;
      const ids = new URL(route.request().url()).searchParams.getAll('comment');
      await route.fulfill({ json: { viewer, loginAvailable: true, rating: viewer === a ? 4 : null, ownedCommentIds: viewer === a && ids.includes(root) ? [root] : [] } });
    });
    await page.route('**/api/comments/' + root + '/discussion', route => {
      discussionReads++;
      return route.fulfill({ json: { pluginId: plugin, thread, target: null } });
    });
    await page.route('**/api/comments/' + root + '/replies?**', route => route.fulfill({
      json: { replies: [replies[3]], nextCursor: null }
    }));

    await page.goto(base + '/plugins/' + plugin + '?discussion=' + root + '#comments');
    const publicComment = page.getByText('旧讨论', { exact: true });
    const edit = page.locator('#comment-' + root).getByRole('button', { name: '编辑', exact: true });
    try {
      await publicComment.waitFor();
      assert.equal(publicReads, 1);
      assert.equal(personalReads, 0);
      const meRequested = page.waitForRequest(request => new URL(request.url()).pathname === '/api/plugins/' + plugin + '/me');
      sessionRelease.resolve();
      await meRequested;
      assert.ok(await publicComment.isVisible());
      assert.equal(await edit.count(), 0);
      assert.equal(publicReads, 1);
    } finally {
      sessionRelease.resolve();
      meRelease.resolve();
    }
    await edit.waitFor();
    await page.getByText('我的评分（4 星）', { exact: true }).waitFor();
    await page.getByRole('button', { name: /更多回复/ }).click();
    await page.getByText('分页回复 3', { exact: true }).waitFor();
    await page.locator('#comment-' + root).getByRole('button', { name: '回复', exact: true }).click();
    const editor = page.getByRole('textbox', { name: '回复正文' });
    await editor.fill('切回标签后仍在的回复草稿');
    await editor.evaluate(el => { window.openEditor = el; });

    async function onRefresh(trigger, inspect) {
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      holdSession = { started: started.resolve, release: release.promise };
      const response = page.waitForResponse(r => r.url().endsWith('/api/account/session'));
      try {
        await trigger();
        await Promise.race([started.promise, response.then(() => { throw new Error("Refresh was not intercepted"); })]);
        await inspect();
      } finally {
        release.resolve();
        await response;
      }
    }

    // Chromium automation may keep background tabs visible. Dispatch the browser
    // lifecycle event with both visibility states to exercise the same handler.
    const activate = () => page.evaluate(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });

    await onRefresh(activate, async () => {
      assert.ok(await page.evaluate(() => window.openEditor.isConnected), 'same-account visibility refresh detached the reply editor');
      assert.ok(await page.getByText('分页回复 3', { exact: true }).isVisible());
      assert.equal(await editor.inputValue(), '切回标签后仍在的回复草稿');
    });
    await editor.press('End');
    await page.keyboard.insertText('！');
    assert.equal(await editor.inputValue(), '切回标签后仍在的回复草稿！');
    assert.equal(new URL(page.url()).searchParams.get('discussion'), root);

    const other = await context.newPage();
    await other.goto(base + '/account');
    // Wait for the other tab's initial read so it cannot be mistaken for a revalidation in the test tab.
    await other.locator('.account-menu summary').waitFor();
    await onRefresh(() => other.evaluate(() => {
      const channel = new BroadcastChannel('dsh-picks:account-changed');
      channel.postMessage('favorites');
      channel.close();
    }), async () => {
      assert.ok(await page.evaluate(() => window.openEditor.isConnected));
    });

    await onRefresh(() => page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    }), async () => {
      assert.ok(await page.evaluate(() => window.openEditor.isConnected));
      assert.ok(await page.getByText('分页回复 3', { exact: true }).isVisible());
    });

    viewer = b;
    await onRefresh(() => other.evaluate(() => {
      const channel = new BroadcastChannel('dsh-picks:account-changed');
      channel.postMessage('session');
      channel.close();
    }), async () => { await editor.waitFor({ state: 'detached' }); });
    await page.locator('.account-menu summary').getByText('测试乙', { exact: true }).waitFor({ state: 'attached' });
    assert.equal(await edit.count(), 0);
    assert.ok(await publicComment.isVisible());
    const favorite = page.getByRole('button', { name: '收藏 dsh-prompt', exact: true });
    assert.equal(await favorite.getAttribute('aria-pressed'), 'false');
    await page.locator('#comment-' + root).getByRole('button', { name: '回复', exact: true }).click();
    assert.equal(await editor.inputValue(), '');

    fail = true;
    const response = page.waitForResponse(r => r.url().endsWith('/api/account/session') && r.status() === 503);
    await activate();
    await response;
    await editor.waitFor({ state: 'detached' });
    await page.locator('.account-control').getByRole('button', { name: '重试登录状态' }).waitFor();
    assert.equal(publicReads, 1);
    assert.equal(discussionReads, 1);
    console.log('PASS: public comments precede personal state and load once; refocus preserves the reply, account changes clear private state');
  } finally {
    await browser.close();
  }
}
await main();
