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
  assert.equal(upstream.mock.callCount(), 4)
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

const credentials = { GITHUB_TOKENS: JSON.stringify(['github_pat_TEST_FIRST', 'github_pat_TEST_SECOND']) }
const authenticatedGet = (path, env = credentials) => worker.fetch(new Request(base + path), env, { waitUntil() {} })

test('认证元数据轮换细粒度 Token，拒绝私有仓库和草稿 Release', async t => {
  let visibility = 'public'
  let draft = false
  const upstream = t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/releases/')) return Response.json({ tag_name: 'v1', assets, draft })
    return Response.json({ full_name: 'cli/cli', visibility })
  })
  assert.equal((await authenticatedGet('meta')).status, 200)
  assert.equal((await authenticatedGet('meta')).status, 200)
  const first = upstream.mock.calls[0].arguments[1].headers.Authorization
  const second = upstream.mock.calls[1].arguments[1].headers.Authorization
  assert.notEqual(first, second)
  assert.ok(first.startsWith('Bearer github_pat_TEST_'))
  assert.ok(second.startsWith('Bearer github_pat_TEST_'))
  assert.equal((await authenticatedGet('v1/info')).status, 200)
  assert.equal(upstream.mock.calls[2].arguments[1].headers.Authorization, upstream.mock.calls[3].arguments[1].headers.Authorization)
  draft = true
  assert.equal((await authenticatedGet('draft/info')).status, 404)
  visibility = 'private'
  assert.equal((await authenticatedGet('meta')).status, 404)
  assert.equal((await authenticatedGet('v1/info')).status, 404)
  assert.equal(upstream.mock.callCount(), 8)
})

test('认证请求只向 GitHub API 域发送 Token', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 301, headers: { Location: 'https://example.org/repository' }
  }))
  assert.equal((await authenticatedGet('meta')).status, 502)
  assert.equal(upstream.mock.callCount(), 1)
  assert.equal(upstream.mock.calls[0].arguments[1].redirect, 'manual')
})

test('限流时跳过认证 REST，退避期结束后恢复', async t => {
  let now = 1000000
  t.mock.method(Date, 'now', () => now)
  let apiCalls = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('https://api.github.com/')) {
      ++apiCalls
      if (apiCalls === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
      return Response.json({ full_name: 'cli/cli', visibility: 'public' })
    }
    assert.equal(options.headers.Authorization, undefined)
    const miss = new Response(null, { status: 404 })
    Object.defineProperty(miss, 'url', { value: url })
    return miss
  })
  assert.equal((await authenticatedGet('meta')).status, 404)
  now += 90000
  assert.equal((await authenticatedGet('meta')).status, 404)
  assert.equal(apiCalls, 1)
  now += 31000
  assert.equal((await authenticatedGet('meta')).status, 200)
  assert.equal(apiCalls, 2)
})

test('完整附件可写入边缘缓存，重复下载和单段 Range 从缓存返回', async t => {
  const url = 'https://example.org/cli/cli/releases/download/v1/linux.zip'
  const key = 'https://example.org/__assets/v1/cli/cli/releases/download/v1/linux.zip'
  const writes = []
  const ctx = { waitUntil: write => writes.push(write) }
  let stored
  const cache = {
    async match(request) {
      assert.equal(request.url, key)
      if (stored && request.headers.get('range') === 'bytes=0-1') {
        return new Response('PK', { status: 206, headers: { 'Content-Range': 'bytes 0-1/4' } })
      }
      return stored?.clone()
    },
    async put(url, response) {
      assert.equal(url, key)
      assert.equal(response.headers.get('cache-control'), 'public, max-age=3600')
      stored = response
    }
  }
  globalThis.caches = { default: cache }
  t.after(() => { delete globalThis.caches })
  const upstream = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.headers.has('range')) {
      return new Response('PK', { status: 206, headers: { 'Content-Range': 'bytes 0-1/4' } })
    }
    return new Response('PK12', { headers: { 'Content-Length': '4', 'Content-Type': 'application/zip' } })
  })

  const getAsset = options => worker.fetch(new Request(url, options), {}, ctx)
  const coldRange = await getAsset({ headers: { Range: 'bytes=0-1' } })
  assert.equal(coldRange.headers.get('x-asset-cache'), 'BYPASS')
  assert.equal(coldRange.status, 206)
  assert.equal(writes.length, 0)
  const first = await getAsset()
  assert.equal(first.headers.get('x-asset-cache'), 'MISS')
  assert.equal(await first.text(), 'PK12')
  await Promise.all(writes)
  const second = await getAsset()
  assert.equal(second.headers.get('x-asset-cache'), 'HIT')
  assert.equal(await second.text(), 'PK12')
  const head = await getAsset({ method: 'HEAD' })
  assert.equal(head.headers.get('x-asset-cache'), 'HIT')
  assert.equal(await head.text(), '')
  const hotRange = await getAsset({ headers: { Range: 'bytes=0-1' } })
  assert.equal(hotRange.headers.get('x-asset-cache'), 'HIT')
  assert.equal(hotRange.status, 206)
  assert.equal(await hotRange.text(), 'PK')
  assert.equal(upstream.mock.callCount(), 2)
  const conditionalRange = await getAsset({ headers: { Range: 'bytes=0-1', 'If-Range': '"v1"' } })
  assert.equal(conditionalRange.headers.get('x-asset-cache'), 'BYPASS')
  assert.equal(upstream.mock.callCount(), 3)
})

