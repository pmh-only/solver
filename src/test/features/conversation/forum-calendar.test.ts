import { join } from 'node:path'
import { ChannelType, type AnyThreadChannel } from 'discord.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createForumCalendarHandlers,
  forumPostDate,
  loadForumCalendarLink
} from '../../../features/conversation/forum-calendar.js'
import { manageCommunitySettings } from '../../../features/community/settings.js'
import {
  clearStoredValues,
  isInternalStoredKey,
  setStoredValue
} from '../../../shared/storage/kv-store.js'
import { isolateStoredValues } from '../../support/kv-store.js'
import { clearRuntimeIssuesForTests, runtimeIssueSummary } from '../../../shared/runtime/health.js'

const GUILD = '333333333333333333'
const ROLE = '444444444444444444'
const FORUM = '777777777777777777'
const THREAD = '888888888888888888'
const created = new Date('2026-12-07T12:00:00Z')
const createEvent = vi.fn()
const deleteEvent = vi.fn()
const makeCalendar = vi.fn(async () => ({
  createForumEvent: createEvent,
  deleteForumEvent: deleteEvent
}))

function thread(overrides: Record<string, unknown> = {}) {
  return {
    id: THREAD,
    guildId: GUILD,
    parentId: FORUM,
    parent: { type: ChannelType.GuildForum },
    name: '경북소프트웨어마이스터고등학교 방문',
    createdAt: created,
    fetchStarterMessage: vi.fn().mockResolvedValue({
      content: '방문 일정: 12/21',
      author: { bot: false },
      webhookId: null
    }),
    send: vi.fn().mockResolvedValue(undefined),
    ...overrides
  } as unknown as AnyThreadChannel
}
function configure(forumChannelId: string | null = FORUM) {
  manageCommunitySettings({
    action: 'update',
    settings: {
      roleChat: {
        roleId: ROLE,
        calendar: { accountId: 'work', calendarId: 'primary', forumChannelId }
      }
    }
  })
}

