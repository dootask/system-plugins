---
id: meeting-room-overview.concept
title: 会议室是什么
type: concept
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 会议室预订是干什么的
  - meeting-room 插件有什么功能
  - 怎么用会议室管理
  - 会议室插件介绍
  - 能订会议室吗
  - 会议室插件能录音和生成会议纪要吗
related_tools: []
related_pages: [application]
prerequisites:
  - 应用市场已安装 meeting-room 插件
negative:
  - 不支持会议室付费计费或需审批通过才生效的审批流拦截
  - 未配置主程序 AI 语音转文字模型时无法执行语音转写，但仍可录音、上传音频与手写笔记
  - 未安装 meeting-room 插件时无法使用会议室预订功能
last_verified: "0.1.0"
---

# 会议室是什么

## 定义
会议室（`meeting-room`）是 DooTask 官方提供的极简会议室预订与会议纪要应用，覆盖会前查房订房、会中防占坑与录音、会后后台语音转写及 AI 结构化纪要闭环。安装后在「应用」出现入口，免二次登录直接使用。

## 核心能力
- **双端视图**：桌面端展示 08:00–20:00 横向时间轴，点击空白时段直接预订；移动端（`< 768px`）切换为房间卡片与迷你时间条
- **极简预订**：默认仅填主题、房间/时间与参会人；议程、重复、私密、提醒与视频会议折叠在「更多选项」
- **防冲突与防占坑**：数据库事务防并发撞单，支持提前结束释放房间，管理员可选开启超时未签到自动释放
- **门口平板屏**：每个房间拥有免登录挂墙屏链接，支持查看状态、临门快订、签到与提前结束
- **录音、转写与 AI 纪要**：支持网页边录边存、上传音频回放与手写笔记；后台 ffmpeg 切片并复用主程序语音模型异步转写，一键唤起 AI 生成结构化纪要回写，行动项一键转任务并经机器人分享
- **AI 对话集成**：内置 14 个 OpenAPI 指令，可直接对话查空房、订房、转写与整理纪要

## 不支持
- 不支持会议室付费计费或审批流拦截
- 未配置主程序语音模型时无法执行自动转写（仍可录音与手写记录）
- 未安装 `meeting-room` 插件时无法使用本功能

## 相关
- 入口在哪：[[meeting-room-entry.menu-map]]
- 预订会议室：[[meeting-room-book.howto]]
- 录音与上传：[[meeting-room-recording-upload.howto]]
- 后台语音转写：[[meeting-room-transcribe.howto]]
- AI 纪要与分享：[[meeting-room-ai-minutes.howto]]
