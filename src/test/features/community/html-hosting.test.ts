import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GetBucketPolicyCommand,
  PutBucketPolicyCommand,
  PutObjectCommand
} from '@aws-sdk/client-s3'
import { ChannelType, MessageFlags, PermissionFlagsBits, type Client, type Guild } from 'discord.js'
import {
  HTML_HOSTING_KEY,
  loadHtmlHosting,
  saveHtmlHosting
} from '../../../features/community/html-hosting/settings.js'
import { getStoredValue } from '../../../shared/storage/kv-store.js'
import {
  agentCommandJSON,
  dispatch,
  dispatchMessage,
  getCallback,
  getEdit,
  makeSubcommands
} from '../../support/e2e.js'
import { isolateStoredValues } from '../../support/kv-store.js'

const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('@aws-sdk/client-s3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aws-sdk/client-s3')>()),
  S3Client: class {
    send = send
    destroy() {}
  }
}))

const guildId = '333333333333333333'
const channelId = '777777777777777777'
const threadId = '444444444444444444'
const messageId = '1000000000000000001'
const html = '<!doctype html><title>Example</title>'
const settings = {
  endpoint: 'https://s3.example.test',
  publicBaseUrl: 'https://discord-html.s3.example.test',
  bucket: 'discord-html',
  region: 'us-east-1',
  accessKeyId: 'bot-account',
  secretAccessKey: 'not-a-real-password'
}
const shortener = {
  mcpUrl: 'http://go-service.go.svc.cluster.local:8081/mcp',
  publicBaseUrl: 'https://pmh.example.test'
}
const attachment = {
  id: '888888888888888888',
  filename: 'example.HTML',
  size: Buffer.byteLength(html),
  url: 'https://cdn.discordapp.com/attachments/777777777777777777/888888888888888888/example.HTML?hm=discord-signature'
}
const fetchMock = vi.fn<typeof fetch>()
const publicHeaders = {
  'content-type': 'text/html; charset=utf-8',
  'content-disposition': 'inline',
  'content-security-policy': "sandbox allow-scripts; frame-ancestors 'none'"
}

type GoToolCall = { name: string; arguments: Record<string, unknown> }

function mockGo(callTool: (call: GoToolCall) => object) {
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input) !== shortener.mcpUrl) {
      return init?.method === 'HEAD'
        ? new Response(null, { headers: publicHeaders })
        : new Response(html)
    }
    if (init?.method === 'GET') return new Response(null, { status: 405 })

    const request = JSON.parse(String(init?.body))
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 })
    const result =
      request.method === 'initialize'
        ? {
            protocolVersion: request.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'gourl', version: '1' }
          }
        : callTool(request.params)
    return Response.json({ jsonrpc: '2.0', id: request.id, result })
  })
}

function goRedirect(code: unknown, target: unknown) {
  return {
    content: [],
    structuredContent: {
      url: {
        code,
        long_url: target,
        public_enabled: true,
        redirect_type: 'redirect',
        has_password: false,
        expires_at: '',
        max_uses: 0,
        short_url: `${shortener.publicBaseUrl}/${code}`,
        alias_url: ''
      }
    }
  }
}

function configureChannel(
  client: Client,
  options: { restricted?: boolean; privateThread?: boolean }
) {
  const guild = (client.guilds as unknown as { _add(data: unknown): Guild })._add({
    id: guildId,
    name: 'Community',
    owner_id: '999999999999999999',
    roles: [
      { id: guildId, name: '@everyone', permissions: String(PermissionFlagsBits.ViewChannel) }
    ]
  })
  const channels = client.channels as unknown as { _add(data: unknown, guild: Guild): unknown }
  channels._add(
    {
      id: channelId,
      guild_id: guildId,
      type: ChannelType.GuildText,
      name: 'general',
      permission_overwrites: options.restricted
        ? [{ id: guildId, type: 0, allow: '0', deny: String(PermissionFlagsBits.ViewChannel) }]
        : []
    },
    guild
  )
  if (options.privateThread) {
    channels._add(
      {
        id: threadId,
        guild_id: guildId,
        type: ChannelType.PrivateThread,
        name: 'private',
        parent_id: channelId,
        thread_metadata: { archived: false, auto_archive_duration: 60, locked: false }
      },
      guild
    )
  }
}

function postHtml(
  overrides: Record<string, unknown> = {},
  options: { restricted?: boolean; privateThread?: boolean } = {}
) {
  const channel = options.privateThread ? threadId : channelId
  return dispatchMessage(
    {
      id: messageId,
      type: 0,
      channel_id: channel,
      guild_id: guildId,
      content: '',
      author: { id: '555555555555555555', username: 'member', discriminator: '0', avatar: null },
      mentions: [],
      mention_roles: [],
      attachments: [attachment],
      embeds: [],
      timestamp: '2026-12-25T00:00:00.000Z',
      ...overrides
    },
    {
      configureClient: (client) => configureChannel(client, options),
      postResult: () => ({ id: '1000000000000000002', channel_id: channel, content: '' })
    }
  )
}

