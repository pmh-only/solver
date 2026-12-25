import { z } from 'zod'
import { decryptWebSecret, encryptWebSecret } from '../../../shared/security/web-secret.js'
import { getStoredValue, setStoredValue } from '../../../shared/storage/kv-store.js'

export const HTML_HOSTING_KEY = 'community:html-hosting'

const httpsUrlSchema = z
  .string()
  .trim()
  .max(512)
  .url()
  .refine((value) => {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.href.includes('?') &&
      !url.href.includes('#') &&
      url.href.length <= 512
    )
  })
  .transform((value) => new URL(value).href.replace(/\/+$/, ''))

export const htmlHostingSettingsSchema = z
  .object({
    endpoint: httpsUrlSchema,
    publicBaseUrl: httpsUrlSchema,
    bucket: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
    region: z
      .string()
      .regex(/^[a-z0-9-]{1,64}$/)
      .default('us-east-1'),
    accessKeyId: z.string().min(1).max(256),
    secretAccessKey: z.string().min(1).max(256)
  })
  .strict()

export type HtmlHostingSettings = z.infer<typeof htmlHostingSettingsSchema>

export function loadHtmlHosting() {
  const revision = getStoredValue(HTML_HOSTING_KEY)
  if (revision === undefined) return null
  const settings = htmlHostingSettingsSchema.parse(
    JSON.parse(decryptWebSecret(revision, 'Invalid encrypted HTML hosting settings'))
  )
  return { settings, revision }
}

export function saveHtmlHosting(settings: HtmlHostingSettings): void {
  setStoredValue(HTML_HOSTING_KEY, encryptWebSecret(JSON.stringify(settings)))
}
