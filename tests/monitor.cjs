const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { chromium } = require("playwright");
let browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => browser?.close());

const site = "https://status.p5stage.org";
const raw = "https://raw.githubusercontent.com/shinyaoguri/p5stage-status/";
const minute = 60_000,
  now = Date.parse("2026-12-12T23:55:00Z");
const iso = (stamp) => new Date(stamp).toISOString();
const issue = {
  number: 42,
  kind: "status",
  state: "open",
  title: "画像の障害",
  sites: ["assets"],
  created_at: iso(now),
  body: "接続を確認中",
  comments: [{ body: "確認しました", author: "bot", created_at: iso(now) }],
};
const summary = JSON.parse(readFileSync("history/summary.json", "utf8"));
function sample(at = now, issues = []) {
  return {
    checkedAt: iso(at),
    sites: summary.map((row) => ({ ...row, status: "up", responseTime: 123 })),
    issues,
  };
}
async function load(t, data = sample(), path = "/") {
  const page = await browser.newPage({
    viewport: { width: 375, height: 812 },
    timezoneId: "UTC",
    hasTouch: true,
  });
  page.setDefaultTimeout(3000);
  const mock = { data, requests: [], unexpected: [], errors: [] };
  t.after(async () => {
    await page.close();
    assert.deepEqual(mock.unexpected, []);
    assert.deepEqual(mock.errors, []);
  });
  await page.clock.install({ time: now - 1000 });
  await page.clock.pauseAt(now);
  page.on("pageerror", (error) => mock.errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.href.startsWith(raw + "status-data/status.json?")) {
      mock.requests.push(url.href);
      return route.fulfill(mock.data === null ? { status: 503 } : { json: mock.data });
    }
    if (url.href.startsWith(raw + "master/graphs/")) return route.fulfill({ body: "" });
    if (url.origin === site) {
      if (
        url.pathname === "/" ||
        url.pathname.startsWith("/history/") ||
        url.pathname.startsWith("/incident/")
      )
        return route.fulfill({
          path: url.pathname === "/" ? "assets/index.html" : "assets/404.html",
          status: url.pathname === "/" ? 200 : 404,
        });
      if (url.pathname === "/global.css" || url.pathname.startsWith("/fonts/"))
        return route.fulfill({ contentType: "text/css", body: "" });
      return route.fulfill({ path: "assets" + url.pathname });
    }
    mock.unexpected.push(url.href);
    return route.abort();
  });
  await page.goto(site + path);
  return { page, mock };
}
async function unknown(page) {
  await page.getByText(/現在の稼働状況は不明/).waitFor();
  assert.equal(await page.locator("main > article.up").isVisible(), false);
}
test("トップ・履歴・障害詳細は静的ファイルだけを取得し、戻る操作と期間変更ができる", async (t) => {
  const { page, mock } = await load(
    t,
    sample(now, [{ ...issue, state: "closed", closed_at: iso(now) }]),
  );
  await page.getByText("2026/12/13 08:55 JST", { exact: true }).first().waitFor();
  assert.equal(await page.locator(".live-status article").count(), 4);
  await page.getByRole("button", { name: /作品の表示・再生/ }).click();
  await page.locator('a[href="/history/assets"]').click();
  await page.waitForURL("**/history/assets");
  await page.getByText("24h", { exact: true }).click();
  assert.match(await page.locator(".trend").getAttribute("src"), /response-time-day.png/);
  await page.getByText("123 ms", { exact: true }).waitFor();
  await page.locator('a[href="/incident/42"]').click();
  await page.getByText("確認しました", { exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL("**/history/assets");
  await page.goBack();
  await page.locator("main > article.up").waitFor();
  assert.equal(mock.requests.length, 1);
});
test("3分ごとに JSON だけを再取得し、障害と復旧を反映する", async (t) => {
  const { page, mock } = await load(t);
  await page.locator("main > article.up").waitFor();
  mock.data = sample(now + 3 * minute, [issue]);
  await page.clock.fastForward(3 * minute);
  await page.locator(".down-active").waitFor();
  assert.equal(await page.locator('a[href="/history/assets"]').isVisible(), true);
  assert.equal(await page.locator("main > article.up").count(), 0);
  mock.data = sample(now + 6 * minute);
  await page.clock.fastForward(3 * minute);
  await page.locator("main > article.up").waitFor();
  assert.equal(new Set(mock.requests).size, 3);
});
test("15分ちょうどで正常表示を隠し、復旧したら再表示する", async (t) => {
  const { page, mock } = await load(t, sample(now - 14 * minute));
  await page.locator("main > article.up").waitFor();
  await page.clock.fastForward(minute - 1);
  assert.equal(await page.locator("main > article.up").isVisible(), true);
  await page.clock.fastForward(1);
  await unknown(page);
  mock.data = sample(now + 3 * minute);
  await page.clock.fastForward(2 * minute);
  await page.locator("main > article.up").waitFor();
});
test("取得失敗・不正な状態・未来の時刻を正常にしない", async (t) => {
  const invalid = sample();
  invalid.sites[0].status = "broken";
  for (const value of [null, {}, invalid, sample(now + minute)]) {
    const { page } = await load(t, value);
    await unknown(page);
  }
});
test("取得できなくなっても前回の履歴は残す", async (t) => {
  const { page, mock } = await load(t);
  await page.locator("main > article.up").waitFor();
  mock.data = null;
  await page.clock.fastForward(3 * minute);
  await unknown(page);
  assert.equal(await page.locator(".live-status article").count(), 4);
});
test("直接開いた記録の本文は文字として表示する", async (t) => {
  const { page } = await load(
    t,
    sample(now, [{ ...issue, body: "<img src=x onerror=alert(1)>" }]),
    "/incident/42",
  );
  await page.getByText(/<img src=x/).waitFor();
  assert.equal(await page.locator("main img").count(), 0);
});
test("メンテナンスの予定を表示し、単独で低下したサービスも見逃さない", async (t) => {
  const data = sample(now, [
    {
      ...issue,
      kind: "maintenance",
      title: "更新作業",
      start: iso(now + minute),
      end: iso(now + 5 * minute),
    },
  ]);
  data.sites[0].status = "degraded";
  const { page } = await load(t, data);
  await page.getByText("更新作業").waitFor();
  assert.equal(await page.locator("main > article.up").count(), 0);
  assert.equal(await page.locator(".live-status article.degraded").count(), 1);
});
test("直接アクセス用の HTML とトップは同じ静的ページを配信する", () => {
  assert.equal(readFileSync("assets/404.html", "utf8"), readFileSync("assets/index.html", "utf8"));
});
test("不正なコメントや日時を含むデータから正常表示を作らない", async (t) => {
  for (const bad of [{ end: "invalid" }, { comments: [{ created_at: iso(now), body: null }] }]) {
    const { page } = await load(t, sample(now, [{ ...issue, ...bad }]), "/incident/42");
    await unknown(page);
  }
});
test("古い配信結果で確認時刻を巻き戻さず、履歴で状態を不明にする", async (t) => {
  const { page, mock } = await load(t, sample(), "/history/assets");
  await page.getByText("正常", { exact: true }).waitFor();
  mock.data = sample(now - minute);
  await page.clock.fastForward(3 * minute);
  await unknown(page);
  assert.equal(await page.locator(".monitor time").getAttribute("datetime"), iso(now));
  await page.getByText("不明", { exact: true }).waitFor();
});

test("90日間の記録を日本時間で読み、未観測日は正常にしない", async (t) => {
  const data = sample();
  data.sites[0].daily = { "2026-12-11": "up", "2026-12-12": "down", "2026-12-13": "up" };
  const { page } = await load(t, data);
  const row = page.locator(".live-status article").first();
  const bars = row.locator(".days > span");
  assert.equal(await bars.count(), 90);
  assert.equal(await bars.nth(87).getAttribute("class"), "unknown");
  assert.equal(await bars.nth(88).getAttribute("class"), "down");
  assert.equal(await row.locator(".days > .up.selected").count(), 1);
  await row.getByRole("slider").press("ArrowLeft");
  assert.match(await row.locator("output").innerText(), /12月12日.*障害/);
  assert.equal(await row.locator(".days > .down.selected").count(), 1);
  await row.getByRole("slider").press("Home");
  assert.match(await row.locator("output").innerText(), /記録なし/);
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const next = await page.locator(".live-status article").nth(1).boundingBox();
    const first = await row.boundingBox();
    assert.ok(next.y >= first.y + first.height - 1);
    const target = await bars.nth(88).boundingBox();
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
    assert.equal(await row.getByRole("slider").inputValue(), "88");
  }
});

test("全体と各行に状態を表示し、古い正常値を残さない", async (t) => {
  const data = sample(now - 14 * minute);
  data.sites[0].status = "degraded";
  data.sites[2].status = "down";
  const { page } = await load(t, data);
  assert.match(await page.locator(".summary").innerText(), /障害/);
  const states = page.locator(".live-status .state");
  assert.deepEqual((await states.allInnerTexts()).slice(0, 3), ["低下", "障害", "正常"]);
  await page.clock.fastForward(minute);
  await unknown(page);
  assert.ok((await states.allInnerTexts()).every((label) => label === "不明"));
  assert.equal(await page.locator(".days .up").count(), 0);
});

test("同じ日本時間の日付に発生した障害をまとめる", async (t) => {
  const closed = { ...issue, state: "closed", closed_at: iso(now) };
  const { page } = await load(t, sample(now, [closed, { ...closed, number: 43 }]));
  assert.deepEqual(await page.locator(".past h3").allInnerTexts(), ["2026年12月13日"]);
  assert.equal(await page.locator("main > .past a").count(), 2);
});

test("日別バーをタップすると、選んだ日付と状態が読める", async (t) => {
  const { page } = await load(t);
  const row = page.locator(".live-status article").first();
  const last = await row.locator(".days > span").last().boundingBox();
  await page.touchscreen.tap(last.x + last.width / 2, last.y + last.height / 2);
  assert.equal(await row.locator("output").isVisible(), true);
  assert.match(await row.locator("output").innerText(), /12月13日.*正常/);
});

test("4機能だけを並べ、全監視先を展開でき、再取得しても開いた内訳を保つ", async (t) => {
  const { page, mock } = await load(t);
  const names = page.locator(".live-status .group-name");
  assert.deepEqual(await names.allInnerTexts(), [
    "p5stage 本体",
    "エディタ・プレビュー",
    "作品の表示・再生",
    "cast",
  ]);
  assert.equal(await page.getByRole("slider").count(), 4);
  const links = page.locator('a[href^="/history/"]:visible');
  assert.equal(await links.count(), 0);
  for (const button of await page.getByRole("button").all()) await button.click();
  assert.deepEqual(
    (await links.evaluateAll((nodes) => nodes.map((a) => a.pathname))).sort(),
    summary.map((site) => "/history/" + site.slug).sort(),
  );
  mock.data = sample(now + 3 * minute);
  await page.clock.fastForward(3 * minute);
  await page.getByText("2026/12/13 08:58 JST", { exact: true }).waitFor();
  assert.equal(await links.count(), summary.length);
});

test("画像配信の障害は作品の行だけを開き、復旧時に自動で閉じる", async (t) => {
  const data = sample();
  data.sites.find((s) => s.slug === "assets").status = "down";
  const { page, mock } = await load(t, data);
  assert.deepEqual(await page.locator(".live-status .state").allInnerTexts(), [
    "正常",
    "正常",
    "障害",
    "正常",
  ]);
  assert.equal(await page.locator('button[aria-expanded="true"]').count(), 1);
  assert.equal(await page.locator('a[href="/history/assets"]').isVisible(), true);
  mock.data = sample(now + 3 * minute);
  await page.clock.fastForward(3 * minute);
  await page.locator(".summary.up").waitFor();
  assert.equal(await page.locator('button[aria-expanded="true"]').count(), 0);
});

test("GitHub だけの低下は外部の注意に分け、対象のない障害は全体に残す", async (t) => {
  const external = { ...issue, sites: ["github"], title: "GitHub has degraded performance" };
  const data = sample(now, [external]);
  data.sites.find((s) => s.slug === "github").status = "degraded";
  const { page, mock } = await load(t, data);
  assert.match(await page.locator(".summary.up").innerText(), /p5stage/);
  assert.equal(await page.locator('.external a[href="/history/github"]').isVisible(), true);
  assert.equal(await page.locator('.external a[href="/incident/42"]').isVisible(), true);
  assert.equal(await page.locator(".live-status article.up").count(), 4);
  mock.data = sample(now + 3 * minute, [{ ...issue, sites: [] }]);
  await page.clock.fastForward(3 * minute);
  await page.locator(".summary.down").waitFor();
  assert.equal(await page.locator(".down-active").isVisible(), true);
});

test("GitHub 単独の過去の障害は外部サービスにまとめ、複数対象は本体側に残す", async (t) => {
  const closed = { ...issue, state: "closed", closed_at: iso(now) };
  const { page } = await load(
    t,
    sample(now, [
      { ...closed, sites: ["github"] },
      { ...closed, number: 43, sites: ["assets", "github"] },
    ]),
  );
  assert.equal(await page.locator("main > .past a").count(), 1);
  assert.equal(await page.locator('.past a[href="/incident/43"]').isVisible(), true);
  await page.locator(".external button").click();
  assert.equal(await page.locator('.external a[href="/incident/42"]').isVisible(), true);
});

async function checkScheme(page, choice, scheme) {
  const group = page.getByRole("radiogroup", { name: "明暗" });
  const selected = group.getByRole("radio", { checked: true });
  assert.equal(await selected.count(), 1);
  assert.ok(await group.getByRole("radio", { name: choice }).isChecked());
  const colors = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    return [
      css.colorScheme,
      css.getPropertyValue("--bg").trim(),
      css.getPropertyValue("--fg").trim(),
    ];
  });
  assert.deepEqual(
    colors,
    scheme === "light" ? ["light", "#f6f6f1", "#0b0b0c"] : ["dark", "#0b0b0c", "#f2f2ee"],
  );
  // 端末の変更通知は CSS の反映より遅れて届く場合がある。
  const href = scheme === "light" ? "/favicon-light.svg" : "/favicon.svg";
  await page.locator(`link[rel="icon"][href="${href}"]`).waitFor({ state: "attached" });
}

