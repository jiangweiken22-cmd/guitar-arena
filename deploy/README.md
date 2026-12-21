# 练吉他 · 阿里云部署 Runbook(规格 2.2 正式环境)

目标形态:一台国内云服务器 + Node.js 单体(8789)+ SQLite(WAL)+ nginx HTTPS + 每日备份。
浏览器只访问本站业务 API；Kimi 文字/视觉理解与 MiniMax 运行时图片均由服务端调用。
供应商密钥不能写入前端、`VITE_*` 环境变量、Git 或发布包。本机 8788 桥接**不部署**。
本机 MiniMax Design 的 Image 2.5 / Image 2 仅用于开发期审定素材，不是线上依赖，模型名和权限也不能直接套用到 MiniMax 服务器 API。
发布包同时携带严格 PNG/JPEG 解码所需的 `node_modules/jpeg-js`、`node_modules/pngjs`、原许可证及 `server-runtime-dependencies.json`。必须与 server 代码一起部署；不需要服务器联网安装 npm 包，也不打包前端工具链或历史平台依赖树。

> **历史部署记录(2026-09-14，非当前状态证明)**:实例 Ubuntu 24.04(华东 2 上海,<YOUR_SERVER_IP>),曾上线
> 过渡期形态 = HTTP(80)+ 自签 HTTPS(443)直连 IP;`tingxian-api` systemd 常驻(127.0.0.1:8789),
> 每日 4:23 备份(cron),Kimi Key 已走管理后台加密配置(admin_config,env 未设)。
> 本轮仅核对本地代码及打包范围，未连接生产服务器，也未复核 DNS、备案、证书或 Key 状态。
> 纯 HTTP 和自签证书只适合受控测试，不能作为正式上线标准；生产要求可信 HTTPS 和安全 Cookie。

## 0. 前置 checklist(阻塞项)

- [x] 云服务器已购(阿里云,国内地域)
- [x] 域名已购:`lianjita.com`
- [ ] **域名 ICP 备案**(国内服务器必须,否则域名无法对外;在阿里云备案系统提交,周期约 1–3 周)
- [ ] DNS A 记录:`lianjita.com` 与 `www.lianjita.com` → 服务器公网 IP(备案通过后再切)
- [x] 本机到服务器的 SSH 可用(密钥 `~/.ssh/<your-deploy-key>`,root 与 tingxian 均已授权)

## 1. 服务器首次初始化(一次,Ubuntu 24.04 口径)

```bash
# 1.1 Node 24(server/ 用 node:sqlite,必须 ≥ 22.5,建议 24)
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs nginx rsync python3 python3-pil
node -v   # 应 ≥ 22.5
python3 -c 'from PIL import Image; print("Pillow ready")' # 皮肤五帧透明 GIF 组装依赖

# 1.2 专用用户与目录
useradd -r -m -d /opt/tingxian tingxian || true
mkdir -p /opt/tingxian/{dist,server,scripts,deploy,data/media,backups}
chown -R tingxian:tingxian /opt/tingxian
chmod 755 /opt/tingxian   # Ubuntu 24.04 家目录默认 750,nginx 读取 dist 需要可遍历

# 可选的服务端环境文件：只允许 root 和 tingxian 组读取，不要把 Key 写入 systemd unit
install -d -m 0750 -o root -g tingxian /etc/tingxian
test -e /etc/tingxian/tingxian.env || install -m 0640 -o root -g tingxian /dev/null /etc/tingxian/tingxian.env
# 需要使用环境变量时用 sudoedit /etc/tingxian/tingxian.env 写入；不在命令行显示真实 Key。

# 1.3 首次发布(本机执行,见第 3 节)后,先完成下方「首次账号初始化」,再启用生产服务
cp /opt/tingxian/deploy/tingxian-api.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable tingxian-api   # 此时不启动；先完成下方首次账号初始化

# 1.4 nginx 配置(过渡期:备案前,HTTP+自签 HTTPS 直连 IP)
mkdir -p /etc/nginx/ssl
openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
  -keyout /etc/nginx/ssl/tingxian-ip.key -out /etc/nginx/ssl/tingxian-ip.crt \
  -subj "/CN=<服务器IP>" -addext "subjectAltName=IP:<服务器IP>"
chmod 600 /etc/nginx/ssl/tingxian-ip.key
cp /opt/tingxian/deploy/nginx-tingxian-headers.conf /etc/nginx/snippets/
cp /opt/tingxian/deploy/nginx-tingxian-http.conf /etc/nginx/conf.d/tingxian.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

# 1.5 备案通过、DNS 生效后:先用现有 HTTP webroot 签发,再启用依赖证书的 TLS 配置
apt-get install -y certbot
mkdir -p /var/www/certbot
# 现用 HTTP 配置须含 /.well-known/acme-challenge/ 的 webroot(本仓库已包含)
nginx -t && systemctl reload nginx
certbot certonly --webroot -w /var/www/certbot -d lianjita.com -d www.lianjita.com \
  --deploy-hook 'nginx -t && systemctl reload nginx'
# 上一步成功且证书文件存在后才切换,否则保留当前可用配置
test -s /etc/letsencrypt/live/lianjita.com/fullchain.pem
test -s /etc/letsencrypt/live/lianjita.com/privkey.pem
cp /opt/tingxian/deploy/nginx-tingxian.conf /etc/nginx/conf.d/tingxian.conf
nginx -t && systemctl reload nginx
# 在 /etc/tingxian/tingxian.env 设置 SECURE_COOKIES=1
systemctl daemon-reload
systemctl restart tingxian-api
certbot renew --dry-run
systemctl enable --now certbot.timer

# 1.6 每日备份(4:23,避开整点半点)
chmod +x /opt/tingxian/deploy/backup-daily.sh
echo '23 4 * * * /opt/tingxian/deploy/backup-daily.sh >> /var/log/tingxian-backup.log 2>&1' | crontab -
```

