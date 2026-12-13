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

async function openPage(t, response, setup) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 800 },
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  t.after(() => context.close());
  page.setDefaultTimeout(2000);
  await page.clock.install({ time: start - 1000 });
  await page.clock.pauseAt(start);
  await context.route("https://status.p5stage.org/", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<link rel="stylesheet" href="/p5stage-theme.css">
      <main>${home}</main><script src="/monitor.js"></script>`,
    }),
  );
  await context.route("**/actions/workflows/browser.yml/runs?**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await context.route("**/actions/workflows/uptime.yml/runs?**", (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.searchParams.get("status"), "success");
    assert.equal(url.searchParams.get("branch"), "master");
    return route.fulfill(response());
  });
  await context.route("**/p5stage-theme.css", (route) =>
    route.fulfill({ path: "assets/p5stage-theme.css" }),
  );
  await context.route("**/monitor.js", (route) => route.fulfill({ path: "assets/monitor.js" }));
  if (setup) await setup(page);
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
  assert.equal(await page.locator("time").isVisible(), true);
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
    assert.equal(await page.locator("time").count(), 0);
  }
});

test("履歴からトップへ戻っても表示は 1 つで再判定される", async (t) => {
  let result = success(start);
  const page = await openPage(t, () => result);
  await page.locator("time").waitFor();
  await page.locator("main").evaluate((el) => {
    el.innerHTML = "<h1>履歴</h1>";
  });
  await page.clock.fastForward(3 * minute);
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
  await page.locator("time").waitFor();
  await page.locator("main").evaluate((el, html) => {
    el.querySelector("header").removeAttribute("data-monitor");
    el.innerHTML = html;
  }, home);
  await page.locator("time").waitFor();
  assert.equal(calls, 1);
  assert.equal(await page.locator("main > article.up").isVisible(), true);
});

test("公開 HTML とクライアントの両方がスクリプトを読んでも監視は一つだけ", async (t) => {
  let calls = 0;
  const page = await openPage(t, () => {
    calls++;
    return success(start);
  });
  await page.locator("time").waitFor();
  await page.addScriptTag({ url: "/monitor.js" });
  assert.equal(await page.getByRole("status").count(), 1);
  assert.equal(calls, 1);
});

test("正常のままなら 3 分後にページを読み直さず最終確認だけを更新する", async (t) => {
  let result = success(start);
  const page = await openPage(t, () => result);
  await page.route("**/issues?**", (route) => route.fulfill({ json: [] }));
  await page.locator("time").waitFor();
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
  await page.locator("time").waitFor();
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
  await page.locator("time").waitFor();
  result = success(start + 3 * minute);
  await page.clock.fastForward(3 * minute);
  await checkUnknown(page);
});

test("稼働表示は Uptime CI だけを読み、廃止した監視に依存しない", async (t) => {
  const page = await openPage(t, () => success(start));
  await page.locator('header[data-monitor="fresh"]').waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), true);
  assert.doesNotMatch(await page.locator(".monitor").innerText(), /ブラウザ/);
  assert.equal((await page.requests()).filter((r) => r.url().includes("/browser.yml/")).length, 0);
});

const sharedKey = "p5stage-monitor-v1";
async function anotherTab(page) {
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(3000);
  await tab.goto(page.url());
  await tab.locator(".monitor time").waitFor();
  return tab;
}

test("再読み込みと履歴からの復帰で期限を延ばさず、同時更新を1回にまとめる", async (t) => {
  let runs = 0,
    issues = 0,
    at = start;
  const page = await openPage(t, () => {
    runs++;
    return success(at);
  });
  await page.locator("time").waitFor();
  await page.context().route("**/issues?**", (route) => {
    issues++;
    return route.fulfill({ json: [] });
  });
  await page.clock.fastForward(2 * minute);
  await page.reload();
  await page.locator("time").waitFor();
  await page.locator("main").evaluate((el) => el.replaceChildren());
  await page.locator("main").evaluate((el, html) => {
    el.innerHTML = html;
  }, home);
  await page.locator("time").waitFor();
  const tab = await anotherTab(page);
  assert.equal(runs, 1);
  at += 3 * minute;
  await page.clock.fastForward(minute);
  await Promise.all([page, tab].map((p) => p.getByText("2026/12/13 08:58 JST").waitFor()));
  assert.deepEqual([runs, issues], [2, 1]);
  // 1時間分。Upptime 本体の初回4件はこのスクリプトの外で取得する。
  for (let i = 2; i < 20; i++) {
    at += 3 * minute;
    await page.clock.fastForward(3 * minute);
    const selector = `time[datetime="${new Date(at).toISOString()}"]`;
    await Promise.all([page, tab].map((p) => p.locator(selector).waitFor()));
  }
  assert.deepEqual([runs, issues], [20, 19]);
});

test("共有した障害番号はタブごとの表示と比較し、障害と復旧時だけ読み直す", async (t) => {
  let at = start,
    issues = 0,
    runs = 0;
  const page = await openPage(t, () => {
    runs++;
    return success(at);
  });
  await page.locator("time").waitFor();
  const tab = await anotherTab(page);
  const tabs = [page, tab];
  let open = [{ number: 123, title: "保存しない" }];
  await page.context().route("**/issues?**", (route) => {
    issues++;
    return route.fulfill({ json: open });
  });
  for (const n of [1, 2]) {
    if (n === 2) {
      open = [];
      for (const p of tabs)
        await p.locator(".down-active").evaluate((el) => {
          el.innerHTML = '<a href="/incident/123">記録</a>';
        });
    }
    at += 3 * minute;
    await page.evaluate(() => {
      localStorage.setItem("issues-shinyaoguri-p5stage-status", "stale");
      localStorage.setItem("closed-issues-shinyaoguri-p5stage-status", "stale");
    });
    const loads = tabs.map((p) => p.waitForEvent("load"));
    await page.clock.fastForward(3 * minute);
    await Promise.all(loads);
    await Promise.all(tabs.map((p) => p.locator("time").waitFor()));
    assert.equal(runs, n + 1);
    assert.equal(issues, n);
    const stored = await page.evaluate((key) => localStorage.getItem(key), sharedKey);
    assert.doesNotMatch(stored, /保存しない/);
    assert.deepEqual(JSON.parse(stored).open, n === 1 ? [123] : []);
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), [sharedKey]);
  }
});

test("壊れた共有データ、未来の時計、期限切れを信用しない", async (t) => {
  for (const value of [
    "{",
    JSON.stringify({ at: start + minute, timestamp: start, open: null }),
    JSON.stringify({ at: start, timestamp: start, open: ["invalid"] }),
    JSON.stringify({ at: start, timestamp: start - 15 * minute, open: [] }),
  ]) {
    let calls = 0;
    const page = await openPage(
      t,
      () => {
        calls++;
        return { status: 403 };
      },
      (p) => p.addInitScript(([key, data]) => localStorage.setItem(key, data), [sharedKey, value]),
    );
    await checkUnknown(page);
    assert.equal(calls, 1);
  }
});

test("保存とロックを使えない環境でも直接確認し、失敗後に正常表示を残さない", async (t) => {
  let result = success(start);
  const page = await openPage(
    t,
    () => result,
    (p) =>
      p.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new Error("denied");
          },
        });
        Object.defineProperty(navigator, "locks", { value: undefined });
      }),
  );
  await page.locator("time").waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), true);
  result = { status: 500 };
  await page.clock.fastForward(3 * minute);
  await checkUnknown(page);
});
