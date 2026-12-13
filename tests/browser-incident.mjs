import { test } from "node:test";
import assert from "node:assert/strict";
import { report } from "../scripts/browser-incident.mjs";

test("障害が続いても起票は一度だけで、復旧したら該当の Issue だけ閉じる", async () => {
  const issues = [];
  const writes = [];
  async function api(path, body) {
    if (!body) {
      assert.match(path, /creator=github-actions/);
      return issues;
    }
    writes.push([path, body]);
    if (path === "issues")
      issues.push({ ...body, number: 42, user: { login: "github-actions[bot]" } });
  }
  await report(api, "success", "run/1");
  assert.equal(writes.length, 0);
  await report(api, "failure", "run/2");
  assert.deepEqual(issues[0].labels, ["status"]);
  assert.match(issues[0].body, /run\/2/);
  await report(api, "failure", "run/3");
  assert.equal(writes.length, 1);
  issues.unshift(
    { ...issues[0], number: 2, user: { login: "other" } },
    { ...issues[0], number: 1, title: "cast", body: "HTTP 404" },
  );
  await report(api, "success", "run/4");
  assert.equal(writes.length, 2);
  assert.equal(writes[1][0], "issues/42");
  assert.equal(writes[1][1].state, "closed");
  assert.match(writes[1][1].body, /run\/4/);
});

test("準備失敗やキャンセルを復旧として扱わない", async () => {
  for (const result of ["", "skipped", "cancelled"]) {
    await report(() => assert.fail(), result, "run");
  }
});

test("確認画面のために測定できないときは通常の失敗と区別し、同じ記録を更新する", async () => {
  let issue;
  let writes = 0;
  async function api(path, body) {
    if (!body) return issue ? [issue] : [];
    writes++;
    if (issue) assert.equal(path, "issues/15");
    issue = { ...issue, ...body, number: 15, user: { login: "github-actions[bot]" } };
  }
  await report(api, "failure", "run/1");
  await report(api, "blocked", "run/2");
  assert.match(issue.title, /確認できません/);
  assert.deepEqual(issue.labels, ["monitor-blocked"]);
  assert.match(issue.body, /Cloudflare/);
  assert.match(issue.body, /run\/1/);
  await report(api, "blocked", "run/3");
  assert.equal(writes, 2);
  await report(api, "failure", "run/4");
  assert.match(issue.title, /失敗/);
  assert.deepEqual(issue.labels, ["status"]);
  await report(api, "success", "run/5");
  assert.equal(issue.state, "closed");
});
