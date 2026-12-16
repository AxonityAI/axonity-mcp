import { describe, expect, it } from "vitest";

import {
  ArchiveRefusedInUseError,
  ArchiveRefusedPublishedError,
  AuthError,
  AxonityApiError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ReferenceConflictError,
  VersionConflictError,
  describeDetail,
  errorForStatus,
} from "../src/errors.js";
import { errorResult } from "../src/tools/result.js";

/** What the agent actually sees — errorResult renders only `message`. */
function shown(err: unknown): string {
  return (errorResult(err) as { content: { text: string }[] }).content[0].text;
}

describe("describeDetail", () => {
  it("passes a plain string through", () => {
    expect(describeDetail("Workflow is published")).toBe("Workflow is published");
  });

  it("flattens FastAPI 422 items to field: reason", () => {
    expect(
      describeDetail([
        { loc: ["body", "capabilityTier"], msg: "Input should be 'standard'", type: "enum" },
      ]),
    ).toBe("body.capabilityTier: Input should be 'standard'");
  });

  it("joins multiple field errors", () => {
    expect(
      describeDetail([
        { loc: ["body", "name"], msg: "Field required" },
        { loc: ["body", "type"], msg: "Field required" },
      ]),
    ).toBe("body.name: Field required; body.type: Field required");
  });

  it("unwraps a nested detail object", () => {
    expect(describeDetail({ detail: "Cannot delete published workflow" })).toBe(
      "Cannot delete published workflow",
    );
  });

  it("returns undefined for nothing useful", () => {
    expect(describeDetail(undefined)).toBeUndefined();
    expect(describeDetail(null)).toBeUndefined();
    expect(describeDetail("   ")).toBeUndefined();
    expect(describeDetail([])).toBeUndefined();
  });
});

describe("errorForStatus surfaces the server detail", () => {
  it("names the offending field on a 422 — the whole point of this fix", () => {
    const err = errorForStatus(422, [
      { loc: ["body", "capabilityTier"], msg: "Input should be 'standard' or 'advanced'" },
    ]);
    expect(shown(err)).toContain("capabilityTier");
    expect(shown(err)).toContain("Input should be 'standard' or 'advanced'");
  });

  it("keeps the guidance and appends the reason on a 409", () => {
    const err = errorForStatus(409, "Cannot delete workflow: it is published");
    expect(err).toBeInstanceOf(VersionConflictError);
    expect(shown(err)).toContain("Version conflict");
    expect(shown(err)).toContain("it is published");
  });

  it("maps 404 to NotFoundError", () => {
    const err = errorForStatus(404, "Workflow not found");
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.status).toBe(404);
    expect(shown(err)).toContain("Workflow not found");
  });

  it("appends detail on 401 and 403 too", () => {
    expect(shown(errorForStatus(401, "token revoked"))).toContain("token revoked");
    const forbidden = errorForStatus(403, "This service token is read-only");
    expect(forbidden).toBeInstanceOf(ForbiddenError);
    expect(shown(forbidden)).toContain("This service token is read-only");
  });

  it("still reads cleanly when the server sends no detail", () => {
    const err = errorForStatus(500);
    expect(shown(err)).toBe("Axonity API request failed (500).");
    expect(shown(new AuthError())).not.toMatch(/undefined|\[object/);
    expect(shown(new AxonityApiError("boom", 500))).toBe("boom");
  });

  it("does not leak [object Object] for an unexpected detail shape", () => {
    expect(shown(errorForStatus(400, { code: "bad_request", hint: "check ids" }))).not.toContain(
      "[object Object]",
    );
  });
});

