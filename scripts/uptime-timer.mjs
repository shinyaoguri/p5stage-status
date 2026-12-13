import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export async function tick(api, runId, now = Date.now()) {
  // 存在しない Environment は保護規則なしで自動作成される。待機を確認できない場合は
  // 自分を再起動しない。GitHub とランナーの時計のずれに 10 秒だけ余裕を持たせる。
  const run = await api(`runs/${runId}`);
  if (!(now - Date.parse(run.created_at) >= 170_000)) {
    throw new Error("Check the 3-minute wait timer on uptime-delay");
  }

  // 片方の予約が失敗しても、もう片方は最後まで実行する。
  const results = await Promise.allSettled([
    api("workflows/uptime-timer.yml/dispatches", { ref: "master" }),
    startUptime(api, now),
  ]);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
  // 3 分待機の約5回に1回。PR や再開用の実行も番号を消費するので間隔は目安。
  return { due: run.event === "push" || run.run_number % 5 === 0, checkedAt: results[1].value };
}

async function startUptime(api, now) {
  // 次の監視を起動する前の成功履歴を静的配信にも使う。取得できなければ更新しない。
  const { workflow_runs: runs } = await api("workflows/uptime.yml/runs?branch=master&per_page=5");
  const [latest] = runs;
  const success = runs.find(
    (run) =>
      run.status === "completed" &&
      run.conclusion === "success" &&
      Date.parse(run.updated_at) <= now,
  );
  if (latest && (latest.status !== "completed" || now - Date.parse(latest.created_at) < 150_000)) {
    console.log("Uptime CI is already running or was recently triggered.");
  } else {
    await api("workflows/uptime.yml/dispatches", { ref: "master" });
  }
  return success?.updated_at;
}

async function github(path, body) {
  const url = `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`;
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "p5stage-uptime-timer",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  if (!body) return response.json();
  console.log(`Triggered ${path}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { due, checkedAt } = await tick(github, process.env.GITHUB_RUN_ID);
  appendFileSync(process.env.GITHUB_OUTPUT, `due=${due}\nchecked_at=${checkedAt ?? ""}\n`);
}
