---
id: meeting-room-plugin.concept
title: 会议室插件元信息与配置项
type: concept
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 会议室是独立插件吗
  - meeting-room 插件配置项
  - 会议室数据存在哪里
  - 安装会议室插件需要什么版本
  - 会议室通知机器人怎么来的
  - 会议室语音转写需要单独配 API Key 吗
related_tools: []
related_pages: [application]
prerequisites:
  - DooTask 主程序版本 >= 1.12.0
negative:
  - 会议室预订是独立官方插件，未安装时主程序不内置该功能
  - 插件数据与音频独立存储在容器数据卷中，主程序业务表无法直接 SQL 查询
  - 示例会议室配置仅首次空库启动生效，后续修改不会清空或重建已有房间
last_verified: "0.1.0"
---

# 会议室插件元信息与配置项

## 定义
会议室（appid `meeting-room`）是 DooTask 官方独立系统插件，以单容器镜像 `dootask/meeting-room` 挂载于 `/apps/meeting-room/`。要求主程序 `>= 1.12.0`，以支持应用窗口、应用令牌及插件语音转写能力。

## 关键属性
- **数据与音频存储**：容器内独立 SQLite（`/app/data/meeting-room.db`，WAL）与数据卷音频目录；内置精简 `ffmpeg` 负责合并录音分片与切割长音频
- **双令牌权限**：常规接口凭用户应用令牌（`dta_`）反查身份；后台转写 Worker 凭 `APP_SECRET` 与 `DOOTASK_APP_ID` 换取 `dts_` 服务令牌（`service_permissions` 含 `apps/ai/capabilities`、`apps/ai/transcribe`），复用主程序 AI 语音模型，无需单独配密钥
- **机器人与 AI**：自动维护「会议室」机器人推送预约、提醒与纪要卡片；内置 14 个 OpenAPI 指令与 `ai-kb` 知识库

## 安装配置项
- **`MEETING_ROOM_ADMIN_USER_IDS`（管理员）**：指定管理员用户；留空时由 DooTask 系统管理员担任；修改后需重启生效
- **`MEETING_ROOM_SKIP_SEED`（示例会议室）**：仅首次空库启动生效，默认 `false`（创建示例会议室）

## 不支持
- 未安装 `meeting-room` 插件时主程序不内置该功能
- 插件数据与主程序隔离，不支持在主程序库直接 SQL 查询
- `MEETING_ROOM_SKIP_SEED` 已有房间后再改不会重置数据

## 相关
- 会议室预订是什么：[[meeting-room-overview.concept]]
- 入口在哪：[[meeting-room-entry.menu-map]]
- 后台语音转写：[[meeting-room-transcribe.howto]]
- 管理入口排查：[[meeting-room-admin-troubleshoot.faq]]
