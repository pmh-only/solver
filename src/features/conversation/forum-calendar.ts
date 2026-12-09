import { ChannelType, type AnyThreadChannel } from 'discord.js'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { getZonedDateParts } from '../../shared/time/timezone.js'
import { deleteStoredValue, getStoredValue, setStoredValue } from '../../shared/storage/kv-store.js'
import { clearRuntimeIssue, reportRuntimeIssue } from '../../shared/runtime/health.js'
import { loadCommunitySettings } from '../community/settings.js'
import { createRoleChatCalendar } from './calendar.js'

const PREFIX = 'community:forum-calendar:'
const SNOWFLAKE = /^\d{17,20}$/
const NO_MENTIONS = { parse: [] as const }
const datePattern =
  /(?<!\d)(?:(20\d{2})[./-]\s*|(20\d{2})년\s*)?(0?[1-9]|1[0-2])(?:[./-]|\s*월\s*)(0?[1-9]|[12]\d|3[01])(?:일)?(?!\d)/gu

const linkSchema = z.object({
  guildId: z.string().regex(SNOWFLAKE),
  forumId: z.string().regex(SNOWFLAKE),
  threadId: z.string().regex(SNOWFLAKE),
  eventId: z.string().regex(/^forum\d{17,20}$/),
  accountId: z.string().regex(/^[a-z0-9_-]{1,64}$/),
  calendarId: z.string().min(1).max(256),
  summary: z.string().min(1).max(200),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['pending', 'active'])
})

export type ForumCalendarLink = z.infer<typeof linkSchema>

export function loadForumCalendarLink(threadId: string): ForumCalendarLink | undefined {
  if (!SNOWFLAKE.test(threadId)) return undefined
  const stored = getStoredValue(`${PREFIX}${threadId}`)
  if (!stored) return undefined
  try {
    const parsed = linkSchema.parse(JSON.parse(stored))
    return parsed.threadId === threadId ? parsed : undefined
  } catch {
    reportRuntimeIssue('forum-calendar-state', new Error('Invalid forum calendar link'))
    return undefined
  }
}

export function saveForumCalendarLink(link: ForumCalendarLink): void {
  const parsed = linkSchema.parse(link)
  const existing = loadForumCalendarLink(parsed.threadId)
  if (
    existing &&
    (existing.eventId !== parsed.eventId ||
      existing.guildId !== parsed.guildId ||
      existing.forumId !== parsed.forumId ||
      existing.accountId !== parsed.accountId ||
      existing.calendarId !== parsed.calendarId)
  )
    throw new Error('Forum calendar link does not match the existing post')
  setStoredValue(`${PREFIX}${parsed.threadId}`, JSON.stringify(parsed))
}

export function removeForumCalendarLink(threadId: string, eventId: string): void {
  if (loadForumCalendarLink(threadId)?.eventId === eventId)
    deleteStoredValue(`${PREFIX}${threadId}`)
}

// Dates in a new post must be explicit and unambiguous. Times can be set later with @calc.
export function forumPostDate(
  title: string,
  content: string,
  now = new Date()
): string | undefined {
  const today = getZonedDateParts(now)
  const found = new Set<string>()
  for (const match of `${title.slice(0, 100)}\n${content.slice(0, 4000)}`.matchAll(datePattern)) {
    const month = Number(match[3])
    const day = Number(match[4])
    let year = match[1] || match[2] ? Number(match[1] ?? match[2]) : today.year
    if (
      !match[1] &&
      !match[2] &&
      (month < today.month || (month === today.month && day < today.day))
    )
      year++
    const date = new Date(Date.UTC(year, month - 1, day))
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() + 1 !== month ||
      date.getUTCDate() !== day ||
      date.getTime() < Date.UTC(today.year, today.month - 1, today.day)
    )
      return undefined
    found.add(date.toISOString().slice(0, 10))
    if (found.size > 1) return undefined
  }
  return [...found][0]
}

const dateOnlyPattern = new RegExp(`^(?:${datePattern.source})$`, 'u')

export function forumDateCorrection(content: string, now: Date): string | undefined {
  const text = content.trim()
  return dateOnlyPattern.test(text) ? forumPostDate('', text, now) : undefined
}

function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}