beforeEach(() => {
  isolateStoredValues(join(process.cwd(), '.tmp', 'forum-calendar.test.sqlite'))
  clearStoredValues()
  configure()
  vi.stubEnv('AGENT_TZ', 'Asia/Seoul')
  makeCalendar.mockClear()
  createEvent.mockReset().mockResolvedValue({ id: `forum${THREAD}` })
  deleteEvent.mockReset().mockResolvedValue(undefined)
  clearRuntimeIssuesForTests()
})
afterEach(() => {
  clearStoredValues()
  clearRuntimeIssuesForTests()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('forum post calendar', () => {
  it('extracts a single valid upcoming date from title and starter without guessing', () => {
    expect(forumPostDate('학교 방문', '12/21', created)).toBe('2026-12-21')
    expect(forumPostDate('2026년 12월 21일 방문', '12/21', created)).toBe('2026-12-21')
    expect(forumPostDate('학교 방문', '2027-01-10', created)).toBe('2027-01-10')
    expect(forumPostDate('학교 방문', '날짜 미정', created)).toBeUndefined()
    expect(forumPostDate('12/21', '12/22로 변경', created)).toBeUndefined()
    expect(forumPostDate('학교 방문', '2026-02-30', created)).toBeUndefined()
    expect(forumPostDate('학교 방문', '2026-11-15', created)).toBeUndefined()
  })

  it('creates an all-day event tied only to the new post and announces @calc refresh', async () => {
    const post = thread()
    const handlers = createForumCalendarHandlers(makeCalendar as never)
    await handlers.create(post, true)
    expect(makeCalendar).toHaveBeenCalledExactlyOnceWith(
      'work',
      'primary',
      true,
      expect.any(AbortSignal)
    )
    expect(createEvent).toHaveBeenCalledExactlyOnceWith({
      id: `forum${THREAD}`,
      summary: '경북소프트웨어마이스터고등학교 방문',
      start: { date: '2026-12-21' },
      end: { date: '2026-12-22' },
      description: `Discord forum post: https://discord.com/channels/${GUILD}/${THREAD}`
    })
    expect(loadForumCalendarLink(THREAD)).toMatchObject({
      eventId: `forum${THREAD}`,
      status: 'active',
      date: '2026-12-21'
    })
    expect(isInternalStoredKey(`community:forum-calendar:${THREAD}`)).toBe(true)
    expect(post.send).toHaveBeenCalledWith({
      content: expect.stringContaining('@calc'),
      allowedMentions: { parse: [] }
    })
    await handlers.create(post, true)
    await handlers.create(post, false)
    expect(createEvent).toHaveBeenCalledOnce()
  })

  it('skips creation without an unambiguous date and gives a useful notice', async () => {
    const post = thread({
      fetchStarterMessage: vi.fn().mockResolvedValue({
        content: '12/21 아니면 12/22',
        author: { bot: false },
        webhookId: null
      })
    })
    await createForumCalendarHandlers(makeCalendar as never).create(post, true)
    expect(makeCalendar).not.toHaveBeenCalled()
    expect(loadForumCalendarLink(THREAD)).toBeUndefined()
    expect(post.send).toHaveBeenCalledWith({
      content: expect.stringContaining('날짜를 적은 뒤 @calc'),
      allowedMentions: { parse: [] }
    })
  })

  it('leaves undated posts without an event and ignores forums until configured', async () => {
    const post = thread({
      fetchStarterMessage: vi.fn().mockResolvedValue({
        content: '날짜는 아직 미정',
        author: { bot: false },
        webhookId: null
      })
    })
    const handlers = createForumCalendarHandlers(makeCalendar as never)
    await handlers.create(post, true)
    expect(post.send).toHaveBeenCalledWith({
      content: expect.stringContaining('@calc'),
      allowedMentions: { parse: [] }
    })
    expect(loadForumCalendarLink(THREAD)).toBeUndefined()
    configure(null)
    await handlers.create(thread(), true)
    expect(makeCalendar).not.toHaveBeenCalled()
  })

  it('deletes only the stored event when the forum post is removed, even if settings changed', async () => {
    const handlers = createForumCalendarHandlers(makeCalendar as never)
    const post = thread()
    await handlers.create(post, true)
    configure(null)
    await handlers.remove(post)
    expect(deleteEvent).toHaveBeenCalledExactlyOnceWith(`forum${THREAD}`)
    expect(loadForumCalendarLink(THREAD)).toBeUndefined()
    await handlers.remove(post)
    expect(deleteEvent).toHaveBeenCalledOnce()
  })

  it('ignores other forums, stale guilds and corrupt link data', async () => {
    const handlers = createForumCalendarHandlers(makeCalendar as never)
    await handlers.create(thread({ parentId: '999999999999999999' }), true)
    await handlers.create(thread({ parent: { type: ChannelType.GuildText } }), true)
    expect(makeCalendar).not.toHaveBeenCalled()
    setStoredValue(`community:forum-calendar:${THREAD}`, 'not json')
    await handlers.remove(thread())
    expect(deleteEvent).not.toHaveBeenCalled()
    expect(makeCalendar).not.toHaveBeenCalled()
  })

  it('retains the deterministic link after uncertain creation for later cleanup', async () => {
    createEvent.mockRejectedValueOnce(new Error('secret-token'))
    const handlers = createForumCalendarHandlers(makeCalendar as never)
    const post = thread()
    await handlers.create(post, true)
    expect(loadForumCalendarLink(THREAD)?.status).toBe('pending')
    expect(JSON.stringify(vi.mocked(post.send).mock.calls)).not.toContain('secret-token')
    await handlers.create(post, true)
    expect(createEvent).toHaveBeenCalledOnce()
    await handlers.remove(post)
    expect(deleteEvent).toHaveBeenCalledWith(`forum${THREAD}`)
    expect(loadForumCalendarLink(THREAD)).toBeUndefined()
  })

  it('waits for an in-flight creation before deleting its linked event', async () => {
    let finish!: (value: unknown) => void
    createEvent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const handlers = createForumCalendarHandlers(makeCalendar as never)
    const post = thread()
    const creating = handlers.create(post, true)
    await vi.waitFor(() => expect(createEvent).toHaveBeenCalledOnce())
    const deleting = handlers.remove(post)
    finish({ id: `forum${THREAD}` })
    await Promise.all([creating, deleting])
    expect(deleteEvent).toHaveBeenCalledOnce()
    expect(loadForumCalendarLink(THREAD)).toBeUndefined()
  })

  it('keeps the link for a safe retry when Google fails to delete the event', async () => {
    const handlers = createForumCalendarHandlers(makeCalendar as never)
    const post = thread()
    await handlers.create(post, true)
    deleteEvent.mockRejectedValueOnce(new Error('private-provider-detail'))
    await handlers.remove(post)
    expect(loadForumCalendarLink(THREAD)?.eventId).toBe(`forum${THREAD}`)
    expect(runtimeIssueSummary()).toContain('forum-calendar-delete')
    expect(runtimeIssueSummary()).not.toContain('private-provider-detail')
    await handlers.remove(post)
    expect(loadForumCalendarLink(THREAD)).toBeUndefined()
  })
})
