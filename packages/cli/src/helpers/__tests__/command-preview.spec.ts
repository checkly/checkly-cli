import { describe, expect, it, vi } from 'vitest'
import {
  formatPreviewForAgent,
  formatPreviewForTerminal,
  buildConfirmCommand,
} from '../command-preview.js'
import type { CommandPreview } from '../command-preview.js'

const samplePreview: CommandPreview = {
  command: 'incidents create',
  description: 'Create incident on status page',
  changes: [
    'Will create incident "DB outage" on status page "Acme Status"',
    'Affected services: checkout, payments',
    'Will notify subscribers',
  ],
  flags: {
    'status-page-id': 'sp-1',
    'title': 'DB outage',
    'services': ['checkout', 'payments'],
    'severity': 'major',
    'notify-subscribers': true,
    'output': 'table',
  },
  classification: { readOnly: false, destructive: false, idempotent: false },
}

describe('formatPreviewForAgent', () => {
  it('returns structured JSON for confirmation_required status', () => {
    const result = formatPreviewForAgent(samplePreview, 'confirmation_required')
    expect(result.status).toBe('confirmation_required')
    expect(result.command).toBe('incidents create')
    expect(result.description).toBe('Create incident on status page')
    expect(result.classification).toEqual({ readOnly: false, destructive: false, idempotent: false })
    expect(result.changes).toHaveLength(3)
    expect(result.confirmCommand).toContain('--force')
    expect(result.confirmCommand).toContain('incidents create')
  })

  it('returns structured JSON for dry_run status', () => {
    const result = formatPreviewForAgent(samplePreview, 'dry_run')
    expect(result.status).toBe('dry_run')
  })

  it('does not include output flag in confirmCommand', () => {
    const result = formatPreviewForAgent(samplePreview, 'confirmation_required')
    expect(result.confirmCommand).not.toContain('--output')
  })

  it('does not include dry-run flag in confirmCommand', () => {
    const preview: CommandPreview = {
      ...samplePreview,
      flags: { ...samplePreview.flags, 'dry-run': true },
    }
    const result = formatPreviewForAgent(preview, 'confirmation_required')
    expect(result.confirmCommand).not.toContain('--dry-run')
  })
})

describe('formatPreviewForTerminal', () => {
  it('formats a single change inline', () => {
    const result = formatPreviewForTerminal({
      ...samplePreview,
      changes: ['PERMANENTLY delete ALL resources associated with the project "Acme" in account "Test"'],
    })
    expect(result).toBe('This will PERMANENTLY delete ALL resources associated with the project "Acme" in account "Test"')
  })

  it('formats changes as a bulleted list', () => {
    const result = formatPreviewForTerminal(samplePreview)
    expect(result).toContain('This will:')
    expect(result).toContain('Will create incident "DB outage"')
    expect(result).toContain('Affected services')
    expect(result).toContain('Will notify subscribers')
  })

  it('prints the rendered plan and its own lines instead of the changes', () => {
    const plan = vi.fn(() => 'Deploy preview\n  ~ Check  api\n\n1 to update, 0 unchanged\n')
    const result = formatPreviewForTerminal({
      ...samplePreview,
      terminal: { plan, changes: ['Deploy project "Acme" to account "Test"', 'Schedule checks after deploy'] },
    })
    expect(plan).toHaveBeenCalledOnce()
    expect(result).toBe([
      'Deploy preview',
      '  ~ Check  api',
      '',
      '1 to update, 0 unchanged',
      '',
      'This will:',
      '  - Deploy project "Acme" to account "Test"',
      '  - Schedule checks after deploy',
    ].join('\n'))
    expect(result).not.toContain('DB outage')
  })
})

describe('buildConfirmCommand', () => {
  it('builds a CLI command string with --force', () => {
    const result = buildConfirmCommand('incidents create', {
      'title': 'DB outage',
      'status-page-id': 'sp-1',
    })
    expect(result).toBe('npx checkly incidents create --title="DB outage" --status-page-id="sp-1" --force')
  })

  it('runs through npx so the project-local CLI executes the approved command', () => {
    // A bare `checkly` would resolve to a global install, which cannot load
    // the project's constructs.
    expect(buildConfirmCommand('deploy', {})).toBe('npx checkly deploy --force')
    expect(buildConfirmCommand('destroy', {})).toMatch(/^npx checkly destroy /)
  })

  it('repeats flags for array values', () => {
    const result = buildConfirmCommand('incidents create', {
      services: ['checkout', 'payments'],
    })
    expect(result).toContain('--services="checkout"')
    expect(result).toContain('--services="payments"')
  })

  it('renders boolean true flags as --flag', () => {
    const result = buildConfirmCommand('incidents create', {
      'notify-subscribers': true,
    })
    expect(result).toContain('--notify-subscribers')
    expect(result).not.toContain('--notify-subscribers=')
  })

  it('renders boolean false flags as --no-flag', () => {
    const result = buildConfirmCommand('incidents create', {
      'notify-subscribers': false,
    })
    expect(result).toContain('--no-notify-subscribers')
  })

  it('omits output, force, and dry-run flags', () => {
    const result = buildConfirmCommand('incidents create', {
      'output': 'table',
      'force': true,
      'dry-run': true,
      'title': 'Test',
    })
    expect(result).not.toContain('--output')
    expect(result).not.toContain('--dry-run')
    // Should have exactly one --force at the end
    expect(result).toBe('npx checkly incidents create --title="Test" --force')
  })

  it('includes args when provided', () => {
    const result = buildConfirmCommand('incidents update', { message: 'Fix deployed' }, { id: 'inc-123' })
    expect(result).toBe('npx checkly incidents update inc-123 --message="Fix deployed" --force')
  })

  it('omits flags oclif filled in from their default', () => {
    const result = buildConfirmCommand('deploy', {
      'preview': false,
      'schedule-on-deploy': true,
      'preserve-resources': true,
    }, undefined, {
      'preview': { setFromDefault: true },
      'schedule-on-deploy': { setFromDefault: true },
      'preserve-resources': { setFromDefault: false },
    })
    expect(result).toBe('npx checkly deploy --preserve-resources --force')
  })

  it('keeps default-valued flags when no metadata is given', () => {
    const result = buildConfirmCommand('deploy', { 'schedule-on-deploy': true })
    expect(result).toBe('npx checkly deploy --schedule-on-deploy --force')
  })

  it('quotes args a shell would split or interpret', () => {
    expect(buildConfirmCommand('env rm', {}, { key: 'FOO BAR' }))
      .toBe('npx checkly env rm "FOO BAR" --force')
    expect(buildConfirmCommand('env rm', {}, { key: 'FOO; touch x' }))
      .toBe('npx checkly env rm "FOO; touch x" --force')
    expect(buildConfirmCommand('env rm', {}, { key: 'it\'s $HOME' }))
      .toBe('npx checkly env rm "it\'s \\$HOME" --force')
    expect(buildConfirmCommand('members delete', {}, { member: 'jane+ci@example.com' }))
      .toBe('npx checkly members delete jane+ci@example.com --force')
  })

  it('escapes what would otherwise end the quoting', () => {
    // The result is meant to be run in a shell, and a value can come from a
    // path the user typed or a token the API returned.
    const result = buildConfirmCommand('deploy', {
      'config': 'my "project"/checkly.config.ts',
      'plan-token': 'v1.$(id)`id`\\',
    })
    expect(result).toBe(
      'npx checkly deploy --config="my \\"project\\"/checkly.config.ts" '
      + '--plan-token="v1.\\$(id)\\`id\\`\\\\" --force',
    )
  })
})
