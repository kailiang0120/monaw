export interface SlashToken {
  /** Where the `/` is. */
  start: number
  query: string
}

/** The `/name` being typed at the caret, anywhere in a message. A `/` inside a word, path or address is not one. */
export function slashAt(text: string, caret: number): SlashToken | null {
  const match = /(?:^|[^\w.%+\-/\\:~@"'`)\]}<])\/([^\s/\\@"]*)$/.exec(text.slice(0, caret))
  return match ? { start: caret - match[1].length - 1, query: match[1].toLowerCase() } : null
}

/** Takes the typed `/name` out of the message, keeping everything around it. */
export function removeSlash(text: string, token: SlashToken): { text: string; caret: number } {
  const before = text.slice(0, token.start)
  const after = text.slice(token.start + 1 + token.query.length)
  return { text: before + (/(^|\s)$/.test(before) ? after.replace(/^ /, '') : after), caret: before.length }
}
