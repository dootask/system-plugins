---
id: meeting-room-ai-chat-workflow.howto
title: 直接对话让 AI 助手转写并整理会议纪要
type: howto
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 怎么直接让 AI 助手整理会议纪要
  - 可以直接在对话框里让 AI 转写会议录音吗
  - AI 助手怎么调用会议室纪要指令
  - 让 AI 帮我把今天的会议纪要发给参会人
  - meeting-room 的纪要 OpenAPI 指令怎么配合用
related_tools: []
related_pages: [application]
prerequisites:
  - DooTask 主程序版本 >= 1.12.0，且已安装 meeting-room 0.1.0 与 AI 助手插件
  - 若需语音转写，管理员须已在 AI 中心配置语音转文字模型
negative:
  - 超长会议音频无法在 25 秒同步等待窗口内完成全部转写，AI 会收到 transcribing 状态并需稍后再查
  - AI 助手仅以当前登录用户的应用令牌调用接口，无法越权访问他人私密会议内容
  - 未定位到明确预约 ID 前不会盲目覆盖其他会议的纪要
last_verified: "0.1.0"
---

# 直接对话让 AI 助手转写并整理会议纪要

## 对话示例
无需打开插件页面，直接在 DooTask AI 助手对话框用自然语言下达需求：
- 「帮我把今天下午『产品需求评审』的录音转写并整理成纪要，写回预约详情」
- 「看看 42 号会议的转写文稿，总结拍板结论和各自负责的待办」
- 「把刚整理好的会议纪要通过机器人发给参会人，顺便抄送王经理」

## AI 助手闭环调用链（OpenAPI）
`meeting-room` 共提供 14 个 OpenAPI 指令，纪要闭环按以下顺序编排：
1. **定位预约**：未给预约 ID 时，先调 `list-bookings`（如 `mine=1` + `date`）查到目标预约 `id`
2. **读取上下文（必调）**：调 `get-meeting-transcript` 获取预约、房间、录音列表、`transcriptText`、`notes`、`summary` 及 `transcriptionStatus`
3. **触发转写（按需）**：存在未转写或失败录音时，调 `transcribe-recording`（推荐传 `waitSeconds: 20`）；短音频直接同步返回文稿，超长音频立即返回 `transcribing` 由后台继续切片转写，稍后再调 `get-meeting-transcript` 读取
4. **回写纪要**：整理完成后调 `save-meeting-summary` 写入 `summaryMarkdown`、`decisions`、`openQuestions` 与 `actionItems`
5. **分享纪要（可选）**：需分发时调 `share-meeting-summary` 经「会议室」机器人推送卡片给参会人及抄送人

## 不支持
- 单次同步等待转写最多 25 秒，超长音频需等待后台完成后再查文稿
- 无法越权读取当前用户无权访问的私密会议上下文

## 相关
- 一键生成 AI 纪要与分享：[[meeting-room-ai-minutes.howto]]
- 会议录音后台语音转写：[[meeting-room-transcribe.howto]]
- 转写失败排查：[[meeting-room-transcription-failed.faq]]
