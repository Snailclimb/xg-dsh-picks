import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { isValidPublicId, publicProfileHref } from "../../src/lib/public-profile";
import {
  generatePublicId,
  readPublicProfileCursor,
  toPublicProfileState,
  writePublicProfileCursor,
} from "../../src/server/community/public-profile";

test("public profile id validation and state projection", () => {
  const generated = generatePublicId();
  assert.equal(isValidPublicId(generated), true);
  assert.equal(isValidPublicId("short"), false);
  assert.equal(isValidPublicId("bad/slash/character"), false);
  assert.equal(publicProfileHref(generated), `/u/${generated}`);

  assert.deepEqual(toPublicProfileState({ profilePublic: false, publicId: generated, profileShowFavorites: false }), {
    enabled: false,
    publicId: null,
    href: null,
    showFavorites: false,
  });
  assert.deepEqual(toPublicProfileState({ profilePublic: true, publicId: null, profileShowFavorites: true }), {
    enabled: false,
    publicId: null,
    href: null,
    showFavorites: true,
  });
  assert.deepEqual(toPublicProfileState({ profilePublic: true, publicId: generated, profileShowFavorites: true }), {
    enabled: true,
    publicId: generated,
    href: `/u/${generated}`,
    showFavorites: true,
  });
});

test("public profile activity cursor round-trip and validation", () => {
  const id = randomUUID();
  const at = "2026-12-09T02:00:00.123Z";
  const encoded = writePublicProfileCursor({ at, source: "contribution", id });
  assert.deepEqual(readPublicProfileCursor(encoded), { at, source: "contribution", id });
  assert.equal(readPublicProfileCursor(null), undefined);

  assert.throws(() => readPublicProfileCursor("not-valid-base64!"));
  assert.throws(() => readPublicProfileCursor(Buffer.from(JSON.stringify({ at, source: "other", id })).toString("base64url")));
  assert.throws(() => readPublicProfileCursor(Buffer.from(JSON.stringify({ at, source: "comment", id: "not-uuid" })).toString("base64url")));
});
