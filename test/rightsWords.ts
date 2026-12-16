/**
 * Words that say who may call a tool or what a token may do: the refusal says
 * that, not the text. A field the answer carries may be described as what it
 * means (`canDecide`, the `token` field `allow`/`approval`/`deny`, a 202 NOT
 * DONE YET); who may do it never.
 */
export const RIGHTS_WORDS = new RegExp(
  [
    "\\btokens?\\b[^.\\n]{0,30}\\b(may|can|cannot|must)\\b",
    "\\badministrators?\\b",
    "admin only",
    "human-only",
    "\\b(author|write|read) scope\\b",
    "`(author|write)` scope",
    "personal tokens?",
    "service tokens?",
    "closed to",
    "read-only tokens?",
    "not available with",
    "Run actions",
    "Build and change objects",
    "a person's act",
    "through a token",
    "only a (human|person)",
    "\\bmay (you )?decide",
    "whether you (may|can) (approve|decide|reject)",
    "through (your own|any|the|this) tokens?",
    "refuses? it from",
    "\\b403 when",
    "token belongs",
    "belongs to[^.\\n]{0,40}\\btoken",
    "\\b(this|that|your) tokens?\\b",
    "\\btokens?'s (person|owner|clearance|scope|rights)",
    "who minted",
    "person who made",
    "whose (rights|token)",
  ].join("|"),
  "i",
);
