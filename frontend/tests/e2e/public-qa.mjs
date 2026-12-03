import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { randomUUID } from 'node:crypto'

const output = resolve(process.env.QA_OUTPUT)
const require = createRequire(resolve(process.env.QA_BROWSER_TOOLS, 'package.json'))
const playwright = require('playwright')
const { AxeBuilder } = require('@axe-core/playwright')
const dist = fileURLToPath(new URL('../../dist/', import.meta.url)).replace(/[\\/]$/, '')
const phase = process.env.QA_AUTH === '1' ? 'authenticated' : 'public'
let fixture
if (phase === 'authenticated') {
  process.env.NODE_ENV = 'test'
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/qa-placeholder'
  process.env.USE_TRANSACTIONS = 'true'
  process.env.JWT_ACCESS_SECRET = randomUUID()
  process.env.JWT_REFRESH_SECRET = randomUUID()
  process.env.RAZORPAY_KEY_ID = 'rzp_test_local_fixture_only'
  process.env.RAZORPAY_KEY_SECRET = randomUUID()
  const backend = createRequire(fileURLToPath(new URL('../../../backend/package.json', import.meta.url)))
  const { MongoMemoryReplSet } = backend('mongodb-memory-server')
  const db = backend('./src/config/db')
  const app = backend('./src/app')
  const User = backend('./src/models/User')
  const Group = backend('./src/models/Group')
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
  await db.connectDatabase(replica.getUri())
  const password = `Qa-${randomUUID()}`
  const users = await Promise.all(['Alice', 'Bob', 'Carol'].map((name) => User.create({ name: `${name} QA`, email: `${name.toLowerCase()}@example.invalid`, password, isEmailVerified: true })))
  const group = await Group.create({ name: 'Isolated QA Ledger', baseCurrency: 'INR', createdBy: users[0]._id, members: users.map((user, i) => ({ userId: user._id, role: i === 0 ? 'admin' : 'member', status: 'active' })) })
  fixture = { app, db, replica, users, group, password }
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname.startsWith('/api/')) {
    if (fixture) { fixture.app(req, res); return }
    res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED' } }))
    return
  }
  const filename = extname(url.pathname) ? resolve(dist, `.${url.pathname}`) : resolve(dist, 'index.html')
  if (!filename.startsWith(dist + sep)) { res.writeHead(404).end(); return }
  try { res.writeHead(200, { 'Content-Type': types[extname(filename)] || 'application/octet-stream' }).end(await readFile(filename)) }
  catch { res.end() }
})
if (!process.env.QA_ORIGIN) await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = process.env.QA_ORIGIN || `http://127.0.0.1:${server.address().port}`
const widths = [320, 375, 390, 768, 1024, 1280, 1440, 1920]
const reports = []
await mkdir(resolve(output, 'screenshots'), { recursive: true })
await mkdir(resolve(output, 'automated-test-results'), { recursive: true })

async function check(id, browser, width, operation) {
  const started = performance.now()
  try {
    const details = await operation()
    reports.push({ id, browser, width, status: 'PASS', durationMs: Math.round(performance.now() - started), details })
  } catch (error) {
    reports.push({ id, browser, width, status: 'FAIL', durationMs: Math.round(performance.now() - started), details: error.message })
  }
}

