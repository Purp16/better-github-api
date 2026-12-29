const headers = { 'Access-Control-Allow-Origin': '*' }
const json = (data, status = 200) => Response.json(data, { status, headers })
const error = (message, status = 400) => json({ message }, status)
const pending = new Map()

// Anonymous GitHub REST quotas are shared by Workers using the same egress IP.
async function publicPage(path) {
  const response = await fetch('https://github.com/' + path, {
    headers: { 'User-Agent': 'better-github-api', Accept: 'text/html' },
    signal: AbortSignal.timeout(10000)
  })
  if (new URL(response.url).origin !== 'https://github.com' || (!response.ok && response.status !== 404)) {
    throw new Error('Public page unavailable')
  }
  return response
}

async function fromPage(path) {
  const [owner, repo, , ref, tag] = path.split('/')
  const base = owner + '/' + repo
  if (!ref) {
    const page = await publicPage(base)
    if (page.status === 404) return error('GitHub HTTP 404', 404)
    let data = ''
    const parser = new HTMLRewriter().on('script[data-target="react-app.embeddedData"]', {
      text(chunk) { data += chunk.text }
    })
    await parser.transform(page).arrayBuffer()
    const { codeViewLayoutRoute, sidebarAbout } = JSON.parse(data).payload
    const { ownerLogin, name, defaultBranch, isArchived } = codeViewLayoutRoute.repo
    const full_name = ownerLogin + '/' + name
    return {
      full_name, html_url: 'https://github.com/' + full_name, default_branch: defaultBranch,
      archived: isArchived, description: sidebarAbout?.description ?? null,
      stargazers_count: sidebarAbout?.stargazerCount ?? null, forks_count: sidebarAbout?.forksCount ?? null,
      updated_at: null
    }
  }
  const page = await publicPage(base + '/releases/' + (tag ? 'tag/' + tag : 'latest'))
  if (page.status === 404) return error('GitHub HTTP 404', 404)
  const current = new URL(page.url)
  const marker = '/releases/tag/'
  if (!current.pathname.includes(marker)) throw new Error('Missing release tag')
  const [root, version] = current.pathname.split(marker)
  let body = ''
  const parser = new HTMLRewriter().on('div[data-test-selector="body-content"]', {
    text(chunk) { body += chunk.text }
  })
  await parser.transform(page).arrayBuffer()
  const fragment = await publicPage(root.slice(1) + '/releases/expanded_assets/' + version)
  if (!fragment.ok) throw new Error('Release assets unavailable')
  const assets = []
  const links = new HTMLRewriter().on('a[href]', {
    element(el) {
      const file = new URL(el.getAttribute('href'), current)
      if (file.origin !== current.origin || !file.pathname.startsWith(root + '/releases/download/')) return
      const name = decodeURIComponent(file.pathname.split('/').pop())
      assets.push({ name, size: null, browser_download_url: file.href })
    }
  })
  await links.transform(fragment).arrayBuffer()
  return { tag_name: decodeURIComponent(version), assets, body: body.trim() }
}

const apiOrigin = 'https://api.github.com'
let tokenOffset = Math.floor(Math.random() * 10000)
let apiBlockedUntil = 0

function selectToken(secret) {
  try {
    const list = JSON.parse(secret)
    if (!Array.isArray(list)) return undefined
    const tokens = [...new Set(list.filter(token => typeof token === 'string' &&
      /^(?:github_pat_[a-zA-Z0-9_]+|gh[pousr]_[a-zA-Z0-9_]+)$/.test(token)))]
    if (tokens.length) return tokens[tokenOffset++ % tokens.length]
  } catch {
    // A missing or malformed secret leaves anonymous access enabled.
  }
}

async function githubRest(path, token) {
  let url = apiOrigin + '/repos/' + path
  const auth = token ? { Authorization: 'Bearer ' + token } : {}
  const options = {
    headers: { 'User-Agent': 'better-github-api', Accept: 'application/vnd.github+json', ...auth },
    signal: AbortSignal.timeout(10000),
    redirect: 'manual'
  }
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, options)
    const location = response.headers.get('location')
    if (response.status < 300 || response.status > 399 || !location) {
      if (token && limited(response)) apiBlockedUntil = Math.max(apiBlockedUntil, retryAt(response))
      return response
    }
    const next = new URL(location, url)
    if (next.origin !== apiOrigin) break
    url = next.href
  }
  return new Response(null, { status: 502 })
}

