import { describe, expect, it } from 'vitest'

import { addedLineIndexes, diffLines, type DiffLine, type DiffLinesOptions } from '../diff-lines.js'

const lines = (count: number, from = 1) =>
  Array.from({ length: count }, (_, index) => `line${index + from}`).join('\n') + '\n'

const OP_BY_KIND: Record<DiffLine['kind'], string> = { context: ' ', remove: '-', add: '+', kept: '!', hunk: '@@' }

/**
 * The typed lines spelled as `diff -u` would print them, less the hunk
 * numbers, so every expectation below reads like the diff it checks.
 */
function unifiedDiff (before: string, after: string, options?: DiffLinesOptions): string[] | undefined {
  const result = diffLines(before, after, options)
  if (result === undefined || result.length === 0) {
    return result === undefined ? undefined : []
  }
  return ['--- deployed', '+++ local', ...result.map(line => `${OP_BY_KIND[line.kind]}${line.text}`)]
}

describe('diffLines()', () => {
  it('reports nothing for identical texts', () => {
    expect(unifiedDiff('a\nb\n', 'a\nb\n')).toEqual([])
  })

  it('reports nothing when the texts differ only by a trailing newline', () => {
    // A construct rendered with and without a final newline is the same
    // construct; reporting it would put a change on every resource.
    expect(unifiedDiff('a\nb\n', 'a\nb')).toEqual([])
    expect(unifiedDiff('a\nb', 'a\nb\n')).toEqual([])
  })

  it('renders an insertion with its context', () => {
    expect(unifiedDiff('a\nb\nc\n', 'a\nb\nx\nc\n')).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      ' a',
      ' b',
      '+x',
      ' c',
    ])
  })

  it('renders a deletion with its context', () => {
    expect(unifiedDiff('a\nb\nc\n', 'a\nc\n')).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      ' a',
      '-b',
      ' c',
    ])
  })

  it('renders a replaced line as a deletion followed by an insertion', () => {
    expect(unifiedDiff('a\nb\nc\n', 'a\nB\nc\n')).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      ' a',
      '-b',
      '+B',
      ' c',
    ])
  })

  it('diffs against an empty side', () => {
    expect(unifiedDiff('', 'a\nb\n')).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      '+a',
      '+b',
    ])
    expect(unifiedDiff('a\nb\n', '')).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      '-a',
      '-b',
    ])
  })

  it('keeps three lines of context around a change in the middle', () => {
    const before = lines(11)
    const after = before.replace('line6\n', 'six\n')

    expect(unifiedDiff(before, after)).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      ' line3',
      ' line4',
      ' line5',
      '-line6',
      '+six',
      ' line7',
      ' line8',
      ' line9',
    ])
  })

  it('merges two changes whose context regions touch into one hunk', () => {
    const before = lines(12)
    const after = before.replace('line2\n', 'two\n').replace('line5\n', 'five\n')

    expect(unifiedDiff(before, after)).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      ' line1',
      '-line2',
      '+two',
      ' line3',
      ' line4',
      '-line5',
      '+five',
      ' line6',
      ' line7',
      ' line8',
    ])
  })

  it('keeps two distant changes in separate hunks', () => {
    const before = lines(30)
    const after = before.replace('line3\n', 'three\n').replace('line20\n', 'twenty\n')

    const result = unifiedDiff(before, after)

    expect(result?.filter(line => line.startsWith('@@'))).toEqual([
      '@@',
      '@@',
    ])
    // Nothing between the hunks is printed: that is the point of the split.
    expect(result).not.toContain(' line12')
  })

  describe('with keepFirstLine', () => {
    it('shows the first line in a hunk of its own when the change is far from it', () => {
      const before = lines(11)
      const after = before.replace('line9\n', 'nine\n')

      expect(unifiedDiff(before, after, { context: 1, keepFirstLine: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' line1',
        '@@',
        ' line8',
        '-line9',
        '+nine',
        ' line10',
      ])
    })

    it('joins the first line to a hunk that reaches it or ends right below it', () => {
      const before = lines(11)

      expect(unifiedDiff(before, before.replace('line3\n', 'three\n'), { context: 1, keepFirstLine: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' line1',
        ' line2',
        '-line3',
        '+three',
        ' line4',
      ])
      expect(unifiedDiff(before, before.replace('line2\n', 'two\n'), { context: 1, keepFirstLine: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' line1',
        '-line2',
        '+two',
        ' line3',
      ])
    })

    it('still reports nothing for texts that do not differ', () => {
      expect(unifiedDiff(lines(5), lines(5), { keepFirstLine: true })).toEqual([])
      expect(diffLines('a\nb\n', 'a\nb', { keepFirstLine: true })).toEqual([])
    })
  })

  describe('with gapAtEnd', () => {
    it('ends with a hunk boundary when lines follow the last hunk', () => {
      const before = lines(11)
      expect(unifiedDiff(before, before.replace('line5\n', 'five\n'), { context: 1, gapAtEnd: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' line4',
        '-line5',
        '+five',
        ' line6',
        '@@',
      ])
    })

    it('adds none when the last hunk reaches the end', () => {
      const before = lines(11)
      expect(unifiedDiff(before, before.replace('line10\n', 'ten\n'), { context: 1, gapAtEnd: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' line9',
        '-line10',
        '+ten',
        ' line11',
      ])
      expect(unifiedDiff(lines(5), lines(5), { gapAtEnd: true })).toEqual([])
    })
  })

  describe('with openOnContent', () => {
    const source = [
      'new ApiCheck(\'api\', {',
      '  name: \'API\',',
      '  tags: [',
      '    \'a\',',
      '  ],',
      '  frequency: 10,',
      '  group: grp,',
      '  muted: false,',
      '  retries: 1,',
      '  degraded: 5,',
      '})',
    ].join('\n')

    it('opens a hunk below a gap after the bracket-only lines of its context', () => {
      const after = source.replace('muted: false', 'muted: true')
      expect(unifiedDiff(source, after, { pairProperties: true, openOnContent: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        '   frequency: 10,',
        '   group: grp,',
        '-  muted: false,',
        '+  muted: true,',
        '   retries: 1,',
        '   degraded: 5,',
        ' })',
      ])
      // Without the option the hunk opens on the `],` of the list it leaves out.
      expect(unifiedDiff(source, after, { pairProperties: true })[3]).toBe('   ],')
    })

    it('keeps a bracket-only line at the start of the text', () => {
      const before = '],\na\nb'
      expect(unifiedDiff(before, '],\na\nc', { openOnContent: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' ],',
        ' a',
        '-b',
        '+c',
      ])
    })
  })

  it('honours the context option', () => {
    const before = lines(11)
    const after = before.replace('line6\n', 'six\n')

    expect(unifiedDiff(before, after, { context: 1 })).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      ' line5',
      '-line6',
      '+six',
      ' line7',
    ])
  })

  it('shows the whole text in one hunk with an infinite context', () => {
    const before = lines(30)
    const after = before.replace('line3\n', 'three\n').replace('line20\n', 'twenty\n')

    // Two changes that the default context keeps in separate hunks.
    expect(unifiedDiff(before, after, { context: Infinity })).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      ...before.trimEnd().split('\n').flatMap(line => {
        if (line === 'line3') {
          return ['-line3', '+three']
        }
        if (line === 'line20') {
          return ['-line20', '+twenty']
        }
        return [` ${line}`]
      }),
    ])
  })

  it('declines a comparison larger than maxLines', () => {
    // The comparison is quadratic in the lines that differ, and a caller that
    // gets nothing back has a coarser listing to print instead.
    expect(unifiedDiff(lines(5), lines(5, 100), { maxLines: 4 })).toBeUndefined()
    expect(unifiedDiff(lines(4), lines(4, 100), { maxLines: 4 })).not.toBeUndefined()
  })

  it('declines rather than throwing when a raised maxLines would overflow the comparison', () => {
    // The cost is the product of the two sides, not their length, so a caller
    // that tunes maxLines must still get the documented `undefined` back and
    // not a RangeError from the typed array.
    let result: string[] | undefined
    expect(() => {
      result = unifiedDiff(lines(3000), lines(3000, 10_000), { maxLines: 5000 })
    }).not.toThrow()
    expect(result).toBeUndefined()
  })

  it('still compares two sides that differ only in the middle of a large text', () => {
    // The head and tail trim is what keeps a realistic comparison well inside
    // the cell budget: these are 3000 lines a side, but only one differs.
    const before = lines(3000)
    const after = before.replace('line1500\n', 'changed\n')

    expect(unifiedDiff(before, after, { maxLines: 5000 })?.[2]).toEqual('@@')
  })

  it('compares texts that share no lines at all', () => {
    expect(unifiedDiff('a\nb\n', 'x\ny\n')).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      '-a',
      '-b',
      '+x',
      '+y',
    ])
  })

  describe('with pairProperties, for the source of an object literal', () => {
    const construct = (lines: string[]) => ['new UrlMonitor(\'m\', {', '  name: \'Monitor\',', ...lines, '  request: {', '    url: \'https://example.com\',', '  },', '})'].join('\n') + '\n'

    it('pairs each property\'s old lines with its new ones instead of stacking removals over additions', () => {
      const before = construct([
        '  tags: [',
        '    \'workshop\',',
        '  ],',
        '  frequency: Frequency.EVERY_10M,',
        '  alertChannels: [',
        '    emailAlert,',
        '    claudeRoutine,',
        '  ],',
      ])
      const after = construct([
        '  tags: [',
        '    \'tier-1\',',
        '  ],',
        '  frequency: Frequency.EVERY_1M,',
        '  alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1, {',
        '    amount: 3,',
        '  }, {',
        '    enabled: false,',
        '  }),',
      ])

      expect(unifiedDiff(before, after, { pairProperties: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' new UrlMonitor(\'m\', {',
        '   name: \'Monitor\',',
        '   tags: [',
        // The items continue the `tags` opened above the changed run, so they
        // pair with each other, and the `],` both sides keep is context again.
        '-    \'workshop\',',
        '+    \'tier-1\',',
        '   ],',
        '-  frequency: Frequency.EVERY_10M,',
        '+  frequency: Frequency.EVERY_1M,',
        // A property only one side has stands alone, in the order of its side.
        '-  alertChannels: [',
        '-    emailAlert,',
        '-    claudeRoutine,',
        '-  ],',
        '+  alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1, {',
        '+    amount: 3,',
        '+  }, {',
        '+    enabled: false,',
        '+  }),',
        '   request: {',
        '     url: \'https://example.com\',',
        '   },',
      ])
    })

    it('does not align the two sides on a line of only brackets', () => {
      // Without this, the `],` closing the old `tags` would match the `],`
      // closing the new one, and `frequency` would be removed above the new
      // tag and added below it.
      const before = construct(['  tags: [', '    \'a\',', '  ],', '  frequency: Frequency.EVERY_10M,'])
      const after = construct(['  tags: [', '    \'b\',', '  ],', '  frequency: Frequency.EVERY_1M,'])

      expect(unifiedDiff(before, after, { context: 0, pairProperties: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        '-    \'a\',',
        '+    \'b\',',
        '@@',
        '-  frequency: Frequency.EVERY_10M,',
        '+  frequency: Frequency.EVERY_1M,',
      ])
    })

    it('keeps an added property where its side puts it', () => {
      const before = construct(['  frequency: Frequency.EVERY_10M,'])
      const after = construct(['  activated: false,', '  frequency: Frequency.EVERY_1M,', '  muted: true,'])

      expect(unifiedDiff(before, after, { context: 0, pairProperties: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        '+  activated: false,',
        '-  frequency: Frequency.EVERY_10M,',
        '+  frequency: Frequency.EVERY_1M,',
        '+  muted: true,',
      ])
    })

    it('pairs the properties of a nested object in turn', () => {
      const before = construct(['  options: {', '    method: \'GET\',', '    headers: {', '      a: 1,', '    },', '  },'])
      const after = construct(['  options: {', '    method: \'POST\',', '    headers: {', '      a: 2,', '    },', '  },'])

      expect(unifiedDiff(before, after, { context: 0, pairProperties: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        '-    method: \'GET\',',
        '+    method: \'POST\',',
        '@@',
        '-      a: 1,',
        '+      a: 2,',
      ])
    })

    it('does not keep a closing bracket as context when it ends different properties on the two sides', () => {
      // Both texts end `],` then `})`; the `],` closes `tags` on one side and
      // `locations` on the other, so it belongs to those properties, while
      // the `})` closes the construct on both and stays context.
      const before = 'new A({\n  name: 1,\n  tags: [\n    2,\n  ],\n})\n'
      const after = 'new A({\n  name: 9,\n  tags: [3],\n  locations: [\n    4,\n  ],\n})\n'

      expect(unifiedDiff(before, after, { pairProperties: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' new A({',
        '-  name: 1,',
        '+  name: 9,',
        '-  tags: [',
        '-    2,',
        '-  ],',
        '+  tags: [3],',
        '+  locations: [',
        '+    4,',
        '+  ],',
        ' })',
      ])
    })

    it('keeps every line of both sides, in each side\'s order, when the sides list the keys differently', () => {
      // A key the two sides place differently is not pulled out of order to
      // make a pair; what cannot be paired in order is shown unpaired.
      const before = '{\n  a: 1,\n  b: 1,\n}\n'
      const after = '{\n  b: 2,\n  c: 2,\n  a: 2,\n  d: 2,\n}\n'

      expect(unifiedDiff(before, after, { pairProperties: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        ' {',
        '+  b: 2,',
        '+  c: 2,',
        '-  a: 1,',
        '+  a: 2,',
        '-  b: 1,',
        '+  d: 2,',
        ' }',
      ])
    })

    it('shows a property with nothing in common as its old lines then its new ones', () => {
      const before = construct(['  retryStrategy: RetryStrategyBuilder.fixedStrategy({', '    maxRetries: 2,', '  }),'])
      const after = construct(['  retryStrategy: RetryStrategyBuilder.noRetries(),'])

      expect(unifiedDiff(before, after, { context: 0, pairProperties: true })).toEqual([
        '--- deployed',
        '+++ local',
        '@@',
        '-  retryStrategy: RetryStrategyBuilder.fixedStrategy({',
        '-    maxRetries: 2,',
        '-  }),',
        '+  retryStrategy: RetryStrategyBuilder.noRetries(),',
      ])
    })
  })

  it('leaves a plain text alone without pairProperties, aligning on blank lines and braces as before', () => {
    // A script is not an object literal: a block that moves past a blank
    // line or a closing brace is still shown as the move it is.
    const before = 'first()\n}\n\n}\nsecond()\n'
    const after = 'second()\n}\n\n}\nfirst()\n'

    expect(unifiedDiff(before, after)).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      '-first()',
      '+second()',
      ' }',
      ' ',
      ' }',
      '-second()',
      '+first()',
    ])
  })
})

describe('kept lines', () => {
  const code = [
    'new ApiCheck(\'api\', {',
    '  name: \'API\',',
    '  locations: [',
    '    \'eu-west-1\',',
    '  ],',
    '  frequency: Frequency.EVERY_10M,',
    '})',
  ].join('\n')
  const withChannels = [
    'new ApiCheck(\'api\', {',
    '  name: \'API\',',
    '  locations: [',
    '    \'eu-west-1\',',
    '  ],',
    '  alertChannels: [',
    '    AlertChannel.fromId(5),',
    '  ],',
    '  frequency: Frequency.EVERY_10M,',
    '})',
  ].join('\n')

  it('finds the lines a text gains, a whole property with its closing bracket', () => {
    expect([...addedLineIndexes(code, withChannels)!]).toEqual([5, 6, 7])
  })

  it('points them out in a diff of two equal texts, as a change with its context', () => {
    const kept = addedLineIndexes(code, withChannels)
    expect(unifiedDiff(withChannels, withChannels, { pairProperties: true, kept, context: 1 })).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      '   ],',
      '!  alertChannels: [',
      '!    AlertChannel.fromId(5),',
      '!  ],',
      '   frequency: Frequency.EVERY_10M,',
    ])
  })

  it('points them out beside the changes of a diff, and leaves a line the other side lacks an addition', () => {
    const deployed = withChannels.replace('EVERY_10M', 'EVERY_5M')
    const kept = addedLineIndexes(code, withChannels)
    expect(unifiedDiff(deployed, withChannels, { pairProperties: true, kept, context: 0 })).toEqual([
      '--- deployed',
      '+++ local',
      '@@',
      '!  alertChannels: [',
      '!    AlertChannel.fromId(5),',
      '!  ],',
      '-  frequency: Frequency.EVERY_5M,',
      '+  frequency: Frequency.EVERY_10M,',
    ])
    const lacking = deployed.replace('    AlertChannel.fromId(5),\n', '')
    expect(unifiedDiff(lacking, withChannels, { pairProperties: true, kept, context: 0 })).toContain(
      '+    AlertChannel.fromId(5),',
    )
  })

  it('reports nothing for equal texts with no kept lines', () => {
    expect(unifiedDiff(code, code, { kept: new Set() })).toEqual([])
  })
})
