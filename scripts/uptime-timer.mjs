import { pathToFileURL } from "node:url";

export async function tick(api, runId, now = Date.now()) {
  // 存在しない Environment は保護規則なしで自動作成される。待機を確認できない場合は
  // 自分を再起動しない。GitHub とランナーの時計のずれに 10 秒だけ余裕を持たせる。
  const run = await api(`runs/${runId}`);
  if (!(now - Date.parse(run.created_at) >= 170_000)) {
    throw new Error("Check the 3-minute wait timer on uptime-delay");
  }

  // 監視の起動だけが失敗しても次の機会は残す。
  await api("workflows/uptime-timer.yml/dispatches", { ref: "master" });
  const {
    workflow_runs: [latest],
  } = await api("workflows/uptime.yml/runs?branch=master&per_page=1");
  if (latest && (latest.status !== "completed" || now - Date.parse(latest.created_at) < 150_000)) {
    console.log("Uptime CI is already running or was recently triggered.");
    return;
  }
  await api("workflows/uptime.yml/dispatches", { ref: "master" });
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
  await tick(github, process.env.GITHUB_RUN_ID);
}