### 首次账号初始化(只在全新空库执行)

生产 systemd 已固定 `NODE_ENV=production`：不创建演示账号、不会补回删除的账号或师生关系。生产环境初始化必须为独立 `admin` 管理账号设置至少 16 位的高强度唯一口令，严禁在公网环境保留任何默认或弱口令。旧实例升级前仍须核对账号状态，保留现有角色、进度和媒体。

新实例先不要开放公网 80/443。SSH 登录后，以 `tingxian` 用户在 `/opt/tingxian` 执行下面命令；密码由隐藏输入读取，不写进命令、Git 或 shell 历史。脚本只接受空库，拒绝覆盖已有账号。它创建开发种子后立即为独立 `admin` 管理账号设置唯一口令，并替换仍会保持启用的 Ken 演示口令、停用演示老师/学员，完成后才允许上面的生产服务启动。

```bash
cd /opt/tingxian
read -r -s -p '设置首次管理员口令(至少16位): ' TINGXIAN_BOOTSTRAP_PASSWORD
export TINGXIAN_BOOTSTRAP_PASSWORD
TINGXIAN_DB=/opt/tingxian/data/tingxian.db node --input-type=module -e '
import { openDatabase } from "./server/db.mjs";
import { seedAccounts } from "./server/seed.mjs";
import { hashPassword } from "./server/auth.mjs";
const password = process.env.TINGXIAN_BOOTSTRAP_PASSWORD ?? "";
if (password.length < 16) throw new Error("口令至少16位");
const db = openDatabase();
try {
  if (db.prepare("SELECT COUNT(*) AS n FROM users").get().n) throw new Error("已有账号，拒绝首次初始化；请用受保护的现有管理入口");
  seedAccounts(db, { env: { NODE_ENV: "development" } });
  db.prepare("UPDATE users SET password_hash = ?, display_name = ? WHERE username = ?").run(hashPassword(password), "系统管理员", "admin");
  db.prepare("UPDATE users SET password_hash = ? WHERE username = ?").run(hashPassword(password), "ken");
  db.prepare("UPDATE users SET status = ? WHERE username IN (?, ?)").run("disabled", "laoshi", "test");
  seedAccounts(db, { env: { NODE_ENV: "production" } });
} finally { db.close(); }
'
unset TINGXIAN_BOOTSTRAP_PASSWORD
```

初始化成功后回到有权限的运维 shell，再执行 `systemctl start tingxian-api` 和 `curl -sf http://127.0.0.1:8789/api/health`。初始化若中途失败，仍不要启动服务、开放公网或改用开发模式；先检查并通过受保护入口完成口令设置。没有修改旧实例账号的自动迁移。

升级已有实例时，`deploy.sh` 只同步应用目录，不会覆盖 `/etc/systemd/system/`。完成账号检查后，须显式安装新版单元(或在现有 drop-in 增加 `Environment=NODE_ENV=production`)，执行 `daemon-reload` 再重启。先保存原单元与受保护配置，保留既有 Key、路径和 HTTPS 设置。

## 2. 防火墙/安全组

