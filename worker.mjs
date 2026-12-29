const headers = { 'Access-Control-Allow-Origin': '*' }
const json = (data, status = 200) => Response.json(data, { status, headers })
const error = (message, status = 400) => json({ message }, status)
const pending = new Map()

async function metadata(path, ctx) {
  const url = 'https://api.github.com/repos/' + path
  const cache = globalThis.caches?.default
  const key = ctx.origin + '/__metadata/v1/' + path
  const hit = await cache?.match(key).catch(() => null)
  if (hit) return hit.json()
  if (pending.has(url)) return pending.get(url).then(value => value instanceof Response ? value.clone() : value)
  const task = (async () => {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'better-github-api', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10000)
    })
    if (!response.ok) {
      const result = error('GitHub HTTP ' + response.status, response.status)
      for (const field of ['retry-after', 'x-ratelimit-reset']) {
        if (response.headers.has(field)) result.headers.set(field, response.headers.get(field))
      }
      return result
    }
    const data = await response.json()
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
  if (action === 'source') return Response.redirect(source)
  const files = assets.map(({ name, size, browser_download_url }) => ({ name, size, browser_download_url }))
  if (action === 'info') return json({ version, source, assets: files, log })
  if (action === 'assets') return json(files)
  const [, include, exclude, start, end] = action.split('&')
  const matches = files.filter(({ name }) => (!include || name.includes(include)) &&
    (!exclude || !name.includes(exclude)) && (!start || name.startsWith(start)) && (!end || name.endsWith(end)))
  if (matches.length !== 1) return error('Expected one asset, found ' + matches.length + '. See /assets')
  const download = new URL(matches[0].browser_download_url)
  if (ctx.mirror && download.hostname === 'github.com') {
    return Response.redirect(ctx.origin + download.pathname + download.search)
  }
  return Response.redirect(download.href)
}

async function mirror(request, url) {
  const upstream = new URL('https://github.com' + url.pathname + url.search)
  const range = new Headers()
  for (const key of ['Range', 'If-Range']) {
    if (request.headers.has(key)) range.set(key, request.headers.get(key))
  }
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
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (!['GET', 'HEAD'].includes(request.method)) return error('GET or HEAD required', 405)
    const url = new URL(request.url)
    if (url.pathname === '/') return Response.redirect('https://github.com/Purp16/better-github-api')
    const [prefix, owner, repo, ...parts] = url.pathname.slice(1).replace(/[/]$/, '').split('/')
    const valid = value => /^[a-zA-Z0-9_.-]+$/.test(value || '') && value !== '.' && value !== '..'
    try {
      if (prefix === 'repo' && valid(owner) && valid(repo)) {
        return await repository(owner + '/' + repo, parts.map(decodeURIComponent), { origin: url.origin, mirror: env.RELEASE_MIRROR === '1', waitUntil: task => ctx.waitUntil(task) })
      }
      if (valid(prefix) && valid(owner) && repo === 'releases') return await mirror(request, url)
      return error('Unknown route', 404)
    } catch (err) {
      if (err instanceof URIError) return error('Invalid encoding')
      return error('GitHub unavailable', 502)
    }
  }
}