export function createForumCalendarHandlers(
  makeCalendar = createRoleChatCalendar,
  loadSettings = loadCommunitySettings
) {
  const inFlight = new Map<string, Promise<void>>()

  async function announce(thread: AnyThreadChannel, content: string): Promise<void> {
    try {
      await thread.send({ content, allowedMentions: NO_MENTIONS })
      clearRuntimeIssue('forum-calendar-notice')
    } catch {
      reportRuntimeIssue('forum-calendar-notice', new Error('Could not post forum calendar notice'))
    }
  }

  async function create(thread: AnyThreadChannel, newlyCreated: boolean): Promise<void> {
    if (!newlyCreated || !SNOWFLAKE.test(thread.id) || !thread.guildId) return
    let calendarSettings
    try {
      calendarSettings = loadSettings().roleChat?.calendar
    } catch {
      return
    }
    if (
      !calendarSettings?.forumChannelId ||
      thread.parentId !== calendarSettings.forumChannelId ||
      thread.parent?.type !== ChannelType.GuildForum
    )
      return
    if (inFlight.has(thread.id)) return inFlight.get(thread.id)
    const calendarRole = calendarSettings.roleId ? `<@&${calendarSettings.roleId}>` : '@calc'
    const work = (async () => {
      if (loadForumCalendarLink(thread.id)) return
      let starter
      for (let attempt = 0; attempt < 3 && !starter; attempt++) {
        if (attempt) await delay(attempt * 300)
        try {
          starter = await thread.fetchStarterMessage()
        } catch {
          // The starter message may arrive just after the thread-create gateway event.
        }
      }
      if (!starter) {
        reportRuntimeIssue('forum-calendar-create', new Error('Forum post starter unavailable'))
        await announce(
          thread,
          `첫 글을 읽을 수 없어 달력에 추가하지 못했어요. 글을 확인한 뒤 ${calendarRole}를 호출해 주세요.`
        )
        return
      }
      if (starter.author.bot || starter.webhookId) return
      const date = forumPostDate(thread.name, starter.content, thread.createdAt ?? new Date())
      if (!date) {
        await announce(
          thread,
          `글에서 일정 날짜를 확정할 수 없어 달력에는 추가하지 않았어요. 날짜를 적은 뒤 ${calendarRole}를 호출해 주세요.`
        )
        return
      }
      const summary = thread.name.trim().slice(0, 200)
      if (!summary) return
      const link: ForumCalendarLink = {
        guildId: thread.guildId,
        forumId: thread.parentId!,
        threadId: thread.id,
        eventId: `forum${thread.id}`,
        accountId: calendarSettings.accountId,
        calendarId: calendarSettings.calendarId,
        summary,
        date,
        status: 'pending'
      }
      saveForumCalendarLink(link)
      try {
        const calendar = await makeCalendar(
          link.accountId,
          link.calendarId,
          true,
          AbortSignal.timeout(25_000)
        )
        if (!calendar) throw new Error('Calendar unavailable')
        await calendar.createForumEvent({
          id: link.eventId,
          summary,
          start: { date },
          end: { date: nextDay(date) },
          description: `Discord forum post: https://discord.com/channels/${thread.guildId}/${thread.id}`
        })
        saveForumCalendarLink({ ...link, status: 'active' })
        clearRuntimeIssue('forum-calendar-create')
        await announce(
          thread,
          `${date} 종일 일정으로 달력에 추가했어요. 이 글에서 ${calendarRole}를 호출하면 일정을 갱신할 수 있어요.`
        )
      } catch {
        // Keep the deterministic event ID for deletion even if the create outcome is uncertain.
        reportRuntimeIssue(
          'forum-calendar-create',
          new Error('Forum calendar event creation failed')
        )
        await announce(
          thread,
          '달력 일정 생성 여부를 확인하지 못했어요. 중복 생성을 피하기 위해 자동으로 재시도하지 않습니다.'
        )
      }
    })()
    inFlight.set(thread.id, work)
    try {
      await work
    } finally {
      inFlight.delete(thread.id)
    }
  }

  async function remove(thread: AnyThreadChannel): Promise<void> {
    await inFlight.get(thread.id)
    const link = loadForumCalendarLink(thread.id)
    if (
      !link ||
      link.guildId !== thread.guildId ||
      (thread.parentId && link.forumId !== thread.parentId)
    )
      return
    try {
      const calendar = await makeCalendar(
        link.accountId,
        link.calendarId,
        true,
        AbortSignal.timeout(25_000)
      )
      if (!calendar) throw new Error('Calendar unavailable')
      await calendar.deleteForumEvent(link.eventId)
      removeForumCalendarLink(thread.id, link.eventId)
      clearRuntimeIssue('forum-calendar-delete')
    } catch {
      reportRuntimeIssue('forum-calendar-delete', new Error('Forum calendar event deletion failed'))
    }
  }

  return { create, remove }
}
