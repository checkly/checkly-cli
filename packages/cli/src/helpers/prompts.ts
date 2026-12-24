import type prompts from 'prompts'

/**
 * `prompts`, rendering on stderr instead of stdout. A question is never a
 * command's result, and stdout may be piped into a parser while a person
 * answers on the terminal.
 *
 * `prompts` is loaded when the first question is asked, because every command
 * imports this module and few ask anything.
 */
export async function prompt<T extends string = string> (
  question: prompts.PromptObject<T>,
  options?: prompts.Options,
): Promise<prompts.Answers<T>> {
  const { default: prompts } = await import('prompts')
  return prompts({ stdout: process.stderr, ...question }, options)
}
