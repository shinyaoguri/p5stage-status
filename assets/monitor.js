// Upptime の history は監視のたびに書き換わるとは限らない。
// 既定ブランチで成功した Uptime CI の更新時刻を完了時刻の目安にする。
(() => {
  // 生成 HTML と Sapper の両方が同じスクリプトを実行することがある。
  if (window.p5stageMonitorStarted) return;
  window.p5stageMonitorStarted = true;

  const repo = "https://api.github.com/repos/shinyaoguri/p5stage-status";
  const runs = `${repo}/actions/workflows/uptime.yml/runs?branch=master&status=success&per_page=1`;
  const expiry = 15 * 60_000;
  const interval = 3 * 60_000;
  const format = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  async function read(url) {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`GitHub API: ${response.status}`);
    return response.json();
  }

  // Upptime は表示時に障害を読む。平常時に毎回ページ全体を読み直すと
  // 他の集計用の API まで呼び、匿名アクセスの上限を超えやすい。
  async function incidentsChanged() {
    const open = await read(`${repo}/issues?state=open&labels=status`);
    const links = document.querySelectorAll("main .down-active a[href*='/incident/']");
    const shown = new Set(Array.from(links, (link) => link.pathname.split("/").pop()));
    return open.length !== shown.size || open.some((issue) => !shown.has(String(issue.number)));
  }

  function monitor(header) {
    const notice = document.createElement("div");
    notice.className = "monitor";
    notice.setAttribute("role", "status");
    header.append(notice);
    let timer;
    let due = 0;
    let previous;
    let deadline;
    let state;

    function display(timestamp, reload) {
      const fresh = timestamp + expiry > Date.now();
      if (fresh && reload) {
        location.reload();
        return;
      }
      previous = timestamp;
      state = fresh ? "fresh" : "unknown";
      header.dataset.monitor = state;
      notice.replaceChildren("最終確認 ");
      if (timestamp) {
        const time = document.createElement("time");
        time.dateTime = new Date(timestamp).toISOString();
        time.textContent = format.format(timestamp) + " JST";
        notice.append(time);
      } else {
        notice.textContent = "最終確認時刻を取得できません。";
      }
      if (!fresh) {
        const warning = document.createElement("strong");
        warning.textContent = timestamp
          ? "最後の監視から15分以上経過したため、現在の稼働状況は不明です。"
          : "現在の稼働状況は不明です。";
        notice.append(warning);
      }
      due = Date.now() + interval;
      if (fresh) due = Math.min(due, timestamp + expiry);
      timer = setTimeout(check, due - Date.now());
    }

    function checking() {
      state = "checking";
      header.dataset.monitor = state;
      notice.textContent = "監視時刻を確認しています…";
    }

    async function check() {
      clearTimeout(timer);
      if (document.hidden) {
        due = 0;
        return;
      }
      due = undefined;
      // 問い合わせ中も期限までは表示を保ち、期限をまたぐときは正常の帯を隠す。
      const remaining = previous + expiry - Date.now();
      if (remaining > 0) deadline = setTimeout(checking, remaining);
      else checking();

      let timestamp = NaN;
      let reload = false;
      try {
        const {
          workflow_runs: [run],
        } = await read(runs);
        const latest = Date.parse(run?.updated_at);
        if (run?.conclusion === "success" && latest <= Date.now()) {
          if (previous !== undefined && latest !== previous && latest + expiry > Date.now()) {
            reload = !(remaining > 0) || (await incidentsChanged());
          }
          timestamp = latest;
        }
      } catch {
        // 通信障害や API の制限時も、古い正常表示を残さない。
      }
      clearTimeout(deadline);
      if (notice.isConnected) display(timestamp, reload);
    }

    // バックグラウンドでタイマーが止まっていても、復帰時に期限を確認する。
    function resume() {
      if (!document.hidden && due <= Date.now()) check();
    }
    document.addEventListener("visibilitychange", resume);
    check();
    return {
      attach(next) {
        if (notice.parentElement === next) return;
        next.dataset.monitor = state;
        header = next;
        header.append(notice);
      },
      stop() {
        clearTimeout(timer);
        clearTimeout(deadline);
        document.removeEventListener("visibilitychange", resume);
        notice.remove();
      },
    };
  }

  // Sapper は初期描画で見出しを作り直す。トップを離れるまでは同じ監視結果を使う。
  let active;
  function mount() {
    const header = document.querySelector("main > header > .lead")?.parentElement;
    if (header) {
      active ??= monitor(header);
      active.attach(header);
    } else {
      active?.stop();
      active = undefined;
    }
  }
  new MutationObserver(mount).observe(document.documentElement, { childList: true, subtree: true });
  mount();
})();