- 阿里云安全组/轻量防火墙:放行 80、443;**不要**对外放行 8789(仅本机回环)。
- 服务器 ufw:`ufw allow 80,443,22/tcp && ufw --force enable`(8789 不放行,已实测外部不可达)。

## 3. 日常发布(本机)

先完成本地回归、构建和发布边界检查，再产生待审阅的发布包：

```bash
npm run build
npm run test:release
node scripts/make-release.mjs
tar -tzf release/tingxian-release-<时间戳>.tar.gz
```

以上命令只处理本机，不连接生产服务器，也不调用付费供应商。产物使用唯一时间戳，保留已有包供回退。

发布包白名单：

- `dist/`：生产构建和经审核的默认素材；排除隐藏文件、源码映射、数据库、密钥、日志、测试产物和符号链接。
- `server/`：顶层运行时 `.mjs` 模块，不含测试或退役的 `local-bridge.mjs`。
- `scripts/backup-db.mjs`、`scripts/restore-db.mjs`、`scripts/assemble-skin-gif.py`、`scripts/cutout_uniform_bg.py`。后两者在服务器上使用 `python3-pil` 将 MiniMax 的 JPG/PNG 皮肤帧抠底并组装透明 GIF；未安装时皮肤生成任务不能完成验收。
- `deploy/`：README、systemd 服务、备份脚本、指纹资源兼容助手、三份 nginx 配置；不含本机发布脚本、密钥或环境文件。
- `public/assets/generated/`：10 张公开角色参考图，以及 5 张由会话保护路由提供的 Ken 私有参考图。`server/poster.mjs` 从此读取默认/旧版角色的已批准海报参考；仅有 `dist/` 副本不够。
- 空 `data/` 和 `QUICKSTART.txt`；**绝不携带实际数据库、用户媒体、备份或配置主密钥**。

打包前会逐文件对比 `public/assets/generated` 与 `dist/assets/generated` 的真实字节；构建缺图或仍是旧图时直接失败并要求重新构建，不能发布只含入口 HTML 的不完整产物。

源码中的 Vite `public/` 会被构建器复制，因此新增用户私有素材不得放入该目录；运行时生成结果统一写入服务端 `MEDIA_DIR`。发布包只把经过白名单审核的公开素材放入 `dist/`，nginx 的唯一静态根目录必须保持 `/opt/tingxian/dist`。包内 `public/assets/generated/` 是服务端读取角色参考的目录，其中包含 5 张 Ken 私有旧版参考；**不得**给这个目录增加 nginx `root`、`alias` 或静态文件路由，必须由现有会话鉴权接口读取。
Web 发布包不包含 iOS/macOS/小程序源码或产物；这不删除仓库里的任何平台文件。

`npm run test:staging` 和 `deploy/deploy.sh` 均调用 `make-release.mjs --path-only` 并解包本次产物，不再维护第二份工作树复制清单。
本地彩排使用唯一临时目录、临时端口和隔离环境，不继承真实供应商密钥，验证发布包启动、登录、全部公开图片与角色参考图、真实图片上传/HTTP 读回、媒体备份字节和重启后取回；不代表视觉、真机和真实供应商验收。
只有获准发布后才运行 `SERVER=tingxian@<服务器IP> bash deploy/deploy.sh`；它会重新构建、打包、同步包内代码和参考素材并重启服务器。当前发布账号 `tingxian` 可以同步应用目录，但没有 systemd 重启权限；若未配置受控 sudoers，使用 root 账号执行最后的 `systemctl restart tingxian-api` 与健康检查，不能把同步成功当成发布完成。

正式更新时先在隔离目录解包审阅，备份数据库、用户媒体和配置主密钥，确认回退版本，再执行获准的部署操作。
不得使用含 `data/`、`media/`、`backups/` 的根目录 `rsync --delete`。启动失败时回退代码和供应商配置，不删除新批准素材或重置账号。

公开指纹资源兼容窗口：部署器先只读校验远端 `dist/deploy-assets.json` 与资源 SHA，再把**上一代**公开 JS、CSS、Nunito woff/woff2 和必要 Workbox runtime 合入本次归档解出的临时 `dist/`，最后延迟更新/删除同步。本次干净归档中的全部批准指纹资源都属于 current，兼容助手不会删除其中任何文件；不得复用已有兼容目录或把旧 dist 重新当作干净归档。新入口 HTML、SW、manifest、生成图片与业务 API 始终来自本次包；不会恢复旧漫画示例、私有素材或数据库。A→B→C 仅保留 B+C；重发 C 不丢 B；回滚到 B 则保留 B+C。旧部署没有清单时，从旧 index/SW 及递归 JS 动态/静态依赖、Vite mapDeps、CSS 字体引用建立首次清单，不扫描合并整个旧 assets 目录。已有 v1 清单先校验原签名与字节，再从 current 和 previous 各自的种子递归补齐依赖，防止 SW 未预缓存的管理端懒加载资源漏记；发现应有引用缺失即失败，须先从可信旧归档恢复原文件。清单损坏、资源缺失/篡改、符号链接或 immutable URL 字节冲突会在远端同步前失败。

