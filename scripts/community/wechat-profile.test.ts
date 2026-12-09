import assert from "node:assert/strict";
import { test } from "node:test";
import { validProfileName } from "../../src/lib/profile";
import { generateProfileNickname } from "../../src/lib/profile-nickname";
import { publicProfile } from "../../src/server/community/validation";
import { defaultWechatProfile } from "../../src/server/community/wechat-profile";

const id = "d9104496-50e3-4d37-af82-01313600ce40";
const image = "/community-avatars/antenna-original.svg";

test("all nickname styles match the account's avatar and have stable output", () => {
  const examples = { CUTE: "草莓信号怪", ENGLISH: "MapleRadar", FUNNY: "开会走神的信号塔" } as const;
  for (const style of ["CUTE", "ENGLISH", "FUNNY"] as const) {
    assert.deepEqual(defaultWechatProfile(id, style), { name: examples[style], image });
  }
  assert.deepEqual(defaultWechatProfile(id), defaultWechatProfile(id, "ENGLISH"));

  for (let account = 0; account < 60; account++) {
    const seed = id.slice(0, -2) + account.toString(16).padStart(2, "0");
    for (const style of ["CUTE", "ENGLISH", "FUNNY"] as const) {
      assert.ok(validProfileName(defaultWechatProfile(seed, style).name));
    }
  }
});

test("legacy WeChat placeholders receive a nickname and saved names take priority", () => {
  const row = { id, email: "fixture@wechat.invalid", name: "公众号用户" };
  assert.deepEqual(publicProfile(row), { name: "MapleRadar", image });
  assert.deepEqual(publicProfile({ ...row, approvedNickname: "自选昵称" }), { name: "自选昵称", image });
});

test("public profiles expose only a generated or approved name", () => {
  const legacy = { id, email: "member@example.test", name: "第三方姓名", profileName: "历史姓名", requestedNickname: "申请中" };
  assert.deepEqual(publicProfile(legacy), { name: "MapleRadar", image: null });
  assert.deepEqual(publicProfile({ ...legacy, approvedNickname: "上次已通过" }), { name: "上次已通过", image: null });
});

test("another suggestion replaces an identical nickname while keeping the selected style", () => {
  const indexes = { avatar: 0, style: 0, prefix: 0, subject: 0 };
  const first = generateProfileNickname(indexes);
  assert.equal(first.name, "薄荷小天线");
  assert.deepEqual(generateProfileNickname(indexes, { omit: first.name }), { name: "奶油小天线", character: first.character });
});