const engines = process.env.QA_BROWSERS?.split(',') || (fixture ? ['chromium'] : ['chromium', 'firefox', 'webkit'])
await Promise.all(engines.map(async (name) => {
  let browser
  try { browser = await playwright[name].launch({ channel: name === 'chromium' ? 'chromium' : undefined }) } catch (error) {
    reports.push({ id: 'UI-BROWSER', browser: name, status: 'BLOCKED', details: error.message })
    return
  }
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultNavigationTimeout(7000)
    if (fixture) {
      const signedIn = []
      for (const [index, user] of fixture.users.entries()) {
        const userContext = await browser.newContext()
        const userPage = await userContext.newPage()
        userPage.setDefaultTimeout(8000)
        userPage.setDefaultNavigationTimeout(8000)
        await check(`UI-AUTH ${user.name}`, name, 1280, async () => {
          await userPage.goto(origin + '/login')
          await userPage.locator('#login-email').fill(user.email)
          await userPage.locator('#login-password').fill(fixture.password)
          const [response] = await Promise.all([
            userPage.waitForResponse((response) => response.url().endsWith('/auth/login') && response.request().method() === 'POST', { timeout: 8000 }),
            userPage.locator('button[type=submit]').click(),
          ])
          assert.equal(response.status(), 200)
          const token = (await response.json()).data.accessToken
          assert.ok(token)
          await userPage.waitForURL('**/dashboard', { timeout: 8000 })
          signedIn[index] = { page: userPage, context: userContext, token }
          return { http: 200, destination: '/dashboard' }
        })
      }
      await check('UI-AUTH group details and expense', name, 1280, async () => {
        const actor = signedIn[0]
        assert.ok(actor)
        const groupId = String(fixture.group._id)
        const api = `${origin}/api/v1/groups/${groupId}`
        const auth = { Authorization: `Bearer ${actor.token}` }
        const response = await actor.context.request.post(`${api}/expenses`, { headers: auth, data: { title: 'QA split reference', amount: '900.00', currency: 'INR', category: 'food', splitType: 'equal', paidBy: String(fixture.users[0]._id), participants: fixture.users.map((user) => ({ userId: String(user._id) })) } })
        assert.equal(response.status(), 201)
        for (const session of signedIn) {
          assert.ok(session)
          const detail = session.page.waitForResponse((item) => item.url() === api && item.request().method() === 'GET')
          await session.page.goto(`${origin}/groups/${groupId}`)
          assert.equal((await detail).status(), 200)
          await session.page.getByRole('heading', { name: 'Isolated QA Ledger' }).waitFor({ timeout: 8000 })
          await session.page.getByRole('tab', { name: 'Expenses', exact: true }).click()
          await session.page.getByText('QA split reference', { exact: true }).first().waitFor({ timeout: 8000 })
        }
        const balance = await actor.context.request.get(`${api}/balances`, { headers: auth })
        assert.equal(balance.status(), 200)
        const nets = (await balance.json()).data.map((row) => row.netMinor).sort((a, b) => a - b)
        assert.deepEqual(nets, [-30000, -30000, 60000])
        return { threeUsersSawExpense: true, expenseHttp: 201, groupDetailsHttp: 200, netsMinor: nets }
      })
      return
    }
    const errors = []
    let currentRoute = '/'
    await page.exposeFunction('reportGuestRejection', (reason) => errors.push({ route: currentRoute, rejection: reason }))
    await page.addInitScript(() => window.addEventListener('unhandledrejection', (event) => {
      const { name, status, code, message } = event.reason ?? {}
      window.reportGuestRejection({ name, status, code, message, keys: Object.keys(event.reason ?? {}) })
    }))
    page.on('pageerror', (error) => errors.push({ route: currentRoute, message: error.message, stack: error.stack }))
    for (const width of widths) {
      currentRoute = '/'
      await page.setViewportSize({ width, height: 900 })
      await check('UI-RESP', name, width, async () => {
        await page.goto(origin, { waitUntil: 'domcontentloaded' })
        await page.locator('h1').first().waitFor({ timeout: 12000 })
        const heading = await page.locator('h1').first().innerText()
        const measured = await page.evaluate(() => ({ body: document.body.scrollWidth, root: document.documentElement.scrollWidth, viewport: innerWidth }))
        if (name === 'chromium' && [320, 1440].includes(width)) {
          await page.screenshot({ path: resolve(output, 'screenshots', `landing-${width}.png`), fullPage: true })
        }
        assert.ok(heading.trim())
        assert.ok(Math.max(measured.body, measured.root) <= measured.viewport + 1, JSON.stringify(measured))
        return { heading, measured }
      })
    }
    await page.setViewportSize({ width: 1280, height: 900 })
    for (const path of ['/login', '/register', '/forgot-password', '/reset-password', '/verify-otp', '/join', '/groups/join']) {
      currentRoute = path
      await check(`UI-ROUTE ${path}`, name, 1280, async () => {
        const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
        assert.equal(response.status(), 200)
        await page.locator('h1').first().waitFor({ timeout: 8000 })
        return { heading: await page.locator('h1').first().innerText(), path: new URL(page.url()).pathname }
      })
    }
    await check('UI-PROTECTED', name, 1280, async () => {
      currentRoute = '/dashboard'
      await page.goto(origin + '/dashboard')
      await page.waitForURL('**/login**', { timeout: 8000 })
      return { path: new URL(page.url()).pathname }
    })
    if (name === 'chromium') {
      for (const path of ['/', '/login', '/register']) {
        currentRoute = path
        await check(`UI-AXE ${path}`, name, 1280, async () => {
          await page.goto(origin + path)
          await page.locator('h1').first().waitFor()
          const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
          const violations = scan.violations.map(({ id, impact, nodes }) => ({ id, impact, selectors: nodes.map(({ target }) => target) }))
          if (violations.length) throw new Error(JSON.stringify(violations))
          return { passedRules: scan.passes.length, needsManualReview: scan.incomplete.map(({ id }) => id) }
        })
      }
    }
    await check('UI-PAGEERROR', name, 1280, () => assert.deepEqual(errors, []))
    await context.close()
  } catch (error) {
    reports.push({ id: 'UI-BROWSER', browser: name, status: 'BLOCKED', details: error.message })
  } finally { await browser.close() }
}))

await writeFile(resolve(output, 'automated-test-results', `browser-${phase}.json`), JSON.stringify(reports, null, 2))
server.close()
if (fixture) {
  await fixture.db.disconnectDatabase()
  await fixture.replica.stop()
}
process.exitCode = reports.some(({ status }) => status !== 'PASS') ? 1 : 0