兼容助手由当前部署器所在目录读取，因此回滚旧包无需旧包包含新脚本。清单仅含公开路径、SHA 和两代归属，可由静态服务器公开；不得添加账号、凭据或私有路径。兼容窗口不让旧页面自动更新，也不修复旧 worker 没有更新提示的问题；`--delay-updates --delete-delay` 缩小文件替换窗口，但不是目录级原子发布。

备份权限升级：`deploy.sh` 在重启前读取 systemd 的服务账号，并调用 `backup-daily.sh --prepare-only`。该模式只把应用直属 `backups/` 及已知普通备份文件的权限收紧并交给服务账号，不执行备份或过期清理，不递归改动数据或密钥目录。root cron 后续自动降权；首次验收用 `runuser -u tingxian -- test -w /opt/tingxian/backups`，再单独运行 `scripts/backup-db.mjs` 新增数据库快照。不要为了验收运行无参数的 daily 脚本，它会执行原有 14 天过期清理。

### 3.0 发布失败后的代码回退

`deploy.sh` 的健康检查失败会返回非零状态，但不会自动回滚。每次发布前记录当前可用发布包的完整文件名和校验和，并保存原 systemd/nginx 配置；不能以「目录中最新的包」作为回退版本。

1. 暂停进一步发布，保留失败版本、错误日志及当前数据库、媒体和配置主密钥备份。不要先恢复旧数据库。
2. 在唯一临时目录解包**已确认可用**的旧发布包。确认旧代码兼容当前数据库结构；如果升级已经改变结构且不能确认向后兼容，保持维护状态，先在隔离数据副本中验证，不能直接覆盖生产库。
3. 停止 `tingxian-api` 后，从同一个旧包恢复 `dist/`、`server/`、`deploy/`、`node_modules/jpeg-js/`、`node_modules/pngjs/` 和 `server-runtime-dependencies.json`；参考素材与备份脚本采用只增补、不删除的同步方式。`dist/` 恢复前也使用当前部署器的 `prepare-dist-compat.mjs snapshot/merge` 校验并合入回滚前一代公开指纹资源；可用 `RELEASE_ARCHIVE=已确认旧包 SERVER=… bash deploy/deploy.sh` 走相同流程。不要对应用根目录、`data/`、`media/`、`backups/` 或 `/etc/tingxian/` 使用删除同步。
4. `/etc/systemd/system/`、nginx 和受保护环境文件不由应用包自动覆盖。只在本次发布确实修改了这些配置且已确认旧配置仍兼容时，恢复其保存副本，并执行相应配置检查；保留现有 HTTPS、安全 Cookie、Key 和配置主密钥。
5. 启动 API，先验证 `http://127.0.0.1:8789/api/health`，再验证公网 HTTPS、登录、已批准角色、既有曲谱及媒体读取。公网仍失败时，不把本地健康检查成功报告为已恢复。

代码回退不等于数据恢复。若确需回滚数据库，应另行获得明确授权，停服后保全当前数据库及 WAL/SHM 和媒体，在隔离副本演练恢复；不得为了恢复旧界面而删除用户已经批准的新素材、练习记录或账号。

### 3.1 服务端供应商配置

配置入口为独立后台 `/admin/config`，诊断入口为 `/admin/system`；复用现有配置中心，不在学员设置页保存 Key。

| 配置 | 环境变量 | 未设置环境变量时 |
|---|---|---|
| Kimi Key | `MOONSHOT_API_KEY` | 读取后台加密配置 |
| Kimi 文字模型 | `KIMI_MODEL` | 配置中心默认 `kimi-k3` |
| Kimi 视觉模型 | `MOONSHOT_VISION_MODEL` | 配置中心默认 `kimi-k3` |
| MiniMax Key | `MINIMAX_API_KEY` | 读取后台加密配置 |
| MiniMax 图片模型 | `MINIMAX_IMAGE_MODEL` | 配置中心默认 `image-01-live` |
| MiniMax API 地址 | `MINIMAX_BASE_URL` | 配置中心默认 `https://api.minimaxi.com` |