test("タブの判子は明暗どちらでもヘッダーと形が同じで、地色が主色に一致する", async (t) => {
  const { page } = await load(t);
  for (const [choice, scheme] of [["ダーク", "dark"], ["ライト", "light"]]) {
    await page.getByRole("radio", { name: choice }).click();
    await checkScheme(page, choice, scheme);
    const result = await page.evaluate(async () => {
      const icon = new Image();
      icon.src = document.querySelector('link[rel="icon"]').href;
      const logo = document.querySelector("nav .logo img");
      await Promise.all([icon.decode(), logo.decode()]);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const ctx = canvas.getContext("2d");
      function pixels(image) {
        ctx.clearRect(0, 0, 32, 32);
        ctx.drawImage(image, 0, 0, 32, 32);
        return ctx.getImageData(0, 0, 32, 32).data;
      }
      const tile = pixels(icon);
      const header = pixels(logo);
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
      ctx.fillRect(0, 0, 1, 1);
      const accent = ctx.getImageData(0, 0, 1, 1).data;
      return {
        same: tile.every((value, i) => value === header[i]),
        accent: accent.every((value, i) => value === tile[i]),
      };
    });
    assert.deepEqual(result, { same: true, accent: true });
  }
});

// 手動のライトと端末追従のライトは別の CSS 規則なので、状態色も含めて照合する。
function palette(page) {
  return page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    return Object.fromEntries(
      [...css].filter((key) => key.startsWith("--")).map((key) => [key, css.getPropertyValue(key)]),
    );
  });
}

