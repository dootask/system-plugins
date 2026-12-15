---
id: meeting-room-transcription-failed.faq
title: 为什么会议录音无法转写或转写失败
type: faq
feature: meeting-room
scope: end-user
locale: zh
aliases:
  - 会议录音点不了语音转写怎么办
  - 为什么会议语音转写提示失败
  - 提示未配置语音转文字模型怎么解决
  - 会议音频上传失败或提示文件太大
  - 长会议录音一直在转写中怎么还没好
related_tools: []
related_pages: [application]
prerequisites:
  - 应用市场已安装 meeting-room 0.1.0 或以上版本
negative:
  - 未安装 AI 助手或未在 AI 中心配置语音转文字模型时，插件无法自行完成转写
  - 单次上传超过 256MB 的音频文件或不受支持的非音频文件会被拒绝
  - 处于录制中（recording）尚未结束的音频不可提前触发转写
last_verified: "0.1.0"
---

# 为什么会议录音无法转写或转写失败

## 问题
点击「语音转写」或通过 AI 助手调用 `transcribe-recording` 时，提示未配置语音模型、上传失败，或状态变为 `failed` / 长时间停留在 `transcribing`。

## 常见原因
1. **未配置语音转文字模型**：插件复用主程序 AI 助手的 `voice` 后台模型，主程序版本低于 `1.12.0`、未安装 AI 助手或管理员未在 AI 中心配置语音模型都会导致失败
2. **录音尚未结束**：处于 `recording` 状态的网页录音分片未合并，不可提前转写
3. **文件超限或格式损坏**：Nginx 限制单文件最大 `256MB`，超限或非音频文件会导致上传或 ffmpeg 切片失败
4. **长音频后台切片处理中**：超长音频会由 ffmpeg 切片逐段转写，AI 同步等待最多 25 秒即先返回 `transcribing`，后台仍在继续执行
5. **私密会议无权限**：非发起人、非参会人且非管理员访问会返回 403

## 解决
1. 联系管理员确认主程序 `>= 1.12.0`、已安装 AI 助手并配置 `voice` 模型，且已授予插件 `apps/ai/capabilities`、`apps/ai/transcribe` 权限及后台服务权限
2. 确认网页录音已点「结束录音」并可正常回放；超过 256MB 的本地音频请压缩或拆分后上传
3. 单条 `failed` 记录可直接点击「重试转写」；`transcribing` 状态等待数分钟后刷新或再次向 AI 查询进度

## 不支持
- 不支持未配置主程序语音模型时的本地离线转写
- 不支持上传超过 256MB 的单个音频文件

## 相关
- 后台语音转写：[[meeting-room-transcribe.howto]]
- 网页录音与上传：[[meeting-room-recording-upload.howto]]
- 私密与权限说明：[[meeting-room-privacy-permissions.concept]]
