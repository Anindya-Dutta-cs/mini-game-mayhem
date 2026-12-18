# 迷你游戏大乱斗 · Mini Game Mayhem

基于 **Three.js + Node.js + Socket.IO** 的 3D 多人浏览器派对小游戏平台。
和小伙伴一起创建大厅、转动转盘抽取小游戏集合，在 8 个即插即用的 3D 迷你游戏里一决胜负！

## 特性

- **服务器权威**的实时多人移动（20Hz tick，客户端本地预测 + 软同步，手感流畅）
- 每个大厅最多 **8 名玩家**，玩家可自行创建大厅
- 3D 大厅集结场景（可走动、跳跃、聊天），房主一键开局
- **转盘选游戏**：开局的迷你游戏清单由转盘决定；大厅人数 ≤ 4 时每人转 **2 次**，否则每人转 1 次
- **公开大厅**出现在大厅浏览器中；**私有大厅**只能通过 6 位邀请码加入
- 8 个内置迷你游戏，全部实现统一接口，可即插即用地新增游戏
- 积分制：每场按名次得分（5 / 3 / 2 / 1...），最终结算颁发冠军
- 房主可踢人、游戏中加入自动观战（下一轮自动上场）、断线自动清理
- 无构建步骤：`npm install && npm start` 即可运行

## 快速开始

```bash
npm install
npm start
# 打开 http://localhost:3000
```

**在 GitHub Codespace 中运行**：

```bash
git pull
npm install
npm start
```

然后在 Ports 面板把 **3000** 端口的可见性设为 Public，即可用预览 URL 和朋友一起游玩。

> 提示：环境变量 `MGM_TIME_SCALE=0.25` 可以把所有游戏时长缩放为 1/4，
> 适合快速演示与测试（例如 `MGM_TIME_SCALE=0.25 npm start`）。

## 操作

| 按键 | 功能 |
| --- | --- |
| W A S D / 方向键 | 移动 |
| 空格 | 跳跃 |
| 鼠标移动 | 瞄准（雪球大作战） |
| 鼠标左键点击 / F 键 | 游戏动作（相扑冲刺、扔雪球） |
| 鼠标拖动 / 滚轮 | 旋转镜头 / 缩放 |

## 内置迷你游戏

| 游戏 | 玩法 |
| --- | --- |
| 相扑擂台 | 把别人撞下擂台，点击冲刺 |
| 岩浆地板 | 地板随机变岩浆，活到最后 |
| 炸弹传递 | 贴住别人把炸弹传出去，爆炸时持有者出局 |
| 金币争夺 | 限时收集金币，金色币一颗顶三颗 |
| 激光网格 | 躲开越扫越快的激光墙 |
| 颜色对对碰 | 只有安全颜色的板块可以站 |
| 迷宫冲刺 | 每局随机迷宫，冲向终点光柱 |
| 雪球大作战 | 鼠标瞄准发射雪球，中 3 球冻结 |

## 大厅系统

- 创建大厅时可选择 **公开**（出现在大厅浏览器）或 **私有**（只能邀请码加入）
- 每个大厅生成 6 位邀请码（如 `7H9ZHA`），大厅内任何人都可以复制分享
- 房主离开后自动移交给下一位玩家；房主可以移出捣乱的玩家
- 游戏进行中加入的玩家自动进入观战，本轮结束后回到大厅参与下一轮

## 项目结构

