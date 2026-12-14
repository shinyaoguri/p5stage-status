// 閲覧側で取得するのは Actions が公開した JSON と Upptime の静的グラフだけ。
(() => {
  const root = document.getElementById("status-root");
  if (!root) return;
  const repo = "shinyaoguri/p5stage-status";
  const raw = "https://raw.githubusercontent.com/" + repo;
  const github = "https://github.com/" + repo;
  const interval = 3 * 60_000;
  const expiry = 15 * 60_000;
  const periods = [
    ["Day", "24h", "day"],
    ["Week", "7d", "week"],
    ["Month", "30d", "month"],
    ["Year", "1y", "year"],
    ["", "全期間", ""],
  ];
  const format = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  let data;
  let period = periods[1];
  let failed = false;
  let loading = false;
  let due = 0;
  let refreshTimer;
  let expiryTimer;

  function node(tag, className, ...children) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.append(...children);
    return element;
  }
  function link(href, label) {
    const a = node("a", "", label);
    a.href = href;
    return a;
  }
  function time(value) {
    const element = node("time", "", format.format(new Date(value)) + " JST");
    element.dateTime = value;
    return element;
  }

  function validDate(value) {
    return typeof value === "string" && Number.isFinite(Date.parse(value));
  }

  function valid(value) {
    return (
      validDate(value?.checkedAt) &&
      Date.parse(value.checkedAt) <= Date.now() &&
      Array.isArray(value.sites) &&
      value.sites.length > 0 &&
      value.sites.every(
        (site) =>
          typeof site.slug === "string" &&
          /^[a-z0-9-]+$/.test(site.slug) &&
          typeof site.name === "string" &&
          ["up", "down", "degraded"].includes(site.status),
      ) &&
      Array.isArray(value.issues) &&
      value.issues.every(
        (issue) =>
          Number.isSafeInteger(issue.number) &&
          ["open", "closed"].includes(issue.state) &&
          ["status", "maintenance"].includes(issue.kind) &&
          Array.isArray(issue.sites) &&
          typeof issue.title === "string" &&
          typeof issue.body === "string" &&
          validDate(issue.created_at) &&
          [issue.start, issue.end, issue.closed_at].every(
            (date) => date == null || validDate(date),
          ) &&
          Array.isArray(issue.comments) &&
          issue.comments.every(
            (comment) => validDate(comment.created_at) && typeof comment.body === "string",
          ),
      )
    );
  }

  function header(title, fresh) {
    const notice = node("div", "monitor");
    notice.setAttribute("role", "status");
    if (data) notice.append("最終確認 ", time(data.checkedAt));
    if (!fresh) {
      const reason = failed ? "監視結果を取得できないため" : "最後の監視から15分以上経過したため";
      notice.append(node("strong", "", reason + "、現在の稼働状況は不明です。"));
    }
    const head = node("header", "", node("h1", "", title));
    if (location.pathname === "/") head.className = "overview";
    else head.append(link("/", "← 稼働状況へ戻る"));
    head.append(notice);
    head.dataset.monitor = fresh ? "fresh" : "unknown";
    return head;
  }

  function graph(site) {
    const img = node("img", "trend");
    img.alt = "";
    const suffix = period[2] ? "-" + period[2] : "";
    img.src = `${raw}/master/graphs/${site.slug}/response-time${suffix}.png`;
    return img;
  }
  function metrics(site) {
    const key = period[0];
    return node(
      "div",
      "metrics",
      "稼働率 ",
      node("span", "data", site["uptime" + key] ?? "—"),
      " 平均応答 ",
      node("span", "data", (site["time" + key] ?? "—") + " ms"),
    );
  }
  function chooser(title) {
    const form = node("form", "f r");
    form.setAttribute("aria-label", "集計期間");
    for (const option of periods) {
      const input = node("input");
      input.name = "period";
      input.type = "radio";
      input.id = "period-" + option[2];
      input.checked = option === period;
      const label = node("label", "", option[1]);
      label.htmlFor = input.id;
      input.onchange = () => {
        period = option;
        render();
      };
      form.append(input, label);
    }
    return node("div", "f", node("h2", "", title), form);
  }

  function issueList(title, issues) {
    if (!issues.length) return;
    const section = node("section", "records", node("h2", "", title));
    for (const issue of issues) {
      const active = issue.state === "open" && issue.kind === "status";
      const dates = node("div", "", time(issue.start || issue.created_at));
      const end = issue.end || issue.closed_at;
      if (end) dates.append(" 〜 ", time(end));
      section.append(
        node(
          "article",
          active ? "link down down-active" : "link",
          node(
            "div",
            "f",
            node("div", "", node("h4", "", issue.title), dates),
            node("div", "f r", link("/incident/" + issue.number, "記録 #" + issue.number + " →")),
          ),
        ),
      );
    }
    root.append(section);
  }

  const labels = { up: "正常", degraded: "低下", down: "障害", unknown: "不明" };
  const dayFormat = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  function timeline(site, fresh) {
    const bars = node("div", "days");
    const slider = node("input");
    slider.type = "range";
    slider.id = "day-" + site.slug;
    slider.min = 0;
    slider.max = 89;
    slider.value = 89;
    slider.setAttribute("aria-label", site.name + " の日別の稼働状況");
    const output = node("output");
    output.htmlFor = slider.id;
    const days = [];
    // 端末のタイムゾーンにかかわらず、最終確認日の日本時間を右端にする。
    const end = Date.parse(data.checkedAt) + 9 * 3600_000;
    for (let i = 0; i < 90; i++) {
      const date = new Date(end - (89 - i) * 86400_000);
      const key = date.toISOString().slice(0, 10);
      let status = site.daily?.[key];
      if (i === 89) {
        if (!fresh && status === "up") status = undefined;
        if (fresh && !status) status = site.status;
      }
      if (!["up", "down", "degraded"].includes(status)) status = "unknown";
      const label = date.getUTCMonth() + 1 + "月" + date.getUTCDate() + "日";
      days.push({ label, state: status === "unknown" ? "記録なし" : labels[status] });
      bars.append(node("span", status));
    }
    let selected;
    function show(index) {
      selected?.classList.remove("selected");
      selected = bars.children[index];
      selected.classList.add("selected");
      const day = days[index];
      output.textContent = day.label + "　" + day.state;
      slider.setAttribute("aria-valuetext", output.textContent);
    }
    // タッチでは range に自動でフォーカスしないブラウザもある。
    slider.onpointerdown = () => slider.focus({ preventScroll: true });
    slider.oninput = () => show(slider.valueAsNumber);
    slider.onpointermove = (event) => {
      if (event.pointerType !== "mouse" || event.buttons) return;
      slider.value = Math.floor((90 * event.offsetX) / slider.clientWidth);
      show(slider.valueAsNumber);
    };
    show(89);
    bars.append(slider);
    return node(
      "div",
      "timeline",
      bars,
      node(
        "div",
        "scale",
        node("span", "", days[0].label),
        output,
        node("span", "", days[89].label),
      ),
    );
  }

  function pastIncidents(issues) {
    const section = node("section", "past", node("h2", "", "過去の障害"));
    if (!issues.length) section.append(node("p", "", "過去の障害の記録はありません。"));
    let last;
    for (const issue of issues.sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
    )) {
      const day = dayFormat.format(new Date(issue.created_at));
      if (last !== day) section.append(node("h3", "", day));
      last = day;
      const dates = node("div", "dates", "解決済み　", time(issue.created_at));
      if (issue.closed_at) dates.append(" 〜 ", time(issue.closed_at));
      section.append(node("div", "entry", link("/incident/" + issue.number, issue.title), dates));
    }
    root.append(section);
  }

  function overview(fresh) {
    const active = data.issues.filter((issue) => issue.kind === "status" && issue.state === "open");
    const maintenance = data.issues.filter((issue) => issue.kind === "maintenance");
    if (fresh) {
      const outage = data.sites.some((site) => site.status === "down");
      const degraded = data.sites.some((site) => site.status === "degraded");
      const status = outage ? "down" : degraded ? "degraded" : active.length ? "down" : "up";
      const text = {
        up: "すべて正常に稼働しています",
        down: "障害が発生しています",
        degraded: "一部のサービスで性能が低下しています",
      };
      const banner = node("article", "summary " + status, text[status]);
      banner.setAttribute("role", "status");
      root.append(banner);
    }
    issueList(fresh ? "発生中の障害" : "最終確認時の障害", active);
    issueList(
      "計画メンテナンス",
      maintenance.filter((issue) => issue.state === "open"),
    );
    const legend = node("div", "legend");
    for (const state of Object.keys(labels))
      legend.append(node("span", state, state === "unknown" ? "記録なし" : labels[state]));
    root.append(node("div", "list-heading", node("h2", "", "過去90日間の稼働状況"), legend));
    const list = node("section", "live-status");
    for (const site of data.sites) {
      const status = fresh ? site.status : "unknown";
      const name = link("/history/" + site.slug, site.name);
      name.id = "history-" + site.slug;
      list.append(
        node(
          "article",
          status,
          node("div", "service", node("h3", "", name), node("span", "state", labels[status])),
          timeline(site, fresh),
        ),
      );
    }
    root.append(list);
    pastIncidents(
      data.issues.filter((issue) => issue.kind === "status" && issue.state === "closed"),
    );
    issueList(
      "過去の計画メンテナンス",
      maintenance.filter((issue) => issue.state === "closed"),
    );
  }

  function historyView(site, fresh) {
    const stats = node("dl");
    stats.append(
      node("dt", "", "状態"),
      node("dd", "", fresh ? labels[site.status] : "不明"),
      node("dt", "", "直近の記録にある応答時間"),
      node("dd", "", site.responseTime + " ms"),
    );
    root.append(
      node(
        "section",
        "",
        stats,
        link(github + "/commits/master/history/" + site.slug + ".yml", "GitHub で変更履歴を見る"),
      ),
      chooser("応答時間"),
      node("article", "history-chart", metrics(site), graph(site)),
    );
    issueList(
      "障害とメンテナンスの記録",
      data.issues.filter((issue) => issue.sites.includes(site.slug)),
    );
  }

  // Issue の本文は信頼しない。自動生成されたコミット参照だけを短くし、文字列として表示する。
  function message(body) {
    return node(
      "p",
      "message",
      body.replace(/\[([^\]]+)\]\(https:\/\/github\.com\/[^)]+\)/g, "$1").replace(/\*\*|`/g, ""),
    );
  }
  function incidentView(issue) {
    const section = node("section", "", node("h2", "", issue.title));
    const dates = node("dl");
    const label =
      issue.kind === "maintenance"
        ? issue.state === "open"
          ? "予定・実施中"
          : "完了"
        : issue.state === "open"
          ? "発生中"
          : "解決済み";
    dates.append(node("dt", "", "記録の状態"), node("dd", "", label));
    dates.append(
      node("dt", "", issue.start ? "開始予定" : "発生"),
      node("dd", "", time(issue.start || issue.created_at)),
    );
    if (issue.end || issue.closed_at)
      dates.append(
        node("dt", "", issue.end ? "終了予定" : "解決"),
        node("dd", "", time(issue.end || issue.closed_at)),
      );
    section.append(
      dates,
      message(issue.body),
      link(github + "/issues/" + issue.number, "GitHub で見る・通知を受け取る"),
    );
    for (const comment of issue.comments) {
      section.append(
        node(
          "article",
          "comment",
          node("h3", "", time(comment.created_at), " · ", comment.author || "GitHub"),
          message(comment.body),
        ),
      );
    }
    root.append(section);
  }

  function render() {
    if (!data && !failed) return;
    const fresh = !failed && Date.parse(data?.checkedAt) + expiry > Date.now();
    const path = location.pathname.replace(/\/$/, "");
    const site = data?.sites.find((site) => path === "/history/" + site.slug);
    const issue = data?.issues.find((issue) => path === "/incident/" + issue.number);
    const title =
      site?.name ||
      (issue
        ? (issue.kind === "maintenance" ? "計画メンテナンス" : "障害") +
          " #" +
          issue.number +
          " の詳細"
        : "p5stage の稼働状況");
    const focus = document.activeElement?.id;
    document.title = path ? title + " · p5stage status" : title;
    root.replaceChildren(header(title, fresh));
    if (!data) root.append(link(github + "/issues", "GitHub で記録を確認する"));
    else if (!path) overview(fresh);
    else if (site) historyView(site, fresh);
    else if (issue) incidentView(issue);
    else root.append(node("p", "", "該当する記録がありません。"));
    if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
  }

  async function update() {
    if (loading || document.hidden) return;
    loading = true;
    clearTimeout(refreshTimer);
    try {
      // 同じ3分間は全閲覧者で同じ URL を利用する。古いデータで時刻を巻き戻さない。
      const bucket = Math.floor(Date.now() / interval);
      const response = await fetch(`${raw}/status-data/status.json?v=${bucket}`, {
        signal: AbortSignal.timeout(10000),
        credentials: "omit",
        redirect: "error",
      });
      if (!response.ok) throw new Error("Static data unavailable");
      const next = await response.json();
      if (!valid(next) || Date.parse(next.checkedAt) < Date.parse(data?.checkedAt))
        throw new Error("Invalid snapshot");
      data = next;
      failed = false;
    } catch {
      failed = true;
    }
    loading = false;
    due = Date.now() + interval;
    refreshTimer = setTimeout(update, interval);
    clearTimeout(expiryTimer);
    const remaining = Date.parse(data?.checkedAt) + expiry - Date.now();
    if (remaining > 0) expiryTimer = setTimeout(render, remaining);
    render();
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      render();
      if (Date.now() >= due) update();
    }
  });
  document.addEventListener("click", (event) => {
    const a = event.target.closest("a");
    if (
      !a ||
      a.origin !== location.origin ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    history.pushState(null, "", a.href);
    render();
    window.scrollTo(0, 0);
  });
  window.addEventListener("popstate", render);
  update();
})();
