import { describe, it, expect, beforeEach } from 'vitest'

import { StatusPage, StatusPageRef, Diagnostics } from '../index.js'
import { Project } from '../project.js'
import { Session } from '../session.js'

const newProject = () => {
  const project = new Project('project-id', {
    name: 'Test Project',
    repoUrl: 'https://github.com/checkly/checkly-cli',
  })
  Session.project = project
  return project
}

describe('StatusPage.fromId()', () => {
  beforeEach(() => {
    newProject()
  })

  it('references the page without managing it', async () => {
    const page = StatusPage.fromId('e79b4cf8-467e-4902-917d-82b155b42024')
    expect(page).toBeInstanceOf(StatusPageRef)
    expect(page.type).toBe(StatusPage.__checklyType)
    expect(page.physicalId).toBe('e79b4cf8-467e-4902-917d-82b155b42024')
    expect(page.member).toBe(false)
    expect(page.synthesize()).toBeNull()

    const diagnostics = new Diagnostics()
    await page.validate(diagnostics)
    expect(diagnostics.isFatal()).toBe(false)
  })

  it('warns that v2 status pages are deprecated', async () => {
    const page = StatusPage.fromId('e79b4cf8-467e-4902-917d-82b155b42024')
    const diagnostics = new Diagnostics()
    await page.validate(diagnostics)
    expect(diagnostics.observations).toEqual([
      expect.objectContaining({ title: 'Use of deprecated Construct' }),
    ])
  })

  it('rejects an id that is not a UUID', async () => {
    const page = StatusPage.fromId('not-a-uuid')
    const diagnostics = new Diagnostics()
    await page.validate(diagnostics)
    expect(diagnostics.isFatal()).toBe(true)
  })
})

describe('StatusPage', () => {
  beforeEach(() => {
    newProject()
  })

  it('synthesizes the light and dark logos', () => {
    const page = new StatusPage('page', {
      name: 'Page',
      url: 'page',
      cards: [],
      logo: 'https://example.com/logo.png',
      logoDark: 'https://example.com/logo-dark.png',
    })
    expect(page.synthesize()).toEqual(expect.objectContaining({
      logo: 'https://example.com/logo.png',
      logoDark: 'https://example.com/logo-dark.png',
    }))
  })

  it('leaves the dark logo unset when it is not given', () => {
    const page = new StatusPage('page', { name: 'Page', url: 'page', cards: [] })
    expect(page.synthesize().logoDark).toBeUndefined()
  })
})
