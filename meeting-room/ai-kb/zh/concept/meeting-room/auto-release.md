---
id: meeting-room-auto-release.concept
title: 防占坑自动释放与预约状态说明
type: concept
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 防占坑是什么意思
  - 会议室没签到会被取消吗
  - 预约自动释放规则
  - 会议室预约有哪些状态
  - 超时未签到怎么处理
related_tools: []
related_pages: [application]
prerequisites:
  - 应用市场已安装 meeting-room 插件
negative:
  - 防占坑自动释放默认关闭，未由管理员开启时不会自动释放任何预约
  - 预约一旦被自动释放或取消，不能一键恢复，需重新预订空闲时段
last_verified: "0.1.0"
---

# 防占坑自动释放与预约状态说明

## 定义
防占坑（超时未签到自动释放）用于减少订了会议室却无人使用的「幽灵会议」。开启后，预约到达开始时间并在设定分钟数内无人签到时，系统会自动释放房间，让其他同事可以预订。

## 核心规则
- **默认状态**：默认关闭（`auto_release_enabled = false`），需由会议室管理员在全局规则中手动开启
- **超时阈值**：管理员可配置超时分钟数，默认 15 分钟
- **扫描机制**：后端定时任务每分钟扫描一次已到点且未签到的预约，达到超时阈值后立即释放
- **签到途径**：发起人、受邀参会人或管理员可在应用内预约详情页、AI 助手或门口平板屏点击「签到」；完成签到后不再触发自动释放

## 预约的四种状态
- **confirmed（已确认）**：正常生效中的预约，会占用房间时段
- **ended_early（已提前结束）**：进行中被发起人、管理员或门口屏提前结束，结束时间收缩为当前时刻并立刻释放剩余时段
- **cancelled（已取消）**：被发起人或管理员主动取消
- **auto_released（已自动释放）**：开启防占坑后因超时未签到被系统自动释放

## 不支持
- 防占坑自动释放默认关闭，未开启时不会因未签到自动取消预约
- 已自动释放、已提前结束或已取消的预约无法直接恢复，只能重新预订

## 相关
- 如何签到与提前结束：[[meeting-room-end-early-checkin.howto]]
- 管理员开启防占坑规则：[[meeting-room-admin-manage.howto]]
- 门口平板屏签到说明：[[meeting-room-door-display.howto]]
