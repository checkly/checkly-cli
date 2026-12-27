import { describe, expect, it } from 'vitest'

import { fileUrlForImport } from '../native.js'

describe('fileUrlForImport', () => {
  it.each([
    ['C:\\Users\\u\\proj\\checkly.config.mjs', 'file:///C:/Users/u/proj/checkly.config.mjs'],
    // Upper-cased, so the file's imports resolve to the same modules as the CLI's.
    ['c:\\Users\\u\\my proj\\a.check.js', 'file:///C:/Users/u/my%20proj/a.check.js'],
    ['D:\\work\\proj\\checkly.config.mjs', 'file:///D:/work/proj/checkly.config.mjs'],
    ['e:\\work\\proj\\checkly.config.mjs', 'file:///E:/work/proj/checkly.config.mjs'],
    ['\\\\server\\share\\proj\\checkly.config.mjs', 'file://server/share/proj/checkly.config.mjs'],
    ['C:\\a#b\\100%\\x?.mjs', 'file:///C:/a%23b/100%25/x%3F.mjs'],
  ])('keeps the drive of Windows path %s', (filePath, url) => {
    expect(fileUrlForImport(filePath, true)).toBe(url)
  })

  it.each([
    ['/Users/u/proj/checkly.config.mjs', 'file:///Users/u/proj/checkly.config.mjs'],
    ['/home/u/my proj/a.check.js', 'file:///home/u/my%20proj/a.check.js'],
    ['/tmp/a#b/100%/x?.mjs', 'file:///tmp/a%23b/100%25/x%3F.mjs'],
    // Not a drive on macOS or Linux: left as it is.
    ['/c:/x.mjs', 'file:///c:/x.mjs'],
  ])('escapes URL syntax in POSIX path %s', (filePath, url) => {
    expect(fileUrlForImport(filePath, false)).toBe(url)
  })
})
