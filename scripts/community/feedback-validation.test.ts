import assert from "node:assert/strict";
import { test } from "node:test";
import { feedbackInput } from "../../src/server/community/feedback";
import { loginInput, targetLocation } from "../../src/server/community/login-destination";
import { importSubmission } from "../data/candidates";

test("plugin submissions accept a repository name and an optional reason", () => {
  assert.deepEqual(feedbackInput.parse({ kind: "submission", repositoryUrl: "example/plugin" }), {
    kind: "submission", repositoryUrl: "https://github.com/example/plugin", summary: "", subpath: "", npmPackage: null, evidence: "",
  });
  const withReason = feedbackInput.parse({ kind: "submission", repositoryUrl: "https://github.com/example/plugin", summary: "推荐" });
  assert.equal(withReason.kind === "submission" && withReason.summary, "推荐");
  for (const repositoryUrl of ["plugin", "https://github.com@other.test/a/b", "example/../plugin"]) {
    assert.equal(feedbackInput.safeParse({ kind: "submission", repositoryUrl }).success, false);
  }
});

test("feedback login returns to the originating page with its dialog open", () => {
  const input = loginInput.parse({ kind: "feedback", modal: true, directory: "category=interface" });
  assert.equal(targetLocation(input).path, "/?category=interface&feedback=submission");
});

test("a minimal submission can enter the candidate queue", () => {
  const feedback = feedbackInput.parse({ kind: "submission", repositoryUrl: "example/plugin" });
  if (feedback.kind !== "submission") throw new Error("Expected a submission");
  const { repositoryUrl, summary, subpath, npmPackage, evidence } = feedback;
  const queue = { schemaVersion: 1 as const, items: [], queries: {} };
  assert.equal(importSubmission(queue, [], { repositoryUrl, summary, subpath, npmPackage, evidence }), true);
  assert.equal(queue.items.length, 1);
  assert.equal((queue.items[0] as { summary: string }).summary, "");
});
