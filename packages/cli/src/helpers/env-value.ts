import { prompt } from './prompts.js'

/**
 * Asks for the value of an environment variable, which can also be piped in.
 * Resolves to `undefined` when the question is cancelled or stdin ends without
 * an answer. The question itself never settles in the latter case, and Node
 * would exit with code 0 as if the variable had been saved.
 *
 * oclif reads piped stdin for a missing argument before the command runs, so
 * stdin can already have ended here. A slow pipe is left for the question.
 */
export async function promptForEnvValue (key: string): Promise<string | undefined> {
  if (process.stdin.readableEnded) {
    return undefined
  }
  let onEnd = () => {}
  const stdinEnded = new Promise<{ value?: string }>(resolve => {
    // Input that arrives together with the end is answered first; let it win.
    onEnd = () => setImmediate(() => resolve({}))
    process.stdin.once('end', onEnd)
  })
  try {
    const { value } = await Promise.race([
      prompt({ type: 'password', name: 'value', message: `What is the value of ${key}?` }),
      stdinEnded,
    ])
    return value
  } finally {
    process.stdin.off('end', onEnd)
  }
}
