// Reads the parent links of a Workboard card.

/** The string entries of a JSON array, or undefined when it is not one or holds none. */
export function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((v): v is string => typeof v === "string" && v.length > 0);
  return items.length ? items : undefined;
}

/** Workboard records a card's parents as `parent` links in its metadata; a plain `parents` list is read too. */
export function parentIds(card: { parents?: unknown; metadata?: { links?: unknown } }): string[] | undefined {
  const links = card.metadata?.links;
  const linked = Array.isArray(links) ? links.flatMap((link) =>
    link?.type === "parent" && typeof link.targetCardId === "string" && link.targetCardId ? [link.targetCardId] : [],
  ) : [];
  return stringList([...(stringList(card.parents) ?? []), ...linked]);
}
