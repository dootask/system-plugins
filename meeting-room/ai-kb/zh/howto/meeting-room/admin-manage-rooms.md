---
id: meeting-room-admin-manage.howto
title: 管理员管理会议室与全局规则
type: howto
feature: meeting-room
scope: admin
locale: zh
aliases:
  - 怎么添加或删除会议室
  - 会议室怎么停用维护
  - 怎么开启会议室防占坑自动释放
  - 怎么设置单次最长预订时间和提前天数
  - 管理员怎么改会议室名称容量和设备标签
related_tools: []
related_pages: [application]
prerequisites:
  - 应用市场已安装 meeting-room 插件
  - 当前用户为会议室管理员（位于 MEETING_ROOM_ADMIN_USER_IDS 名单中，或名单留空时为 DooTask 系统管理员）
negative:
  - 存在未来已确认（confirmed）预约的会议室不可直接删除，需先处理预约或改为维护停用
  - 管理员名单本身不在页面内修改，需在应用市场安装配置修改 MEETING_ROOM_ADMIN_USER_IDS 并重启应用
last_verified: "0.1.0"
---

# 管理员管理会议室与全局规则

## 入口
- 桌面端 / 移动端进入「会议室」→ 点击「会议室管理 / 设置」入口打开管理员管理抽屉（仅管理员可见）

## 管理会议室
1. **新增会议室**：填写名称（如「竹林 · 301」）、楼层/位置（如「3F」）、容纳人数、设备标签（如投屏、白板、视频会议）、简介与注意事项、每日开放时段（默认 `08:00`–`20:00`）、排序权重，可选通过原生选图（`selectImage`）上传实景图；创建后系统自动生成 32 位随机门口屏令牌
2. **编辑与启停**：随时修改上述属性；需要检修或暂不外借时，将启用开关设为「维护停用」，停用房间不对普通用户开放预订
3. **重置门口屏令牌**：当某房间门口屏链接泄露时，可触发重新生成 `display_token`，旧链接立即失效
4. **删除会议室**：仅当该房间不存在未来有效（`confirmed`）预约时允许删除；若存在未来预约系统返回 409 拒绝删除

## 配置全局预订规则
在管理员设置中可调整以下全局规则并立即生效：
- **防占坑自动释放开关（`auto_release_enabled`）**：默认关闭
- **未签到超时分钟数（`auto_release_minutes`）**：默认 `15` 分钟
- **单次最大预订时长（`max_duration_minutes`）**：默认 `240` 分钟（4 小时）
- **最长可提前预订天数（`max_advance_days`）**：默认 `30` 天

## 不支持
- 存在未来 `confirmed` 预约的会议室不能直接删除，请先取消/转移预约或改为维护停用
- 管理员名单无法在应用页面内增删，必须在应用配置修改 `MEETING_ROOM_ADMIN_USER_IDS` 后重启应用

## 相关
- 门口平板屏配置步骤：[[meeting-room-door-display.howto]]
- 删不掉会议室或看不到管理入口：[[meeting-room-admin-troubleshoot.faq]]
- 防占坑自动释放规则：[[meeting-room-auto-release.concept]]
