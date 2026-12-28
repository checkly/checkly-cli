import { NotFoundError, ValidationError } from '../rest/errors.js'
import { shellJoin } from '../services/shell.js'

const CHECK_ID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * How to find a check's ID, when the API rejected `id` and it does not look
 * like one, for example because it is the check's name.
 */
export function checkIdHint (id: string, err: unknown): string | undefined {
  // An empty value or a URL is no name to search for.
  if (CHECK_ID_PATTERN.test(id) || !id.trim() || id.includes('://')) {
    return undefined
  }
  if (!(err instanceof ValidationError || err instanceof NotFoundError)) {
    return undefined
  }

  const command = shellJoin(['npx', 'checkly', 'checks', 'list', '--search', id])
  return `"${id}" is not a check ID. To find the ID by the check's name, run:\n${command}`
}
