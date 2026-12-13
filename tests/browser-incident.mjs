import { test } from "node:test";
import assert from "node:assert/strict";
import { report } from "../scripts/browser-incident.mjs";

test("障害が続いても起票は一度だけで、復旧したら該当の Issue だけ閉じる", async () => {
  const issues = [];
  const writes = [];
  async function api(path, body) {
    if (!body) {
      assert.match(path, /labels=status/);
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
