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

  // 同じブラウザの再表示と複数タブで結果を共有する。読み出しで期限は延ばさない。
  const sharedKey = "p5stage-monitor-v1";
  function cached() {
    try {
      const sample = JSON.parse(localStorage.getItem(sharedKey));
      const now = Date.now();
      if (
        sample &&
        Number.isSafeInteger(sample.at) &&
        sample.at <= now &&
        now < sample.at + interval &&
        Number.isSafeInteger(sample.timestamp) &&
        sample.timestamp <= sample.at &&
        now < sample.timestamp + expiry &&
        (sample.open === null ||
          (Array.isArray(sample.open) && sample.open.every(Number.isSafeInteger)))
      )
        return sample;
    } catch {
      // 保存が許されていない場合や壊れている場合は GitHub に直接問い合わせる。
    }
  }

  async function sampleStatus(previous) {
    let sample = cached();
    const hit = !!sample;
    if (!sample) {
      const {
        workflow_runs: [run],
      } = await read(runs);
      const timestamp = Date.parse(run?.updated_at);
      const at = Date.now();
      if (run?.conclusion !== "success" || !(timestamp <= at)) throw new Error("Invalid run");
      sample = { at, timestamp, open: null };
    }
    // 初回の障害一覧は Upptime が読む。新しい時刻を最初に読んだのが
    // 新規タブでも、表示中のタブが障害番号を補えるようにする。
    const now = Date.now();
    if (
      sample.open === null &&
      previous !== sample.timestamp &&
      previous + expiry > now &&
      sample.timestamp + expiry > now
    ) {
      const open = await read(`${repo}/issues?state=open&labels=status`);
      sample.open = open.map((issue) => issue.number);
      if (!sample.open.every(Number.isSafeInteger)) throw new Error("Invalid issues");
    } else if (hit) return sample;
    try {
      localStorage.setItem(sharedKey, JSON.stringify(sample));
    } catch {
      // 容量不足などのときもこのタブでの判定は続ける。
    }
    return sample;
  }

  async function sharedStatus(previous) {
    // ロック取得後にキャッシュを読むことで、同時更新でも後続が先行の結果を使う。
    let started = false;
    try {
      if (navigator.locks)
        return await navigator.locks.request(sharedKey, () => {
          started = true;
          return sampleStatus(previous);
        });
    } catch (error) {
      // ロック自体が使えない場合だけ直接実行し、API の失敗を再試行しない。
      if (started) throw error;
    }
    return sampleStatus(previous);
  }

  function incidentsChanged(open) {
    const links = document.querySelectorAll("main .down-active a[href*='/incident/']");
    const shown = new Set(Array.from(links, (link) => link.pathname.split("/").pop()));
    return open.length !== shown.size || open.some((number) => !shown.has(String(number)));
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

    function display({ timestamp, at, open }) {
      const fresh = timestamp + expiry > Date.now();
      if (
        fresh &&
        previous !== undefined &&
        previous !== timestamp &&
        (!(previous + expiry > Date.now()) || (open && incidentsChanged(open)))
      ) {
        // Upptime の一覧キャッシュが残っている間も、変化した障害を読み直す。
        try {
          localStorage.removeItem("issues-shinyaoguri-p5stage-status");
          localStorage.removeItem("closed-issues-shinyaoguri-p5stage-status");
        } catch {
          /* ストレージ無効時にも画面は更新する。 */
        }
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
      due = at + interval;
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

      let sample;
      try {
        sample = await sharedStatus(previous);
      } catch {
        // 通信障害や API の制限時も、古い正常表示を残さない。
        sample = { timestamp: NaN, at: Date.now() };
      }
      clearTimeout(deadline);
      if (notice.isConnected) display(sample);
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
