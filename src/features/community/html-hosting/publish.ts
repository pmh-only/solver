import { createHash } from 'node:crypto'
import {
  ChannelType,
  MessageFlags,
  MessageType,
  PermissionFlagsBits,
  type Message
} from 'discord.js'
import { clearRuntimeIssue, reportRuntimeIssue } from '../../../shared/runtime/health.js'
import { consumeStoredRateLimit, getStoredValue } from '../../../shared/storage/kv-store.js'
import { fetchCommunityBytes } from '../commands/http.js'
import { HTML_HOSTING_KEY, loadHtmlHosting } from './settings.js'
import { shortenPublicHtml } from './shortener.js'
import { collectHtmlSources, type HtmlSource } from './sources.js'
import { createHtmlStorage, uploadPublicHtml } from './storage.js'

const DISCORD_CDN_HOSTS = ['cdn.discordapp.com', 'media.discordapp.net']
const MAX_HTML_BYTES = 1024 * 1024
const RATE_KEY = 'community:html-hosting:rate'
const ISSUE = 'html_hosting'

function isPublicChannel(message: Message<true>): boolean {
  const channel = message.channel
  if (channel.type === ChannelType.PrivateThread) return false
  const parent = channel.isThread() ? channel.parent : channel
  return Boolean(
    parent?.permissionsFor(message.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)
  )
}

async function publishHtml(message: Message<true>, sources: HtmlSource[]): Promise<void> {
  const hosting = loadHtmlHosting()
  if (!hosting || !isPublicChannel(message)) return
  const { settings, revision } = hosting

  const client = createHtmlStorage(settings)
  const results: string[] = []
  let failed = false
  try {
    for (const source of sources) {
      if (getStoredValue(HTML_HOSTING_KEY) !== revision || !isPublicChannel(message)) return
      if (!Number.isSafeInteger(source.size) || source.size < 1 || source.size > MAX_HTML_BYTES) {
        results.push('파일 크기는 1바이트~1 MiB여야 해요.')
        continue
      }
      if (!consumeStoredRateLimit(RATE_KEY, 60, 60 * 60_000)) {
        results.push('HTML 업로드 한도에 도달했어요.')
        break
      }
      try {
        const attachment = 'url' in source
        const html = attachment
          ? await fetchCommunityBytes(source.url, MAX_HTML_BYTES, DISCORD_CDN_HOSTS)
          : Buffer.from(source.content)
        if (html.length !== source.size) throw new Error('Incomplete Discord HTML')
        if (getStoredValue(HTML_HOSTING_KEY) !== revision || !isPublicChannel(message)) return
        const id = createHash('sha256')
          .update(`${message.id}:${source.id}`)
          .digest('hex')
          .slice(0, 32)
        const url = await uploadPublicHtml(
          client,
          settings,
          id,
          html,
          attachment ? undefined : 'text/html; charset=utf-8'
        )
        if (getStoredValue(HTML_HOSTING_KEY) !== revision || !isPublicChannel(message)) return
        results.push(`<${await shortenPublicHtml(settings.shortener, id, url)}>`)
      } catch {
        failed = true
        results.push('HTML을 게시하지 못했어요.')
      }
    }
  } finally {
    client.destroy()
  }

  if (getStoredValue(HTML_HOSTING_KEY) !== revision || !isPublicChannel(message)) return
  // Each group of three result lines fits inside Discord's 2,000-character limit.
  for (let i = 0; i < results.length; i += 3) {
    await message.reply({
      content: results
        .slice(i, i + 3)
        .map((result, index) => `HTML ${i + index + 1}: ${result}`)
        .join('\n'),
      flags: MessageFlags.SuppressEmbeds,
      allowedMentions: { parse: [], repliedUser: false },
      nonce: `h${message.id}${i}`,
      enforceNonce: true
    })
  }
  if (failed) {
    reportRuntimeIssue(
      ISSUE,
      new Error('Discord HTML download, RustFS upload, or anonymous URL check failed')
    )
  } else {
    clearRuntimeIssue(ISSUE)
  }
}

export function createHtmlHostingHandler() {
  const jobs = new Map<string, Promise<void>>()
  return async (message: Message): Promise<void> => {
    if (
      (!message.attachments?.size && !message.content?.includes('```')) ||
      !message.inGuild() ||
      message.author.bot ||
      message.webhookId ||
      ![MessageType.Default, MessageType.Reply].includes(message.type)
    )
      return
    const sources = collectHtmlSources(message)
    if (!sources.length) return

    const existing = jobs.get(message.id)
    if (existing) return existing
    if (jobs.size >= 4) {
      reportRuntimeIssue(ISSUE, new Error('Too many concurrent Discord HTML uploads'))
      return
    }
    const job = publishHtml(message, sources)
      .catch(() => reportRuntimeIssue(ISSUE, new Error('HTML publishing or Discord reply failed')))
      .finally(() => jobs.delete(message.id))
    jobs.set(message.id, job)
    await job
  }
}
