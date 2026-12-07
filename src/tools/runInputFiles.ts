/**
 * A file a workflow run STARTS with (axonity-flow#1963).
 *
 * A workflow whose start declares a file parameter could not be started from
 * the connector: `start_workflow_run` takes a reference, and nothing here could
 * make one. The platform's start form uploads to `POST /api/v1/run-input-files`
 * (axonity-flow#1824), gets the reference back and puts it in `triggerInput`;
 * this tool is that upload.
 *
 * TWO WAYS IN, ONE ON PURPOSE CHEAP. The connector is a local process beside
 * its MCP client (stdio, see `src/index.ts`), so `path` reads the file where it
 * already is and the bytes never travel through the conversation — a 5 MB PDF
 * is ~6.7 MB of base64 a model would otherwise have to write out. `contentBase64`
 * is for a caller whose file is NOT on the connector's machine. Exactly one.
 *
 * WHAT THE PLATFORM DECIDES, IT SAYS. Which types are read and an empty file
 * are refused by the backend in words (`RunInputFileService`), so this module
 * keeps no list of types and no size of its own: two lists drift. Only a file
 * too large is answered by the body-size guard with a bare 413; the tool adds
 * the file's size in bytes, not a limit nobody serves.
 *
 * `path` READS ANY FILE the connector's user may read, symlinks followed:
 * there is no folder it is held to (decided in the review of #1963: no
 * allow-list setting). The platform cannot tell a tender from a key,
 * so the guard is the person approving each call in their MCP client, and the
 * description and the README say so.
 * What it does check is what only it can know — whether the path is a file on
 * this machine, and whether the text is base64 at all (Node's decoder skips
 * characters it does not know, so a malformed string would upload a different
 * file without a word).
 *
 * The answer is the platform's reference, forwarded unchanged: it goes into
 * `triggerInput` as it is, and anything added to it would ride along into the
 * run (a start settles only the stored fields and keeps the rest).
 */

