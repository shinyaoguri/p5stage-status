// Upptime の history は監視のたびに書き換わるとは限らない。
// 既定ブランチで成功した Uptime CI の更新時刻を完了時刻の目安にする。
(() => {
  // 生成 HTML と Sapper の両方が同じスクリプトを実行することがある。
  if (window.p5stageMonitorStarted) return;
  window.p5stageMonitorStarted = true;

  const runs =
    "https://api.github.com/repos/shinyaoguri/p5stage-status/actions/workflows/uptime.yml/runs?branch=master&status=success&per_page=1";
  const expiry = 15 * 60_000;
  const retry = 5 * 60_000;
  const format = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  function monitor(header) {
    const notice = document.createElement("div");
    notice.className = "monitor";
    notice.setAttribute("role", "status");
    header.append(notice);
    let timer;
    let due;
    let checked = false;
    let state;

    function display(timestamp) {
      const fresh = timestamp + expiry > Date.now();
      // Upptime は初回表示時に障害情報を読む。復旧時は古い結果を再表示しない。
      if (fresh && checked) {
        location.reload();
        return;
      }
      checked = true;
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
      due = fresh ? timestamp + expiry : Date.now() + retry;
      timer = setTimeout(check, due - Date.now());
    }

    async function check() {
      clearTimeout(timer);
      due = undefined;
      state = "checking";
      header.dataset.monitor = state;
      notice.textContent = "監視時刻を確認しています…";
      let timestamp;
      try {
        const response = await fetch(runs, {
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) {
          const run = (await response.json()).workflow_runs[0];
          if (run?.conclusion === "success") timestamp = Date.parse(run.updated_at);
        }
      } catch {
        // 通信障害や API の制限時も、古い正常表示を残さない。
      }
      if (notice.isConnected) display(timestamp <= Date.now() ? timestamp : NaN);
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
