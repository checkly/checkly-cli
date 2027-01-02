import { test, expect } from '@playwright/test'
import { setupClerkTestingToken } from '@clerk/testing/playwright'
import { Root } from 'protobufjs/light'
import { Writer } from 'protobufjs/minimal'

test('loads the parts of Clerk and protobufjs', () => {
  expect(typeof setupClerkTestingToken).toBe('function')
  expect(typeof Root).toBe('function')
  expect(Writer.create().uint32(300).finish().length).toBe(2)
})
