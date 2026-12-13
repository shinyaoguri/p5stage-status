import { pathToFileURL } from "node:url";
const marker = "<!-- p5stage-browser-monitor -->";
const signature = "\n\n---\n<sub>🤖 Assisted by Codex (GPT-6)</sub>";

export async function report(api, result, link) {
  if (!["success", "failure", "blocked"].includes(result)) return;
  const open = await api("issues?state=open&creator=github-actions%5Bbot%5D&per_page=100");
  const issue = open.find(
    (item) => item.user.login === "github-actions[bot]" && item.body?.startsWith(marker),
  );
  if (result !== "success") {
    const blocked = result === "blocked";
    const title = blocked
      ? "確認画面のためブラウザでの動作を確認できません"
      : "ブラウザでの動作確認に失敗しています";
    if (issue?.title === title) return;
    const reason = blocked
      ? "Cloudflare の確認画面が監視用ブラウザに表示されました。利用者のブラウザで動作するかは不明です。"
      : "公式見本の描画、未ログインでの編集と再実行、画像読込のいずれかを再試行しても確認できませんでした。";
    const previous = issue
      ? issue.body.split("### 前回の記録")[0].replace(marker, "").replace(signature, "").trim()
      : "";
    const body =
      marker +
      "\n" +
      reason +
      `\n\n[実行ログ](${link})` +
      (previous ? "\n\n### 前回の記録\n" + previous : "") +
      signature;
    // Upptime は status ラベルをサイト障害に数える。監視の制限は別に記録する。
    const labels = (issue?.labels || [])
      .map((label) => label.name ?? label)
      .filter((name) => !["monitor-blocked", "status"].includes(name));
    labels.push(blocked ? "monitor-blocked" : "status");
    await api(issue ? `issues/${issue.number}` : "issues", { title, body, labels });
  } else if (issue) {
    await api(`issues/${issue.number}`, {
      state: "closed",
      body: issue.body.replace(signature, "") + `\n\n[復旧を確認しました](${link})` + signature,
    });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GH_TOKEN, RESULT, GITHUB_RUN_ID } = process.env;
  await report(
    async (path, body) => {
      const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
        method: !body ? "GET" : path === "issues" ? "POST" : "PATCH",
        headers: { Authorization: `Bearer ${GH_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`Issue API HTTP ${response.status}`);
      return response.json();
    },
    RESULT,
    `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
  );
}