test("明暗は端末に追従し、手動選択を定期更新・再読み込み・履歴の直リンクでも保つ", async (t) => {
  const { page, mock } = await load(t);
  await page.locator(".summary.up").waitFor();
  await page.emulateMedia({ colorScheme: "light" });
  await checkScheme(page, "端末に従う", "light");
  const systemLight = await palette(page);
  await page.getByRole("radio", { name: "ダーク" }).tap();
  await checkScheme(page, "ダーク", "dark");
  mock.data = sample(now + 3 * minute, [issue]);
  await page.clock.fastForward(3 * minute);
  await page.locator(".down-active").waitFor();
  await checkScheme(page, "ダーク", "dark");
  await page.reload();
  await checkScheme(page, "ダーク", "dark");
  await page.goto(site + "/history/assets");
  await checkScheme(page, "ダーク", "dark");
  await page.emulateMedia({ colorScheme: "dark" });
  await checkScheme(page, "ダーク", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await checkScheme(page, "ダーク", "dark");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("radio", { name: "ダーク" }).press("ArrowLeft");
  await checkScheme(page, "ライト", "light");
  assert.deepEqual(await palette(page), systemLight);
  await page.goto(site + "/incident/42");
  await checkScheme(page, "ライト", "light");
  await page.getByRole("radio", { name: "端末に従う" }).click();
  await checkScheme(page, "端末に従う", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await checkScheme(page, "端末に従う", "light");
  await page.reload();
  await checkScheme(page, "端末に従う", "light");
});

test("明暗の保存値が不正でも、保存が禁止されても監視結果を読める", async (t) => {
  const { page } = await load(t);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => localStorage.setItem("p5stage:color-scheme", "invalid"));
  await page.reload();
  await page.locator(".summary.up").waitFor();
  await checkScheme(page, "端末に従う", "dark");
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await page.reload();
  await page.locator(".summary.up").waitFor();
  await checkScheme(page, "端末に従う", "dark");
  await page.getByRole("radio", { name: "ライト" }).click();
  await checkScheme(page, "ライト", "light");
});

test("フッターの明暗切り替えは本体と同じ24px角に14pxのアイコンを収める", async (t) => {
  const { page } = await load(t);
  const group = page.getByRole("radiogroup", { name: "明暗" });
  for (const width of [320, 1000]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [selector, size] of [
      ["input", 24],
      ["svg", 14],
    ]) {
      const sizes = await group.locator(selector).evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          return [box.width, box.height];
        }),
      );
      assert.deepEqual(sizes, Array(3).fill([size, size]));
    }
  }
});

