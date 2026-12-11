/**
 * Builds the form-encoded webhook template a Telegram alert channel sends
 * to the Bot API's `sendMessage` method.
 *
 * For historical reasons the text is not escaped even though it should be,
 * so a text holding `&`, `+` or `%XX` does not survive a form-decoding parse.
 * Import relies on that: it accepts a stored template only when rebuilding it
 * from the parsed values gives back the same bytes.
 */
export function telegramTemplate (chatId: string, messageThreadId: string | undefined, text: string): string {
  const messageThreadPart = messageThreadId
    ? `&message_thread_id=${messageThreadId}`
    : ''
  return `chat_id=${chatId}${messageThreadPart}&parse_mode=HTML&text=${text}`
}
