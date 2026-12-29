<h1 align="center">Better GitHub API</h1>

<p align="center"><strong>一个固定链接，下载 GitHub Release 的指定附件。</strong></p>

<p align="center">
  <a href="https://api.okk.cool"><img alt="在线服务 api.okk.cool" src="https://img.shields.io/badge/Live-api.okk.cool-2563eb?style=flat-square"></a>
  <a href="https://api.upup.cool"><img alt="兼容域名 api.upup.cool" src="https://img.shields.io/badge/Live-api.upup.cool-0ea5e9?style=flat-square"></a>
  <a href="https://workers.cloudflare.com/"><img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers-F38020?style=flat-square&amp;logo=cloudflare&amp;logoColor=white"></a>
  <a href="https://github.com/Purp16/better-github-api/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Purp16/better-github-api?style=flat-square"></a>
  <a href="https://github.com/Purp16/better-github-api/forks"><img alt="GitHub forks" src="https://img.shields.io/github/forks/Purp16/better-github-api?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-22a06b?style=flat-square"></a>
</p>

<p align="center">
  <a href="#在线接口">在线接口</a> · <a href="#下载别名">下载别名</a> · <a href="#缓存和响应">缓存</a> · <a href="#本地运行和部署">部署</a>
</p>

为软件下载页、自动更新器和安装脚本提供稳定的 GitHub 分发入口。按文件名选出需要的 ZIP 或安装包，发布新版本后同一个下载别名继续指向最新版。也可浏览 Release 镜像、查看附件并复制下载链接。服务可部署在 Cloudflare Workers Free 上。新版同时运行在 `api.okk.cool` 和 `api.upup.cool`，旧域名保留原有直接下载与正则筛选行为。

