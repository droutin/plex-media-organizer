/** One line of a line diff; `removed` is only in the old text, `added` only in the new one. */
export interface DiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
}

/** Line diff by longest common subsequence; within a change the removed lines come before the added ones. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const old = before.split(/\r?\n/)
  const next = after.split(/\r?\n/)
  const width = next.length + 1
  // common[i * width + j] is the longest common run of old[i..] and next[j..].
  const common = new Int32Array((old.length + 1) * width)
  const at = (i: number, j: number) => common[i * width + j] ?? 0
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      common[i * width + j] = old[i] === next[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
    }
  }

  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < old.length || j < next.length) {
    const oldText = old[i]
    const nextText = next[j]
    if (oldText !== undefined && oldText === nextText) {
      lines.push({ kind: 'same', text: oldText })
      i++
      j++
    } else if (oldText !== undefined && (nextText === undefined || at(i + 1, j) >= at(i, j + 1))) {
      lines.push({ kind: 'removed', text: oldText })
      i++
    } else if (nextText !== undefined) {
      lines.push({ kind: 'added', text: nextText })
      j++
    }
  }
  return lines
}
