import { describe, expect, it } from "vitest";
import { registerConventions } from "../src/tools/conventions.js";
import { registerAuthoringSpecTools } from "../src/tools/authoringSpec.js";
import { placementClient } from "./placementStub.js";

async function guide() {
  const handlers = new Map<string, () => Promise<{content: {text: string}[]}>>();
  registerConventions({ tool: (name: string, _d: string, _s: unknown, h: () => Promise<{content: {text: string}[]}>) => handlers.set(name, h) } as never, placementClient());
  return (await handlers.get("axonity_conventions")!()).content[0].text.replace(/\s+/g, " ");
}
function description() {
  const descriptions = new Map<string, string>();
  registerAuthoringSpecTools({ tool: (name: string, desc: string) => descriptions.set(name, desc) } as never, {} as never);
  return descriptions.get("get_workflow_authoring_spec")!.replace(/\s+/g, " ");
}
const shape = ['evalMethod: "automation"', 'automationType: "evaluator"', 'toolId'];
describe("decision evaluator authoring", () => {
  it("212-AC1 describes the decision configuration and reserves evaluatorBuiltin", async () => {
    const text = await guide();
    const section = text.slice(text.indexOf('**Routing a decision on a table.**'), text.indexOf('**Column kinds**'));
    for (const value of [...shape, 'evaluatorBuiltin', 'list_tools']) expect(section).toContain(value);
    expect(section).toMatch(/evaluatorBuiltin.*(not for authors|reserved)/i);
  });
  it("212-AC2 distinguishes evaluator and validator builtin names", async () => {
    const text = await guide();
    const section = text.slice(text.indexOf('**validator / evaluator**'), text.indexOf('- Complete check:'));
    expect(section).toContain('{"builtin": "evaluators.<name>"}');
    expect(section).toContain('{"builtin": "validators.<name>"}');
  });
  it("212-AC3 includes the same decision configuration in the spec description", () => {
    const text = description().split('`decisionEvaluators`')[1].split('`tableColumnKinds`')[0];
    for (const value of shape) expect(text).toContain(value);
  });
  it("212-AC4 distinguishes fallback from missing or invalid tool errors", async () => {
    const text = await guide();
    const section = text.slice(text.indexOf('**Routing a decision on a table.**'), text.indexOf('**Column kinds**'));
    expect(section).toMatch(/evaluatorBuiltin.*default branch/i);
    expect(section).toMatch(/not registered.*trace/i);
    expect(section).toMatch(/toolId.*(missing|unknown|unpublished).*error/i);
    for (const value of shape) expect(section).toContain(value);
  });
});