test("監視の空白は日本時間で日を分け、サービス障害を残して時間帯を読める", async (t) => {
  const data = sample();
  for (const site of data.sites) {
    site.daily = { "2026-12-11": "up", "2026-12-12": "up", "2026-12-13": "up" };
  }
  data.sites[0].daily["2026-12-12"] = "down";
  data.sites[2].daily["2026-12-12"] = "degraded";
  data.monitoringGaps = [
    { start: "2026-12-11T14:10:00Z", end: "2026-12-11T15:00:00Z" },
    { start: "2026-12-12T14:30:00Z", end: "2026-12-12T15:45:00Z" },
    { start: "2026-12-12T16:00:00Z", end: "2026-12-12T16:30:00Z" },
  ];
  const { page } = await load(t, data);
  await page.locator(".summary.up").waitFor();
  assert.match(await page.locator(".monitor").innerText(), /監視結果は最新/);
  assert.equal(await page.locator(".live-status .days .gap").count(), 12);
  assert.equal(await page.locator(".days .down.gap").count(), 1);
  assert.equal(await page.locator(".days .degraded.gap").count(), 1);
  assert.equal(await page.locator(".days .up.gap").count(), 0);
  const slider = page.getByRole("slider").first();
  await slider.press("ArrowLeft");
  assert.match(
    await slider.getAttribute("aria-valuetext"),
    /12月12日.*障害.*監視の空白.*23:30.*24:00/,
  );
  await slider.press("ArrowRight");
  assert.match(await slider.getAttribute("aria-valuetext"), /00:00.*00:45.*01:00.*01:30/);
  await page.getByRole("button", { name: /監視の空白/ }).click();
  assert.equal(await page.locator(".monitoring li:visible").count(), 3);
  assert.match(
    await page.locator(".monitoring").innerText(),
    /2026\/12\/12 23:30 JST.*2026\/12\/13 00:45 JST/,
  );
  assert.equal(await page.locator(".past .entry").count(), 0);
});

