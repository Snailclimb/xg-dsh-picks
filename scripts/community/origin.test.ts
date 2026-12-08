import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOrigin } from "../../src/server/community/http";

test("accepts the browser's loopback origin when Next rebuilds the request URL with localhost", () => {
  const previous = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_URL = "http://127.0.0.1:3213";
  try {
    const request = new Request("http://localhost:3231/api/plugins/example/rating", {
      method: "PUT", headers: { origin: "http://127.0.0.1:3231" },
    });
    assert.doesNotThrow(() => checkOrigin(request));
    for (const origin of ["http://127.0.0.1:3232", "http://example.test:3231", "https://localhost:3231"]) {
      const other = new Request(request.url, { method: "PUT", headers: { origin } });
      assert.throws(() => checkOrigin(other), { code: "CROSS_ORIGIN" });
    }
  } finally {
    if (previous === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = previous;
  }
});

test("production does not trust a matching attacker-controlled Host and Origin", () => {
  const previous = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_URL = "https://trusted.example";
  try {
    assert.throws(() => checkOrigin(new Request("https://other.example/api/feedback", {
      method: "POST", headers: { origin: "https://other.example" },
    })), { code: "CROSS_ORIGIN" });
    assert.doesNotThrow(() => checkOrigin(new Request("https://trusted.example/api/feedback", {
      method: "POST", headers: { origin: "https://trusted.example" },
    })));
  } finally {
    if (previous === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = previous;
  }
});
