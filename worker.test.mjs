import test from 'node:test'
import assert from 'node:assert/strict'
import worker from './worker.mjs'

const base = 'https://example.org/repo/cli/cli/'
const get = path => worker.fetch(new Request(base + path), {}, { waitUntil() {} })
const assets = ['linux.zip', 'linux.zip.asc', 'windows.exe'].map(name => ({
  name, size: 12, browser_download_url: 'https://github.com/cli/cli/releases/download/v1/' + name
}))

test('共享 Release 元数据，保留旧接口并筛选附件', async t => {
  const store = new Map()
  globalThis.caches = { default: { match: async key => store.get(key)?.clone(), put: async (key, entry) => store.set(key, entry) } }
  t.after(() => { delete globalThis.caches })
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ tag_name: 'v1', assets, body: 'notes' }))
  const [info, version] = await Promise.all([get('info'), get('latest/version')])
  assert.equal(await version.text(), 'v1')
  assert.deepEqual((await info.json()).assets, assets)
  assert.deepEqual(await (await get('assets')).json(), assets)
  assert.equal((await get('&linux&asc&&.zip')).headers.get('location'), assets[0].browser_download_url)
  assert.equal((await get('')).status, 400)
  assert.equal((await get('source')).headers.get('location'), 'https://github.com/cli/cli/archive/refs/tags/v1.zip')
  assert.equal(upstream.mock.callCount(), 1)
  await get('v1/info')
  assert.equal(upstream.mock.calls[1].arguments[0], 'https://api.github.com/repos/cli/cli/releases/tags/v1')
})

test('上游错误可重试，非法路径不回源', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }))
  assert.equal((await get('info')).status, 429)
  assert.equal((await get('info')).status, 429)
  assert.equal((await get('latest/foo')).status, 400)
  assert.equal(upstream.mock.callCount(), 2)
})

test('镜像下载保留 Range、响应状态和文件内容', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.host, 'github.com')
    assert.equal(options.headers.get('range'), 'bytes=0-1')
    assert.equal(options.headers.has('authorization'), false)
    return new Response('PK', { status: 206 })
  })
  const request = new Request('https://example.org/cli/cli/releases/download/v1/linux.zip', {
    headers: { Range: 'bytes=0-1', Authorization: 'private' }
  })
  const response = await worker.fetch(request)
  assert.equal(response.status, 206)
  assert.equal(await response.text(), 'PK')
})

test('可选同域附件下载，默认直连 GitHub', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ tag_name: 'v1', assets: assets.slice(0, 1) }))
  const response = await worker.fetch(new Request(base), { RELEASE_MIRROR: '1' }, { waitUntil() {} })
  assert.equal(response.headers.get('location'), 'https://example.org/cli/cli/releases/download/v1/linux.zip')
})

test('仓库元数据无需 Release', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://api.github.com/repos/cli/cli')
    return Response.json({ full_name: 'cli/cli', archived: false })
  })
  assert.deepEqual(await (await get('meta')).json(), { full_name: 'cli/cli', archived: false })
})

test('REST 匿名额度耗尽时保留公开仓库和 Release 页面确认的 404', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://api.github.com/')) {
      return new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
    }
    const response = new Response(null, { status: 404 })
    Object.defineProperty(response, 'url', { value: url })
    return response
  })
  assert.equal((await get('meta')).status, 404)
  assert.equal((await get('missing-tag/info')).status, 404)
  assert.equal(upstream.mock.calls[1].arguments[0], 'https://github.com/cli/cli')
  assert.equal(upstream.mock.calls[3].arguments[0], 'https://github.com/cli/cli/releases/tag/missing-tag')
})
