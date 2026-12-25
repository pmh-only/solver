import type { Attachment, Message } from 'discord.js'

const MAX_HTML_UPLOADS = 10
const HTML_MARKUP =
  /^<(?:!doctype\s+html\b|(?:html|head|body|main|section|article|div|span|p|h[1-6]|a|ul|ol|table|button|form|pre|img|style|script|meta|link|svg)(?=[\s/>]))[^<>]*>/i

export type HtmlSource =
  | Pick<Attachment, 'id' | 'size' | 'url'>
  | { id: string; size: number; content: string }

function htmlCodeBlocks(message: string, limit: number): HtmlSource[] {
  const openings = /^[ \t]{0,3}(`{3,})/gm
  const closings = /(?<!`)(`{3,})(?!`)[ \t]*(?=\r?$)/gm
  const blocks: HtmlSource[] = []

  while (blocks.length < limit) {
    const opening = openings.exec(message)
    if (!opening) break
    const start = openings.lastIndex
    closings.lastIndex = start
    let closing = closings.exec(message)
    // A longer outer fence can contain shorter fences as literal code.
    while (closing && closing[1]!.length < opening[1]!.length) {
      closing = closings.exec(message)
    }
    if (!closing) break
    openings.lastIndex = closings.lastIndex

    const block = message.slice(start, closing.index)
    const header = /^[ \t]*([\w.#+-]*)[ \t]*\r?\n/.exec(block)
    const language = header?.[1]?.toLowerCase() ?? ''
    const content = block.slice(header?.[0].length ?? 0).replace(/\r?\n[ \t]*$/, '')
    const nonblank = content.trimStart()
    const isHtml =
      language === 'html' || language === 'htm' || (!language && HTML_MARKUP.test(nonblank))
    if (isHtml && nonblank) {
      blocks.push({
        id: `code:${opening.index}`,
        size: Buffer.byteLength(content),
        content
      })
    }
  }
  return blocks
}

export function collectHtmlSources(
  message: Pick<Message, 'attachments' | 'content'>
): HtmlSource[] {
  const files =
    message.attachments?.filter((file) => /\.html?$/i.test(file.name)).first(MAX_HTML_UPLOADS) ?? []
  return [...files, ...htmlCodeBlocks(message.content ?? '', MAX_HTML_UPLOADS - files.length)]
}
