import type { ChatInputCommandInteraction } from 'discord.js'
import {
  deferCommandResponse,
  errorContainer,
  sendCommandReply
} from '../../../discord/ui/components.js'
import { isAdminUser } from '../../../shared/security/authorization.js'
import { clearRuntimeIssue, reportRuntimeIssue } from '../../../shared/runtime/health.js'
import { deleteStoredValue } from '../../../shared/storage/kv-store.js'
import {
  HTML_HOSTING_KEY,
  htmlHostingSettingsSchema,
  htmlShortenerSettingsSchema,
  loadHtmlHosting,
  saveHtmlHosting
} from './settings.js'
import { HTML_SHORTENER_ISSUE } from './shortener.js'
import { createHtmlStorage, ensurePublicHtmlPolicy } from './storage.js'

let configuring = false

export async function handleHtmlHostingConfiguration(
  interaction: ChatInputCommandInteraction
): Promise<boolean> {
  const command = interaction.options
    .getString('prompt', true)
    .trim()
    .match(/^\/html-hosting(?:\s+([\s\S]*))?$/i)
  if (!command) return false
  if (!isAdminUser(interaction.user.id)) return true

  // Never pass credentials in the prompt to the model or persist them in agent history.
  const input = command[1]?.trim() ?? ''
  const flags = new Map()
  const reply = (message: string) =>
    sendCommandReply(interaction, errorContainer('/a /html-hosting', flags, message))

  if (configuring) {
    await reply('HTML 업로드 설정을 변경하는 중이에요. 잠시 후 다시 시도해 주세요.')
    return true
  }

  try {
    const shortenerInput = input.match(/^shortener\s+([\s\S]+)$/)?.[1]
    if (!input) {
      const current = loadHtmlHosting()
      await reply(
        `${current ? `HTML 업로드 켜짐 · 버킷: \`${current.settings.bucket}\`` : 'HTML 업로드 꺼짐'}\n` +
          `짧은 링크: ${current?.settings.shortener ? current.settings.shortener.publicBaseUrl : '꺼짐'}\n` +
          '설정: `/html-hosting {"endpoint":"https://…","publicBaseUrl":"https://…","bucket":"discord-html","accessKeyId":"…","secretAccessKey":"…"}`\n' +
          '짧은 링크 설정: `/html-hosting shortener {"mcpUrl":"https://…/mcp","publicBaseUrl":"https://…"}`\n' +
          '짧은 링크 끄기: `/html-hosting shortener off`\n' +
          '끄기: `/html-hosting off`'
      )
    } else if (shortenerInput) {
      const current = loadHtmlHosting()
      if (!current) {
        await reply('RustFS HTML 업로드를 먼저 설정해 주세요.')
        return true
      }
      const shortener =
        shortenerInput === 'off'
          ? undefined
          : htmlShortenerSettingsSchema.parse(JSON.parse(shortenerInput))
      saveHtmlHosting({ ...current.settings, shortener })
      clearRuntimeIssue(HTML_SHORTENER_ISSUE)
      await reply(
        shortener
          ? '새 HTML 업로드에 go 짧은 링크를 사용해요.'
          : '새 HTML 업로드에 RustFS 주소를 사용해요.'
      )
    } else if (input === 'off') {
      deleteStoredValue(HTML_HOSTING_KEY)
      clearRuntimeIssue('html_hosting')
      clearRuntimeIssue(HTML_SHORTENER_ISSUE)
      await reply('새 HTML 업로드를 중지했어요. 이미 게시된 링크는 계속 열려요.')
    } else {
      const settings = htmlHostingSettingsSchema.parse(JSON.parse(input))
      configuring = true
      try {
        await deferCommandResponse(interaction, flags)
        const client = createHtmlStorage(settings)
        try {
          await ensurePublicHtmlPolicy(client, settings.bucket)
          saveHtmlHosting(settings)
          clearRuntimeIssue('html_hosting')
          clearRuntimeIssue(HTML_SHORTENER_ISSUE)
        } finally {
          client.destroy()
        }
      } finally {
        configuring = false
      }
      await reply('HTML 업로드를 켰어요. HTML 전용 경로에 인증 없는 읽기 권한을 적용했어요.')
    }
  } catch {
    const error = interaction.deferred
      ? 'RustFS 정책 설정에 실패했어요. 버킷과 정책 읽기·수정 권한을 확인해 주세요.'
      : 'HTML 업로드 설정을 읽거나 저장하지 못했어요. `/html-hosting`에서 설정 형식을 확인해 주세요.'
    reportRuntimeIssue('html_hosting', new Error(error))
    await reply(error).catch(() => {})
  }
  return true
}
