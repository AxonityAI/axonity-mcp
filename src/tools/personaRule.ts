/**
 * The persona rule, in one place, for every description that has to say it.
 *
 * It is the platform's rule (`prompt_placement_rules.md` §1 and §7, served live
 * by `GET /api/v1/authoring/prompt-placement` and appended to
 * `axonity_conventions`), and Flow checks it when an agent is written
 * (`placementWarnings` on the answer) and again at publication. These words
 * only point the author the right way BEFORE the first write; the numbers and
 * the verdict are Flow's.
 */

/** Said once, short enough for a tool description. */
export const PERSONA_RULE =
  "A persona is only WHO THE AGENT IS — at most 1,500 characters, with no " +
  "steps and no tool or field names. Put each other sentence where it belongs: " +
  "a hard rule that holds in every workflow → a POLICY; reference material → " +
  "a REFERENCE DOC; the working instructions of one step → that step's " +
  "ACTIVITIES (or a SKILL). Link them with attach_policy_to_agent, " +
  "attach_reference_to_agent and attach_skill_to_agent.";

/** What an agent write answers, and what it does to a publication request. */
export const PLACEMENT_WARNINGS_NOTE =
  "The answer carries `placementWarnings` when this write set the persona: a " +
  "list of `{ code, blocksPublish, message, homes, excerpt, line }` saying " +
  "what in the persona belongs elsewhere and where (`homes`). The write has " +
  "succeeded, but a finding with `blocksPublish: true` stops the agent's " +
  "publication, and request_publish_agent / request_publish_bulk are not " +
  "sent while this session's last write of the agent still has a finding. " +
  "Move the content, update the persona, and read the answer again: an empty " +
  "list is clean.";