function limited(response) {
  return response.status === 429 || (response.status === 403 && (
    response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')
  ))
}

function retryAt(response) {
  const now = Date.now()
  const retry = response.headers.get('retry-after')
  const reset = response.headers.get('x-ratelimit-remaining') === '0'
    ? Number(response.headers.get('x-ratelimit-reset')) * 1000 : 0
  const delay = retry === null ? 0 : (/^[0-9]+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry))
  return Math.max(now + 60000, reset || 0, delay || 0)
}

async function fetchMetadata(path, secret) {
  const token = selectToken(secret)
  if (token && Date.now() < apiBlockedUntil) {
    return new Response(null, {
      status: 429, headers: { 'retry-after': String(Math.ceil((apiBlockedUntil - Date.now()) / 1000)) }
    })
  }

  const [owner, name, namespace] = path.split('/')
  const release = namespace === 'releases'
  if (token && release) {
    const repo = await githubRest(owner + '/' + name, token)
    if (!repo.ok) return repo
    const { visibility } = await repo.json()
    if (visibility !== 'public') return new Response(null, { status: 404 })
  }

  const response = await githubRest(path, token)
  if (!response.ok || !token) return response
  const data = await response.json()
  if (release ? data.draft !== false : data.visibility !== 'public') {
    return new Response(null, { status: 404 })
  }
  return Response.json(data)
}

async function metadata(path, ctx) {
  const url = 'https://api.github.com/repos/' + path
  const cache = globalThis.caches?.default
  const key = ctx.origin + '/__metadata/v1/' + path
  const hit = await cache?.match(key).catch(() => null)
  if (hit) return hit.json()
  if (pending.has(url)) return pending.get(url).then(value => value instanceof Response ? value.clone() : value)
  const task = (async () => {
    const response = await fetchMetadata(path, ctx.tokens)
    const throttled = limited(response)
    let data
    if (response.ok) {
      data = await response.json()
    } else if (throttled || (ctx.tokens && [401, 403].includes(response.status))) {
      data = await fromPage(path).catch(() => null)
    }
    if (!data) {
      const result = error('GitHub HTTP ' + response.status, response.status)
      for (const field of ['retry-after', 'x-ratelimit-reset']) {
        if (response.headers.has(field)) result.headers.set(field, response.headers.get(field))
      }
      return result
    }

    if (data instanceof Response) return data
    if (cache) {
      const entry = Response.json(data, { headers: { 'Cache-Control': 'public, max-age=300' } })
      ctx.waitUntil(cache.put(key, entry).catch(() => {}))
    }
    return data
  })()
  pending.set(url, task)
  try {
    return await task
  } finally {
    pending.delete(url)
  }
}

const validSegment = value => /^[a-zA-Z0-9_.-]+$/.test(value || '') && value !== '.' && value !== '..'

function downloadHeaders(request) {
  const result = new Headers()
  for (const key of ['Range', 'If-Range']) {
    if (request.headers.has(key)) result.set(key, request.headers.get(key))
  }
  return result
}

async function getAlias(request, key, parts, env, ctx) {
  if (!validSegment(key)) return error('Invalid alias')
  if (!env.KV) return error('Alias KV is unavailable', 503)
  const value = await env.KV.get(key.toLowerCase())
  if (value === null) return error('Unknown alias: ' + key, 404)
  let config
  try { config = JSON.parse(value) } catch { return error('Invalid alias configuration', 502) }
  const repo = config?.repo?.split?.('/')
  if (repo?.length !== 2 || !repo.every(validSegment) ||
      (config.filter && (typeof config.filter !== 'string' || !config.filter.startsWith('&')))) {
    return error('Invalid alias configuration', 502)
  }
  return repository(repo.join('/'), parts, { ...ctx, request, defaultFilter: config.filter || '' })
}

