/**
 * What a failed run does is on each start, and a step says "If this step fails" in
 * one set of words (axonity-flow R10, #2843 / #2945).
 *
 * The package describes the platform to an agent that edits workflows. After R10 the
 * failure policy and the pause belong to each schedule and conditional start (not the
 * workflow), Retry has settings, a schedule may give its own values to the run, and the
 * old sentence about `config.errorStrategy` is no longer true.
 */
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { CONVENTIONS, registerConventions } from "../src/tools/conventions.js";
import { registerWorkflowMutations } from "../src/tools/workflowMutations.js";

function descriptions(register: (server: never, client: never) => void): Map<string, string> {
  const found = new Map<string, string>();
  const server = {
    tool: (name: string, description: string) => {
      found.set(name, description);
    },
  };
  register(server as never, { get: vi.fn() } as unknown as never);
  return found;
}

const mutations = descriptions((server, client) =>
  registerWorkflowMutations(server, client as unknown as AxonityClient),
);
void registerConventions;

describe("S10 AC1 — the failure policy sits on each schedule and conditional start", () => {
  it("the conventions say so, and name where to write it", () => {
    expect(CONVENTIONS).toMatch(/failure policy[^.]*each schedule and conditional start/i);
    expect(CONVENTIONS).toContain("onFailure");
    expect(CONVENTIONS).toMatch(/requeue.*pause.*fail/s);
  });

  it("says the workflow no longer has one, and that PATCH answers 422", () => {
    expect(CONVENTIONS).toMatch(/PATCH[^.]*onFailure[^.]*422|422[^.]*onFailure/s);
    expect(CONVENTIONS).not.toMatch(/stageId`,\s*\\?`capabilityId`,\s*\\?`valueStreamId`\s+and\s+\\?`onFailure`/);
  });

  it("says a failed run pauses only its own start, and resuming is switching it on", () => {
    expect(CONVENTIONS).toMatch(/pause[^.]*only that start|only that start[^.]*pause/i);
    expect(CONVENTIONS).toMatch(/set_cron_schedule_enabled[^.]*resum|resum[^.]*set_cron_schedule_enabled/is);
  });

  it("replace_workflow_document no longer lists onFailure among the PATCH-only keys", () => {
    const text = mutations.get("replace_workflow_document")!;
    expect(text).not.toMatch(/valueStreamId and onFailure are PATCH-only/);
    expect(text).toMatch(/stageId, capabilityId and valueStreamId are PATCH-only/);
    expect(text).toMatch(/failure policy is on each start/i);
  });
});

describe("S10 AC2 — a step says 'If this step fails' in the platform's words", () => {
  it("names the three words and what each does", () => {
    expect(CONVENTIONS).toContain("If this step fails");
    for (const word of ["retry", "skip", "fail-run"]) {
      expect(CONVENTIONS).toContain(word);
    }
  });

  it("describes the settings of Retry and their bounds", () => {
    expect(CONVENTIONS).toMatch(/contract\.retry/);
    expect(CONVENTIONS).toMatch(/maxAttempts/);
    expect(CONVENTIONS).toMatch(/backoffMs/);
    expect(CONVENTIONS).toMatch(/then/);
    expect(CONVENTIONS).toMatch(/1.{0,6}5/);
    expect(CONVENTIONS).toMatch(/10000|10 000|10,000/);
  });

  it("says what a step offers per kind: a connector or a Run a workflow step never retries", () => {
    expect(CONVENTIONS).toMatch(/connector[\s\S]{0,160}never retry/i);
    expect(CONVENTIONS).toMatch(/decision[^.]*(only|stop)/i);
  });

  it("describes the values of a start: only a schedule or conditional start, constants win", () => {
    expect(CONVENTIONS).toMatch(/values/);
    expect(CONVENTIONS).toMatch(/constants?[^.]*(win|override|cannot)/i);
    expect(CONVENTIONS).toMatch(/caller[^.]*then[^.]*start|constants.*caller.*start.*default/is);
  });

  it("the old sentence about config.errorStrategy is gone", () => {
    expect(CONVENTIONS).not.toContain('`config.errorStrategy` ("fail" | "skip") is only honoured');
    expect(CONVENTIONS).not.toMatch(/config\.errorStrategy[^.]*honoured/);
  });
});
