const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

const start = Date.parse("2026-12-12T23:55:00Z");
const minute = 60_000;
const home = `
  <header><h1>稼働状況</h1><p class="lead">監視の説明</p></header>
  <article class="up">すべて正常に稼働しています</article>
  <section><article class="down-active">障害記録</article></section>
  <section class="live-status"><article class="up"><h4>p5stage</h4></article></section>`;

async function openPage(t, response, browserResult = () => success(start - minute)) {
  const page = await browser.newPage({ viewport: { width: 375, height: 800 }, timezoneId: "UTC" });
  t.after(() => page.close());
  page.setDefaultTimeout(2000);
  await page.clock.install({ time: start - 1000 });
  await page.clock.pauseAt(start);
  await page.route("https://status.p5stage.org/", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<link rel="stylesheet" href="/p5stage-theme.css">
      <main>${home}</main><script src="/monitor.js"></script>`,
    }),
  );
  await page.route("**/actions/workflows/uptime.yml/runs?**", (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.searchParams.get("status"), "success");
    assert.equal(url.searchParams.get("branch"), "master");
    return route.fulfill(response());
  });
  await page.route("**/actions/workflows/browser.yml/runs?**", (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.searchParams.get("status"), "completed");
    assert.equal(url.searchParams.get("branch"), "master");
    return route.fulfill(browserResult());
  });
  await page.route("**/issues?state=open&labels=monitor-blocked", (route) =>
    route.fulfill({ json: [{ number: 15, user: { login: "github-actions[bot]" } }] }),
  );
  await page.route("**/p5stage-theme.css", (route) =>
    route.fulfill({ path: "assets/p5stage-theme.css" }),
  );
  await page.route("**/monitor.js", (route) => route.fulfill({ path: "assets/monitor.js" }));
  await page.goto("https://status.p5stage.org/");
  return page;
}

function success(at) {
  return {
    json: { workflow_runs: [{ conclusion: "success", updated_at: new Date(at).toISOString() }] },
  };
}

async function checkUnknown(page) {
  await page.getByText(/現在の稼働状況は不明/).waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), false);
  assert.equal(
    await page.locator("h4").evaluate((el) => getComputedStyle(el, "::before").display),
    "none",
  );
  assert.equal(await page.getByText("障害記録").isVisible(), true);
}

test("日本時間で表示し、開いたまま 15 分ちょうどで正常の帯と印を隠す", async (t) => {
  const page = await openPage(t, () => success(start));
  await page.getByText("2026/12/13 08:55 JST").waitFor();
  await page.clock.fastForward(15 * minute - 1);
  assert.equal(await page.locator("main > article.up").isVisible(), true);
  await page.clock.fastForward(1);
  await checkUnknown(page);
  assert.equal(await page.locator(".http-check time").isVisible(), true);
});

test("古い結果の後に監視が復旧したら、古い画面を正常にせずページを読み直す", async (t) => {
  let result = success(start - 15 * minute);
  const page = await openPage(t, () => result);
  await checkUnknown(page);
  result = success(start + 2 * minute);
  const reload = page.waitForEvent("load");
  await page.clock.fastForward(3 * minute);
  await reload;
  await page.getByText("2026/12/13 08:57 JST").waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), true);
});

test("取得失敗・空の履歴・未来の時刻でも正常扱いしない", async (t) => {
  for (const response of [
    { status: 403 },
    { json: { workflow_runs: [] } },
    success(start + minute),
  ]) {
    const page = await openPage(t, () => response);
    await checkUnknown(page);
    assert.equal(await page.locator(".http-check time").count(), 0);
  }
});

test("履歴からトップへ戻っても表示は 1 つで再判定される", async (t) => {
  let result = success(start);
  const page = await openPage(t, () => result);
  await page.locator(".http-check time").waitFor();
  await page.locator("main").evaluate((el) => {
    el.innerHTML = "<h1>履歴</h1>";
  });
  result = { status: 500 };
  await page.locator("main").evaluate((el, html) => {
    el.innerHTML = html;
  }, home);
  await checkUnknown(page);
  assert.equal(await page.getByRole("status").count(), 1);
});

test("Upptime が初期描画で見出しを作り直しても API を二重に呼ばない", async (t) => {
  let calls = 0;
  const page = await openPage(t, () => {
    calls++;
    return success(start);
  });
  await page.locator(".http-check time").waitFor();
  await page.locator("main").evaluate((el, html) => {
    el.querySelector("header").removeAttribute("data-monitor");
    el.innerHTML = html;
  }, home);
  await page.locator(".http-check time").waitFor();
  assert.equal(calls, 1);
  assert.equal(await page.locator("main > article.up").isVisible(), true);
});

test("公開 HTML とクライアントの両方がスクリプトを読んでも監視は一つだけ", async (t) => {
  let calls = 0;
  const page = await openPage(t, () => {
    calls++;
    return success(start);
  });
  await page.locator(".http-check time").waitFor();
  await page.addScriptTag({ url: "/monitor.js" });
  assert.equal(await page.getByRole("status").count(), 1);
  assert.equal(calls, 1);
});

test("正常のままなら 3 分後にページを読み直さず最終確認だけを更新する", async (t) => {
  let result = success(start);
  const page = await openPage(t, () => result);
  await page.route("**/issues?**", (route) => route.fulfill({ json: [] }));
  await page.locator(".http-check time").waitFor();
  await page.evaluate(() => {
    window.initialPage = true;
  });
  result = success(start + 3 * minute);
  await page.clock.fastForward(3 * minute);
  await page.getByText("2026/12/13 08:58 JST").waitFor();
  assert.equal(await page.evaluate(() => window.initialPage), true);
  assert.equal(await page.locator("main > article.up").isVisible(), true);
});

test("新しい監視で障害の記録が増えたら、古い正常表示を読み直す", async (t) => {
  let result = success(start);
  const page = await openPage(t, () => result);
  await page.route("**/issues?**", (route) => route.fulfill({ json: [{ number: 100 }] }));
  await page.locator(".http-check time").waitFor();
  result = success(start + 3 * minute);
  const reload = page.waitForEvent("load");
  await page.clock.fastForward(3 * minute);
  await reload;
  await page.getByText("2026/12/13 08:58 JST").waitFor();
});

test("障害一覧が取得できないときに最新の時刻だけで正常としない", async (t) => {
  let result = success(start);
  const page = await openPage(t, () => result);
  await page.route("**/issues?**", (route) => route.fulfill({ status: 503 }));
  await page.locator(".http-check time").waitFor();
  result = success(start + 3 * minute);
  await page.clock.fastForward(3 * minute);
  await checkUnknown(page);
});

test("ブラウザ監視が35分ちょうどで期限切れになっても、HTTP の結果は区別できる", async (t) => {
  const page = await openPage(
    t,
    () => success(start),
    () => success(start - 34 * minute),
  );
  await page.locator('header[data-browser="success"][data-monitor="fresh"]').waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), true);
  await page.clock.fastForward(minute);
  await page.getByText(/ブラウザでの動作は不明/).waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), false);
  assert.equal(await page.locator(".http-check time").isVisible(), true);
});

test("ブラウザでの失敗と復旧を開いたページに反映する", async (t) => {
  let result = success(start);
  result.json.workflow_runs[0].conclusion = "failure";
  const page = await openPage(
    t,
    () => success(start),
    () => result,
  );
  await page.getByText(/ブラウザ確認に失敗/).waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), false);
  result = success(start + 6 * minute);
  await page.clock.fastForward(6 * minute);
  await page.locator('header[data-browser="success"]').waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), true);
});

test("ブラウザ履歴の欠落やキャンセルでは全体の正常を表示しない", async (t) => {
  const cancelled = success(start);
  cancelled.json.workflow_runs[0].conclusion = "cancelled";
  for (const response of [{ status: 503 }, { json: { workflow_runs: [] } }, cancelled]) {
    const page = await openPage(
      t,
      () => success(start),
      () => response,
    );
    await page.getByText(/ブラウザでの動作は不明/).waitFor();
    assert.equal(await page.locator("main > article.up").isVisible(), false);
  }
});

test("確認画面で監視できなかったときはサイト障害と区別して記録に案内する", async (t) => {
  const result = success(start);
  Object.assign(result.json.workflow_runs[0], { id: 100, conclusion: "failure" });
  const page = await openPage(
    t,
    () => success(start),
    () => result,
  );
  await page.getByText(/Cloudflare の確認画面/).waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), false);
  assert.equal(
    await page.locator(".browser-check a").getAttribute("href"),
    "https://github.com/shinyaoguri/p5stage-status/issues/15",
  );
  assert.equal(await page.locator(".http-check time").isVisible(), true);
});