async function repository(base, parts, ctx) {
  if (parts.length > 2) return error('Invalid release path')
  if (parts[0] === 'meta' && parts.length === 1) {
    const repo = await metadata(base, ctx)
    if (repo instanceof Response) return repo
    const { full_name, description, html_url, default_branch, stargazers_count, forks_count, archived, updated_at } = repo
    return json({ full_name, description, html_url, default_branch, stargazers_count, forks_count, archived, updated_at })
  }
  const actions = ['version', 'info', 'source', 'assets']
  const short = parts.length === 1 && (actions.includes(parts[0]) || parts[0].startsWith('&'))
  const tag = short ? 'latest' : parts[0] || 'latest'
  const action = short ? parts[0] : parts[1] || ''
  if (action && !actions.includes(action) && !action.startsWith('&')) return error('Unknown action')
  const ref = tag === 'latest' ? tag : 'tags/' + encodeURIComponent(tag)
  const release = await metadata(base + '/releases/' + ref, ctx)
  if (release instanceof Response) return release
  const { tag_name: version, assets, body: log } = release
  const source = 'https://github.com/' + base + '/archive/refs/tags/' + encodeURIComponent(version) + '.zip'
  if (action === 'version') return new Response(version, { headers })
  if (action === 'source') {
    if (!ctx.request) return Response.redirect(source)
    const response = await fetch(source, { method: ctx.request.method, headers: downloadHeaders(ctx.request) })
    return publicResponse(response, ctx.request.method === 'HEAD')
  }
  const files = assets.map(({ name, size, browser_download_url }) => {
    const file = { name, size, browser_download_url }
    if (ctx.mirror) file.mirror_url = ctx.origin + new URL(browser_download_url).pathname
    return file
  })
  if (action === 'info') return json({ version, source, assets: files, log })
  if (action === 'assets') return json(files)
  const [, include, exclude, start, end] = (action || ctx.defaultFilter || '').split('&')
  const regexFilter = ctx.legacy || (!action && ctx.defaultFilter)
  let includePattern = null
  let excludePattern = null
  try {
    if (regexFilter && include) includePattern = new RegExp(include)
    if (regexFilter && exclude) excludePattern = new RegExp(exclude)
  } catch {
    return error('Invalid asset filter', 400)
  }
  const matches = files.filter(({ name }) => (!include || (includePattern ? includePattern.test(name) : name.includes(include))) &&
    (!exclude || !(excludePattern ? excludePattern.test(name) : name.includes(exclude))) && (!start || name.startsWith(start)) && (!end || name.endsWith(end)))
  if (matches.length !== 1) return error('Expected one asset, found ' + matches.length + '. See /assets')
  const download = new URL(matches[0].browser_download_url)
  if (ctx.request && isAssetDownload(download)) {
    const local = new URL(download.pathname + download.search, ctx.origin)
    return downloadAsset(ctx.request, local, download, downloadHeaders(ctx.request), ctx)
  }
  if (ctx.mirror && download.hostname === 'github.com') {
    return Response.redirect(ctx.origin + download.pathname + download.search)
  }
  return Response.redirect(download.href)
}

const assetCacheMaxBytes = 64 * 1024 * 1024
const assetCacheMaxAge = 3600

function publicResponse(response, head = false) {
  const responseHeaders = new Headers(response.headers)
  responseHeaders.set('Access-Control-Allow-Origin', '*')
  responseHeaders.set('Access-Control-Expose-Headers', '*')
  responseHeaders.delete('content-security-policy')
  responseHeaders.delete('content-security-policy-report-only')
  responseHeaders.delete('clear-site-data')
  return new Response(head ? null : response.body, {
    status: response.status, statusText: response.statusText, headers: responseHeaders
  })
}

function assetResponse(response, status, head = false) {
  const result = publicResponse(response, head)
  result.headers.set('X-Asset-Cache', status)
  return result
}

