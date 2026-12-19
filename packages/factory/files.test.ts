// Whole-file transfer over a fake Factory and a fake presigned storage. Run with `bun test packages/factory`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect } from "effect";
import { syntheticKey, withFakeFactory } from "./fake-factory.ts";
import { downloadFile, maxFileBytes, uploadFile } from "./files.ts";

const storageUrl = "https://assembly-file-uploads-prod.s3.us-west-1.amazonaws.com/";
const computerId = "computer-1";
const sessionId = "session-1";

const uploadAnswers = (request: Request) => {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/create-upload"))
    return Response.json({ transferId: "transfer-1", expiresAt: 1, uploadUrl: storageUrl, uploadFormFields: { key: "uploads/transfer-1", Policy: "signed-policy" } });
  if (request.url === storageUrl) return new Response(null, { status: 204 });
  return Response.json({ transferId: "transfer-1", fileName: "todo.txt", byteLength: 11 });
};

test("given 4 MiB plus one byte, uploadFile refuses with FileTooLarge before any request", async () => {
  const { provide, requests } = withFakeFactory(uploadAnswers);
  const oneByteOverTheCap = "x".repeat(maxFileBytes + 1);

  const failure = await Effect.runPromise(Effect.flip(provide(uploadFile({ computerId, sessionId, path: "big.txt", content: oneByteOverTheCap }))));

  assert.equal(failure._tag, "FileTooLarge");
  assert.equal(requests.length, 0);
});

test("given a path that climbs out of the working directory, uploadFile refuses before any request", async () => {
  const { provide, requests } = withFakeFactory(uploadAnswers);

  const failure = await Effect.runPromise(Effect.flip(provide(uploadFile({ computerId, sessionId, path: "../etc/passwd", content: "x" }))));

  assert.deepEqual([failure._tag, requests.length], ["InvalidFileInput", 0]);
});

test("uploadFile asks Factory for a link, posts the form fields and file to storage without the key, then completes into the nested path", async () => {
  const { provide, requests } = withFakeFactory(uploadAnswers);

  const result = await Effect.runPromise(provide(uploadFile({ computerId, sessionId, path: "notes/todo.txt", content: "buy milk\n" })));

  assert.deepEqual(result, { path: "notes/todo.txt", byteLength: 11 });
  const [create, store, complete] = requests;
  assert.equal(create?.url, `https://api.factory.ai/api/v0/computers/${computerId}/files/todo.txt/create-upload`);
  assert.deepEqual(await create?.json(), { sizeBytes: 9, contentType: "text/plain", sessionId });
  assert.equal(store?.url, storageUrl);
  assert.equal(store?.headers.get("authorization"), null);
  const form = await store?.formData();
  assert.deepEqual([form?.get("key"), form?.get("Policy"), await (form?.get("file") as File | null)?.text()], ["uploads/transfer-1", "signed-policy", "buy milk\n"]);
  assert.equal(complete?.url, `https://api.factory.ai/api/v0/computers/${computerId}/files/todo.txt/complete-upload`);
  assert.deepEqual(await complete?.json(), { transferId: "transfer-1", sessionId, destPath: "notes/todo.txt" });
  assert.equal(complete?.headers.get("authorization"), `Bearer ${syntheticKey}`);
});

test("given a file that isn't UTF-8, downloadFile returns it as base64", async () => {
  const pngSignature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { provide } = withFakeFactory((request) =>
    request.url === storageUrl ? new Response(pngSignature) : Response.json({ transferId: "transfer-2", expiresAt: 1, downloadUrl: storageUrl, byteLength: 8 }),
  );

  const file = await Effect.runPromise(provide(downloadFile({ computerId, sessionId, path: "image.png" })));

  assert.deepEqual(file, { path: "image.png", byteLength: 8, encoding: "base64", content: "iVBORw0KGgo=" });
});

test("given a download Factory says is over 4 MiB, downloadFile refuses before fetching it", async () => {
  const { provide, requests } = withFakeFactory(() => Response.json({ transferId: "transfer-3", expiresAt: 1, downloadUrl: storageUrl, byteLength: maxFileBytes + 1 }));

  const failure = await Effect.runPromise(Effect.flip(provide(downloadFile({ computerId, sessionId, path: "big.bin" }))));

  assert.equal(failure._tag, "FileTooLarge");
  assert.equal(requests.filter((request) => request.url === storageUrl).length, 0);
});
