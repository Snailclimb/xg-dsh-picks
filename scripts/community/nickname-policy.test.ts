import assert from "node:assert/strict";
import { test } from "node:test";
import terms from "../../src/server/community/moderation-terms.json";
import { commentReviewLabels, matchesNicknameTerms } from "../../src/server/community/nickname-policy";

test("reserved names use exact matches and high-confidence phrases match inside nicknames", () => {
  for (const name of terms.nicknameExact) assert.ok(matchesNicknameTerms(name), name);
  for (const group of [...Object.values(terms.nicknameOnlyContains), ...Object.values(terms.nicknameBlockAndCommentReview)]) {
    for (const term of group) assert.ok(matchesNicknameTerms("小" + term + "呀"), term);
  }
  for (const name of ["ＡＤＭＩＮ", "ＤＳＨnav · 客服", "刷單\u200b返利"]) {
    assert.ok(matchesNicknameTerms(name), name);
  }
});

test("ordinary plugin vocabulary and comment-only signals do not flag a nickname", () => {
  for (const name of [
    "AdminTools", "Linux管理员笔记", "DeepSeek插件作者", "API Key 管理器", "Token计数器",
    "Cookie编辑器", "跑分实验室", "GitHub Star 趋势", "安全研究员",
    ...Object.values(terms.commentReviewOnly).flat(),
  ]) assert.equal(matchesNicknameTerms(name), false, name);
});

test("comment terms flag context for staff without applying nickname reservations", () => {
  assert.deepEqual(commentReviewLabels("请管理员看看 Token 计数器"), []);
  assert.deepEqual(commentReviewLabels("有人要求把 Token 发给我，请注意"), ["索取登录凭据"]);
});