```
server/
  index.js              Express + Socket.IO 入口（事件接线）
  lobby.js              玩家 / 大厅 / 邀请码
  physics.js            服务器权威移动、碰撞、边界
  rounds.js             每个大厅的回合状态机（hub→转盘→倒计时→对局→结算→领奖）
  lottery.js            转盘抽签队列（≤4 人时每人两次）
  mini-games/
    index.js            游戏注册表（转盘数据源）
    base-game.js        统一接口基类
    sumo-arena / floor-is-lava / bomb-tag / coin-rush
    laser-grid / color-crash / maze-dash / snowball-splat
client/
  index.html            页面与 UI 覆盖层（中文界面）
  css/style.css
  js/
    main.js             客户端状态机与流程编排
    net.js              Socket.IO 封装（ack 超时处理）
    scene.js            Three.js 场景：本地预测 + 软同步、环境系统、瞄准与动作
    hud.js room.js wheel.js sfx.js shared.js
    games/              与服务端游戏一一对应的视觉模块
test/
  simulate.js           无头模拟全部 8 个游戏的全流程（逻辑测试）
  smoke.js              真实服务器 + 两个机器人客户端的集成冒烟测试
scripts/check.js        全仓库语法检查
```

## 通信协议（Socket.IO 事件）

| 方向 | 事件 | 说明 |
| --- | --- | --- |
| C→S | `join`（隐式，连接即注册） | 服务端下发 `registry` 游戏列表 |
| C→S | `lobby:list` / `lobby:create` / `lobby:join` / `lobby:leave` | 大厅增删查（ack 返回结果） |
| C→S | `lobby:start` / `lobby:kick` | 房主开局 / 移出玩家 |
| C→S | `lottery:spin` | 当前玩家转动转盘 |
| C→S | `player:input` `{mx, mz, j, aim}` | 移动向量 / 跳跃 / 瞄准（50ms 心跳） |
| C→S | `game:action` `{aim}` | 游戏动作（冲刺 / 扔雪球） |
| C→S | `chat:send` `{text}` | 大厅聊天 |
| S→C | `registry` / `lobby:state` / `player:kicked` | 注册与大厅状态 |
| S→C | `lottery:turn` / `lottery:result` / `lottery:complete` | 转盘流程 |
| S→C | `game:state` `{game, meta, ...}` | 场次开始（含一次性静态数据 `meta`） |
| S→C | `game:countdown` `{t}` / `game:begin` `{endsAt}` | 3-2-1 倒计时 / 正式开始 |
| S→C | `world:snapshot` `{players, g}` | 20Hz 快照（玩家 + 游戏动态状态） |
| S→C | `round:end` / `game:over` / `chat:message` | 单场结算 / 最终排名 / 聊天 |

## 如何新增一个迷你游戏

1. 在 `server/mini-games/` 新建文件，继承 `BaseGame`，按需实现：
   - `init()`：布点、重置玩家、构建静态数据
   - `start()`：倒计时结束、对局正式开始
   - `update(dt)`：每帧游戏逻辑（击杀、实体、计时）
   - `onAction(p, {aim})`：玩家的点击/F 键动作
   - `onPlayerLeft(id)`：玩家中途掉线
   - `isOver()`：本场何时结束
   - `getResults()`：按名次排序返回 `[{id, detail}]`
   - `serializeStatic()`：一次性静态数据（随 `game:state` 下发）
   - `state()`：每帧动态数据（随 `world:snapshot.g` 下发）
   - 静态属性：`id` / `duration`（秒）/ `bump`（玩家互推）/ `movement`（`standard` 或 `custom` 自定义移动）
2. 在 `server/mini-games/index.js` 的 `GAMES` 里注册，转盘与回合流程自动生效。
3. 在 `client/js/games/` 新建同名视觉模块（导出 `build(scene, meta)`、
   `apply(scene, g, dt)`、`reset()`），并在 `client/js/games/index.js` 注册。

## 测试

```bash
npm test                # 语法检查 + 8 个游戏的无头全流程模拟 + 双机器人集成冒烟
npm run check           # 仅语法检查
node test/simulate.js   # 仅游戏逻辑模拟
node test/smoke.js      # 仅集成冒烟（会自动启动/关闭真实服务器）
```

## 路线图

- [ ] 游戏内快捷喊话、表情动作
- [ ] 断线重连、观战自由镜头
- [ ] 房间自定义（禁用指定游戏、回合数、时长）
- [ ] 更多迷你游戏（按上面的指南 1 个文件即可接入）
