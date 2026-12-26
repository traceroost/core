/** At most this many repos are asked for their applied changes, busiest first (tabs/ResultsStrip.tsx). */
const MAX_REPOS = 20

/** The repos to ask: the open folder in VS Code, else the busiest repos in the traces. */
export function resultsRepos(workspaces: string[], current: string | null): string[] {
  if (current) return [current]
  const counts = new Map<string, number>()
  for (const w of workspaces) if (w) counts.set(w, (counts.get(w) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_REPOS).map(([w]) => w)
}