test("監視の空白は期限切れから表示し、古い配信が来ても復旧まで継続する", async (t) => {
  const start = iso(now + minute);
  const { page, mock } = await load(t, sample(now - 14 * minute));
  await page.locator(".summary.up").waitFor();
  await page.clock.fastForward(minute);
  await unknown(page);
  assert.match(await page.locator(".monitor").innerText(), /監視結果の更新が遅れ/);
  assert.equal(await page.locator(".days .gap").count(), 4);
  assert.match(await page.locator(".monitoring").innerText(), /08:56 JST.*継続中/);
  mock.data = { ...sample(now - 13 * minute), monitoringGaps: [{ start, end: null }] };
  await page.clock.fastForward(2 * minute);
  await page.getByText("2026/12/13 08:42 JST", { exact: true }).waitFor();
  assert.equal(await page.locator(".monitoring li").count(), 1);
  mock.data = {
    ...sample(now + 6 * minute),
    monitoringGaps: [{ start, end: iso(now + 6 * minute) }],
  };
  await page.clock.fastForward(3 * minute);
  await page.locator(".summary.up").waitFor();
  assert.equal(await page.locator(".days .gap").count(), 4);
  assert.doesNotMatch(await page.locator(".monitoring").textContent(), /継続中/);
});

test("取得失敗だけで監視の空白を作らず、不正な時間帯では正常を表示しない", async (t) => {
  const { page, mock } = await load(t);
  await page.locator(".summary.up").waitFor();
  mock.data = null;
  await page.clock.fastForward(3 * minute);
  await unknown(page);
  assert.match(await page.locator(".monitor").innerText(), /監視結果を取得できない/);
  assert.equal(await page.locator(".days .gap").count(), 0);
  const invalid = { ...sample(), monitoringGaps: [{ start: iso(now), end: iso(now - minute) }] };
  const other = await load(t, invalid);
  await unknown(other.page);
});

test("更新が翌日まで途絶えても日本時間の当日まで空白を表示する", async (t) => {
  const { page } = await load(t, sample(Date.parse("2026-12-12T14:30:00Z")));
  await unknown(page);
  assert.equal(await page.locator(".days .gap").count(), 8);
  const slider = page.getByRole("slider").first();
  assert.match(await slider.getAttribute("aria-valuetext"), /12月13日.*00:00〜継続中/);
  await slider.press("ArrowLeft");
  assert.match(await slider.getAttribute("aria-valuetext"), /12月12日.*23:45〜24:00/);
});
