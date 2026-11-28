# 赛事现场评分与汇总系统

艺术体操比赛现场，裁判各自用手机录分，系统自动求和、比对差异，高裁协调确认后出最终分，全程留痕。

## 目录结构

```
server/          云托管后端（Node + MySQL + WebSocket）
  Dockerfile     构建入口，云托管目标目录填 server
  server.js      HTTP 路由、管理 API、登录 API、WebSocket
  lib/crypto.js  后四位加解密（AES-256-GCM）
  lib/store.js   数据库读写
  db/schema.js   建表语句，启动时自动执行
  public/admin.html  管理端网页，路径 /admin
miniprogram/     小程序工程（微信开发者工具导入这一层）
probe/           早期网页探针，已下线，仅作参考
```

## 云托管部署

- 目标目录：`server`
- Dockerfile：`server/Dockerfile`
- 监听端口：`80`
- 实例副本数：比赛中最小 1、**最大 1**（实时状态在单进程内存，多实例会分裂）

### 环境变量

| 变量 | 说明 |
|---|---|
| `MYSQL_ADDRESS` | 云托管 MySQL 内网地址，形如 `10.x.x.x:3306` |
| `MYSQL_USERNAME` | 数据库账号 |
| `MYSQL_PASSWORD` | 数据库密码 |
| `MYSQL_DATABASE` | 库名，默认 `rgscore` |
| `ADMIN_KEY` | 管理端口令，至少 6 位 |
| `TOKEN_SECRET` | 加密后四位与登录令牌的密钥，长随机串 |

`ADMIN_KEY` 与 `TOKEN_SECRET` 只放环境变量，不进代码、不进仓库。

## 接口

管理端（需 `x-admin-key` 头）：

- `GET  /api/admin/matches` 赛事列表
- `POST /api/admin/matches` 建赛
- `GET  /api/admin/matches/:id` 详情（含名单、出场、在线状态）
- `POST /api/admin/matches/:id/judges` 加裁判
- `POST /api/admin/matches/:id/routines` 加出场
- `POST /api/admin/matches/:id/window` 开/关登录窗口
- `POST /api/admin/judges/:id/unlock` 解锁
- `POST /api/admin/judges/:id/kick` 踢下线

小程序端：

- `GET  /api/m/:id/public` 赛事公开信息与姓名列表
- `POST /api/login/start` 开始验证，返回要回答的位数
- `POST /api/login/verify` 提交答案，通过后发 token
- `GET  /api/session/me` 用 token 恢复登录
- `POST /api/logout` 退出

## 本地运行

```bash
cd server
npm install
MYSQL_ADDRESS=127.0.0.1:3306 MYSQL_USERNAME=root MYSQL_PASSWORD=xxx node server.js
```
