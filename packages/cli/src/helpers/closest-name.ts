/**
 * The candidate `name` was probably meant to be, or none when no candidate
 * or more than one is close: a wrong suggestion costs more than none.
 */
export function closestName (name: string, candidates: string[]): string | undefined {
  // Whole scripts end up in the wrong property too.
  if (name.length > 100) {
    return
  }
  const typed = normalize(name)

  const matches = candidates
    .map(candidate => ({ candidate, distance: nameDistance(typed, normalize(candidate)) }))
    .filter(({ distance }) => distance !== undefined)
    .sort((a, b) => a.distance! - b.distance!)

  if (matches.length > 1 && matches[0].distance === matches[1].distance) {
    return
  }

  return matches[0]?.candidate
}

function normalize (name: string): string {
  return name.toLowerCase().replace(/ies$/, 'y')
}

function nameDistance (typed: string, candidate: string): number | undefined {
  // `maxResponseTimeMs` for `maxResponseTime`, `header` for `headers`. Longer
  // endings are often another word: `tag` is not `tagline`.
  const [short, long] = typed.length < candidate.length ? [typed, candidate] : [candidate, typed]
  const extra = long.length - short.length
  if (short.length >= 4 && long.startsWith(short) && extra <= short.length) {
    return extra === 0 ? 0 : 0.5 + extra / 100
  }

  const distance = editDistance(typed, candidate)
  return distance <= Math.min(3, Math.floor(Math.max(typed.length, candidate.length) / 4)) ? distance : undefined
}

/**
 * Letters to insert, delete, replace, or swap with their neighbour to get
 * from `a` to `b`. A replaced letter counts as `replacement` of them.
 */
export function editDistance (a: string, b: string, replacement = 1): number {
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)]
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : replacement
      row[j] = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], rows[i - 2][j - 2] + 1)
      }
    }
    rows.push(row)
  }
  return rows[a.length][b.length]
}
