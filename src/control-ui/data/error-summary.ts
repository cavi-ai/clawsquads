// Turns a raw host failure message into one plain sentence for the tab: what is unreachable and
// what the operator loses. The sentence never carries the message's path, port, command or stack.

export type SummarySubject = "workboard" | "usage" | "roster" | "wiki" | "catalog" | "ledger" | "library" | "runs";
type Cause = "unreachable" | "disabled" | "timeout" | "unset" | "other";

const SUBJECTS: Record<SummarySubject, { noun: string; lost: string }> = {
  workboard: { noun: "The Workboard", lost: "cards are hidden" },
  usage: { noun: "Usage data", lost: "token numbers are missing" },
  roster: { noun: "The member list", lost: "member status is unknown" },
  wiki: { noun: "The wiki", lost: "wiki pages are hidden" },
  catalog: { noun: "The catalog", lost: "the pickers are empty" },
  ledger: { noun: "The activity history", lost: "results are missing" },
  library: { noun: "The library", lost: "its status is unknown" },
  runs: { noun: "The run check", lost: "a missing sandbox image goes unreported" },
};

const CLAUSES: Record<Cause, string> = {
  unreachable: "can't be reached right now",
  disabled: "is turned off on the host",
  timeout: "took too long to answer",
  unset: "isn't available from the host yet",
  other: "isn't answering",
};

export function classifyHostError(message: string): Cause {
  if (/timed? ?out|timeout/i.test(message)) return "timeout";
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|connect|unreachable|gateway closed|\b1006\b|unauthori[sz]ed|\b40[13]\b|pairing|auth|token|socket/i.test(message)) return "unreachable";
  if (/disabled|not enabled|turned off|unknown command|plugin not found|not loaded/i.test(message)) return "disabled";
  if (/not configured|unconfigured|not found|unavailable|not set|unset|no vault/i.test(message)) return "unset";
  return "other";
}

export function errorSummary(subject: SummarySubject, message: string): string {
  const { noun, lost } = SUBJECTS[subject];
  return `${noun} ${CLAUSES[classifyHostError(message)]}, so ${lost}.`;
}
