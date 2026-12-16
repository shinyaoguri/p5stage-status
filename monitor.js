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
      (value.monitoringGaps === undefined ||
        (Array.isArray(value.monitoringGaps) &&
          value.monitoringGaps.every(
            (gap, index, all) =>
              validDate(gap?.start) &&
              (index === 0 || Date.parse(all[index - 1].end) <= Date.parse(gap.start)) &&
              (gap.end === null
                ? index === all.length - 1 &&
                  Date.parse(gap.start) <= Date.parse(value.checkedAt) + expiry &&
                  Date.parse(value.checkedAt) + expiry <= Date.now()
                : validDate(gap.end) && Date.parse(gap.end) > Date.parse(gap.start)),
          ))) &&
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
    if (fresh) notice.append(node("span", "monitor-current", "監視結果は最新"));
    if (data) notice.append("最終確認 ", time(data.checkedAt));
    if (!fresh) {
      const reason = failed ? "監視結果を取得できないため" : "監視結果の更新が遅れているため";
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

  const groups = [
    { slug: "web", name: "p5stage 本体", members: ["p5stage", "p5stage-health"] },
    { slug: "edit", name: "エディタ・プレビュー", members: ["editor", "preview"] },
    {
      slug: "view",
      name: "作品の表示・再生",
      members: ["sketch-runner", "runner-sw", "assets", "p5js"],
    },
    { slug: "cast", name: "cast", members: ["cast", "cast-runner"] },
  ];

  // すべての観測が揃ったときだけ正常。欠測があっても既知の障害は隠さない。
  function combined(states) {
    if (states.includes("down")) return "down";
    if (states.includes("degraded")) return "degraded";
    return states.length && states.every((value) => value === "up") ? "up" : "unknown";
  }

  // 閲覧者が開閉した状態は再取得や詳細から戻ったときも維持する。
  // 異常の発生と復旧で自動開閉した場合は、次の状態に持ち越さない。
  const expanded = new Map();
  function disclosure(slug, name, panel, status) {
    const button = node("button", "service", node("span", "group-name", name));
    button.id = "toggle-" + slug;
    button.type = "button";
    panel.id = "members-" + slug;
    button.setAttribute("aria-controls", panel.id);
    if (labels[status]) button.append(node("span", "state", labels[status]));
    const auto = status === "down" || status === "degraded" || status === "alert";
    if (expanded.get(slug)?.status !== status) expanded.delete(slug);
    function toggle(open) {
      panel.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
    }
    toggle(expanded.get(slug)?.open ?? auto);
    button.onclick = () => {
      toggle(panel.hidden);
      expanded.set(slug, { status, open: !panel.hidden });
    };
    return button;
  }

  function member(site, status) {
    const name = link("/history/" + site.slug, site.name);
    name.id = "history-" + site.slug;
    return node("div", "member " + status, name, node("span", "", labels[status]));
  }

  function externalOnly(issue) {
    return issue.sites.length === 1 && issue.sites[0] === "github";
  }

  function externalService(site, fresh, issues) {
    const status = fresh ? site.status : "unknown";
    const panel = node("div", "members", member(site, status));
    const active = issues.filter((issue) => issue.state === "open");
    const past = issues.filter((issue) => issue.state === "closed");
    for (const issue of active) panel.append(link("/incident/" + issue.number, issue.title));
    if (past.length) panel.append(pastIncidents(past));
    const warning = fresh && (status !== "up" || active.length > 0);
    const name = warning ? "外部サービスに関するお知らせ" : "外部サービス（GitHub）";
    const button = disclosure("external", name, panel, warning ? "alert" : null);
    return {
      warning,
      section: node("section", warning ? "external alert" : "external", button, panel),
    };
  }

  const dayMs = 86400_000;
  const jst = 9 * 3600_000;

  // 公開済みの空白に、時計が期限を越えてから次の公開までの区間を加える。
  // 取得に失敗しただけでは、ほかの閲覧者にも影響があるとは判断できない。
  function monitoringGaps(fresh, today) {
    const cutoff = today - 89 * dayMs - jst;
    const gaps = (data.monitoringGaps ?? []).filter(
      (gap) => !gap.end || Date.parse(gap.end) > cutoff,
    );
    if (!fresh && !failed && gaps.at(-1)?.end !== null) {
      gaps.push({ start: new Date(Date.parse(data.checkedAt) + expiry).toISOString(), end: null });
    }
    return gaps;
  }

  function monitoringHistory(gaps) {
    const panel = node("div", "gap-history");
    const list = node("ul");
    for (const gap of [...gaps].reverse()) {
      list.append(node("li", "", time(gap.start), " 〜 ", gap.end ? time(gap.end) : "継続中"));
    }
    panel.append(
      node(
        "p",
        "",
        "最終確認から15分以上経ち、新しい監視結果を確認できなかった時間です。この間のサービスの稼働状況は不明です。",
      ),
      list,
    );
    const ongoing = gaps.at(-1).end === null;
    const button = disclosure("monitoring", "監視の空白", panel, ongoing ? "alert" : null);
    button.append(
      node("span", "gap-count", ongoing ? "継続中" : "過去90日間 · " + gaps.length + "件"),
    );
    return node("section", "monitoring", button, panel);
  }

  // [開始, 終了) を日本時間の暦日ごとに切り分ける。深夜0時終了なら前日だけ。
  function dailyGaps(gaps, today) {
    const result = new Map();
    const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
    for (const gap of gaps) {
      const start = Date.parse(gap.start) + jst;
      const end = gap.end ? Date.parse(gap.end) + jst : Infinity;
      const first = Math.max(Math.floor(start / dayMs) * dayMs, today - 89 * dayMs);
      for (let day = first; day <= today && day < end; day += dayMs) {
        const from = clock(Math.max(day, start));
        const to = !gap.end && day === today ? "継続中" : end >= day + dayMs ? "24:00" : clock(end);
        if (!result.has(day)) result.set(day, []);
        result.get(day).push(from + "〜" + to);
      }
    }
    return result;
  }

  function timeline(group, fresh, today, gaps) {
    const bars = node("div", "days");
    const slider = node("input");
    slider.type = "range";
    slider.id = "day-" + group.slug;
    slider.min = 0;
    slider.max = 89;
    slider.value = 89;
    slider.setAttribute("aria-label", group.name + " の日別の稼働状況");
    const output = node("output");
    output.htmlFor = slider.id;
    const days = [];
    const checkedDay = new Date(Date.parse(data.checkedAt) + jst).toISOString().slice(0, 10);
    for (let i = 0; i < 90; i++) {
      const date = new Date(today - (89 - i) * dayMs);
      const key = date.toISOString().slice(0, 10);
      const states = group.sites.map((site) => site?.daily?.[key]);
      if (key === checkedDay) {
        // 旧形式には日別記録がない。新しい観測結果がある当日だけ現在値で補う。
        group.sites.forEach((site, index) => {
          if (fresh && !site?.daily) states[index] = site?.status;
        });
        states.push(group.status);
      }
      const status = combined(states);
      const label = date.getUTCMonth() + 1 + "月" + date.getUTCDate() + "日";
      const ranges = gaps.get(date.getTime());
      let state = status === "unknown" ? "記録なし" : labels[status];
      let style = status;
      if (ranges) {
        const incident = status === "down" || status === "degraded";
        style = incident ? status + " gap" : "gap";
        state = (incident ? state + "・" : "") + "監視の空白 " + ranges.join("、");
      }
      days.push({ label, state });
      bars.append(node("span", style));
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
    return section;
  }

  function overview(fresh) {
    const bySlug = new Map(data.sites.map((site) => [site.slug, site]));
    const githubSite = bySlug.get("github");
    const incidents = data.issues.filter((issue) => issue.kind === "status");
    const internal = incidents.filter((issue) => !githubSite || !externalOnly(issue));
    const active = internal.filter((issue) => issue.state === "open");
    const maintenance = data.issues.filter((issue) => issue.kind === "maintenance");
    const affected = new Set(active.flatMap((issue) => issue.sites));
    const current = (site) => {
      if (!fresh || !site) return "unknown";
      return site.status === "up" && affected.has(site.slug) ? "down" : site.status;
    };
    const rows = groups.map((group) => {
      const sites = group.members.map((slug) => bySlug.get(slug));
      return { ...group, sites, status: combined(sites.map(current)) };
    });
    if (fresh) {
      let status = combined(rows.map((row) => row.status));
      if (active.some((issue) => !issue.sites.length) || (active.length && status === "up"))
        status = "down";
      const text = {
        up: "p5stage は正常に稼働中です",
        down: "障害が発生しています",
        degraded: "一部のサービスで性能が低下しています",
        unknown: "一部の稼働状況を確認できません",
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
    const external =
      githubSite && externalService(githubSite, fresh, incidents.filter(externalOnly));
    if (external?.warning) root.append(external.section);
    const today = Math.floor((Date.now() + jst) / dayMs) * dayMs;
    const gaps = monitoringGaps(fresh, today);
    const ranges = dailyGaps(gaps, today);
    const legend = node("div", "legend");
    for (const state of Object.keys(labels))
      legend.append(node("span", state, state === "unknown" ? "記録なし" : labels[state]));
    if (ranges.size) legend.append(node("span", "gap", "監視の空白"));
    root.append(node("div", "list-heading", node("h2", "", "過去90日間の稼働状況"), legend));
    const list = node("section", "live-status");
    for (const row of rows) {
      const panel = node("div", "members");
      for (const site of row.sites) {
        if (site) panel.append(member(site, current(site)));
        else panel.append(node("p", "", "監視結果の一部を取得できません。"));
      }
      const button = disclosure(row.slug, row.name, panel, row.status);
      list.append(
        node(
          "article",
          row.status,
          node("h3", "", button),
          timeline(row, fresh, today, ranges),
          panel,
        ),
      );
    }
    root.append(list);
    if (gaps.length) root.append(monitoringHistory(gaps));
    if (external && !external.warning) root.append(external.section);
    root.append(pastIncidents(internal.filter((issue) => issue.state === "closed")));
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
