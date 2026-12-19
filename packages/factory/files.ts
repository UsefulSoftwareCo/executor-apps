// Whole files up to 4 MiB to and from a computer's workspace, through Factory's presigned links (TDD D8).
import { mutation, number, object, query, string } from "apps";
import { Effect, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { HttpClientRequest } from "effect/http";
import { type FactoryAccount, FactoryApi, FileTooLarge, InvalidFileInput, runTool } from "./factory-api.js";

/** The most the app moves through itself; Executor's session holds a result several times over within 128 MB. */
export const maxFileBytes = 4 * 1024 * 1024;

const computerPath = (computerId: string, fileName: string, action: string) =>
  `/api/v0/computers/${encodeURIComponent(computerId)}/files/${encodeURIComponent(fileName)}/${action}`;

/**
 * The file's name and its path relative to the session's working directory (the computer user's
 * home). Factory refuses absolute paths, `..` and backslashes.
 */
const workspacePath = (path: string) => {
  const trimmed = path.trim();
  const segments = trimmed.split("/");
  const fileName = segments.at(-1) ?? "";
  if (trimmed === "" || trimmed.startsWith("/") || trimmed.includes("\\") || segments.some((segment) => segment === "" || segment === "." || segment === ".."))
    return Effect.fail(new InvalidFileInput({ message: `Use a path relative to the session's working directory, such as notes/todo.txt, not "${path}".` }));
  return Effect.succeed({ path: trimmed, fileName, nested: segments.length > 1 });
};

const UploadSlot = Schema.Struct({
  transferId: Schema.String,
  uploadUrl: Schema.String,
  uploadFormFields: Schema.Record(Schema.String, Schema.String),
});
const UploadDone = Schema.Struct({ fileName: Schema.String, byteLength: Schema.Number });
const DownloadLink = Schema.Struct({ downloadUrl: Schema.String, byteLength: Schema.Number });

const bytesOf = (content: string, encoding: "text" | "base64") => {
  if (encoding === "text") return Effect.succeed(new TextEncoder().encode(content));
  return Result.match(Base64.decode(content.replace(/\s/g, "")), {
    onSuccess: Effect.succeed,
    onFailure: () => Effect.fail(new InvalidFileInput({ message: "content isn't valid base64; send text with encoding: text, or base64 with encoding: base64." })),
  });
};

const tooLarge = (bytes: number, linkTool: string) =>
  new FileTooLarge({
    message: `The file is ${bytes} bytes, over the ${maxFileBytes} bytes (4 MiB) this tool moves.`,
    recovery: {
      action: `Use ${linkTool} for a presigned link and move the bytes yourself.`,
      instructions: "Large files go straight between you and Factory's storage, so they never pass through Executor's session.",
    },
  });

export interface UploadInput {
  readonly computerId: string;
  readonly sessionId: string;
  readonly path: string;
  readonly content: string;
  readonly encoding?: "text" | "base64" | undefined;
  readonly contentType?: string | undefined;
}

/** Writes one file into the computer's workspace: a presigned upload, then complete-upload. */
export const uploadFile = Effect.fn("factory.uploadFile")(function* (input: UploadInput) {
  const api = yield* FactoryApi;
  const target = yield* workspacePath(input.path);
  const encoding = input.encoding ?? "text";
  const bytes = yield* bytesOf(input.content, encoding);
  if (bytes.byteLength > maxFileBytes) return yield* tooLarge(bytes.byteLength, "api.computers.createComputerFileUpload");
  const contentType = input.contentType ?? (encoding === "text" ? "text/plain" : "application/octet-stream");
  const slot = yield* api.post(
    computerPath(input.computerId, target.fileName, "create-upload"),
    { sizeBytes: bytes.byteLength, contentType, sessionId: input.sessionId },
    UploadSlot,
  );
  const form = new FormData();
  for (const [name, value] of Object.entries(slot.uploadFormFields)) form.append(name, value);
  // A copy, because Blob takes only ArrayBuffer-backed views and the decoded bytes may not be.
  form.append("file", new Blob([bytes.slice()], { type: contentType }), target.fileName);
  yield* api.presigned(HttpClientRequest.post(slot.uploadUrl).pipe(HttpClientRequest.bodyFormData(form)));
  const done = yield* api.post(
    computerPath(input.computerId, target.fileName, "complete-upload"),
    target.nested ? { transferId: slot.transferId, sessionId: input.sessionId, destPath: target.path } : { transferId: slot.transferId, sessionId: input.sessionId },
    UploadDone,
  );
  return { path: target.path, byteLength: done.byteLength };
});

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The bytes as text when they are valid UTF-8, else as base64. */
const contentOf = (bytes: Uint8Array) =>
  Result.match(
    Result.try(() => utf8.decode(bytes)),
    {
      onSuccess: (text) => ({ encoding: "text", content: text }),
      onFailure: () => ({ encoding: "base64", content: Base64.encode(bytes) }),
    },
  );

/** Reads one file from the computer's workspace through a presigned download link. */
export const downloadFile = Effect.fn("factory.downloadFile")(function* (input: { readonly computerId: string; readonly sessionId: string; readonly path: string }) {
  const api = yield* FactoryApi;
  const target = yield* workspacePath(input.path);
  const link = yield* api.post(
    computerPath(input.computerId, target.fileName, "create-download"),
    { sessionId: input.sessionId, filePath: target.path },
    DownloadLink,
  );
  if (link.byteLength > maxFileBytes) return yield* tooLarge(link.byteLength, "api.computers.createComputerFileDownload");
  const bytes = yield* api.presigned(HttpClientRequest.get(link.downloadUrl));
  return { path: target.path, byteLength: bytes.byteLength, ...contentOf(bytes) };
});

const fileFields = {
  computerId: string({ minLength: 1 }),
  sessionId: string({ minLength: 1, description: "A session on this computer, such as one api.droid.executeDroidTurn started there. Factory moves files through a session." }),
  path: string({ minLength: 1, description: "Path relative to the session's working directory (the computer user's home), such as notes/todo.txt." }),
};

export const uploadFileTool = (account: FactoryAccount) =>
  mutation(
    {
      description:
        "Write a whole file, up to 4 MiB, into a computer's workspace. Fails if the file already exists. " +
        "Inline content counts toward Executor's 65,536-character program limit, so pass larger content from code or another tool's result. " +
        "For bigger files use api.computers.createComputerFileUpload.",
      input: object({
        ...fileFields,
        content: string({ description: "The file's content: text, or base64 with encoding: base64." }),
        encoding: string({ description: "text (default) or base64." }).optional(),
        contentType: string({ description: "Media type; defaults to text/plain or application/octet-stream." }).optional(),
      }),
      output: object({ path: string(), byteLength: number() }),
    },
    (ctx, input) => {
      const encoding = input.encoding === "base64" ? "base64" : "text";
      return runTool(ctx, account, uploadFile({ ...input, encoding }));
    },
  );

export const downloadFileTool = (account: FactoryAccount) =>
  query(
    {
      description: "Read a whole file, up to 4 MiB, from a computer's workspace: text when it is valid UTF-8, else base64. For bigger files use api.computers.createComputerFileDownload.",
      input: object(fileFields),
      output: object({ path: string(), byteLength: number(), encoding: string({ description: "text or base64" }), content: string() }),
    },
    (ctx, input) => runTool(ctx, account, downloadFile(input)),
  );
