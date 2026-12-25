import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'
import { clearRuntimeIssue, reportRuntimeIssue } from '../../../shared/runtime/health.js'
import type { HtmlHostingSettings } from './settings.js'

export const HTML_SHORTENER_ISSUE = 'html_hosting_shortener'
const MAX_RESPONSE_BYTES = 32 * 1024

const publicRedirect = z.object({
  url: z.object({
    code: z.string(),
    long_url: z.string(),
    short_url: z.string(),
    alias_url: z.string(),
    public_enabled: z.literal(true),
    redirect_type: z.literal('redirect'),
    has_password: z.literal(false),
    expires_at: z.literal(''),
    max_uses: z.literal(0)
  })
})

export async function shortenPublicHtml(
  settings: HtmlHostingSettings['shortener'],
  id: string,
  destination: string
): Promise<string> {
  if (!settings) return destination

  const client = new Client({ name: 'solver-community-html', version: '1' })
  const signal = AbortSignal.timeout(5_000)
  const transport = new StreamableHTTPClientTransport(new URL(settings.mcpUrl), {
    async fetch(input, init) {
      const response = await fetch(input, {
        ...init,
        redirect: 'error',
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal
      })
      if (!response.body) return response
      let size = 0
      const bounded = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            size += chunk.byteLength
            if (size > MAX_RESPONSE_BYTES) throw new Error('go response is too large')
            controller.enqueue(chunk)
          }
        })
      )
      return new Response(bounded, response)
    }
  })
  const code = `html-${id.slice(0, 18)}`
  try {
    await client.connect(transport, { signal })
    if (client.getServerVersion()?.name !== 'gourl') throw new Error('Unexpected MCP server')
    const created = await client.callTool(
      {
        name: 'create_url',
        arguments: {
          url: destination,
          custom_code: code,
          public_enabled: true,
          internal_enabled: false,
          redirect_type: 'redirect',
          description: 'Discord community HTML upload'
        }
      },
      undefined,
      { signal }
    )
    // A replay may find the code already allocated. Reuse it only for the same public upload.
    const result = created.isError
      ? await client.callTool({ name: 'get_url', arguments: { code } }, undefined, { signal })
      : created
    const parsed = publicRedirect.safeParse(result.structuredContent)
    const shortUrl = `${settings.publicBaseUrl}/${code}`
    if (
      result.isError ||
      !parsed.success ||
      parsed.data.url.code !== code ||
      parsed.data.url.long_url !== destination ||
      ![parsed.data.url.short_url, parsed.data.url.alias_url].includes(shortUrl)
    ) {
      throw new Error('go did not return a matching public redirect')
    }
    clearRuntimeIssue(HTML_SHORTENER_ISSUE)
    return shortUrl
  } catch {
    reportRuntimeIssue(HTML_SHORTENER_ISSUE, new Error('go could not shorten the public HTML URL'))
    return destination
  } finally {
    await client.close()
  }
}