import { readFile, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import { AxonityApiError } from "../errors.js";
import { pathId, seg } from "../ids.js";
import { guard, jsonResult } from "./result.js";

export const RUN_INPUT_FILES_ROUTE = "/api/v1/run-input-files";

/** Standard base64, padding optional: what `Buffer` encodes, nothing it skips. */
const BASE64_TEXT = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * A media type as a multipart header carries it: `type/subtype`, optional
 * parameters, printable ASCII only. A `Blob` silently empties a type with any
 * other character, and the platform would then see `application/octet-stream`
 * and refuse a file the caller named correctly. This checks the FORM only;
 * which types are read is the platform's answer.
 */
const MEDIA_TYPE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+(\s*;[\x20-\x7e]*)?$/;

/** The bytes of a strict base64 text, or a refusal that says what is wrong. */
export function decodeBase64(text: string): Buffer {
  const compact = text.replace(/\s+/g, "");
  const notBase64 = new Error(
    "`contentBase64` is not base64. Send the file's bytes as standard base64 " +
      "(A–Z, a–z, 0–9, `+`, `/`, padded with `=`); base64url (`-`, `_`) is not " +
      "accepted. Or, if the file is on the machine this connector runs on, " +
      "send `path` instead.",
  );
  if (!BASE64_TEXT.test(compact) || compact.length % 4 === 1) throw notBase64;
  const padded = compact.replace(/=+$/, "");
  const bytes = Buffer.from(padded, "base64");
  // Round trip: the only check that also catches stray bits in the last
  // character, which the decoder drops without a word.
  if (bytes.toString("base64").replace(/=+$/, "") !== padded) throw notBase64;
  return bytes;
}

/**
 * How a refusal of a local file speaks: the parameter that named it, and what
 * to send when the file is not on this machine. `start_workflow_run` reads its
 * `triggerInputPath` through the same reader, with its own words.
 */
export interface LocalFileWords {
  param: string;
  elsewhere: string;
}

const PATH_WORDS: LocalFileWords = {
  param: "path",
  elsewhere: "send its bytes as `contentBase64` instead",
};

/** The bytes at `path` on this machine, or a refusal that says why not. */
export async function readLocalFile(
  path: string,
  words: LocalFileWords = PATH_WORDS,
): Promise<Buffer> {
  if (!isAbsolute(path)) {
    throw new Error(
      `\`${words.param}\` must be an absolute path; got "${path}". A relative ` +
        "path would be read against the connector's working directory, which " +
        "you do not know.",
    );
  }
  let info;
  try {
    info = await stat(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new Error(
        `No file at "${path}" on the machine this connector runs on. ` +
          `\`${words.param}\` is read there, not where you are: if the file is ` +
          `somewhere else, ${words.elsewhere}.`,
      );
    }
    throw new Error(`Cannot read "${path}": ${(err as Error).message}`);
  }
  if (!info.isFile()) {
    throw new Error(`"${path}" is not a regular file. Name the file itself.`);
  }
  try {
    return await readFile(path);
  } catch (err) {
    throw new Error(`Cannot read "${path}": ${(err as Error).message}`);
  }
}

/**
 * A 413 said in words: which file, how many bytes. The platform's body-size
 * guard answers before the upload service can name its own limit, with only
 * "Request body too large" (axonity-flow `middleware/body_size_limit.py`).
 * No route serves that limit, so this names the size the connector knows and
 * invents no limit of its own.
 */
function tooLarge(err: unknown, name: string, size: number): Error | undefined {
  if (!(err instanceof AxonityApiError) || err.status !== 413) return undefined;
  const mb = (size / (1024 * 1024)).toFixed(1);
  return new Error(
    `The platform refused '${name}' as too large (413): it is ${size} bytes ` +
      `(${mb} MB), over the size the platform accepts for one upload. Send a ` +
      "smaller file, or the part of it that matters. " +
      `The platform said: ${err.message}`,
  );
}

const descriptionWith = (howToGive: string): string =>
  "Upload a file that a workflow run will START with, and get back its " +
  "reference `{ fileId, filename, contentType, sizeBytes, sha256 }` — the " +
  "same upload the start form in Axonity makes. Nothing runs; the file is " +
  "only stored. Needs a token with the `author` scope, like start_workflow_run." +
  "\n\nUSE THE REFERENCE in start_workflow_run's `triggerInput`, as returned, " +
  "under a parameter the start declares as a file (`file`), or inside a list " +
  "under one declared as a list of files: `{ \"files\": [ref1, ref2] }`. " +
  "read_workflow_trigger_parameters gives the names and types. One call per " +
  "file. The platform checks only a reference under a declared file " +
  "parameter, and fills its fields from what it stored. Only a start by hand " +
  "(start_workflow_run, or Run in Axonity) takes the file: a webhook, cron or " +
  "conditional start links no upload, and that run cannot read it." +
  "\n\nONE UPLOAD SERVES ONE RUN. The run that starts with it takes it; " +
  "another start with the same fileId is refused (\"no longer available\") — " +
  "upload the file again for every run. An upload no run takes within 24 " +
  "hours is deleted. Once a run takes it, it is kept as long as that run " +
  "exists, and deleted with the run." +
  howToGive +
  "\n\nThe platform decides what it accepts, from `contentType` (an image by " +
  "its bytes), and refuses a type it does not read or an empty file in " +
  "words. A file over its size limit is refused with a 413; this tool then " +
  "names the file's size in bytes. Send a smaller file, or the part that " +
  "matters." +
  "\n\nA PDF, AND ANY FILE TOO BIG TO WRITE OUT AS BASE64, GOES THE OTHER " +
  "WAY: request_run_input_upload, then you PUT the bytes to the URL it gives, " +
  "then confirm_run_input_upload returns this same reference. Base64 passes " +
  "through your own output and does not hold up for a PDF; use this tool " +
  "for a small text or data file only.";

/** How a local connector takes the file: `path` on this machine, or base64. */
const LOCAL_HOW_TO_GIVE =
  "\n\nGIVE THE FILE ONE WAY — exactly one of: `path`, an absolute path to " +
  "the file on the machine this connector runs on (it runs as a local process " +
  "beside your MCP client and reads the file with that user's rights; the " +
  "bytes never pass through the conversation, so prefer it whenever the file " +
  "is there); or `contentBase64`, the file's bytes as standard base64, for a " +
  "caller whose file is not on that machine (an automation, a client " +
  "elsewhere). If the connector runs somewhere else than you, `path` is read " +
  "THERE, and a file it cannot find is reported, never guessed." +
  "\n\nWHAT `path` CAN READ: any file the user running this connector may " +
  "read, following symlinks — there is no folder it is limited to, and the " +
  "platform cannot tell what the file is. So use it only with a connector " +
  "running locally for a person who trusts it, and check the path before a " +
  "call is approved: the MCP client's approval of each call is the guard.";

/**
 * How the HOSTED connector takes the file: base64 only. It runs on the Axonity
 * server, so a `path` would name a file there — the server's own files, never
 * the caller's — and it is refused before anything is read.
 */
const HOSTED_HOW_TO_GIVE =
  "\n\nGIVE THE FILE as `contentBase64`, the file's bytes as standard base64, " +
  "with `filename`. This connector runs on the Axonity server, not on your " +
  "machine, so `path` is refused: it would name a file on that server.";

/** Why a hosted connector refuses `path`, before it reads anything. */
export const HOSTED_PATH_REFUSAL =
  "`path` is not available on the connector Axonity hosts: it runs on the " +
  "Axonity server, so a path would name a file there, not on your machine. " +
  "Send the file's bytes as `contentBase64` with `filename`.";

/** The address upload intents and confirmations live under. */
export const RUN_INPUT_UPLOADS_ROUTE = `${RUN_INPUT_FILES_ROUTE}/uploads`;

/** `a`–`f` and digits, 64 of them: a SHA-256 as hex. The platform binds the URL to it. */
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

/** Whole seconds from now to `expiresAt`, never negative; undefined if not a date. */
function secondsUntil(expiresAt: unknown): number | undefined {
  if (typeof expiresAt !== "string") return undefined;
  const at = Date.parse(expiresAt);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.round((at - Date.now()) / 1000));
}

