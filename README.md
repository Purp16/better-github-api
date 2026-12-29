# better-github-api

用 Cloudflare Workers 读取公开仓库信息、查询 Release、筛选和下载附件。新版入口是 [worker.mjs](worker.mjs)，可用 Workers Free 和 Cache API，无需 GitHub Token、KV、R2 或付费功能。

## 在线服务

生产实例部署在 **api.okk.cool**。

- [公开仓库信息](https://api.okk.cool/repo/Purp16/better-github-api/meta)
- [HLAE 最新版本和附件](https://api.okk.cool/repo/advancedfx/advancedfx/info)
- [HLAE 发布页](https://api.okk.cool/advancedfx/advancedfx/releases)

生产配置绑定自定义域名并启用同域下载，可通过 `npx wrangler@4 deploy --env production` 更新。

## 快速开始

用 Node.js 22+ 在仓库根目录运行以下命令。先在 workers.dev 独立验证，再按需绑定域名。

~~~sh
node --test worker.test.mjs
npx wrangler@4 dev
npx wrangler@4 deploy --dry-run
npx wrangler@4 deploy
~~~

本地示例 [仓库信息](http://localhost:8787/repo/advancedfx/advancedfx/meta) · [最新版本](http://localhost:8787/repo/advancedfx/advancedfx/version) · [全部附件](http://localhost:8787/repo/advancedfx/advancedfx/assets) · [发布页](http://localhost:8787/advancedfx/advancedfx/releases)

## 接口

以 /repo/advancedfx/advancedfx 为前缀。将 latest 换为具体 tag 可查询历史版本，tag 内的斜杠应编码为 %2F。

| 后缀 | 结果 |
| --- | --- |
| /meta | 仓库描述、默认分支、星标数、fork 数、归档状态等，适用于没有 Release 的仓库 |
| /version 或 /latest/version | tag 纯文本 |
| /info 或 /latest/info | version、source、assets、log |
| /assets 或 /latest/assets | 附件名称、字节数和 GitHub 原始下载地址 |
| /source 或 /latest/source | 跳转到源码 ZIP |
| /latest 或省略 | 仅有一个附件时跳转下载 |
| /&hlae&&&.zip | 按包含、排除、前缀、后缀的顺序匹配文件名，区分大小写，按字面匹配 |

匹配零个或多个附件时返回 400，可先查看 /assets。GitHub 上游的 404、403、429 等状态会透传。成功的元数据在当前边缘节点缓存 300 秒，同一实例合并相同的并发查询。缓存可能提前淘汰。未认证 GitHub API 的限额按出口 IP 共享。匿名额度耗尽时，Worker 尝试从 GitHub 公开仓库页、Release 页及附件片段读取数据，仍不可用时返回上游错误。回退响应中的更新时间和附件字节数为 null，发布日志为文本。页面结构变化可能影响回退，公共实例仍受 GitHub 和 Workers Free 配额限制。

## gh.upup.cool 路由建议

先在独立域名验证。需要接入旧镜像时，仅将以下路径交给新 Worker，其余路径继续由原服务处理。若现有镜像绑定为 Custom Domain，先检查同域 Worker 的路由优先级。

~~~text
gh.upup.cool/advancedfx/advancedfx/releases*
gh.upup.cool/repo/*
~~~

Cloudflare Workers 的路由通配符可跨多个路径段，部署前请在控制台验证匹配结果。其他仓库可以按相同方式添加精确前缀，例如 gh.upup.cool/cli/cli/releases*。也可把 [mirror 函数](worker.mjs) 接入现有 Worker 的 Release 分支。

发布页使用 HTMLRewriter 将 include-fragment 的 src、data-deferred-src 改为同源路径，并提供直接打开附件片段的链接。下载保留 Range、If-Range，流式返回文件。默认 API 跳转 GitHub 官方下载地址。若同一域名已接入上述 Release 路由，在 Worker 变量中设置 RELEASE_MIRROR=1 即可让单附件筛选结果经过镜像。JSON 保留原始链接，启用同域下载时也提供 mirror_url。

验证时打开 /advancedfx/advancedfx/releases，点击“直接查看附件”，检查 ZIP 和安装包。回滚可移除新增路由。原版 api.js、cdn.js 保留供旧实例使用。旧版 /get、/list 等 KV 草案和通用代理由旧实例处理。

---

<details>
<summary>历史版本部署说明和接口设计（含已失效的服务与未完成的功能）</summary>

<h1 align="center">better-github-api</h1>

<p align="center">Better, Eazy, Access Anywhere</p>

<p align="center"><img src="https://img.shields.io/github/stars/Purp16/better-github-api.svg?style=flat&color=green"  onclick="https://github.com/Purp16/better-github-api'" />
<img src="https://img.shields.io/github/forks/Purp16/better-github-api.svg?style=flat&color=critical"  onclick="https://github.com/Purp16/better-github-api'" />
<img src="https://img.shields.io/badge/license-MIT-orange.svg?style=flat"  />
<img src="https://img.shields.io/badge/$-donate-ff69b4.svg?style=flat"  onclick="https://github.com/Purp16/better-github-api#捐赠'" /></p>

## 介绍

基于 [gh-proxy](https://github.com/hunshcn/gh-proxy) + [Jsdelivr](https://www.jsdelivr.com/) + [cnpmjs](https://cnpmjs.org/) + [cloudflare workers](https://workers.cloudflare.com)  的 GitHub Serverless API 工具。

**cdn.js**：仅含 gh-proxy 中的CDN功能，URL后加上GitHub各种资源（源码、Release文件等）的下载链接跳转为对应CDN加速的链接。

**api.js**：本项目的核心，提供API服务，部署时只用修改最开始的几个变量参数。

### 问题

- GitHub资源下载龟速，你我都有办法，但是用户没有，而分发存储到其他地方也可能会增加开支和麻烦。
- GitHub的API没有办法直接获得 Release 的某个附件，如提供过滤选项在众多Assets中筛选想要的附件，**获取最新版本的某个附件**只能通过解析API进一步操作，而实际应提供一个固定、简短的API。
- Jsdelivr很好用，可结合GitHub Actions自动搬运资源，但是有~20MB/文件限制。

### 优势

- 使用 Jsdelivr 等**CDN加速**资源下载，Release文件加速无大小限制；
- 提供简明的API，可作为程序分发的固定下载链接；
- 开销低，每个账号CloudFlare Workers 免费请求额度为 **~1k次/小时** **~100k次/天**，5$付费版 **~10m次/天**，且可开多个账号。

> 如需用自己的域名，应使用CloudFlare的DNS服务（maybe可用CNAME跳转Worker的域名）

## 路线

- [X] repo
- [X] get
- [ ] bucket
- [ ] submit
- [ ] list
- [ ] submit可视化提交界面

## 使用

如果有配置好的API服务可以直接使用，API[参考这里](##API设计)，这里给出可用的域名，请尽量自己搭建减少这里的压力，毕竟是免费的，也可[提交你的域名](https://github.com/Purp16/better-github-api/issues)：

- https://api.upup.cool
- ...

下面是使用举例：


| 含义                                                                                                     | URL                                                                       |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 获取[advancedfx](https://github.com/advancedfx/advancedfx)仓库的最新版本号                               | https://api.upup.cool/repo/advancedfx/advancedfx/version                  |
| 获取[advancedfx](https://github.com/advancedfx/advancedfx)仓库的最新版本包含hlae字符串的zip压缩包        | https://api.upup.cool/repo/advancedfx/advancedfx/&hlae&&&.zip             |
| 获取[advancedfx](https://github.com/advancedfx/advancedfx)仓库的最新版本号v2.115.0的HLAE_Setup.exe安装器 | https://api.upup.cool/repo/advancedfx/advancedfx/v2.115.0/&HLAE_Setup.exe |
| 获取本仓库最新源代码                                                                                     | https://api.upup.cool/repo/Purp16/better-github-api/source            |
| 获取本仓库最新简化信息                                                                                   | https://api.upup.cool/repo/Purp16/better-github-api/info              |
| 获取...上述zip压缩包，使用KV键值对[预先存好的信息](##/get)                                               | https://api.upup.cool/get/hlae                                            |
| 获取[advancedfx](https://github.com/advancedfx/advancedfx)仓库的最新版本号                               | https://api.upup.cool/get/hlae/version                                    |

## 部署

登录 [Cloudflare Workers](https://workers.cloudflare.com) 注册，登陆，选择Workers，创建Worker。下面的服务可自由选择。

### CDN服务

1. 复制项目文件中`cdn.js`的内容到左侧代码框；
2. 修改 **ASSET_URL**, **Config**, **PREFIX**；
3. 保存并部署；
4. （可选）修改Worker的域名/路由。

### API服务

1. 复制项目文件中`api.js`的内容到左侧代码框，`保存并部署`；
2. 修改 **HOME_PAGE**，请求不加参数时跳转到主页；
3. 保存并部署；
4. 返回Workers界面，点击KV设置命名空间，添加两个命名空间：`KV`、`BUCKET`（可修改），回到Worker的设置页绑定命名空间，注意变量名称必须是`KV` 、`BUCKET`；
   > BUCKET 功能未完成，可以只添加KV
   >
5. 提交KV键值对：给刚才绑定KV变量名的命名空间添加键值对（仓库简称-值）以使用get方法，[参照这里](##/get)；
6. （可选）修改Worker的域名/路由。

#### 配置参数说明：

****HOME_PAGE**，请求不加参数时跳转到主页ASSET_URL** 修改为Worker的域名，如用自定义域名也要改成对应的。

#### 域名修改说明：

**如果有自己的域名**，可以给CDN和API服务分配分配到两个子域名中。使用CloudFlare做域名的DNS服务器之后，按下表设置DNS：


| 类型 | 名称 | 内容    |
| ------ | ------ | --------- |
| A    | api  | 8.8.8.8 |
| A    | cdn  | 8.8.8.8 |

然后**在域名设置页找到Workers**，添加路由，路由格式：

```
api.upup.cool/*
cdn.upup.cool/*
```

## API设计

KV（Key-Value）键值对：CloudFlare提供了免费1GB的键值对存储功能，可以设置多个命名空间，Workers可以读写这些键值实现一些功能

### 一级API


| 参数    | 含义                                                    |
| --------- | --------------------------------------------------------- |
| /repo   | 获取GitHub仓库信息                                      |
| /get    | 利用KV中已有的键值对快速获取GitHub仓库信息              |
| /bucket | 与get类似，使用KV缓存的键值信息简化参数复杂度，加快响应 |
| /submit | 向KV提交键值对                                          |
| /list   | 列出KV键值对                                            |

### 二级API

### /repo


| API                                | 含义                                                         |
| ------------------------------------ | -------------------------------------------------------------- |
| /`仓库主`/`仓库名`                 | 获取该仓库的最新版本的唯一附件                               |
| /`仓库主`/`仓库名`/version         | 获取该仓库的最新版本的版本号                                 |
| /`仓库主`/`仓库名`/source          | 获取该仓库的最新版本的源代码下载地址                         |
| /`仓库主`/`仓库名`/info            | 获取该仓库的最新版本的信息，如版本号和附件                   |
| /`仓库主`/`仓库名`/`过滤器`        | 获取该仓库的最新版本的附件，同时**过滤附件名**得到唯一附件   |
| /`仓库主`/`仓库名`/`版本`          | 获取该仓库的给定`版本`的唯一附件                             |
| /`仓库主`/`仓库名`/`版本`/version  | 获取该仓库的给定`版本`的唯一附件                             |
| /`仓库主`/`仓库名`/`版本`/source   | 获取该仓库的给定`版本`的源代码下载地址                       |
| /`仓库主`/`仓库名`/`版本`/info     | 获取该仓库的给定`版本`的信息，如版本号和附件                 |
| /`仓库主`/`仓库名`/`版本`/`过滤器` | 获取该仓库的给定`版本`的附件，同时**过滤附件名**得到唯一附件 |


| 仓库信息 | 类型   | 示例              |
| ---------- | -------- | ------------------- |
| 仓库主   | string | One-Studio        |
| 仓库名   | string | better-github-api |


| 版本   | 含义           | 示例     |
| -------- | ---------------- | ---------- |
| latest | 最新版本       | latest   |
| 其他   | 指定的其他版本 | v2.116.0 |


| info成员 | 类型        | 含义      |
| ---------- | ------------- | ----------- |
| version  | string      | 版本号    |
| source   | string      | 源代码URL |
| assets   | asset array | 附件      |
| log      | string      | 更新日志  |


| asset成员            | 类型   | 含义                                   |
| ---------------------- | -------- | ---------------------------------------- |
| name                 | string | 附件名                                 |
| size                 | int    | 附件大小                               |
| browser_download_url | string | 附件下载链接 （TODO 原始 or 加速后？） |

filter用`&`分隔的过滤器各个部分，**必须&开头**，格式为 &`include`&`exclude`&`start`&`end` ，可用格式的示例如下：

- &`hlae`&&&`.zip`
- &`HLAE_Setup.exe`
- &`HLAE_Setup.exe`&&&
- &`hlae`&`.exe`
- &`hlae`&`.exe`&&

> 右侧连通的空白部分&可省去。


| 过滤器部分 | 含义       | 例   |
| ------------ | ------------ | ------ |
| include    | 包含字符串 | hlae |
| exclude    | 排除字符串 |      |
| start      | 开头字符串 |      |
| end        | 结尾字符串 | .zip |

### /get

> 仓库简称后的API与repo一致，区别在使用KV存储的信息（仓库主、仓库名、filter等）简化API。


| API                             | 含义                                                         |
| --------------------------------- | -------------------------------------------------------------- |
| /get/`仓库简称`                 | 获取该仓库的最新版本的唯一附件                               |
| /get/`仓库简称`/version         | 获取该仓库的最新版本的版本号                                 |
| /get/`仓库简称`/source          | 获取该仓库的最新版本的源代码下载地址                         |
| /get/`仓库简称`/info            | 获取该仓库的最新版本的信息，如版本号和附件                   |
| /get/`仓库简称`/`过滤器`        | 获取该仓库的最新版本的附件，同时**过滤附件名**得到唯一附件   |
| /get/`仓库简称`/`版本`          | 获取该仓库的给定`版本`的唯一附件                             |
| /get/`仓库简称`/`版本`/version  | 获取该仓库的给定`版本`的唯一附件                             |
| /get/`仓库简称`/`版本`/source   | 获取该仓库的给定`版本`的源代码下载地址                       |
| /get/`仓库简称`/`版本`/info     | 获取该仓库的给定`版本`的信息，如版本号和附件                 |
| /get/`仓库简称`/`版本`/`过滤器` | 获取该仓库的给定`版本`的附件，同时**过滤附件名**得到唯一附件 |

至于KV里如何存`简称-全称`的对应关系：


| 键     | 类型   | 含义                   | 例                                                       |
| -------- | -------- | ------------------------ | ---------------------------------------------------------- |
| repo   | string | 仓库主/仓库名          | advancedfx/advancedfx                                    |
| filter | string | 附件名过滤器           | &hlae&&&.zip                                             |
| info   | object | KV键值对信息（多语言） | {"zh_CN": "hlae的zip安装包", "zh_TW": "hlae的zip安裝器"} |

举例：键为 `hlae`，值为：

```
{
	"repo": "advancedfx/advancedfx",
	"filter": "&hlae&&&.zip",
	"info": {
		"zh_CN": "hlae的zip安装包",
		"zh_TW": "hlae的zip安裝包"
	}
}
```

之后使用URL如`https://api.upup.cool/get/hlae`即可直接下载hlae的最新zip安装包，同时包含CDN服务，避免了很多访问速度的问题。

### /bucket （未完成）


| API示例              | 含义               |
| ---------------------- | -------------------- |
| /bucket              | 获取所有bucket信息 |
| /bucket/hlae         | 获取hlae最新安装包 |
| /bucket/hlae/version |                    |
| /bucket/ffmpeg/win/  |                    |
| /bucket/ffmpeg/win/  |                    |
| /get/hlae            |                    |

### /submit（未完成）

</details>
