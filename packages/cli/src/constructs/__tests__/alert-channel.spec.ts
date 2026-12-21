import { describe, it, expect } from 'vitest'

import { AlertChannel, AlertChannelProps, Diagnostics, EmailAlertChannel, PhoneCallAlertChannel, SmsAlertChannel } from '../index.js'
import { Project } from '../project.js'
import { Session } from '../session.js'
import { EmailAlertChannelCodegen, type EmailAlertChannelResource } from '../email-alert-channel-codegen.js'
import { SmsAlertChannelCodegen, type SmsAlertChannelResource } from '../sms-alert-channel-codegen.js'
import { Context, renderConstruct } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'

class TestAlertChannel extends AlertChannel {
  constructor (logicalId: string, props: AlertChannelProps) {
    super(logicalId, props)
    Session.registerConstruct(this)
  }

  describe (): string {
    return `TestAlertChannel:${this.logicalId}`
  }

  synthesize () {
  }
}

describe('AlertChannel', () => {
  it('should produce a diagnostic if the same logicalId is used twice', async () => {
    const project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
    Session.project = project

    new TestAlertChannel('foo', {})
    new TestAlertChannel('foo', {})

    const diagnostics = new Diagnostics()
    await project.validate(diagnostics)
    expect(diagnostics.isFatal()).toBe(true)
    expect(diagnostics.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining('already exists'),
      }),
    ]))
  })

  it('should not throw if the same fromId() is used twice', () => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })

    const add = () => {
      TestAlertChannel.fromId(123)
    }

    expect(add).not.toThrow()
    expect(add).not.toThrow()
  })

  it('should validate that fromId() receives a number', async () => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })

    const valid = TestAlertChannel.fromId(123)
    const validDiags = new Diagnostics()
    await valid.validate(validDiags)
    expect(validDiags.isFatal()).toEqual(false)

    const invalid = TestAlertChannel.fromId('not-a-number' as any)
    const invalidDiags = new Diagnostics()
    await invalid.validate(invalidDiags)
    expect(invalidDiags.isFatal()).toEqual(true)
    expect(invalidDiags.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining('Value must be a number.'),
      }),
    ]))
  })

  describe('Errors notification props', () => {
    // Check files load without type checking, so the props types alone don't
    // stop an SMS or phone call channel from setting the flags.
    const validate = async (channel: AlertChannel) => {
      const diagnostics = new Diagnostics()
      await channel.validate(diagnostics)
      return diagnostics
    }

    it('refuses them on SMS and phone call channels', async () => {
      Session.project = new Project('project-id', { name: 'Test Project' })
      const sms = await validate(new SmsAlertChannel('sms', {
        phoneNumber: '+1',
        sendErrorGroupCreated: false,
        sendErrorGroupResolved: true,
      } as any))
      expect(sms.isFatal()).toBe(true)
      expect(sms.observations.map(({ message }) => message)).toEqual([
        expect.stringContaining('Property "sendErrorGroupCreated" is not supported'),
        expect.stringContaining('Property "sendErrorGroupResolved" is not supported'),
      ])
      const call = await validate(new PhoneCallAlertChannel('call', {
        phoneNumber: '+1',
        sendErrorRegression: true,
      } as any))
      expect(call.observations.map(({ message }) => message)).toEqual([
        expect.stringContaining('Property "sendErrorRegression" is not supported'),
      ])
    })

    it('accepts them on other channels and accepts SMS channels without them', async () => {
      Session.project = new Project('project-id', { name: 'Test Project' })
      const email = await validate(new EmailAlertChannel('email', {
        address: 'ops@example.com',
        sendErrorGroupCreated: false,
      }))
      expect(email.observations).toEqual([])
      const sms = await validate(new SmsAlertChannel('sms', { phoneNumber: '+1' }))
      expect(sms.observations).toEqual([])
    })
  })

  describe('synthesize', () => {
    it('sends every flag with its default when the construct sets none', () => {
      Session.project = new Project('project-id', { name: 'Test Project' })
      const channel = new EmailAlertChannel('email', { address: 'ops@example.com' })
      expect(channel.synthesize()).toMatchObject({
        sendRecovery: true,
        sendFailure: true,
        sendDegraded: false,
        sslExpiry: false,
        sslExpiryThreshold: 30,
        sendErrorGroupCreated: null,
        sendErrorGroupRegression: null,
        sendErrorGroupResolved: null,
      })
    })

    it('sends the flags the construct sets', () => {
      Session.project = new Project('project-id', { name: 'Test Project' })
      const channel = new EmailAlertChannel('email', {
        address: 'ops@example.com',
        sendRecovery: false,
        sendDegraded: true,
        sslExpiry: true,
        sslExpiryThreshold: 7,
        sendErrorGroupCreated: false,
        sendErrorGroupRegression: true,
        sendErrorGroupResolved: false,
      })
      expect(channel.synthesize()).toMatchObject({
        sendRecovery: false,
        sendFailure: true,
        sendDegraded: true,
        sslExpiry: true,
        sslExpiryThreshold: 7,
        sendErrorGroupCreated: false,
        sendErrorGroupRegression: true,
        sendErrorGroupResolved: false,
      })
    })

    it('sends the new names under the first names, and the new name wins when both are set', () => {
      Session.project = new Project('project-id', { name: 'Test Project' })
      const channel = new EmailAlertChannel('email', {
        address: 'ops@example.com',
        sendErrorCreated: false,
        sendErrorRegression: true,
        sendErrorGroupRegression: false,
        sendErrorGroupResolved: true,
      })
      expect(channel.synthesize()).toMatchObject({
        sendErrorGroupCreated: false,
        sendErrorGroupRegression: true,
        sendErrorGroupResolved: true,
      })
      expect(channel.synthesize()).not.toHaveProperty('sendErrorCreated')
      expect(channel).toMatchObject({ sendErrorRegression: true, sendErrorGroupRegression: true })
    })

    it('reads and writes the first name of a field through its new name', () => {
      Session.project = new Project('project-id', { name: 'Test Project' })
      const channel = new EmailAlertChannel('email', { address: 'ops@example.com', sendErrorCreated: true })
      channel.sendErrorGroupCreated = false
      expect(channel.sendErrorCreated).toBe(false)
      channel.sendErrorResolved = true
      expect(channel.sendErrorGroupResolved).toBe(true)
      expect(channel.synthesize()).toMatchObject({ sendErrorGroupCreated: false, sendErrorGroupResolved: true })
    })

    it('sends no Errors flags for SMS and phone call channels, which have none', () => {
      Session.project = new Project('project-id', { name: 'Test Project' })
      const sms = new SmsAlertChannel('sms', { phoneNumber: '+1' })
      expect(sms.synthesize()).toMatchObject({
        sendErrorGroupCreated: null,
        sendErrorGroupRegression: null,
        sendErrorGroupResolved: null,
      })
    })
  })

  describe('codegen', () => {
    const render = (resource: EmailAlertChannelResource) => {
      Session.reset()
      Session.project = new Project('project-id', { name: 'Test Project' })
      const program = new Program({
        rootDirectory: '.',
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      const context = new Context({ projectDefaults: {} })
      return renderConstruct(new EmailAlertChannelCodegen(program), 'email', resource, { context })
    }
    const resource = (props: Partial<EmailAlertChannelResource>): EmailAlertChannelResource => ({
      id: 7,
      type: 'EMAIL',
      config: { address: 'ops@example.com' },
      sendRecovery: true,
      sendFailure: true,
      sendDegraded: false,
      sslExpiry: false,
      sslExpiryThreshold: 30,
      ...props,
    })

    it('writes the Errors flags Checkly stores', () => {
      const code = render(resource({
        sendErrorGroupCreated: false,
        sendErrorGroupRegression: true,
        sendErrorGroupResolved: false,
      }))
      expect(code).toContain('sendErrorCreated: false')
      expect(code).toContain('sendErrorRegression: true')
      expect(code).toContain('sendErrorResolved: false')
      expect(code).not.toContain('sendErrorGroup')
    })

    it('leaves out the Errors flags that hold Checkly\'s default', () => {
      const code = render(resource({
        sendErrorGroupCreated: null,
        sendErrorGroupRegression: null,
        sendErrorGroupResolved: null,
      }))
      expect(code).not.toContain('sendErrorGroup')
    })

    it('leaves out the Errors flags of an SMS channel, which has none', () => {
      Session.reset()
      Session.project = new Project('project-id', { name: 'Test Project' })
      const program = new Program({
        rootDirectory: '.',
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      const context = new Context({ projectDefaults: {} })
      const sms: SmsAlertChannelResource = {
        id: 8,
        type: 'SMS',
        config: { number: '+1', name: 'On call' },
        sendRecovery: true,
        sendFailure: true,
        sendDegraded: false,
        sslExpiry: false,
        sslExpiryThreshold: 30,
        sendErrorGroupCreated: false,
        sendErrorGroupRegression: true,
        sendErrorGroupResolved: false,
      }
      const code = renderConstruct(new SmsAlertChannelCodegen(program), 'sms', sms, { context })
      expect(code).toContain('phoneNumber')
      expect(code).not.toContain('sendErrorGroup')
    })
  })
})
