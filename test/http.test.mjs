import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { json } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { createApp } from "../dist/app.js";

let server;
let baseUrl;

before(async () => {
  server = createServer(createApp());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server?.listening) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
});

function postEcho(body, contentType = "application/json") {
  return fetch(`${baseUrl}/echo`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
  });
}

test("GET /health returns a JSON response", async () => {
  const response = await fetch(`${baseUrl}/health?check=1`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/json\b/);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("middleware assigns a different request ID to success and 404 responses", async () => {
  const first = await fetch(`${baseUrl}/health`);
  const second = await fetch(`${baseUrl}/unknown`);
  await Promise.all([first.text(), second.text()]);

  assert.equal(first.status, 200);
  assert.equal(second.status, 404);
  assert.ok(first.headers.get("x-request-id"));
  assert.ok(second.headers.get("x-request-id"));
  assert.notEqual(first.headers.get("x-request-id"), second.headers.get("x-request-id"));
});

test("POST /echo parses JSON and echoes the message", async () => {
  const response = await postEcho(
    JSON.stringify({ message: "你好", extra: true }),
    "application/json; charset=utf-8",
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { message: "你好" });
});

test("POST /echo rejects malformed JSON", async () => {
  const response = await postEcho('{"message":');

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid_request" });
  assert.ok(response.headers.get("x-request-id"));
});

test("POST /echo rejects a non-string message", async () => {
  const response = await postEcho('{"message":42}');

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid_message" });
});

test("POST /echo rejects an empty JSON body without framing headers", async () => {
  const response = await new Promise((resolve, reject) => {
    const req = request(`${baseUrl}/echo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    }, resolve);
    req.removeHeader("Content-Length");
    req.removeHeader("Transfer-Encoding");
    req.on("error", reject);
    req.end();
  });

  const body = await json(response);
  assert.equal(response.statusCode, 400);
  assert.deepEqual(body, { error: "invalid_message" });
});

test("POST /echo rejects a non-JSON Content-Type", async () => {
  const response = await postEcho('{"message":"hello"}', "text/plain");

  assert.equal(response.status, 415);
  assert.deepEqual(await response.json(), { error: "unsupported_media_type" });
});

test("POST /echo rejects an unsupported JSON charset", async () => {
  const response = await postEcho('{"message":"hello"}', "application/json; charset=iso-8859-1");

  assert.equal(response.status, 415);
  assert.deepEqual(await response.json(), { error: "unsupported_media_type" });
});

test("POST /echo rejects a JSON body larger than 16 KiB", async () => {
  const response = await postEcho(JSON.stringify({ message: "x".repeat(16 * 1024) }));

  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "payload_too_large" });
});

test("unmatched path or method reaches the JSON 404 fallback", async () => {
  const requests = [
    fetch(`${baseUrl}/missing`),
    fetch(`${baseUrl}/echo`, { method: "PUT" }),
  ];

  for (const response of await Promise.all(requests)) {
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "not_found" });
  }
});
