// The repeated-id check for lists whose entries carry an id.

/** Step ids that appear more than once, each reported once. */
export function findDuplicateStepIds(steps: readonly { id: string }[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const step of steps) {
    if (seen.has(step.id)) {
      duplicates.add(step.id);
    }
    seen.add(step.id);
  }
  return [...duplicates];
}
