// A finished gog run as the tool returns it, whatever gog's exit code.
import { Option, Schema } from "effect";
import type { GogRunOutput } from "./gateway.js";

export type GogResult = {
  readonly exitCode: number;
  /** gog's stdout, parsed when it is JSON; the text itself when it isn't, or was cut off. */
  readonly result: Schema.Json;
  readonly stderr: string;
  readonly files: readonly never[];
  readonly stdoutTruncated: boolean;
  readonly filesTruncated: boolean;
};

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

export const envelope = (answer: GogRunOutput): GogResult => ({
  exitCode: answer.exit_code,
  result: answer.stdout_truncated ? answer.stdout : Option.getOrElse(parseJson(answer.stdout), () => answer.stdout),
  stderr: answer.stderr,
  files: [],
  stdoutTruncated: answer.stdout_truncated,
  filesTruncated: answer.files_truncated,
});
