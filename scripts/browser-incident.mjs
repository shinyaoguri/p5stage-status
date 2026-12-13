import { pathToFileURL } from "node:url";
const marker = "<!-- p5stage-browser-monitor -->";
const signature = "\n\n---\n<sub>🤖 Assisted by Codex (GPT-6)</sub>";

export async function report(api, result, link) {
  if (!["success", "failure"].includes(result)) return;
  const open = await api("issues?state=open&labels=status&per_page=100");
  const issue = open.find(
    (item) => item.user.login === "github-actions[bot]" && item.body?.startsWith(marker),
  );
  if (result === "failure" && !issue) {
    await api("issues", {
      title: "ブラウザでの動作確認に失敗しています",
      body:
        marker +
        "\n公式見本の描画、未ログインでの編集と再実行、画像読込のいずれかを再試行しても確認できませんでした。" +
        `\n\n[実行ログ](${link})` +
        signature,
      labels: ["status"],
    });
  } else if (result === "success" && issue) {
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