/** A URL an agent elsewhere cannot reach: this machine's own address. */
function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return (
      host === "localhost" || host.endsWith(".localhost") || host === "::1" ||
      host === "0.0.0.0" || /^127\./.test(host)
    );
  } catch {
    return true; // not a URL at all: nothing an agent can PUT to
  }
}

const REQUEST_UPLOAD_DESCRIPTION =
  "Ask for a signed, single-use URL to PUT a file's bytes to — the way in for " +
  "a PDF and for any file too big to write out as base64 (upload_run_input_file " +
  "base64 does not hold up for a PDF). Nothing is stored by this call. " +
  "You must know the bytes before you ask: give the file's `filename`, " +
  "`contentType`, `sizeBytes` and `sha256` (hex SHA-256 of the bytes, 64 " +
  "characters). The URL is bound to exactly those bytes: another size, " +
  "another type or another hash is refused." +
  "\n\nTHE ANSWER is `{ uploadId, uploadUrl, method: \"PUT\", headers, " +
  "expiresAt, validForSeconds, howTo }`. `uploadUrl` is the COMPLETE address " +
  "as the platform gave it (its public address plus the signed path); the signed token " +
  "in it is the credential, so keep it to yourself and send no Authorization " +
  "header with the PUT. Do the PUT yourself, with exactly the `headers` given " +
  "(Content-Type, and Content-Length = `sizeBytes`) and the raw bytes as the " +
  "body — not base64, not multipart. For example `curl -X PUT -H " +
  "'Content-Type: <contentType>' --data-binary @file '<uploadUrl>'`. The URL " +
  "works ONCE and only until `expiresAt` (`validForSeconds` from now); a " +
  "second PUT is refused, and so is a late one — ask again." +
  "\n\nTHEN call confirm_run_input_upload with `uploadId`: it returns the " +
  "reference `{ fileId, filename, contentType, sizeBytes, sha256 }` that goes " +
  "into start_workflow_run's `triggerInput`, like the one upload_run_input_file " +
  "gives. This needs a client that can make an HTTP PUT (a shell or an HTTP " +
  "tool); an agent that cannot cannot use this route." +
  "\n\nNeeds a token with the `author` scope, like upload_run_input_file.";

