import type { Account } from '../rest/accounts.js'

/**
 * Holds `Session.account`. It lives outside of session.ts so that a command
 * can set it without loading the parser, the file loaders and the bundlers
 * that Session imports. Everything else reads it as `Session.account`.
 */
export const sessionAccount: { current?: Account } = {}
