/**
 * Ask whether the platform already has something, and get a literal hit with
 * its source (axonity-mcp#177).
 *
 * An agent said "that is not possible" for things the platform does. The facts
 * are already served live — the create contracts, the workflow build spec
 * (including the settings per step type, axonity-flow#3468) and the system-tool
 * catalogue — but nobody reads three answers to find one word.
 *
 * The search is LITERAL, by decision (16/12): each word of the question is
 * looked for, case-insensitively, inside the names, codes and descriptions of
 * the three answers. No synonyms, no stemming and no ranking of our own: the
 * hits come in the order of the sources, and which words to ask and what a hit
 * means is the model's work. Nothing is copied from a source and no route is
 * new: the tool only GETs what the three tools above GET.
 *
 * An unreadable source is named in the answer and the others still count.
 * Nothing found is reported as nothing found in these sources, never as a
 * statement about the platform.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import { AxonityApiError } from "../errors.js";
import { ENTITY_CONTRACT_ROUTE } from "./entityContract.js";
import { jsonResult } from "./result.js";

const CONTRACT = "get_entity_authoring_contract";
const SPEC = "get_workflow_authoring_spec";
const STEP_SETTINGS = `${SPEC}: stepSettings`;
const SYSTEM_TOOLS = "list_system_tools";

interface Hit {
  source: string;
  path: string;
  matched: string[];
  text?: string;
}

const matching = (words: string[], text: string): string[] => {
  const lower = text.toLowerCase();
  return words.filter((w) => lower.includes(w.toLowerCase()));
};

/** Every key and every string in `node`, in document order, as hits for `words`. */
function search(source: string, words: string[], node: unknown, path: string, out: Hit[]): void {
  if (typeof node === "string") {
    const matched = matching(words, node);
    if (matched.length > 0) {
      out.push({ source, path, matched, text: node });
    }
  } else if (Array.isArray(node)) {
    node.forEach((item, i) => search(source, words, item, `${path}[${i}]`, out));
  } else if (typeof node === "object" && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      const here = path === "" ? key : `${path}.${key}`;
      const matched = matching(words, key);
      if (matched.length > 0) out.push({ source, path: here, matched });
      search(source, words, value, here, out);
    }
  }
}

const reason = (err: unknown): string =>
  err instanceof AxonityApiError ? `HTTP ${err.status}: ${err.message}` : err instanceof Error ? err.message : String(err);

export function registerFindCapabilityTools(server: McpServer, client: AxonityClient): void {
  server.tool(
    "find_capability",
    "Look for words in what this deploy serves about its own abilities, and get " +
      "every literal hit with its source, its path and the words that fitted. " +
      "It searches, case-insensitively and without synonyms or stemming, the " +
      `names, codes and descriptions of \`${CONTRACT}\`, \`${SPEC}\` (its ` +
      "operations, step types, trigger types, value types, decision evaluators " +
      "and the settings per step type) and `list_system_tools`. The hits come in " +
      "the order of those sources, unranked. " +
      "\n\nNothing found means nothing found in the sources the answer lists " +
      "under `searched`; a source that could not be read, or answered nothing, " +
      "is named under `notSearched`. Read-only.",
    {
      query: z
        .string()
        .min(1)
        .describe("The words to look for, separated by spaces. Each is searched as written."),
    },
    async ({ query }) => {
      const words = [...new Set(query.split(/[^\p{L}\p{N}_]+/u).filter((w) => w !== ""))];
      if (words.length === 0) {
        return { content: [{ type: "text" as const, text: "Give at least one word to look for." }], isError: true };
      }

      const searched: string[] = [];
      const notSearched: { source: string; reason: string }[] = [];
      const hits: Hit[] = [];

      /** The answer of a source, or nothing, with the source named when there is none. */
      const read = async (source: string, route: string): Promise<unknown> => {
        try {
          const data = await client.get(route);
          if (data !== undefined && data !== null) return data;
          notSearched.push({ source, reason: "the answer was empty" });
        } catch (err) {
          notSearched.push({ source, reason: reason(err) });
        }
        return undefined;
      };
      const searchIn = (source: string, data: unknown) => {
        search(source, words, data, "", hits);
        searched.push(source);
      };

      const contract = await read(CONTRACT, ENTITY_CONTRACT_ROUTE);
      if (contract !== undefined) searchIn(CONTRACT, contract);

      const spec = await read(SPEC, "/api/v1/workflows/operations");
      if (spec !== undefined) {
        // the whole answer, so the name `stepSettings` is a key like the others
        searchIn(SPEC, spec);
        if (typeof spec === "object" && spec !== null && "stepSettings" in spec) {
          searched.push(STEP_SETTINGS);
        } else {
          notSearched.push({
            source: STEP_SETTINGS,
            reason: "this deploy's GET /workflows/operations carries no stepSettings",
          });
        }
      }

      const tools = await read(SYSTEM_TOOLS, "/api/v1/system-tools");
      if (tools !== undefined) searchIn(SYSTEM_TOOLS, tools);

      const missing =
        notSearched.length > 0
          ? ` Not searched: ${notSearched.map((n) => `${n.source} (${n.reason})`).join("; ")}.`
          : "";
      const message =
        hits.length > 0
          ? `${hits.length} hit${hits.length === 1 ? "" : "s"}, literal, in the order of the sources.${missing}`
          : searched.length > 0
            ? `Nothing found for ${words.map((w) => `"${w}"`).join(", ")} in ${searched.join(", ")}. ` +
              `This says what these sources hold, not what the platform does.${missing}`
            : `No source could be searched.${missing}`;

      return jsonResult({
        query,
        words,
        found: hits.length > 0,
        hits,
        searched,
        notSearched,
        message,
      });
    },
  );
}