beforeEach(() => {
  isolateStoredValues(join(process.cwd(), '.tmp', 'community-html-hosting.test.sqlite'))
  send.mockReset().mockResolvedValue({})
  fetchMock
    .mockReset()
    .mockImplementation(async (_url, init) =>
      init?.method === 'HEAD'
        ? new Response(null, { headers: publicHeaders })
        : new Response(html, { headers: { 'content-type': 'application/octet-stream' } })
    )
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => vi.unstubAllGlobals())

describe('community HTML upload', () => {
  it('uploads only HTML attachments and replies with verified, unsigned RustFS URLs', async () => {
    saveHtmlHosting(settings)
    const calls = await postHtml({
      attachments: [
        attachment,
        { ...attachment, id: '888888888888888889', filename: 'other.htm' },
        { ...attachment, id: '888888888888888890', filename: 'skip.png' }
      ]
    })
    expect(send).toHaveBeenCalledTimes(2)
    const urls = send.mock.calls.map(([command]) => {
      expect(command).toBeInstanceOf(PutObjectCommand)
      expect(command.input).toMatchObject({
        Bucket: settings.bucket,
        Body: Buffer.from(html),
        ContentType: 'text/html',
        ContentDisposition: 'attachment',
        IfNoneMatch: '*'
      })
      expect(command.input.Key).toMatch(/^community-html\/[a-f0-9]{32}\.html$/)
      return `${settings.publicBaseUrl}/${command.input.Key}`
    })
    expect(urls[0]).not.toBe(urls[1])
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      new URL(attachment.url),
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) })
    )
    expect(fetchMock).toHaveBeenNthCalledWith(2, urls[0], {
      method: 'HEAD',
      redirect: 'error',
      signal: expect.any(AbortSignal)
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.body).toMatchObject({
      content: `HTML 1: <${urls[0]}>\nHTML 2: <${urls[1]}>`,
      message_reference: { message_id: messageId },
      flags: MessageFlags.SuppressEmbeds,
      allowed_mentions: { parse: [], replied_user: false },
      enforce_nonce: true
    })
  })

  it('ignores unconfigured, non-HTML, private, bot, webhook and DM uploads', async () => {
    expect(await postHtml()).toEqual([])
    saveHtmlHosting(settings)
    expect(await postHtml({ attachments: [{ ...attachment, filename: 'file.txt' }] })).toEqual([])
    expect(await postHtml({}, { restricted: true })).toEqual([])
    expect(await postHtml({}, { privateThread: true })).toEqual([])
    expect(
      await postHtml({ author: { id: '987654321012345678', username: 'bot', bot: true } })
    ).toEqual([])
    expect(await postHtml({ webhook_id: '987654321012345678' })).toEqual([])
    expect(await postHtml({ guild_id: undefined, channel_id: '111111111111111111' })).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('rejects oversized, off-CDN and truncated inputs before upload', async () => {
    saveHtmlHosting(settings)
    const response = await postHtml({
      attachments: [
        { ...attachment, size: 1024 * 1024 + 1 },
        { ...attachment, id: '888888888888888889', url: 'https://elsewhere.test/file.html' },
        { ...attachment, id: '888888888888888890', size: attachment.size + 1 }
      ]
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
    expect(JSON.stringify(response)).toContain('게시하지 못했어요')
  })

  it.each([
    { status: 403 },
    {
      headers: {
        ...publicHeaders,
        'content-security-policy': 'sandbox allow-same-origin allow-scripts'
      }
    }
  ])('does not announce an inaccessible or unsafe inline URL', async (init) => {
    saveHtmlHosting({ ...settings, shortener })
    fetchMock
      .mockResolvedValueOnce(new Response(html))
      .mockResolvedValueOnce(new Response(null, init))
    const calls = await postHtml()
    expect(calls[0]?.body).toMatchObject({ content: 'HTML 1: HTML을 게시하지 못했어요.' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('recovers a duplicate upload by checking the existing object', async () => {
    saveHtmlHosting(settings)
    send.mockRejectedValueOnce(
      Object.assign(new Error('Already present'), { name: 'PreconditionFailed' })
    )
    const calls = await postHtml()
    expect(calls[0]?.body).toMatchObject({
      content: expect.stringContaining(`${settings.publicBaseUrl}/community-html/`)
    })
  })

  it('replies with the go link after verifying the original public URL', async () => {
    saveHtmlHosting({ ...settings, shortener })
    const go = vi.fn(({ arguments: args }: GoToolCall) => goRedirect(args.custom_code, args.url))
    mockGo(go)

    const calls = await postHtml()
    const key = send.mock.calls[0]?.[0].input.Key as string
    const original = `${settings.publicBaseUrl}/${key}`
    const code = `html-${key.split('/')[1]?.slice(0, 18)}`
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      original,
      expect.objectContaining({ method: 'HEAD' })
    )
    expect(go).toHaveBeenCalledExactlyOnceWith({
      name: 'create_url',
      arguments: {
        url: original,
        custom_code: code,
        public_enabled: true,
        internal_enabled: false,
        redirect_type: 'redirect',
        description: 'Discord community HTML upload'
      }
    })
    expect(calls[0]?.body).toMatchObject({
      content: `HTML 1: <${shortener.publicBaseUrl}/${code}>`
    })
  })

  it.each([true, false])(
    'only reuses an existing go code if it matches the upload (%s)',
    async (matches) => {
      saveHtmlHosting({ ...settings, shortener })
      let original: unknown
      const go = vi.fn(({ name, arguments: args }: GoToolCall) => {
        if (name === 'create_url') {
          original = args.url
          return { isError: true, content: [{ type: 'text', text: 'alias is already taken' }] }
        }
        return goRedirect(args.code, matches ? original : `${settings.publicBaseUrl}/other.html`)
      })
      mockGo(go)

      const calls = await postHtml()
      expect(go).toHaveBeenCalledTimes(2)
      const code = go.mock.calls[0]?.[0].arguments.custom_code
      expect(go).toHaveBeenLastCalledWith({ name: 'get_url', arguments: { code } })
      const expected = matches ? `${shortener.publicBaseUrl}/${code}` : original
      expect(calls[0]?.body).toMatchObject({ content: `HTML 1: <${expected}>` })
    }
  )

  it('falls back to the verified RustFS URL when the go response exceeds the limit', async () => {
    saveHtmlHosting({ ...settings, shortener })
    fetchMock
      .mockResolvedValueOnce(new Response(html))
      .mockResolvedValueOnce(new Response(null, { headers: publicHeaders }))
      .mockResolvedValueOnce(Response.json('x'.repeat(33 * 1024)))

    const calls = await postHtml()
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      new URL(shortener.mcpUrl),
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) })
    )
    const key = send.mock.calls[0]?.[0].input.Key
    expect(calls[0]?.body).toMatchObject({ content: `HTML 1: <${settings.publicBaseUrl}/${key}>` })
  })

  it('does not announce a short URL outside the configured public base', async () => {
    saveHtmlHosting({ ...settings, shortener })
    mockGo(({ arguments: args }) => {
      const redirect = goRedirect(args.custom_code, args.url)
      redirect.structuredContent.url.short_url = `https://unexpected.example/${args.custom_code}`
      return redirect
    })
    const calls = await postHtml()
    const key = send.mock.calls[0]?.[0].input.Key
    expect(calls[0]?.body).toMatchObject({ content: `HTML 1: <${settings.publicBaseUrl}/${key}>` })
  })
})

describe('community HTML code blocks', () => {
  it('uploads the fenced HTML as UTF-8 and replies with the go link without downloading anything', async () => {
    saveHtmlHosting({ ...settings, shortener })
    const go = vi.fn(({ arguments: args }: GoToolCall) => goRedirect(args.custom_code, args.url))
    mockGo(go)

    const snippet = '  <h1>안녕하세요</h1>\r\n  <p>내용</p>'
    const calls = await postHtml({
      attachments: [],
      content: `페이지예요:\r\n\`\`\`HTML\r\n${snippet}\r\n\`\`\``
    })

    expect(send).toHaveBeenCalledTimes(1)
    const command = send.mock.calls[0]?.[0]
    expect(command).toBeInstanceOf(PutObjectCommand)
    expect(command.input).toMatchObject({
      Bucket: settings.bucket,
      Body: Buffer.from(snippet),
      ContentType: 'text/html; charset=utf-8',
      ContentDisposition: 'attachment',
      IfNoneMatch: '*'
    })
    const target = `${settings.publicBaseUrl}/${command.input.Key}`
    const code = go.mock.calls[0]?.[0].arguments.custom_code
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      target,
      expect.objectContaining({ method: 'HEAD' })
    )
    expect(go).toHaveBeenCalledTimes(1)
    expect(go.mock.calls[0]?.[0].arguments.url).toBe(target)
    expect(calls[0]?.body).toMatchObject({
      content: `HTML 1: <${shortener.publicBaseUrl}/${code}>`
    })
  })

  it('can publish an attachment, an unlabelled HTML fragment, and a longer fenced block together', async () => {
    saveHtmlHosting(settings)
    const snippet = '<pre>Use ``` as a delimiter</pre>'
    await postHtml({
      content: `\`\`\`<p>Fragment</p>\`\`\`\n\`\`\`\`htm\n${snippet}\`\`\`\``
    })

    const inputs = send.mock.calls.map(([command]) => command.input)
    expect(inputs.map((input) => input.Body)).toEqual([
      Buffer.from(html),
      Buffer.from('<p>Fragment</p>'),
      Buffer.from(snippet)
    ])
    expect(new Set(inputs.map((input) => input.Key)).size).toBe(3)
  })

  it.each([
    'Outside a fence: <html></html>',
    '```text\n<html></html>\n```',
    '````md\n```html\n<p>Example</p>\n```\n````',
    '```\nJust text\n```',
    '```html\n<p>Unclosed</p>',
    '```html\n   \n```'
  ])('ignores code that is not a complete HTML block', async (content) => {
    saveHtmlHosting(settings)
    expect(await postHtml({ attachments: [], content })).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('does not publish HTML code blocks with hosting disabled or outside a public guild channel', async () => {
    const message = { attachments: [], content: '```html\n<p>Private</p>\n```' }
    expect(await postHtml(message)).toEqual([])
    saveHtmlHosting(settings)
    expect(await postHtml(message, { restricted: true })).toEqual([])
    expect(await postHtml(message, { privateThread: true })).toEqual([])
    expect(
      await postHtml({ ...message, guild_id: undefined, channel_id: '111111111111111111' })
    ).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
})

describe('/a HTML hosting configuration', () => {
  it('updates only HTML read permissions and keeps credentials out of replies and session state', async () => {
    const previous = {
      Sid: 'Keep',
      Effect: 'Deny',
      Principal: '*',
      Action: 's3:GetObject',
      Resource: 'arn:aws:s3:::discord-html/private/*'
    }
    send.mockResolvedValueOnce({
      Policy: JSON.stringify({ Version: '2012-10-17', Statement: previous })
    })
    const calls = await dispatch(
      agentCommandJSON(`/html-hosting ${JSON.stringify(settings)}`),
      makeSubcommands()
    )
    expect(getCallback(calls)).toMatchObject({ type: 5, data: { flags: MessageFlags.Ephemeral } })
    expect(JSON.stringify(getEdit(calls))).toContain('인증 없는 읽기 권한')
    expect(JSON.stringify(calls)).not.toContain(settings.secretAccessKey)
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(GetBucketPolicyCommand)
    const put = send.mock.calls[1]?.[0]
    expect(put).toBeInstanceOf(PutBucketPolicyCommand)
    expect(JSON.parse(put.input.Policy).Statement).toEqual([
      previous,
      {
        Sid: 'SolverCommunityHtmlRead',
        Effect: 'Allow',
        Principal: { AWS: ['*'] },
        Action: ['s3:GetObject'],
        Resource: ['arn:aws:s3:::discord-html/community-html/*']
      }
    ])
    expect(loadHtmlHosting()?.settings).toEqual(settings)
    expect(getStoredValue(HTML_HOSTING_KEY)).not.toContain(settings.secretAccessKey)

    const off = await dispatch(agentCommandJSON('/html-hosting off'), makeSubcommands())
    expect(JSON.stringify(getCallback(off))).toContain('중지했어요')
    expect(loadHtmlHosting()).toBeNull()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('keeps the last working settings when permissions cannot be applied', async () => {
    saveHtmlHosting(settings)
    send
      .mockRejectedValueOnce(Object.assign(new Error('No policy'), { name: 'NoSuchBucketPolicy' }))
      .mockRejectedValueOnce(new Error(`Denied: ${settings.secretAccessKey}`))
    const calls = await dispatch(
      agentCommandJSON(
        `/html-hosting ${JSON.stringify({ ...settings, bucket: 'another-bucket' })}`
      ),
      makeSubcommands()
    )
    expect(JSON.stringify(getEdit(calls))).toContain('정책 설정에 실패')
    expect(JSON.stringify(calls)).not.toContain(settings.secretAccessKey)
    expect(loadHtmlHosting()?.settings).toEqual(settings)
  })

  it('configures and removes the go integration without re-entering RustFS credentials', async () => {
    saveHtmlHosting(settings)
    const enabled = await dispatch(
      agentCommandJSON(`/html-hosting shortener ${JSON.stringify(shortener)}`),
      makeSubcommands()
    )
    expect(JSON.stringify(getCallback(enabled))).toContain('go 짧은 링크')
    expect(loadHtmlHosting()?.settings).toEqual({ ...settings, shortener })
    const off = await dispatch(agentCommandJSON('/html-hosting shortener off'), makeSubcommands())
    expect(JSON.stringify(getCallback(off))).toContain('RustFS 주소')
    expect(loadHtmlHosting()?.settings).toEqual(settings)
    expect(send).not.toHaveBeenCalled()
  })
})