MiniMax 的运行时接口为 `/v1/image_generation`；实际可用模型、余额和权限需要小额显式烟测，构建/Mock 测试通过不能证明供应商可用。
调用失败应显示失败和重试，不伪造成功、不自动切回 Kimi 生图。

系统不会自动加载项目 `.env`；使用管理员加密配置，或在服务器 systemd 的受保护 EnvironmentFile/drop-in 中配置。
修改环境变量后需 `daemon-reload` 并重启，配置中心值被同名环境变量覆盖时，后台更改不生效。
`TINGXIAN_CONFIG_SECRET` 或数据目录 `.tingxian-config-secret` 用于解密后台配置；必须安全独立备份并在恢复时保持一致，不能随代码更新重生成。

生产路径保持：`TINGXIAN_DB=/opt/tingxian/data/tingxian.db`、`MEDIA_DIR=/opt/tingxian/data/media`、`BACKUP_DIR=/opt/tingxian/backups`；管理后台与每日备份共用同一备份目录。
首次初始化的管理账号须在开放公网前完成核验，生产环境必须使用至少 16 位的强管理员口令，严禁使用默认弱口令。


## 4. 发布后验证(对应规格 P12/21 章)

### 4.0 每日漫画退役边界

本候选已移除旧漫画运行模块、页面与接口，旧学员及管理员接口返回普通 HTTP `404`。
每日知识卡使用 `/api/v1/daily-cards`，仍按登录和学员权限工作。旧版驻留 PWA 应使用
现有主动更新提示收敛，不能清用户站点数据或强制跳转所有标签。

发布脚本不会删除运行数据库和用户媒体。永久退役使用独立、已演练的
`scripts/comic-retirement.mjs`：备份并验证当前候选，停止全部写入者，产生本次新计划，
核对范围及 SHA256，再按已审阅计划执行。步骤与恢复见
[`docs/comic-retirement-runbook.md`](../docs/comic-retirement-runbook.md)。
以下旧预检只可补充盘点，不能替代正式退役计划与实际执行证据：

```bash
TINGXIAN_DB=/opt/tingxian/data/tingxian.db MEDIA_DIR=/opt/tingxian/data/media \
  node scripts/comic-migration-preflight.mjs --backup /opt/tingxian/backups/<verified-copy>.db
```

`scripts/comic-migration-preflight.mjs` 只读打开数据库、扫描媒体和源码，不删除文件、
不更新行；它不是生产状态证明。不得因旧预检通过而绕过新计划的快照、属主或共享引用检查。

新日卡生成器的独立开关为 `daily_cards.enabled`（环境变量
`TINGXIAN_DAILY_CARDS_ENABLED`），默认关闭。在真实图片质检及人工画质验收通过前保持关闭；
练习、打卡、积分、冻结资格和已生成卡片保持可用。不要使用全局 AI 暂停替代此开关。

```bash
curl -sf https://lianjita.com/api/health        # HTTPS + API 正常
curl -sI https://lianjita.com/ | head -5        # 静态前端 200
openssl s_client -connect lianjita.com:443 -servername lianjita.com </dev/null 2>/dev/null | openssl x509 -noout -dates  # 证书有效期
```

- [ ] HTTPS 有效(浏览器锁标无警告)
- [ ] 数据库每日备份产生:`ls /opt/tingxian/backups`
- [ ] 数据库备份在隔离副本中演练恢复；生产恢复前必须先停服并保存当前副本
- [ ] `backup-daily.sh` 会单独打包 `data/media` / `data/assets-generated`；确认这些备份存在。配置主密钥仍须独立安全备份
- [ ] `/admin/system` 显示 Kimi / MiniMax 配置来源，无明文 Key
- [ ] 默认六角色及 Ken 候选、默认角色海报参考路径在实际发布目录中可读
- [ ] 四账号横竖屏巡检与原型对照；不能只凭本地自动化宣称视觉验收通过
- [ ] 节拍器 Safari / iPhone / iPad 实机听音及连续播放记录单独验收
- [ ] 明确付费额度后执行 MiniMax 真实图片烟测，确认文件真实落盘且前端可访问

## 5. 故障排查

- `systemctl status tingxian-api` / `journalctl -u tingxian-api -n 100`
- `nginx -t` / `tail -50 /var/log/nginx/error.log`
- 数据库损坏:停服 → `node scripts/restore-db.mjs backups/<最近备份>.db` → 启服
