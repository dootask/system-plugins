---
id: meeting-room-admin-troubleshoot.faq
title: 为什么看不到管理入口或删不掉会议室
type: faq
feature: meeting-room
scope: admin
locale: zh
aliases:
  - 找不到会议室管理按钮
  - 为什么我不是会议室管理员
  - 删除会议室报错 409 怎么办
  - 删不掉会议室提示有预约
  - 改了管理员名单怎么没生效
related_tools: []
related_pages: [application]
prerequisites:
  - 应用市场已安装 meeting-room 插件
negative:
  - 修改 MEETING_ROOM_ADMIN_USER_IDS 后不会热生效，必须重启 meeting-room 应用容器
  - 存在未来已确认（confirmed）预约的会议室不可强制删除
last_verified: "0.1.0"
---

# 为什么看不到管理入口或删不掉会议室

## 问题
打开「会议室」后看不到「会议室管理 / 设置」入口，或者在管理员抽屉点击删除某个会议室时提示失败（409）。

## 看不到管理入口的原因与解决
1. **配置了管理员名单但你不在其中**：应用配置参数 `MEETING_ROOM_ADMIN_USER_IDS` 一旦填入了用户，只有名单内成员拥有管理员权限；请确认名单是否包含自己
2. **名单留空但你不是系统管理员**：当 `MEETING_ROOM_ADMIN_USER_IDS` 留空时，权限自动回退给 DooTask 系统管理员，普通成员看不到管理入口
3. **修改名单后未重启应用**：在应用市场调整 `MEETING_ROOM_ADMIN_USER_IDS` 后，必须重启 `meeting-room` 应用容器才会读取新环境变量

## 删不掉会议室的原因与解决
1. **存在未来有效预约**：为了避免已有会议凭空丢失，服务端在删除会议室前会检查是否存在未来的 `confirmed` 预约，若存在则返回 409 拒绝删除
2. **处理办法**：先在时间轴找到该房间的未来预约并取消或改订到其他房间，再执行删除；如果只是临时检修或不想丢失历史排期，建议直接将会议室切换为「维护停用」

## 不支持
- 更改 `MEETING_ROOM_ADMIN_USER_IDS` 后不支持免重启立即生效
- 不支持带未来有效预约的会议室强制级联删除

## 相关
- 管理员管理会议室与规则：[[meeting-room-admin-manage.howto]]
- 插件元信息与配置项：[[meeting-room-plugin.concept]]
- 入口定位说明：[[meeting-room-entry.menu-map]]