describe("the structured error envelope", () => {
  it("branches on code, not status — a 409 with reference_conflict is NOT a VersionConflictError", () => {
    const body = {
      error: "reference_conflict",
      code: "reference_conflict",
      retryable: false,
      message: "Cannot delete agent: referenced by published workflow(s): Onboarding",
    };
    const err = errorForStatus(409, body);
    expect(err).toBeInstanceOf(ReferenceConflictError);
    expect(err).not.toBeInstanceOf(VersionConflictError);
    expect(err.retryable).toBe(false);
    expect(err.code).toBe("reference_conflict");
    expect(shown(err)).toMatch(/will never succeed/i);
    expect(shown(err)).toContain("referenced by published workflow(s): Onboarding");
  });

  it("still produces VersionConflictError for a 409 whose code says so", () => {
    const err = errorForStatus(409, {
      code: "version_conflict",
      retryable: true,
      message: "Version conflict: expected 3, current 4",
    });
    expect(err).toBeInstanceOf(VersionConflictError);
    expect(err.retryable).toBe(true);
    expect(shown(err)).toContain("expected 3, current 4");
  });

  it("appends field-level detail after the top-level message", () => {
    const err = errorForStatus(422, {
      error: "validation_error",
      code: "validation_error",
      retryable: false,
      message: "Request validation failed",
      detail: [{ loc: ["body", "name"], msg: "Field required" }],
    });
    const text = shown(err);
    expect(text).toContain("Request validation failed");
    expect(text).toContain("body.name: Field required");
  });

  it("appends affectedEntities when present", () => {
    const err = errorForStatus(409, {
      code: "reference_conflict",
      retryable: false,
      message: "Cannot delete: still referenced",
      affectedEntities: ["workflow:onboarding", "workflow:offboarding"],
    });
    expect(shown(err)).toContain("Affects: workflow:onboarding, workflow:offboarding");
  });

  it("falls back to status-based mapping when no code is present (older-style bodies)", () => {
    const err = errorForStatus(409, "Cannot delete: legacy plain-string body");
    expect(err).toBeInstanceOf(VersionConflictError);
  });

  it("exposes code/retryable on every mapped error, defaulting sensibly", () => {
    expect(new VersionConflictError().code).toBe("version_conflict");
    expect(new VersionConflictError().retryable).toBe(true);
    expect(new ReferenceConflictError().code).toBe("reference_conflict");
    expect(new ReferenceConflictError().retryable).toBe(false);
    expect(new NotFoundError().retryable).toBe(false);
  });
});

describe("a refused call says which rule applies and what the person can do on the screen", () => {
  const forbidden = (message: string): string =>
    shown(errorForStatus(403, { error: "forbidden", code: "forbidden", retryable: false, message }));

  it("names the switch 'Run actions' as the token screen labels it", () => {
    const said = "This token was made without 'Run actions'. Make a new token with it switched on.";
    const text = forbidden(said);
    expect(text).toContain("'RUN ACTIONS' IS OFF");
    expect(text).toContain("'Run actions'");
    expect(text).toContain("on the token screen");
    expect(text).toContain(said);
    expect(text).not.toMatch(/administration change answers/);
  });

  it("names the switch 'Build and change objects, request publication' exactly as the screen does", () => {
    const text = forbidden(
      "This token was made without 'Build and change objects, request publication'. " +
        "Make a new token with it switched on.",
    );
    expect(text).toContain("'Build and change objects, request publication'");
    expect(text).toContain("on the token screen");
    expect(text).not.toContain("Build drafts");
  });

  it("says a route closed to tokens is a person's act in the browser", () => {
    const text = forbidden("This route is closed to tokens. Use Axonity in the browser, or ask for it to be opened.");
    expect(text).toContain("CLOSED TO TOKENS");
    expect(text).toContain("a person does in Axonity, in the browser");
  });

  it("says a token with a read limit needs 'Everything I can read'", () => {
    const text = forbidden(
      "This token was made with a limit on what it reads, and this action reads data without that limit. " +
        "Make a token with 'Everything I can read' to use it.",
    );
    expect(text).toContain("READ LIMIT");
    expect(text).toContain("'Everything I can read'");
  });

  it("says a missing administrator role is the person's role, not a switch", () => {
    const text = forbidden("This action needs an administrator. Your role in this workspace is not one.");
    expect(text).toContain("ADMINISTRATOR ONLY");
    expect(text).toContain("role of the person who created it");
    expect(text).not.toContain("'Run actions'");
  });

  it("lists the two switches only as the fallback, when the platform says nothing it knows", () => {
    const text = forbidden("Forbidden");
    expect(text).toContain("'Run actions'");
    expect(text).toContain("'Build and change objects, request publication'");
    expect(text).not.toContain("Build drafts");
  });
});

