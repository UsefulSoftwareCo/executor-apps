import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutKey } from "./account.ts";

test("the account result leaves the API key out", () => {
  const account = { account_id: "5f1abc", api_key: "account-key", account_email: "ada@example.com", plan_name: "Free Plan", searches_per_month: 250 };
  assert.deepEqual(withoutKey(account), { account_id: "5f1abc", account_email: "ada@example.com", plan_name: "Free Plan", searches_per_month: 250 });
  assert.doesNotMatch(JSON.stringify(withoutKey(account)), /account-key|api_key/);
});

test("an account answer that is not an object passes through", () => {
  assert.equal(withoutKey("text"), "text");
  assert.equal(withoutKey(null), null);
  assert.deepEqual(withoutKey(["a"]), ["a"]);
});
