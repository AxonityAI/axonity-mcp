/**
 * `verify_table_relationship` (axonity-mcp#199): Flow's own check of a table
 * relationship against the data. `update_table_relationship` can set the
 * `verified` mark; this is the route that looks at the values first. The answer
 * is forwarded whole, as `list_data_table_rows` does, so the missing values
 * are read page by page.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import { guard, jsonResult } from "./result.js";
import { pathId, seg } from "../ids.js";

const BASE = "/api/v1/table-relationships";

export function registerTableRelationshipVerify(server: McpServer, client: AxonityClient): void {
  server.tool(
    "verify_table_relationship",
    "Have Flow check one table relationship against the data: every value of " +
      "its from column must exist in its to column. The relationship is " +
      "marked verified (who and when) only when nothing is missing; " +
      "otherwise it is not verified, and one that was is no longer. " +
      "update_table_relationship with `verified` sets the mark without this check. " +
      "\n\nThe answer is { ok, missingCount, missing, checkedCount, relationship }. " +
      "`missingCount` is how many distinct values the to column lacks; " +
      "`missing` is one page of them: { items, nextCursor, pageSize, hasMore }. " +
      "While hasMore is true you have not seen them all — pass nextCursor " +
      "back as cursor; the check is made again for every page.",
    {
      id: pathId
        .regex(/^[^/]*$/, "An id cannot contain '/'.")
        .describe("The table relationship's id (from list_table_relationships)."),
      limit: z.number().int().positive().optional().describe("Page size of the missing values."),
      cursor: z
        .string()
        .optional()
        .describe("nextCursor from the previous answer's `missing`. Omit for the first page. Never build one."),
    },
    async ({ id, limit, cursor }) =>
      guard(async () =>
        jsonResult(await client.post(`${BASE}/${seg(id)}/verify`, undefined, { limit, cursor })),
      ),
  );
}
