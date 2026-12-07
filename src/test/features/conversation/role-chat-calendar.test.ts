import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRoleChatCalendar,
  roleChatCalendarIntent
} from '../../../features/conversation/calendar.js'
import { clearRuntimeIssuesForTests, runtimeIssueSummary } from '../../../shared/runtime/health.js'

vi.mock('../../../integrations/google-calendar/auth.js', () => ({
  loadGoogleCalendarConfiguration: vi.fn(async () => ({
    tokenPath: '/test/tokens.json',
    credentialsPath: '/test/credentials.json'
  }))
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...original,
    readFile: vi.fn(async (path: string) =>
      path === '/test/tokens.json'
        ? JSON.stringify({ work: { refresh_token: 'secret-refresh' } })
        : JSON.stringify({ client_id: 'client-id', client_secret: 'secret-client' })
    )
  }
})

const fetchMock = vi.fn()
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const event = {
  id: 'event_1',
  summary: 'Team meeting',
  start: { dateTime: '2026-12-08T09:00:00Z' },
  end: { dateTime: '2026-12-08T10:00:00Z' }
}
const range = JSON.stringify({
  timeMin: '2026-12-08T00:00:00Z',
  timeMax: '2026-12-09T00:00:00Z'
})
const token = () => json({ access_token: 'secret-access' })
async function calendar(write = true, sync = false) {
  return (await createRoleChatCalendar('work', 'primary', write, new AbortController().signal, {
    requireListForCreate: sync
  }))!
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  clearRuntimeIssuesForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeIssuesForTests()
})

