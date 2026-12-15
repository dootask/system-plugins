import { defineTask } from 'nitro/task'
import { runBookingScheduler } from '#/lib/scheduler'

// 每分钟由 Nitro scheduledTasks 触发，扫描会前提醒、防占坑自动释放及遗留/卡住录音转写自愈。
export default defineTask({
  meta: {
    name: 'meeting-room:booking-scheduler',
    description: '扫描会议室预约会前提醒、防占坑自动释放与录音转写自愈',
  },
  async run() {
    const result = await runBookingScheduler()
    if (
      result.reminded > 0 ||
      result.autoReleased > 0 ||
      result.recoveredTranscriptions > 0
    ) {
      console.log('[meeting-room] booking-scheduler:', JSON.stringify(result))
    }
    return { result }
  },
})
