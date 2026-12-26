import type { Reporter, TestCase } from "vitest/node";

/** Prints the share of scenario evals that passed once the run ends. */
export default class PassRateReporter implements Reporter {
  private passed = 0;
  private total = 0;

  onTestCaseResult(test: TestCase): void {
    const { state } = test.result();
    if (state === "skipped" || state === "pending") return;
    this.total += 1;
    if (state === "passed") this.passed += 1;
  }

  onTestRunEnd(): void {
    const rate = this.total ? Math.round((this.passed / this.total) * 100) : 0;
    console.log(`scenario evals: ${this.passed}/${this.total} passed (${rate}%)`);
  }
}