const CONFIRM_UPLOAD_DESCRIPTION =
  "Confirm an upload asked for with request_run_input_upload, after you PUT " +
  "the bytes, and get the file's reference `{ fileId, filename, contentType, " +
  "sizeBytes, sha256 }` — forwarded as the platform stored it. Put it in " +
  "start_workflow_run's `triggerInput` under a parameter the start declares " +
  "as a file (or inside a list of files), as upload_run_input_file's " +
  "reference. One upload serves one run, and an upload no run takes within 24 " +
  "hours is deleted. Only the person who asked for the upload can confirm it. " +
  "If the bytes have not arrived (the PUT failed, was refused or expired) the " +
  "platform says so: ask again with request_run_input_upload and PUT again.";

export function registerRunInputFileTools(
  server: McpServer,
  client: AxonityClient,
  options: { hosted?: boolean } = {},
): void {
  const hosted = options.hosted === true;
  server.tool(
    "upload_run_input_file",
    descriptionWith(hosted ? HOSTED_HOW_TO_GIVE : LOCAL_HOW_TO_GIVE),
    {
      path: z
        .string()
        .optional()
        .describe(
          hosted
            ? "Not available on the connector Axonity hosts: it would name a file " +
                "on the Axonity server. Always refused; send `contentBase64`."
            : "Absolute path to the file on the machine this connector runs on. " +
                "Exactly one of `path` or `contentBase64`.",
        ),
      contentBase64: z
        .string()
        .optional()
        .describe(
          hosted
            ? "The file's bytes as standard base64; requires `filename`."
            : "The file's bytes as standard base64. Exactly one of `path` or " +
                "`contentBase64`; requires `filename`.",
        ),
      filename: z
        .string()
        .optional()
        .describe(
          hosted
            ? "The file's name as the run should see it, e.g. `tender.pdf`. Required."
            : "The file's name as the run should see it, e.g. `tender.pdf`. " +
                "Required with `contentBase64`; with `path`, defaults to the " +
                "file's own name.",
        ),
      contentType: z
        .string()
        .describe(
          "The file's media type, e.g. `application/pdf`. The platform reads " +
            "the file by it and refuses a type it does not read.",
        ),
    },
    async ({ path, contentBase64, filename, contentType }) =>
      guard(async () => {
        // Before anything else, and whatever else was sent: nothing on the
        // server's disk is read for a caller of the hosted connector.
        if (hosted && path !== undefined) throw new Error(HOSTED_PATH_REFUSAL);
        if (hosted && contentBase64 === undefined) {
          throw new Error("Give the file as `contentBase64`, with `filename`.");
        }
        if ((path === undefined) === (contentBase64 === undefined)) {
          throw new Error(
            "Give exactly one of `path` or `contentBase64`: `path` for a file " +
              "on the machine this connector runs on, `contentBase64` for one " +
              "that is not.",
          );
        }
        const type = contentType.trim();
        if (!MEDIA_TYPE.test(type)) {
          throw new Error(
            `\`contentType\` must be a media type such as \`application/pdf\`; ` +
              `got ${JSON.stringify(contentType)}.`,
          );
        }

        let bytes: Buffer;
        let name: string;
        if (path !== undefined) {
          bytes = await readLocalFile(path);
          name = filename || basename(path);
        } else {
          if (!filename) {
            throw new Error(
              "`filename` is required with `contentBase64`: the run and the " +
                "people reading it know the file by that name.",
            );
          }
          bytes = decodeBase64(contentBase64!);
          name = filename;
        }

        // Field `file`, with a filename: without one a multipart part is a
        // plain form value, not an upload, and the route answers 422.
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(bytes)], { type }), name);
        try {
          return jsonResult(await client.post(RUN_INPUT_FILES_ROUTE, form));
        } catch (err) {
          throw tooLarge(err, name, bytes.length) ?? err;
        }
      }),
  );

  server.tool(
    "request_run_input_upload",
    REQUEST_UPLOAD_DESCRIPTION,
    {
      filename: z
        .string()
        .min(1)
        .max(1024)
        .describe("The file's name as the run should see it, e.g. `tender.pdf`."),
      contentType: z
        .string()
        .min(1)
        .max(255)
        .describe(
          "The file's media type, e.g. `application/pdf`. The PUT must send " +
            "this exact Content-Type.",
        ),
      sizeBytes: z
        .number()
        .int()
        .min(0)
        .describe(
          "The exact size of the file in bytes. The PUT must send this as Content-Length. " +
            "0 is allowed: an empty file, with the SHA-256 of empty content.",
        ),
      sha256: z
        .string()
        .describe("The hex SHA-256 of the file's bytes (64 hexadecimal characters)."),
    },
    async ({ filename, contentType, sizeBytes, sha256 }) =>
      guard(async () => {
        const type = contentType.trim();
        if (!MEDIA_TYPE.test(type)) {
          throw new Error(
            `\`contentType\` must be a media type such as \`application/pdf\`; ` +
              `got ${JSON.stringify(contentType)}.`,
          );
        }
        if (!SHA256_HEX.test(sha256)) {
          throw new Error(
            "`sha256` must be the hex SHA-256 of the file's bytes: 64 " +
              "hexadecimal characters (e.g. `shasum -a 256 file`).",
          );
        }
        const intent = (await client.post(RUN_INPUT_UPLOADS_ROUTE, {
          filename,
          contentType: type,
          sizeBytes,
          sha256: sha256.toLowerCase(),
        })) as {
          uploadId: string;
          uploadUrl?: unknown;
          expiresAt: string;
          headers: Record<string, string>;
          method?: string;
        };
        // The platform says where its own public address is; this connector
        // only knows the address it reaches the API on, which on the hosted
        // connector is loopback. So the URL is the platform's, as given, and
        // none is ever built here.
        const uploadUrl = intent.uploadUrl;
        if (typeof uploadUrl !== "string" || uploadUrl === "") {
          throw new Error(
            "This backend did not give an upload URL (`uploadUrl`): it is an " +
              "older version than this tool needs. Tell your human the " +
              "environment has to be updated. No address is guessed, because " +
              "this connector does not know the public one.",
          );
        }
        if (isLoopback(uploadUrl)) {
          throw new Error(
            `The platform gave an upload URL on a loopback address (${uploadUrl}) ` +
              "that you cannot reach. Tell your human the environment's public " +
              "address (`app_base_url`) is not set right.",
          );
        }
        const validForSeconds = secondsUntil(intent.expiresAt);
        return jsonResult({
          uploadId: intent.uploadId,
          uploadUrl,
          method: intent.method ?? "PUT",
          headers: intent.headers,
          expiresAt: intent.expiresAt,
          ...(validForSeconds === undefined ? {} : { validForSeconds }),
          howTo:
            "PUT the raw bytes to uploadUrl with exactly these headers and no " +
            "Authorization header, once, before expiresAt; then call " +
            `confirm_run_input_upload with uploadId "${intent.uploadId}".`,
        });
      }),
  );

  server.tool(
    "confirm_run_input_upload",
    CONFIRM_UPLOAD_DESCRIPTION,
    {
      uploadId: pathId.describe("The `uploadId` request_run_input_upload returned."),
    },
    async ({ uploadId }) =>
      guard(async () =>
        jsonResult(await client.get(`${RUN_INPUT_UPLOADS_ROUTE}/${seg(uploadId)}`)),
      ),
  );
}
