// A finished gog run, or a background job's state, as the tool returns it, whatever gog's exit code.
import { Option, Schema } from "effect";
import type { GogRunOutput, JobState } from "./gateway.js";

export type FileBlock =
  | { readonly type: "image"; readonly mimeType: string; readonly data: string }
  | { readonly type: "resource"; readonly resource: { readonly uri: string; readonly mimeType: string; readonly blob: string } };

type GogFile = { readonly name: string; readonly size: number; readonly content: FileBlock };

export type GogResult = {
  readonly exitCode: number;
  /** gog's stdout, parsed when it is JSON; the text itself when it isn't, or was cut off. */
  readonly result: Schema.Json;
  readonly stderr: string;
  /** Each file gog left in the run's folder, `name` relative to it. */
  readonly files: readonly GogFile[];
  readonly stdoutTruncated: boolean;
  readonly filesTruncated: boolean;
};

/** A job's state. Output is text, since a byte slice can cut JSON; `files` only once the job has ended. */
export type GogJobSnapshot = {
  readonly jobId: string;
  readonly running: boolean;
  readonly exitCode: number | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly stdout: string;
  readonly stdoutBytes: number;
  readonly stdoutSize: number;
  readonly stdoutTruncated: boolean;
  readonly stderr: string;
  readonly stderrBytes: number;
  readonly stderrSize: number;
  readonly stderrTruncated: boolean;
  readonly files?: readonly GogFile[];
  readonly filesTruncated?: boolean;
};

const byExtension: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  html: "text/html",
  json: "application/json",
  eml: "message/rfc822",
  ics: "text/calendar",
  vcf: "text/vcard",
};

const extensionType = (name: string) => byExtension[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];

/**
 * The type the file's first bytes show. A zip's extension decides first, because docx, xlsx and
 * pptx are zips too.
 */
const sniff = (name: string, contentBase64: string): string | undefined => {
  const head = atob(contentBase64.slice(0, 16));
  if (head.startsWith("%PDF")) return "application/pdf";
  if (head.startsWith("\x89PNG")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  if (head.startsWith("PK\x03\x04")) return extensionType(name) ?? "application/zip";
  return undefined;
};

const images = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * One file as a content block, typed from its first bytes, then its extension (TDD D7): Gmail
 * attachments arrive as `.bin`. PNG, JPEG, GIF and WebP are image blocks; anything else is a
 * resource at `gog:///files/<name>`.
 */
export const fileBlock = (name: string, contentBase64: string): FileBlock => {
  const mimeType = sniff(name, contentBase64) ?? extensionType(name) ?? "application/octet-stream";
  if (images.has(mimeType)) return { type: "image", mimeType, data: contentBase64 };
  const uri = `gog:///files/${name.split("/").map(encodeURIComponent).join("/")}`;
  return { type: "resource", resource: { uri, mimeType, blob: contentBase64 } };
};

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const gogFiles = (files: GogRunOutput["files"]): GogFile[] =>
  files.map(({ name, size, content_b64 }) => ({ name, size, content: fileBlock(name, content_b64) }));

export const envelope = (answer: GogRunOutput): GogResult => ({
  exitCode: answer.exit_code,
  result: answer.stdout_truncated ? answer.stdout : Option.getOrElse(parseJson(answer.stdout), () => answer.stdout),
  stderr: answer.stderr,
  files: gogFiles(answer.files),
  stdoutTruncated: answer.stdout_truncated,
  filesTruncated: answer.files_truncated,
});

export const jobSnapshot = (job: JobState): GogJobSnapshot => ({
  jobId: job.job_id,
  running: job.running,
  exitCode: job.exit_code,
  startedAt: job.started_at,
  endedAt: job.ended_at,
  stdout: job.stdout,
  stdoutBytes: job.stdout_bytes,
  stdoutSize: job.stdout_size,
  stdoutTruncated: job.stdout_truncated,
  stderr: job.stderr,
  stderrBytes: job.stderr_bytes,
  stderrSize: job.stderr_size,
  stderrTruncated: job.stderr_truncated,
  // Json output has no undefined, so the keys exist only once the job has ended.
  ...(job.files === undefined ? {} : { files: gogFiles(job.files) }),
  ...(job.files_truncated === undefined ? {} : { filesTruncated: job.files_truncated }),
});
