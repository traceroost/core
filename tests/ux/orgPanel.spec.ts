import { test, expect, type Page } from '@playwright/test'

/**
 * The Org panel (media/src/cloud/panels/OrgPanel.tsx) names TraceRoost Cloud in its header and
 * links into Cloud — the environment it talks to: stage by default in a development build, or
 * whichever endpoint the linked credential came from. Linked, Open Team View is the first row;
 * unlinked, Open TraceRoost Cloud sits under the Link callout.
 */
const BASE = {
  clientVersion: '0.0.0', indicator: 'unlinked', environment: 'stage', environmentSource: 'default',
  environmentEditable: true, cloudRateOverrides: {}, sending: false, endpoint: 'https://stage.traceroost.com',
}

async function openWith(page: Page, status: Record<string, unknown>) {
  await page.goto('/')
  await page.locator('#sessions-content').waitFor()
  await page.getByRole('button', { name: 'TraceRoost Cloud org', exact: true }).click()
  await page.evaluate(s => window.postMessage({ type: 'orgStatus', status: s }, '*'), { ...BASE, ...status })
}

test('unlinked: header names TraceRoost Cloud and the Cloud link sits under the Link button', async ({ page }) => {
  await openWith(page, { linked: false })
  await expect(page.getByText('TraceRoost Cloud · Not linked', { exact: true })).toBeVisible()
  const open = page.getByRole('link', { name: 'Open TraceRoost Cloud →', exact: true })
  await expect(open).toHaveAttribute('href', 'https://stage.traceroost.com')
  // Below the Link callout, not at the top of the panel.
  const [openBox, linkBox] = await Promise.all([open.boundingBox(), page.getByRole('button', { name: 'Link this machine', exact: true }).boundingBox()])
  expect(openBox!.y).toBeGreaterThan(linkBox!.y)
})

test('linked: Open Team View sits at the top, linking to its environment', async ({ page }) => {
  await openWith(page, { linked: true, indicator: 'reporting', orgId: 'o1', orgName: 'acme (personal)', role: 'admin', email: 'dev@example.com' })
  await expect(page.getByText('TraceRoost Cloud · acme (personal)', { exact: true })).toBeVisible()
  const teamView = page.getByRole('button', { name: 'Open Team View →', exact: true })
  await expect(teamView).toHaveCount(1)
  await expect(teamView).toHaveAttribute('title', 'https://stage.traceroost.com')
  // Who sees what is the role's tooltip, not a paragraph in the panel.
  const role = page.getByText('an admin', { exact: true })
  await expect(role).toHaveAttribute('title', /Admins of acme \(personal\) see org totals only/)
  await expect(page.getByText(/see org totals only/)).toHaveCount(0)
  // Above the Status section, not at the bottom of the panel.
  const [viewBox, statusBox] = await Promise.all([teamView.boundingBox(), page.getByText('Status', { exact: true }).boundingBox()])
  expect(viewBox!.y).toBeLessThan(statusBox!.y)
})

test('the lists: what it never sends first, then repo names ahead of the grouped rest', async ({ page }, info) => {
  await openWith(page, { linked: false })
  const never = page.getByText('What it never sends', { exact: true }).first()
  const sends = page.getByText('What it would send', { exact: true }).first()
  const names = page.getByText('Repo names.', { exact: true }).first()
  const group = page.getByText('Counts and times', { exact: true }).first()
  const boxes = await Promise.all([never, sends, names, group].map(l => l.boundingBox()))
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.y).toBeGreaterThan(boxes[i - 1]!.y)
  await expect(page.getByText('Everything else is a count, a label from a fixed list, a hash or a time', { exact: false }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'How your data stays private', exact: true }).first()).toBeVisible()
  await never.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('lists.png'), fullPage: false })
})

test('linked before repo names: asked once at the top, nothing sent until answered', async ({ page }, info) => {
  await openWith(page, { linked: true, indicator: 'reporting', orgId: 'o1', orgName: 'acme', role: 'developer', email: 'dev@example.com', repoNamesConsent: 'unasked' })
  await expect(page.getByText('New: repo names', { exact: true })).toBeVisible()
  const yes = page.getByRole('button', { name: 'Send repo names', exact: true })
  await expect(yes).toBeVisible()
  await expect(page.getByRole('button', { name: 'Keep them off', exact: true })).toBeVisible()
  const [askBox, statusBox] = await Promise.all([yes.boundingBox(), page.getByText('Status', { exact: true }).boundingBox()])
  expect(askBox!.y).toBeLessThan(statusBox!.y)
  await page.screenshot({ path: info.outputPath('ask.png'), fullPage: false })
})

test('answered: a switch in What is being sent; an older cloud shows neither', async ({ page }) => {
  await openWith(page, { linked: true, indicator: 'reporting', orgId: 'o1', orgName: 'acme', role: 'developer', email: 'dev@example.com', repoNamesConsent: 'granted' })
  await expect(page.getByText('New: repo names', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Stop sending', exact: true })).toBeVisible()
  await openWith(page, { linked: true, indicator: 'reporting', orgId: 'o1', orgName: 'acme', role: 'developer', email: 'dev@example.com' })
  await expect(page.getByRole('button', { name: 'Stop sending', exact: true })).toHaveCount(0)
  await expect(page.getByText('New: repo names', { exact: true })).toHaveCount(0)
})

test('org has repo names off: no question, the panel says so, and the line is marked off', async ({ page }) => {
  await openWith(page, { linked: true, indicator: 'reporting', orgId: 'o1', orgName: 'acme', role: 'developer', email: 'dev@example.com', repoNamesConsent: 'unasked', repoNamesAllowed: false })
  await expect(page.getByText('New: repo names', { exact: true })).toHaveCount(0)
  await expect(page.getByText('turned off for acme', { exact: true })).toBeVisible()
  await expect(page.getByText('(Off for your org.)', { exact: true })).toBeVisible()
})

test('declined: the repo-names line in What is being sent is marked off', async ({ page }) => {
  await openWith(page, { linked: true, indicator: 'reporting', orgId: 'o1', orgName: 'acme', role: 'developer', email: 'dev@example.com', repoNamesConsent: 'declined' })
  await expect(page.getByText('(Off: not sent from this machine.)', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send repo names', exact: true })).toBeVisible()
})