async function downloadAsset(request, url, upstream, rangeHeaders, ctx) {
  const cache = globalThis.caches?.default
  const range = rangeHeaders.get('range')
  const head = request.method === 'HEAD'
  const fetchAsset = () => fetch(upstream, { method: request.method, headers: rangeHeaders })
  if (!cache || url.search || rangeHeaders.has('if-range') || (range && !/^bytes=(?:[0-9]+-[0-9]*|-[0-9]+)$/i.test(range))) {
    return assetResponse(await fetchAsset(), 'BYPASS', head)
  }

  const key = url.origin + '/__assets/v1' + url.pathname
  const cached = await cache.match(new Request(key, { headers: rangeHeaders })).catch(() => null)
  if (cached && cached.status === (range ? 206 : 200)) {
    return assetResponse(cached, 'HIT', head)
  }

  const response = await fetchAsset()
  const size = Number(response.headers.get('content-length'))
  const policy = response.headers.get('cache-control') || ''
  if (head || range || response.status !== 200 || size <= 0 || !Number.isSafeInteger(size) || size > assetCacheMaxBytes ||
      response.headers.has('set-cookie') || response.headers.has('content-encoding') || response.headers.has('content-range') ||
      response.headers.get('content-type')?.includes('text/html') || /\b(private|no-store|no-cache)\b/i.test(policy)) {
    return assetResponse(response, 'BYPASS', head)
  }

  const entry = new Response(response.clone().body, response)
  entry.headers.delete('Age')
  entry.headers.delete('Date')
  entry.headers.set('Cache-Control', 'public, max-age=' + assetCacheMaxAge)
  ctx.waitUntil(cache.put(key, entry).catch(() => {}))
  return assetResponse(response, 'MISS')
}

function isAssetDownload(url) {
  return url.origin === 'https://github.com' && /^\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/[^/]+$/.test(url.pathname)
}

async function mirror(request, url, ctx) {
  const upstream = new URL('https://github.com' + url.pathname + url.search)
  const range = downloadHeaders(request)
  if (isAssetDownload(upstream)) return downloadAsset(request, url, upstream, range, ctx)
  const response = await fetch(upstream, { method: request.method, headers: range })
  if (!response.ok || request.method === 'HEAD' || !response.headers.get('content-type')?.includes('text/html') ||
      url.pathname.includes('/releases/download/')) return response
  const html = new Response(response.body, response)
  for (const field of ['set-cookie', 'content-length', 'etag']) html.headers.delete(field)
  const rewrite = { element(el) {
    for (const attr of ['src', 'data-deferred-src', 'href']) {
      const value = el.getAttribute(attr)
      if (!value) continue
      let target
      try { target = new URL(value, upstream) } catch { continue }
      if (target.origin !== upstream.origin || !target.pathname.includes('/releases/')) continue
      el.setAttribute(attr, target.pathname + target.search + target.hash)
      if (attr !== 'href' && target.pathname.includes('/releases/expanded_assets/')) {
        el.before('<a href="' + target.pathname.replaceAll('&', '&amp;') + '">直接查看附件 / Assets</a>', { html: true })
      }
    }
  } }
  return new HTMLRewriter().on('include-fragment', rewrite).on('a[href]', rewrite).transform(html)
}

export default {
  async fetch(request, env = {}, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (!['GET', 'HEAD'].includes(request.method)) return error('GET or HEAD required', 405)
    const url = new URL(request.url)
    if (url.pathname === '/') {
      return Response.redirect(env.LEGACY_API === '1' ? 'https://upup.cool' : 'https://github.com/Purp16/better-github-api')
    }
    const [prefix, owner, repo, ...parts] = url.pathname.slice(1).replace(/[/]$/, '').split('/')
    try {
      const api = {
        origin: url.origin, tokens: env.GITHUB_TOKENS, mirror: env.RELEASE_MIRROR === '1',
        legacy: env.LEGACY_API === '1', waitUntil: task => ctx.waitUntil(task)
      }
      if (prefix === 'repo' && validSegment(owner) && validSegment(repo)) {
        const repositoryContext = api.legacy ? { ...api, request } : api
        return await repository(owner + '/' + repo, parts.map(decodeURIComponent), repositoryContext)
      }
      if (prefix === 'get') {
        const [key, ...aliasParts] = url.pathname.slice(5).replace(/[/]$/, '').split('/').map(decodeURIComponent)
        return await getAlias(request, key, aliasParts, env, api)
      }
      if (url.pathname === '/list' || url.pathname === '/list/') {
        return new Response('format is corrected, but this api is not implemented currently.', { headers })
      }
      if (validSegment(prefix) && validSegment(owner) && repo === 'releases') return await mirror(request, url, ctx)
      return error('Unknown route', 404)
    } catch (err) {
      if (err instanceof URIError) return error('Invalid encoding')
      return error('GitHub unavailable', 502)
    }
  }
}
