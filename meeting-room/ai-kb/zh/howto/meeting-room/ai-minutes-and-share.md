---
id: meeting-room-ai-minutes.howto
title: 一键生成 AI 结构化会议纪要与机器人分享
type: howto
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 怎么用 AI 生成会议纪要
  - 会议纪要怎么自动回写到预约详情
  - 怎么把会议纪要发给参会人
  - 会议室怎么一键唤起 AI 助手写纪要
  - 会议纪要包含哪些结构化内容
related_tools: []
related_pages: [application]
prerequisites:
  - 应用市场已安装 meeting-room 0.1.0 或以上版本及 DooTask AI 助手
  - 目标会议已有语音转写文稿、手写会议记录或议程信息
negative:
  - 尚未保存会议纪要前无法调用机器人分享功能，需先生成并回写纪要
  - 私密会议仅发起人、受邀参会人与会议室管理员可读取上下文、回写纪要或发起分享
  - 分享卡片仅定向发送给参会人及显式指定的抄送人，不支持无权限广播
last_verified: "0.1.0"
---

# 一键生成 AI 结构化会议纪要与机器人分享

## 入口
- **一键唤起 AI**：打开目标预约详情 →「会议录音与纪要」工作区 → 点击「AI 生成会议纪要」
- **机器人分享**：纪要回写保存后，在「会议纪要」卡片点击「分享给参会人」

## 一键生成并闭环回写步骤
1. 点击「AI 生成会议纪要」唤起主程序 AI 助手，自动携带当前预约 ID 与整理指令
2. AI 助手调用 `get-meeting-transcript` 读取完整上下文（预约信息、会议室、参会人、议程、合并转写文稿 `transcriptText` 与手写笔记 `notes`）；如有未转写录音则先调 `transcribe-recording` 补齐
3. AI 综合全部素材生成结构化纪要，并调用 `save-meeting-summary` 自动回写到预约详情：
   - **纪要正文（`summaryMarkdown`）**：按议题归纳的 Markdown 会议要点
   - **关键结论（`decisions`）**：会议明确拍板的决定列表
   - **待确认问题（`openQuestions`）**：尚未定论的遗留跟进项
   - **行动项（`actionItems`）**：含任务标题、负责人（姓名与 `ownerId`）及截止日期

## 通过「会议室」机器人分享
1. 核对纪要后点击「分享给参会人」（或让 AI 调用 `share-meeting-summary`）
2. 默认发送给发起人与全部受邀参会人（`includeAttendees: true`），可额外添加抄送人（`extraUserIds`）
3. 「会议室」机器人向每位接收人推送纪要通知卡片，点击直达该预约详情页

## 不支持
- 未保存纪要前不能发送分享卡片
- 非发起人、非参会人且非管理员的用户无法读取或分享私密会议纪要

## 相关
- 行动项一键转任务：[[meeting-room-action-items-tasks.howto]]
- 对话让 AI 转写整理：[[meeting-room-ai-chat-workflow.howto]]
- 后台语音转写：[[meeting-room-transcribe.howto]]