describe('public role-chat calendar', () => {
  it('recognizes only current calendar requests and defaults to read-only', async () => {
    expect(roleChatCalendarIntent('내일 일정 추가해줘')).toEqual({ read: true, write: true })
    expect(roleChatCalendarIntent('그 일정 지워줘')).toEqual({ read: true, write: true })
    expect(roleChatCalendarIntent('show calendar')).toEqual({ read: true, write: false })
    expect(roleChatCalendarIntent("what's my schedule?")).toEqual({ read: true, write: false })
    expect(roleChatCalendarIntent('hello')).toEqual({ read: false, write: false })
    expect((await calendar(false)).tools.map((tool) => tool.name)).toEqual(['role_calendar_list'])
  })

  it('lists bounded projected events using only the selected calendar and account', async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      json({
        items: [{ ...event, attendees: [{ email: 'PRIVATE' }], description: 'hello' }],
        nextPageToken: 'PRIVATE'
      })
    )
    const result = JSON.parse(await (await calendar()).execute('role_calendar_list', range))
    expect(result.events).toEqual([{ ...event, description: 'hello', location: '' }])
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    const [tokenUrl, tokenOptions] = fetchMock.mock.calls[0]!
    expect(tokenUrl).toBe('https://oauth2.googleapis.com/token')
    expect(tokenOptions.body.get('refresh_token')).toBe('secret-refresh')
    const [url, options] = fetchMock.mock.calls[1]!
    expect(new URL(url).pathname).toBe('/calendar/v3/calendars/primary/events')
    expect(new URL(url).searchParams.get('maxResults')).toBe('20')
    expect(options).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer secret-access' }
    })
  })

  it('requires a listed ID before update or delete, and only permits one change', async () => {
    const client = await calendar()
    expect(
      JSON.parse(await client.execute('role_calendar_delete', '{"id":"event_1"}'))
    ).toHaveProperty('error')
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ items: [event] }))
    await client.execute('role_calendar_list', range)
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ ...event, summary: 'Updated' }))
    expect(
      JSON.parse(
        await client.execute(
          'role_calendar_update',
          JSON.stringify({
            id: event.id,
            changes: { summary: 'Updated' }
          })
        )
      ).event.summary
    ).toBe('Updated')
    expect(fetchMock.mock.calls[3]![1].method).toBe('PATCH')
    expect(JSON.parse(fetchMock.mock.calls[3]![1].body)).toEqual({ summary: 'Updated' })
    await expect(client.execute('role_calendar_delete', '{"id":"event_1"}')).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('creates one event with no guests, rejects extra fields and uncertain retry', async () => {
    const client = await calendar()
    const input = {
      summary: 'Team meeting',
      start: event.start,
      end: event.end,
      description: '',
      location: ''
    }
    expect(
      JSON.parse(
        await client.execute(
          'role_calendar_create',
          JSON.stringify({
            ...input,
            attendees: [{ email: 'other@example.com' }]
          })
        )
      )
    ).toHaveProperty('error')
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(event))
    expect(
      JSON.parse(await client.execute('role_calendar_create', JSON.stringify(input))).event.id
    ).toBe(event.id)
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual(input)
    expect(
      JSON.parse(await client.execute('role_calendar_create', JSON.stringify(input)))
    ).toHaveProperty('error')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('requires a complete listing on the event date before a role-only sync creates it', async () => {
    const client = await calendar(true, true)
    const input = {
      summary: 'School visit',
      start: { date: '2026-12-08' },
      end: { date: '2026-12-09' },
      description: '',
      location: ''
    }
    expect(
      JSON.parse(await client.execute('role_calendar_create', JSON.stringify(input)))
    ).toHaveProperty('error')
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ items: [] }))
    await client.execute('role_calendar_list', range)
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ ...input, id: 'visit_1' }))
    expect(
      JSON.parse(await client.execute('role_calendar_create', JSON.stringify(input))).event
    ).toMatchObject({ id: 'visit_1', start: input.start })
  })

  it('does not create a duplicate when the event already exists on the selected date', async () => {
    const client = await calendar(true, true)
    const input = {
      summary: 'School visit',
      start: { date: '2026-12-08' },
      end: { date: '2026-12-09' },
      description: '',
      location: ''
    }
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ items: [{ ...input, id: 'visit_1' }] }))
    await client.execute('role_calendar_list', range)
    expect(
      JSON.parse(await client.execute('role_calendar_create', JSON.stringify(input)))
    ).toMatchObject({ alreadyExists: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not create from an incomplete event listing', async () => {
    const client = await calendar(true, true)
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ items: [], nextPageToken: 'private-token' }))
    const listing = await client.execute('role_calendar_list', range)
    expect(listing).not.toContain('private-token')
    const result = await client.execute(
      'role_calendar_create',
      JSON.stringify({
        summary: 'School visit',
        start: { date: '2026-12-08' },
        end: { date: '2026-12-09' },
        description: '',
        location: ''
      })
    )
    expect(JSON.parse(result)).toHaveProperty('error')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('moves the existing linked all-day event to the corrected date without recreating it', async () => {
    const id = 'forum888888888888888888'
    const onForumEvent = vi.fn()
    const client = (await createRoleChatCalendar(
      'work',
      'primary',
      true,
      new AbortController().signal,
      {
        linkedEventId: id,
        onForumEvent
      }
    ))!
    const current = {
      id,
      summary: 'Test일정',
      start: { date: '2027-01-01' },
      end: { date: '2027-01-02' }
    }
    const dates = { start: { date: '2027-01-02' }, end: { date: '2027-01-03' } }
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json(current))
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ ...current, ...dates }))
    await expect(client.moveLinkedAllDayEvent('2027-01-02')).resolves.toContain('2027-01-02로 변경')
    expect(fetchMock.mock.calls[3]![0]).toBe(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}`
    )
    expect(fetchMock.mock.calls[3]![1].method).toBe('PATCH')
    expect(JSON.parse(fetchMock.mock.calls[3]![1].body)).toEqual(dates)
    expect(onForumEvent).toHaveBeenCalledWith(expect.objectContaining({ id, ...dates }))
  })

  it('creates and deletes only the deterministic forum event ID', async () => {
    const client = await calendar()
    const input = {
      id: 'forum888888888888888888',
      summary: 'School visit',
      start: { date: '2026-12-08' },
      end: { date: '2026-12-09' },
      description: 'Forum post'
    }
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(input))
    await expect(client.createForumEvent(input)).resolves.toMatchObject({
      id: input.id,
      start: input.start
    })
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual(input)
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(client.deleteForumEvent(input.id)).resolves.toBeUndefined()
    expect(fetchMock.mock.calls[3]![1].method).toBe('DELETE')
    await expect(client.deleteForumEvent('unrelated')).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('gets the linked forum event by verified ID and permits only its update', async () => {
    const client = (await createRoleChatCalendar(
      'work',
      'primary',
      true,
      new AbortController().signal,
      { requireListForCreate: true, linkedEventId: 'forum888888888888888888' }
    ))!
    expect(client.tools.map((tool) => tool.name)).toContain('role_calendar_get_linked')
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ ...event, id: 'forum888888888888888888' }))
    const result = JSON.parse(await client.execute('role_calendar_get_linked', '{}'))
    expect(result.event.id).toBe('forum888888888888888888')
    expect(
      JSON.parse(await client.execute('role_calendar_delete', '{"id":"event_1"}'))
    ).toHaveProperty('error')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('links a forum event created later with @calc using the post ID', async () => {
    const pending = vi.fn()
    const linked = vi.fn()
    const client = (await createRoleChatCalendar(
      'work',
      'primary',
      true,
      new AbortController().signal,
      {
        requireListForCreate: true,
        forumThreadId: '888888888888888888',
        onForumCreatePending: pending,
        onForumEvent: linked
      }
    ))!
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ items: [] }))
    await client.execute('role_calendar_list', range)
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      json({
        id: 'forum888888888888888888',
        summary: 'School visit',
        start: { date: '2026-12-08' },
        end: { date: '2026-12-09' }
      })
    )
    const result = JSON.parse(
      await client.execute(
        'role_calendar_create',
        JSON.stringify({
          summary: 'School visit',
          start: { date: '2026-12-08' },
          end: { date: '2026-12-09' },
          description: '',
          location: ''
        })
      )
    )
    expect(result.event.id).toBe('forum888888888888888888')
    expect(pending).toHaveBeenCalledWith({
      id: 'forum888888888888888888',
      summary: 'School visit',
      start: { date: '2026-12-08' }
    })
    expect(linked).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'forum888888888888888888'
      })
    )
    expect(JSON.parse(fetchMock.mock.calls[3]![1].body).id).toBe('forum888888888888888888')
  })

  it('does not retry or leak provider errors on failure', async () => {
    fetchMock.mockResolvedValueOnce(token()).mockRejectedValueOnce(new Error('secret-access'))
    const client = await calendar()
    const result = await client.execute(
      'role_calendar_create',
      JSON.stringify({
        summary: 'Meeting',
        start: event.start,
        end: event.end,
        description: '',
        location: ''
      })
    )
    expect(result).not.toContain('secret-access')
    expect(JSON.parse(result)).toHaveProperty('error')
    expect(runtimeIssueSummary()).toContain('role-chat-calendar')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each(['provider', 'malformed', 'oversized'])(
    'rejects %s calendar responses without disclosing raw data',
    async (failure) => {
      fetchMock
        .mockResolvedValueOnce(token())
        .mockResolvedValueOnce(
          failure === 'provider'
            ? json({ private: 'PRIVATE' }, 503)
            : failure === 'malformed'
              ? new Response('{not JSON')
              : new Response('PRIVATE'.repeat(30_000))
        )
      const result = await (await calendar()).execute('role_calendar_list', range)
      expect(JSON.parse(result)).toHaveProperty('error')
      expect(result).not.toContain('PRIVATE')
    }
  )

  it('rejects invalid ranges and unknown tool names before network access', async () => {
    const client = await calendar()
    expect(
      JSON.parse(
        await client.execute(
          'role_calendar_list',
          JSON.stringify({
            timeMin: '2026-01-01T00:00:00Z',
            timeMax: '2027-01-01T00:00:00Z'
          })
        )
      )
    ).toHaveProperty('error')
    await expect(client.execute('shell', '{}')).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
