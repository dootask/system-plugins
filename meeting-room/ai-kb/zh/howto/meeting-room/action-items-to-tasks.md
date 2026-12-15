---
id: meeting-room-action-items-tasks.howto
title: 将会议纪要行动项一键转为任务
type: howto
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 会议纪要里的待办怎么转成任务
  - 怎么把会议行动项一键建任务
  - 会议室纪要行动项能同步到 DooTask 任务吗
  - 行动项转任务会自动指定负责人和截止时间吗
related_tools: []
related_pages: [application]
prerequisites:
  - 应用市场已安装 meeting-room 0.1.0 或以上版本
  - 目标预约已存在包含行动项（actionItems）的结构化会议纪要
negative:
  - 仅结构化行动项列表中的条目支持一键转任务，纯 Markdown 正文里的普通无序列表需先整理为行动项
  - 已成功转为 DooTask 任务的行动项会记录关联 taskId，重复点击不会无序重复建单
  - 若行动项未匹配到明确负责人 ownerId，转任务前需在创建界面中手动确认负责人或所属项目
last_verified: "0.1.0"
---

# 将会议纪要行动项一键转为任务

## 入口
- **桌面端 / 移动端**：进入「会议室」→ 打开已生成会议纪要的预约详情 → 在「会议纪要」区域的「行动项（Action Items）」列表中操作

## 操作步骤
1. 查看 AI 助手回写或手动整理好的行动项列表，每条行动项展示任务标题（`title`）、负责人姓名（`ownerName` / `ownerId`）以及建议截止日期（`dueDate`）
2. 点击单条行动项右侧的「转为任务」按钮，系统会自动带入行动项标题、对应负责人与截止日期，唤起或提交 DooTask 任务创建
3. 任务创建成功后，该行动项会回绑对应的 DooTask 任务标识（`taskId`）并显示已转任务状态，方便参会人直接追踪后续执行进度
4. 若某条行动项在 AI 提取时仅识别了负责人姓名而缺少 `ownerId`，可在转任务时补充选择对应 DooTask 成员并指定所属项目

## 为什么推荐配合 AI 纪要使用
- 通过 `save-meeting-summary` 回写的行动项会尽量结合预约参会人名单（`attendeeIds` / `attendeeNames`）自动对齐 `ownerId`，减少手工挑选成员的时间
- 会议结束即可在几秒内完成「录音 → 转写 → 纪要 → 任务派发 → 机器人同步」闭环，避免口头承诺遗漏

## 不支持
- 不支持把普通 Markdown 段落里的未结构化文本直接一键批量转任务，需保存在 `actionItems` 数组中
- 不支持已关联 `taskId` 的行动项自动反向同步修改 DooTask 任务详情（后续进度以 DooTask 任务本身为准）

## 相关
- 一键生成 AI 会议纪要与分享：[[meeting-room-ai-minutes.howto]]
- 直接对话让 AI 转写并整理会议：[[meeting-room-ai-chat-workflow.howto]]
- 会议室预订入口在哪：[[meeting-room-entry.menu-map]]