test('缓存超限、禁止缓存或缺少长度的文件时仍可流式下载', async t => {
  const url = 'https://example.org/cli/cli/releases/download/v1/linux.zip'
  globalThis.caches = { default: { match: async () => undefined } }
  t.after(() => { delete globalThis.caches })
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('PK', {
    headers: { 'Content-Length': '67108865' }
  }))
  upstream.mock.mockImplementationOnce(async () => new Response('PK', {
    headers: { 'Content-Length': '2', 'Cache-Control': 'no-store' }
  }), 1)
  upstream.mock.mockImplementationOnce(async () => new Response('PK'), 2)
  const ctx = { waitUntil() { assert.fail('ineligible response must not be cached') } }
  for (let i = 0; i < 3; i++) {
    const response = await worker.fetch(new Request(url), {}, ctx)
    assert.equal(response.headers.get('x-asset-cache'), 'BYPASS')
    assert.equal(await response.text(), 'PK')
  }
})

test('KV 别名兼容大小写、默认筛选、指定版本和直接分段下载', async t => {
  const lookup = []
  const env = { KV: { async get(key) {
    lookup.push(key)
    return key === 'example' ? JSON.stringify({ repo: 'cli/cli', filter: '&^linux&&&.zip' }) : null
  } } }
  const ctx = { waitUntil() {} }
  const call = (suffix, options) => worker.fetch(new Request('https://example.org/get/' + suffix, options), env, ctx)
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('api.github.com')) return Response.json({ tag_name: 'v1', assets, body: 'notes' })
    if (String(url).includes('/archive/')) return new Response('source ZIP')
    return new Response('PK', { status: 206, headers: { 'Content-Range': 'bytes 0-1/12' } })
  })
  assert.equal(await (await call('EXAMPLE/version')).text(), 'v1')
  assert.equal((await (await call('example/v1/info')).json()).assets.length, assets.length)
  assert.equal(await (await call('example/v1/source')).text(), 'source ZIP')
  const ranged = await call('example', { headers: { Range: 'bytes=0-1' } })
  assert.equal(ranged.status, 206)
  assert.equal(await ranged.text(), 'PK')
  assert.equal(String(upstream.mock.calls.at(-1).arguments[0]), assets[0].browser_download_url)
  assert.equal(upstream.mock.calls.at(-1).arguments[1].headers.get('range'), 'bytes=0-1')
  await call('example/v1/&windows')
  assert.equal(String(upstream.mock.calls.at(-1).arguments[0]), assets[2].browser_download_url)
  assert.equal((await call('missing')).status, 404)
  assert.ok(lookup.slice(0,-1).every(key => key === 'example'))
})

test('旧版部署兼容直接下载、URL 正则和经典 Token', async t => {
  const env = {
    LEGACY_API: '1',
    GITHUB_TOKENS: JSON.stringify(['ghp_CLASSIC_TEST_TOKEN']),
    KV: {
      async get(key) {
        return key === 'hlae' ? JSON.stringify({ repo: 'cli/cli', filter: '&^linux&&&.zip' }) : null
      }
    }
  }
  const seenAuth = []
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://api.github.com/repos/cli/cli/releases/')) {
      seenAuth.push(options.headers.Authorization)
      return Response.json({ tag_name: 'v1', assets, body: 'notes', draft: false })
    }
    if (String(url) === 'https://api.github.com/repos/cli/cli') {
      seenAuth.push(options.headers.Authorization)
      return Response.json({ full_name: 'cli/cli', visibility: 'public' })
    }
    if (String(url).includes('/archive/')) return new Response('source ZIP')
    return new Response('PK', { status: 206, headers: { 'Content-Range': 'bytes 0-1/12' } })
  })
  const call = (path, options) => worker.fetch(new Request('https://api.upup.cool' + path, options), env, { waitUntil() {} })
  assert.equal((await call('/')).headers.get('location'), 'https://upup.cool/')
  const source = await call('/repo/cli/cli/v1/source')
  assert.equal(source.status, 200)
  assert.equal(await source.text(), 'source ZIP')
  assert.equal(source.headers.get('access-control-allow-origin'), '*')
  const filtered = await call('/repo/cli/cli/v1/&^linux&asc&&.zip', { headers: { Range: 'bytes=0-1' } })
  assert.equal(filtered.status, 206)
  assert.equal(await filtered.text(), 'PK')
  assert.equal(filtered.headers.get('access-control-allow-origin'), '*')
  assert.equal(String(upstream.mock.calls.at(-1).arguments[0]), assets[0].browser_download_url)
  const alias = await call('/get/hlae', { headers: { Range: 'bytes=0-1' } })
  assert.equal(alias.status, 206)
  assert.equal(await alias.text(), 'PK')
  assert.ok(seenAuth.includes('Bearer ghp_CLASSIC_TEST_TOKEN'))
  const modern = await worker.fetch(new Request('https://api.okk.cool/repo/cli/cli/v1/&^linux&&&.zip'), {}, { waitUntil() {} })
  assert.equal(modern.status, 400)
})