| 你要做什么 | 入口 |
| --- | --- |
| 给 HLAE 下载按钮一个固定链接 | [最新 ZIP](https://api.okk.cool/get/hlae) · [最新安装包](https://api.okk.cool/get/hlae-installer) |
| 给更新器查最新版本和文件名 | [版本号](https://api.okk.cool/get/hlae/version) · [附件 JSON](https://api.okk.cool/get/hlae/assets) |
| 给用户一个可浏览的下载页面 | [HLAE Releases 镜像](https://api.okk.cool/advancedfx/advancedfx/releases) |
| 查询公开仓库元数据 | [CSGO-Toolbox 仓库信息](https://api.okk.cool/repo/Purp16/CSGO-Toolbox/meta) |

## 在线接口

API 路径以 `/repo/{owner}/{repo}` 开头。Release 路径可省略版本或使用 `latest`。查询历史版本时用完整 tag（例如 `v2.194.0`），tag 内的斜杠写作 `%2F`。

| 路径 | 响应 | 在线示例 |
| --- | --- | --- |
| `/repo/{owner}/{repo}/meta` | 200 JSON，包含描述、默认分支、星标数、fork 数和归档状态 | [CSGO-Toolbox 仓库信息](https://api.okk.cool/repo/Purp16/CSGO-Toolbox/meta) |
| `/repo/{owner}/{repo}/[tag/]version` | 200 纯文本，内容为 tag | [GitHub CLI 最新版本](https://api.okk.cool/repo/cli/cli/version) |
| `/repo/{owner}/{repo}/[tag/]info` | 200 JSON，包含 version、source、assets、log | [HLAE 最新发布详情](https://api.okk.cool/repo/advancedfx/advancedfx/info) |
| `/repo/{owner}/{repo}/[tag/]assets` | 200 JSON 数组，包含名称、字节数、原始下载地址和镜像下载地址 | [HLAE v2.194.0 附件](https://api.okk.cool/repo/advancedfx/advancedfx/v2.194.0/assets) |
| `/repo/{owner}/{repo}/[tag/]source` | 302 到 GitHub 源码 ZIP | [HLAE v2.194.0 源码](https://api.okk.cool/repo/advancedfx/advancedfx/v2.194.0/source) |
| `/repo/{owner}/{repo}[/tag]` | 恰好有一个附件时返回 302 | 多附件时先查 `/assets` |
| `/repo/{owner}/{repo}/[tag/]&include&exclude&start&end` | 恰好匹配一个附件时返回 302 到同域下载地址 | [筛选 HLAE v2.194.0 ZIP](https://api.okk.cool/repo/advancedfx/advancedfx/v2.194.0/%26hlae%26%26%26.zip) |
| `/{owner}/{repo}/releases` | 200 HTML，每个 Release 有“直接查看附件”链接 | [HLAE 发布页](https://api.okk.cool/advancedfx/advancedfx/releases) |
| `/{owner}/{repo}/releases/expanded_assets/{tag}` | 200 HTML，可直接查看和点击下载链接 | [HLAE v2.194.0 附件页](https://api.okk.cool/advancedfx/advancedfx/releases/expanded_assets/v2.194.0) |
| `/{owner}/{repo}/releases/download/{tag}/{file}` | 流式下载，支持 Range 和 If-Range | [HLAE v2.194.0 ZIP](https://api.okk.cool/advancedfx/advancedfx/releases/download/v2.194.0/hlae_2_194_0.zip) |

方括号内为可选路径。附件筛选四个条件依次是包含、排除、前缀和后缀，区分大小写，按字面匹配。留空表示跳过该条件。Shell 中请给带 `&` 的 URL 加引号。匹配零个或多个附件时返回 400，请先查 `/assets`。附件字段 `browser_download_url` 指向 GitHub，`mirror_url` 指向同域镜像。

## 下载别名

`/get/{alias}` 从 Worker 的 `KV` 绑定读取仓库和默认筛选规则。别名不区分大小写。成功匹配时直接返回附件内容，支持 HTTP Range。固定 tag、`/version`、`/info`、`/assets` 和 `/source` 路径与 `/repo` 类似。

| 示例 | 返回内容 |
| --- | --- |
| [`/get/hlae`](https://api.okk.cool/get/hlae) | HLAE 最新 ZIP |
| [`/get/hlae-installer`](https://api.okk.cool/get/hlae-installer) | HLAE 最新 Windows 安装包 |
| [`/get/ffmpeg/version`](https://api.okk.cool/get/ffmpeg/version) | 旧站配置的 FFmpeg Windows 构建版本 |
| [`/get/hlae/v2.194.0/info`](https://api.okk.cool/get/hlae/v2.194.0/info) | 指定版本详情 |

KV 的键为小写别名，值为 JSON。`filter` 用 `&包含&排除&前缀&后缀` 表示。维护者写入 KV 的默认规则沿用旧版的包含和排除正则。URL 里显式传入的筛选条件按字面匹配，并覆盖默认规则。

~~~json
{"repo":"advancedfx/advancedfx","filter":"&hlae&&&.zip","info":{"zh_CN":"HLAE ZIP"}}
~~~

自建时新建 Workers KV 命名空间，将它绑定为 `KV`，写入自己的别名即可。同账号升级可复用原命名空间，跨账号部署需导出并复制键值。仓库的生产配置指向当前站点的命名空间，自建时换成自己的命名空间 ID，或在 Cloudflare 控制台为自己的 Worker 添加绑定。没有 KV 的部署仍可使用 `/repo` 和 Release 镜像。目前两个生产域名均已迁入旧站的 21 条映射，其中 `reshade-afx` 的旧值缺少 JSON 结束括号，已修复。上游已下架的条目仍保留映射，例如 Clash 相关别名会返回 404。

`api.upup.cool` 使用 `LEGACY_API=1` 部署，保留旧调用的直接返回文件、URL 显式筛选的包含/排除正则、源码 ZIP 直接下载和根路径跳转到 `upup.cool`。`api.okk.cool` 未启用该变量，继续按字面筛选并返回同域跳转。两个域名运行同一版 `worker.mjs`，但各自绑定独立的 KV 命名空间；旧站原来的 `GITHUB_TOKEN` 已迁为 Cloudflare Secret，并纳入 `GITHUB_TOKENS` 列表。原脚本可从 [旧版提交](https://github.com/Purp16/better-github-api/tree/87e78a4e16ef0d507a2922cbc3a4bf2107ad8878) 查看。

## 使用示例

以下命令使用 curl。固定版本的例子采用 HLAE v2.194.0，`latest` 会随项目发版变化。

~~~sh
base=https://api.okk.cool
hlae="$base/repo/advancedfx/advancedfx"

# 查询没有 Release 的归档仓库。archived 为 true。
curl -fsS "$base/repo/Purp16/CSGO-Toolbox/meta"

# 获取 GitHub CLI 最新版本号，以及 HLAE 历史版本的详情和附件。
curl -fsS "$base/repo/cli/cli/version"
curl -fsS "$hlae/v2.194.0/info"
curl -fsS "$hlae/v2.194.0/assets"

# 查看源码 ZIP 的跳转地址。返回 302。
curl -sS -D - -o /dev/null "$hlae/v2.194.0/source"

# 筛选名称包含 hlae、以 .zip 结尾的附件，跟随同域跳转下载。
curl -fSL "$hlae/v2.194.0/&hlae&&&.zip" -o hlae_2_194_0.zip

# 只下载前 4 字节。最终响应为 206，文件头为 50 4b 03 04。
curl -fsSL -r 0-3 "$hlae/v2.194.0/&hlae&&&.zip" | od -An -tx1

# 四个附件未加筛选，返回 400。
curl -sS -w '\nHTTP %{http_code}\n' "$hlae/v2.194.0"

# tag 不存在，返回 404。
curl -sS -w '\nHTTP %{http_code}\n' "$hlae/no-such-release-20261229/info"
~~~

## 缓存和响应

成功的 API 元数据在当前边缘节点缓存 300 秒，同一 Worker 实例会合并相同的并发请求。公开附件首次下载时由 GitHub 流式回源。完整的 HTTP 200 响应在文件大小已知且不超过 64 MiB 时可在当前边缘节点缓存 1 小时，随后可直接从缓存下载完整文件或单个字节范围。超过限额、只请求部分文件且缓存未命中，或 GitHub 明确禁止缓存时继续回源。GitHub 匿名 API 额度按出口 IP 共享，额度耗尽时会尝试读取 GitHub 公开页面。回退数据的 `updated_at` 与 `size` 可能是 `null`，`log` 为发布说明的纯文本。若公开页面确认仓库或 Release 不可访问，API 返回 404。回退也不可用时，会返回 GitHub API 的错误状态（如 403 或 429）。

附件响应可通过 `X-Asset-Cache` 判断。`MISS` 表示本次回源并尝试填充缓存，`HIT` 表示从缓存返回，`BYPASS` 表示本次直接回源。缓存可以提前淘汰，各边缘节点分别填充。先用一次完整 GET 预热，再检查 Range 下载是否命中。

~~~sh
asset='https://api.okk.cool/advancedfx/advancedfx/releases/download/v2.194.0/hlae_2_194_0.zip'
curl -fsS -D - -o /dev/null "$asset"
curl -fsS -D - -o /dev/null -r 0-3 "$asset"
~~~

## GitHub 认证和额度

匿名 GitHub REST API 的主额度为每个出口 IP 每小时 60 次。Cloudflare Workers 的出口额度可能被其他流量用完。可先用现有的 300 秒缓存和公开页面回退。需要较稳定的 REST 数据时，给 Worker 配置专用的细粒度个人访问令牌（fine-grained PAT）。GitHub 的认证主额度通常为每个账号每小时 5,000 次，适用 GitHub 的其他限流规则。同一账号的多个 PAT 共用额度。[GitHub REST API 限额](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)

### 获取只读 Token

1. 打开 GitHub 的 **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**。填写名称（例如 api.okk.cool），选个人账号作为 **Resource owner**，设定过期时间。[创建 fine-grained Token](https://github.com/settings/personal-access-tokens/new)
2. **Repository access** 选 **Public Repositories (read-only)**，保留默认权限。此服务只读取公开仓库和已发布的 Release，无需授予私有仓库、写入或组织权限。[GitHub Token 权限说明](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-fine-grained-personal-access-token)
3. 点击 **Generate token** 后复制 `github_pat_` 开头的值，直接存入 Cloudflare Secret。GitHub 只显示一次完整值。`GITHUB_TOKENS` 也兼容旧版经典 PAT（`ghp_` 开头）；新部署建议使用细粒度 Token。

### 配置列表和换发

在仓库目录执行以下命令，按提示粘贴一行 JSON 数组。也可在 Cloudflare 控制台的 **Workers & Pages → better-github-api-v2 → Settings → Variables and Secrets** 中添加名为 `GITHUB_TOKENS` 的 **Secret**。将示例值换成实际 Token。[Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

~~~sh
npx wrangler@4 secret put GITHUB_TOKENS --env production
~~~

~~~json
["github_pat_REPLACE_WITH_FIRST_TOKEN", "github_pat_REPLACE_WITH_SECOND_TOKEN"]
~~~

一个 Token 就可以起步，仍使用数组格式。列表配置两个时，Worker 在缓存未命中且需要访问 REST 的查询之间轮换，便于在到期前换发。换发时先把新 Token 加到列表，验证后将旧 Token 从同一 Secret 移除，再到 GitHub 撤销旧 Token。同账号列表共享 GitHub 配额。认证的 Release 查询在缓存未命中时会额外检查仓库可见性。收到限流时 Worker 实例按 GitHub 返回的时间退避，并尝试公开页面回退。

Cloudflare 部署 Secret 后，新版本的缓存未命中请求即可使用它。可用下列命令核对生产环境的 Secret 名称，再用近期未查询过的公开仓库检查响应。`updated_at` 或附件的 `size` 为非空值时，表示该条数据来自 REST API（也可能命中已有 REST 缓存）。令牌只在 Worker 端发送给 `api.github.com`，请把令牌值留在 Secret 中。

~~~sh
npx wrangler@4 secret list --env production
curl -fsS 'https://api.okk.cool/repo/cli/cli/meta'
~~~

对于主要查固定一批仓库的场景，可以定时刷新并缓存查询结果，减少每次请求回源。若需要和个人账号分开的应用额度，GitHub 也支持用 OAuth App 的客户端凭据读取公开数据，通常每个应用每小时 5,000 次。当前 Worker 的 `GITHUB_TOKENS` 接收 fine-grained PAT。[GitHub OAuth App 额度说明](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#primary-rate-limit-for-oauth-apps)

## 本地运行和部署

使用 Node.js 22+，在仓库根目录运行以下命令。

~~~sh
node --test worker.test.mjs
npx wrangler@4 dev
npx wrangler@4 deploy --dry-run --env production
~~~

本地可访问 `http://localhost:8787/repo/advancedfx/advancedfx/info`。执行 `npx wrangler@4 deploy` 会部署到独立的预览 Worker。具备 okk.cool 区域权限的账号可用 `npx wrangler@4 deploy --env production` 更新正式服务。生产配置启用 `RELEASE_MIRROR=1`，附件筛选结果跳转到 api.okk.cool。
