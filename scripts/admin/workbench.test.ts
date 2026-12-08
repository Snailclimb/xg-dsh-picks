import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readPreviewStatus } from "../../src/server/admin/workbench";

async function start(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

test("preview health accepts only a local fingerprint and never follows redirects", async () => {
  let redirectedHits = 0;
  const target = await start((_request, response) => {
    redirectedHits++;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ version: "b".repeat(64) }));
  });
  const redirect = await start((_request, response) => {
    response.writeHead(302, { location: target.origin + "/api/preview-version" });
    response.end();
  });
  const previous = process.env.ADMIN_PREVIEW_ORIGIN;
  try {
    process.env.ADMIN_PREVIEW_ORIGIN = redirect.origin;
    const crossed = await readPreviewStatus();
    assert.equal(crossed.state, "unreachable");
    assert.equal(redirectedHits, 0);

    process.env.ADMIN_PREVIEW_ORIGIN = target.origin;
    const valid = await readPreviewStatus();
    assert.equal(valid.state, "reachable");
    assert.equal(valid.version, "b".repeat(64));

    const invalid = await start((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version: "not-a-fingerprint" }));
    });
    try {
      process.env.ADMIN_PREVIEW_ORIGIN = invalid.origin;
      assert.equal((await readPreviewStatus()).state, "unreachable");
    } finally {
      await invalid.close();
    }
  } finally {
    if (previous === undefined) delete process.env.ADMIN_PREVIEW_ORIGIN;
    else process.env.ADMIN_PREVIEW_ORIGIN = previous;
    await redirect.close();
    await target.close();
  }
});
