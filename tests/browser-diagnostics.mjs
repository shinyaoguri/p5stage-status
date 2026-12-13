import { test } from "node:test";
import assert from "node:assert/strict";
import check from "../scripts/browser-check.cjs";

test("見本と既知の依存の応答だけを識別する", () => {
  assert.equal(check.resource("https://p5stage.org/?draft=private"), "home");
  assert.equal(check.resource("https://preview.p5stage.org/runner/"), "runner");
  assert.equal(check.resource(check.asset), "probe.png");
  assert.equal(check.resource("https://cdn.jsdelivr.net/npm/p5@2.4.0/lib/p5.min.js"), "p5.js");
  assert.equal(check.resource("https://assets.p5stage.org/a/private/user.png"), undefined);
  assert.equal(check.resource("https://p5stage.org/user/private"), undefined);
});
