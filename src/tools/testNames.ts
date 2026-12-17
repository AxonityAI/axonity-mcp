/** A notice for a name with the word "test" (axonity-mcp#174). Stub: filled in after the tests. */

export interface TestNameNotice {
  code: "test_name";
  name: string;
  message: string;
}

export function testNameNotices(_names: readonly unknown[]): TestNameNotice[] {
  return [];
}

export function withTestNameNotices(answer: unknown, _names: readonly unknown[]): unknown {
  return answer;
}