describe("173-AC4 a plain conflict is not a version conflict", () => {
  const refusal = {
    error: "conflict",
    code: "conflict",
    retryable: false,
    message: "Workflow 'Intake' is published. Unpublish it first: only a draft can be archived.",
  };

  it("173-AC4 a 409 with code conflict is a ConflictError: no re-read advice, not retryable", () => {
    const err = errorForStatus(409, refusal);
    expect(err).toBeInstanceOf(ConflictError);
    expect(err).not.toBeInstanceOf(VersionConflictError);
    expect(err.code).toBe("conflict");
    expect(err.retryable).toBe(false);
    expect(shown(err)).toContain("is published");
    expect(shown(err)).not.toMatch(/read it again|stale/i);
  });

  it("173-AC4 a name-taken conflict gets no advice about a state to change", () => {
    const err = errorForStatus(409, {
      error: "conflict",
      code: "conflict",
      retryable: false,
      message: "A schema named 'Intake' already exists.",
    });
    expect(err).toBeInstanceOf(ConflictError);
    expect(shown(err)).toContain("A schema named 'Intake' already exists.");
    expect(shown(err)).not.toMatch(/state that does not allow|change the state/i);
  });

  it("173-AC3 an affected entity {id, name, type} prints its name; `title` is not read", () => {
    const err = errorForStatus(409, {
      code: "reference_conflict",
      message: "Cannot delete: still referenced",
      affectedEntities: [
        { id: "1", name: "Onboarding", type: "workflow" },
        { id: "2", title: "Nope" },
      ],
    });
    expect(shown(err)).toContain("Affects: Onboarding, 2");
    expect(shown(err)).not.toContain("Nope");
  });

  it("173-AC4 a 409 with code version_conflict, and a 409 without a code, stay as they were", () => {
    expect(errorForStatus(409, { code: "version_conflict", message: "x" })).toBeInstanceOf(
      VersionConflictError,
    );
    expect(errorForStatus(409, "Cannot delete: legacy")).toBeInstanceOf(VersionConflictError);
    expect(errorForStatus(409, { message: "no code" })).toBeInstanceOf(VersionConflictError);
  });
});

describe("173-AC2 / AC3 the archive refusals", () => {
  it("173-AC2 published: own code, the state and the next step in the words", () => {
    const err = new ArchiveRefusedPublishedError("workflow", { message: "is published" });
    expect(err.code).toBe("archive_refused_published");
    expect(err.status).toBe(409);
    expect(err.retryable).toBe(false);
    expect(shown(err)).toContain("unpublish_workflow");
    const other = new ArchiveRefusedPublishedError("agent", { message: "is published" });
    expect(shown(other)).not.toContain("unpublish_workflow");
    expect(shown(other)).toMatch(/person/i);
  });

  it("173-AC3 in use: own code, the objects named by their name", () => {
    const err = new ArchiveRefusedInUseError("agent", {
      code: "reference_conflict",
      message: "Cannot archive: agent is directly referenced",
      affectedEntities: [{ id: "a", name: "Intake" }, { id: "b" }, "plain"],
    });
    expect(err.code).toBe("archive_refused_in_use");
    expect(err.retryable).toBe(false);
    expect(shown(err)).toContain("Intake");
    expect(shown(err)).toContain("b");
    expect(shown(err)).toContain("plain");
    expect(shown(err)).not.toContain("[object Object]");
  });

  it("173-AC3 affectedEntities that are objects print by name in every reference conflict", () => {
    const err = errorForStatus(409, {
      code: "reference_conflict",
      retryable: false,
      message: "Cannot delete: still referenced",
      affectedEntities: [{ id: "1", name: "Onboarding" }],
    });
    expect(shown(err)).toContain("Affects: Onboarding");
    expect(shown(err)).not.toContain("[object Object]");
  });
});
