const tidy = (value: string) => value.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
const plain = (value: string) => tidy(value).toLowerCase()
/** Le point final d'une phrase ne compte pas ; celui d'une abréviation (« etc. ») compte. */
const unended = (value: string) => (/\s/.test(value) ? value.replace(/\s?\.$/, '') : value)

/**
 * Une question à choix en écrit un par ligne (« B. soi ») et garde la lettre pour réponse : la lettre ou le texte du choix sont justes.
 * Les majuscules ne comptent que si elles seules distinguent deux choix.
 */
export function judge(content: string, answer: string, given: string): { isCorrect: boolean; expected: string } {
  const choices = content.split('\n').flatMap((line) => {
    const [, letter, text] = /^\s*([A-E])\.\s+(.+)$/.exec(line) ?? []
    return letter ? [{ letter, text }] : []
  })
  const right = choices.find(({ letter }) => letter === answer.trim().toUpperCase())
  if (!right) return { isCorrect: unended(plain(given)) === unended(plain(answer)), expected: answer }
  const expected = `${right.letter}. ${right.text}`
  const [, prefix, rest] = /^\s*([a-e])(?:[.)]\s*(.*))?$/i.exec(given) ?? []
  if (prefix && !rest) return { isCorrect: prefix.toUpperCase() === right.letter, expected }
  if (prefix && prefix.toUpperCase() !== right.letter) return { isCorrect: false, expected }
  const written = rest ?? given
  const ambiguous = choices.filter(({ text }) => plain(text) === plain(right.text)).length > 1
  return { isCorrect: ambiguous ? tidy(written) === tidy(right.text) : unended(plain(written)) === unended(plain(right.text)), expected }
}
