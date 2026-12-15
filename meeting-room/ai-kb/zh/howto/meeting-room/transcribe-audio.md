---
id: meeting-room-transcribe.howto
title: 会议录音后台语音转写
type: howto
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 会议录音怎么转成文字
  - 怎么开启会议语音转写
  - 长会议录音转写需要一直开着网页吗
  - 会议室语音转写失败怎么重试
  - 语音转写用哪个模型要单独配置吗
related_tools: []
related_pages: [application]
prerequisites:
  - DooTask 主程序版本 >= 1.12.0，且已安装 meeting-room 0.1.0 或以上版本
  - 系统已安装「AI 助手」插件且管理员已在 AI 中心配置语音转文字模型（voice）
negative:
  - 管理员未在主程序 AI 中心配置语音转文字模型时无法执行转写
  - 正在录制中（recording）尚未结束的音频不可提前触发转写
  - 语音转写结果保存在预约上下文中，不会覆盖用户的手写会议笔记
last_verified: "0.1.0"
---

# 会议录音后台语音转写

## 入口
- **应用内触发**：打开预约详情 →「会议录音与纪要」区 → 在已完成录制或上传的音频旁点击「语音转写」（失败记录可点「重试转写」）
- **AI 助手触发**：在对话框要求 AI 转写指定会议录音，由 AI 调用 `transcribe-recording` 指令

## 后台切片异步转写机制
1. **复用主程序语音模型**：插件声明 `apps/ai/capabilities` 与 `apps/ai/transcribe` 权限，后台 Worker 通过 `dts_` 服务令牌调用主程序 AI 语音模型，自动计入主程序 AI 用量，无需插件另配 API Key
2. **长音频自动切片**：主程序单次音频上限 25MB；遇到长会议录音时，容器内置 `ffmpeg` 自动按大小与时长切片、逐段转写并按时间拼接为完整 `transcriptText`
3. **关闭页面不中断**：转写在服务端后台异步执行，提交后可关闭页面；界面展示各条录音与整场转写状态（`pending` / `transcribing` / `completed` / `partial` / `failed`）
4. **语种提示与单条重试**：可指定语种（如 `zh`、`en`）提升准确率；单条失败可单独重试，不影响其余成功录音

## 不支持
- 主程序未安装 AI 助手或未配置语音转文字模型时不支持转写
- 尚未停止录音的录制中音频不能直接转写
- 转写不会覆盖参会人手写的会议笔记

## 相关
- 网页录音与上传：[[meeting-room-recording-upload.howto]]
- 转写失败排查：[[meeting-room-transcription-failed.faq]]
- 一键生成 AI 纪要：[[meeting-room-ai-minutes.howto]]
- 对话让 AI 转写整理：[[meeting-room-ai-chat-workflow.howto]]
