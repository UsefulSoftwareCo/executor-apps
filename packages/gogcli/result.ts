// A finished gog run as the tool returns it, whatever gog's exit code.
import { Option, Schema } from "effect";
import type { GogRunOutput } from "./gateway.js";

export type FileBlock =
  | { readonly type: "image"; readonly mimeType: string; readonly data: string }
  | { readonly type: "resource"; readonly resource: { readonly uri: string; readonly mimeType: string; readonly blob: string } };

export type GogResult = {
  readonly exitCode: number;
  /** gog's stdout, parsed when it is JSON; the text itself when it isn't, or was cut off. */
  readonly result: Schema.Json;
  readonly stderr: string;
  /** Each file gog left in the run's folder, `name` relative to it. */
  readonly files: readonly { readonly name: string; readonly size: number; readonly content: FileBlock }[];
  readonly stdoutTruncated: boolean;
  readonly filesTruncated: boolean;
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

export const envelope = (answer: GogRunOutput): GogResult => ({
  exitCode: answer.exit_code,
  result: answer.stdout_truncated ? answer.stdout : Option.getOrElse(parseJson(answer.stdout), () => answer.stdout),
  stderr: answer.stderr,
  files: answer.files.map(({ name, size, content_b64 }) => ({ name, size, content: fileBlock(name, content_b64) })),
  stdoutTruncated: answer.stdout_truncated,
  filesTruncated: answer.files_truncated,
});
