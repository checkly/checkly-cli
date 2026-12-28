import { describe, expect, it } from 'vitest'

import { NotFoundError, ServerError, ValidationError } from '../../rest/errors.js'
import { checkIdHint } from '../check-id.js'

const data = { statusCode: 400, error: 'Bad Request', message: '"id" must be a valid GUID' }

describe('checkIdHint', () => {
  it('names the search for a name the API rejects as an ID', () => {
    expect(checkIdHint('Checkout', new ValidationError(data)))
      .toBe('"Checkout" is not a check ID. To find the ID by the check\'s name, run:\n'
        + 'npx checkly checks list --search Checkout')
  })

  it('quotes the name for the shell, also when the API finds no such path', () => {
    expect(checkIdHint('API / it\'s up', new NotFoundError(data)))
      .toContain(`--search 'API / it'"'"'s up'`)
  })

  it('stays silent for an ID in the right form', () => {
    expect(checkIdHint('33333333-3333-3333-3333-333333333333', new NotFoundError(data))).toBeUndefined()
    expect(checkIdHint('1D46F688-28AB-4F7F-8572-FE7D207D0594', new ValidationError(data))).toBeUndefined()
  })

  it.each(['', ' ', 'https://app.checklyhq.com/checks/1'])('stays silent for %j, which is no name', id => {
    expect(checkIdHint(id, new ValidationError(data))).toBeUndefined()
  })

  it('stays silent when something else failed', () => {
    expect(checkIdHint('Checkout', new ServerError(data))).toBeUndefined()
    expect(checkIdHint('Checkout', new Error('socket hang up'))).toBeUndefined()
  })
})
