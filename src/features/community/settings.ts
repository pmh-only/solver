import { z } from 'zod'
import { personaContainsRelationshipPolicy } from '../conversation/relationship-policy.js'
import {
  deleteStoredValue,
  getStoredValue,
  listStoredKeys,
  setStoredValue
} from '../../shared/storage/kv-store.js'

export const COMMUNITY_SETTINGS_KEY = 'community:settings'

export const personaSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(40)
      // OpenAI's tool-schema regex validator rejects Unicode property escapes.
      // Keep this check runtime-only instead of emitting an incompatible JSON Schema pattern.
      .refine(
        (name) => /^[\p{L}\p{N}_-]+$/u.test(name),
        'Use only letters, numbers, underscores or hyphens'
      )
      .describe(
        '1-40 Unicode letters or numbers, underscores or hyphens; no spaces or punctuation'
      ),
    prompt: z.string().trim().min(1).max(4000)
  })
  .strict()

const personasSchema = z
  .array(personaSchema)
  .max(100)
  .refine(
    (items) => new Set(items.map((item) => item.name)).size === items.length,
    'Persona names must be unique'
  )

export const communityCommandNames = [
  'food',
  'pizza',
  'now',
  'date',
  'anon',
  'color',
  'invite',
  'emoji',
  'deleted',
  'kickvote'
] as const
export const foodSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    tags: z.array(z.string().trim().min(1).max(30)).max(10)
  })
  .strict()

const communitySettingsFields = {
  deletedMessages: z
    .object({
      enabled: z.boolean().default(true),
      retentionMinutes: z.number().int().min(1).max(1440).default(60)
    })
    .strict(),
  messageEditHistory: z.object({ enabled: z.boolean() }).strict(),
  automodChannelId: z
    .string()
    .regex(/^\d{17,20}$/)
    .nullable(),
  repeatedMessages: z
    .object({
      roleId: z.string().regex(/^\d{17,20}$/),
      windowSeconds: z.number().int().min(10).max(3600).default(300)
    })
    .strict()
    .nullable(),
  chatModeration: z
    .object({
      enabled: z.boolean().default(true),
      requestsPerMinute: z.number().int().min(1).max(3000).default(120)
    })
    .strict(),
  discordArchive: z
    .object({
      enabled: z.boolean().default(true),
      autoCollect: z
        .boolean()
        .default(true)
        .describe(
          'Automatically resume enrolled channel history in background; false pauses historical backfill without stopping realtime tracking'
        ),
      channelId: z
        .string()
        .regex(/^\d{17,20}$/)
        .nullable()
        .default(null),
      maxStorageMiB: z.number().int().min(64).max(20480).default(1024),
      maxChannels: z.number().int().min(1).max(500).default(1),
      searchModel: z.string().trim().min(1).max(100).default('gpt-5-mini'),
      searchRoleId: z
        .string()
        .regex(/^\d{17,20}$/)
        .nullable()
        .default(null)
    })
    .strict(),
  personas: personasSchema,
  memeSearch: z
    .object({
      roleId: z.string().regex(/^\d{17,20}$/),
      giphyApiKey: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .nullable()
        .optional()
        .describe(
          'GIPHY API key for fallback when Memehub has no results; configure privately through /a'
        )
    })
    .strict()
    .nullable(),
  reactionForward: z
    .object({ channelId: z.string().regex(/^\d{17,20}$/) })
    .strict()
    .nullable(),
  messageCommands: z
    .object({
      enabled: z.boolean().default(true),
      prefix: z.string().min(1).max(10).regex(/^\S+$/).default('!!')
    })
    .strict(),
  roleChat: z
    .object({
      roleId: z.string().regex(/^\d{17,20}$/),
      randomReplyChance: z.number().min(0).max(1).default(0.01),
      webSearch: z.boolean().default(true),
      mail: z
        .boolean()
        .default(true)
        .describe(
          'Allow shared gpt@pmh.codes mail tools using the existing /a-managed Mail API key'
        ),
      calendar: z
        .object({
          accountId: z.string().regex(/^[a-z0-9_-]{1,64}$/),
          calendarId: z.string().min(1).max(256).default('primary'),
          roleId: z
            .string()
            .regex(/^\d{17,20}$/)
            .nullable()
            .default(null)
            .describe('Discord calendar role ID, distinct from the ordinary roleChat.roleId'),
          forumChannelId: z
            .string()
            .regex(/^\d{17,20}$/)
            .nullable()
            .default(null)
            .describe('Only new posts in this forum are automatically linked to calendar events')
        })
        .strict()
        .nullable()
        .default(null)
        .describe(
          'Public role-chat access to an existing /a-authenticated Google Calendar account; any channel user may read and change its events'
        ),
      generateImages: z
        .boolean()
        .default(true)
        .describe('Allow explicitly requested image generation and editing, one image per request'),
      archiveSearch: z
        .boolean()
        .default(true)
        .describe(
          'Legacy compatibility setting; role chat no longer has archive SQL tools. Use discordArchive.searchRoleId instead.'
        ),
      readImages: z
        .boolean()
        .default(true)
        .describe('Read attached PNG/JPEG/WebP images in current and recent channel messages'),
      maxImages: z
        .number()
        .int()
        .min(1)
        .max(8)
        .default(4)
        .describe('Maximum image inputs per role-chat reply, current message first'),
      relationship: z
        .object({
          enabled: z.boolean().default(true),
          initialAffinity: z.number().int().min(0).max(100).default(50),
          initialAversion: z.number().int().min(0).max(100).default(0),
          maxChange: z.number().int().min(1).max(5).default(3),
          overrideRoleId: z
            .string()
            .regex(/^\d{17,20}$/)
            .nullable()
            .default(null)
        })
        .strict()
        .default({
          enabled: true,
          initialAffinity: 50,
          initialAversion: 0,
          maxChange: 3,
          overrideRoleId: null
        }),
      model: z.string().trim().min(1).max(100).default('gpt-5.4'),
      systemPrompt: z.string().trim().max(4000).default('친절하고 간결하게 대화하세요.'),
      maxOutputTokens: z.number().int().min(256).max(4096).default(1024)
    })
    .strict()
    .nullable(),
  disabledCommands: z.array(z.enum(communityCommandNames)).max(communityCommandNames.length),
  inviteChannelId: z
    .string()
    .regex(/^\d{17,20}$/)
    .nullable(),
  kickvoteChannelId: z
    .string()
    .regex(/^\d{17,20}$/)
    .nullable(),
  kickvoteThreshold: z.number().int().min(2).max(100),
  kickvoteIdleMinutes: z.number().int().min(1).max(120),
  inviteMaxAgeHours: z.number().int().min(1).max(168),
  inviteCooldownHours: z.number().int().min(1).max(168),
  anonymousName: z.string().trim().min(1).max(80),
  foods: z.array(foodSchema).min(1).max(200).nullable()
}

export const communitySettingsSchema = z
  .object({
    repeatedMessages: communitySettingsFields.repeatedMessages.default(null),
    deletedMessages: communitySettingsFields.deletedMessages.default({
      enabled: true,
      retentionMinutes: 60
    }),
    messageEditHistory: communitySettingsFields.messageEditHistory.default({ enabled: true }),
    automodChannelId: communitySettingsFields.automodChannelId.default(null),
    chatModeration: communitySettingsFields.chatModeration.default({
      enabled: true,
      requestsPerMinute: 120
    }),
    discordArchive: communitySettingsFields.discordArchive.default({
      enabled: true,
      autoCollect: true,
      channelId: null,
      maxStorageMiB: 1024,
      maxChannels: 1,
      searchModel: 'gpt-5-mini',
      searchRoleId: null
    }),
    personas: communitySettingsFields.personas.default([]),
    memeSearch: communitySettingsFields.memeSearch.default(null),
    reactionForward: communitySettingsFields.reactionForward.default(null),
    messageCommands: communitySettingsFields.messageCommands.default({
      enabled: true,
      prefix: '!!'
    }),
    roleChat: communitySettingsFields.roleChat.default(null),
    disabledCommands: communitySettingsFields.disabledCommands.default([]),
    inviteChannelId: communitySettingsFields.inviteChannelId.default(null),
    kickvoteChannelId: communitySettingsFields.kickvoteChannelId.default(null),
    kickvoteThreshold: communitySettingsFields.kickvoteThreshold.default(7),
    kickvoteIdleMinutes: communitySettingsFields.kickvoteIdleMinutes.default(30),
    inviteMaxAgeHours: communitySettingsFields.inviteMaxAgeHours.default(12),
    inviteCooldownHours: communitySettingsFields.inviteCooldownHours.default(24),
    anonymousName: communitySettingsFields.anonymousName.default('???'),
    foods: communitySettingsFields.foods.default(null)
  })
  .strict()

export const manageCommunitySettingsSchema = z.object({
  action: z.enum([
    'get',
    'update',
    'reset',
    'reset-message-replies',
    'reset-reaction-forwards',
    'reset-message-edit-history',
    'reset-chat-moderation',
    'reset-role-chat-relationships'
  ]),
  // A PATCH must not inject defaults for omitted fields (Zod 4 also applies defaults
  // inside optional fields). Keep the update schema free of defaults.
  settings: z
    .object({
      ...communitySettingsFields,
      personas: personasSchema.refine(
        (items) =>
          items.every((item) => !personaContainsRelationshipPolicy(`${item.name}\n${item.prompt}`)),
        '페르소나에는 호감도·혐오도 관련 내용을 넣을 수 없습니다.'
      )
    })
    .strict()
    .partial()
    .optional()
})

export type CommunitySettings = z.infer<typeof communitySettingsSchema>

function parseCommunitySettings(raw: string): CommunitySettings {
  // Fail closed on corrupt configuration instead of silently re-enabling moderation actions.
  const stored: unknown = JSON.parse(raw)
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    const fields = { ...stored } as Record<string, unknown>
    if (
      fields.discordArchive &&
      typeof fields.discordArchive === 'object' &&
      !Array.isArray(fields.discordArchive)
    ) {
      const archive = { ...fields.discordArchive } as Record<string, unknown>
      fields.discordArchive = archive
    }
    if (fields.roleChat && typeof fields.roleChat === 'object' && !Array.isArray(fields.roleChat)) {
      // Existing configurations must keep working after removing these obsolete limits.
      const roleChat = { ...fields.roleChat } as Record<string, unknown>
      delete roleChat.cooldownSeconds
      delete roleChat.requestsPerHour
      fields.roleChat = roleChat
    }
    return communitySettingsSchema.parse(fields)
  }
  return communitySettingsSchema.parse(stored)
}

export function loadCommunitySettings(): CommunitySettings {
  const raw = getStoredValue(COMMUNITY_SETTINGS_KEY)
  if (raw !== undefined) return parseCommunitySettings(raw)
  const legacy = listStoredKeys().filter((key) => /^community:settings:\d{17,20}$/.test(key))
  if (!legacy.length) {
    const defaults = communitySettingsSchema.parse({})
    setStoredValue(COMMUNITY_SETTINGS_KEY, JSON.stringify(defaults))
    return defaults
  }
  const previous = legacy.map((key) => parseCommunitySettings(getStoredValue(key)!))
  const serialized = JSON.stringify(previous[0])
  if (previous.some((settings) => JSON.stringify(settings) !== serialized)) {
    throw new Error('기존 서버 설정이 서로 다릅니다. /a에서 전역 설정을 초기화한 뒤 설정하세요.')
  }
  // Keep old keys as backups; all current readers use only the single global key.
  setStoredValue(COMMUNITY_SETTINGS_KEY, serialized)
  return previous[0]!
}

export function manageCommunitySettings(input: unknown): CommunitySettings {
  const { action, settings } = manageCommunitySettingsSchema.parse(input)
  if (action === 'reset') {
    // An explicit global default prevents legacy backups from being restored on the next read.
    setStoredValue(COMMUNITY_SETTINGS_KEY, JSON.stringify(communitySettingsSchema.parse({})))
  }
  if (action === 'reset-role-chat-relationships')
    deleteStoredValue('community:role-chat-relationships')
  if (action === 'reset-chat-moderation') deleteStoredValue('community:chat-moderation')
  const resetPrefix =
    action === 'reset-message-replies'
      ? 'community:message-bot:'
      : action === 'reset-reaction-forwards'
        ? 'community:reaction-forward:'
        : action === 'reset-message-edit-history'
          ? 'community:message-edit-history:'
          : null
  if (resetPrefix) {
    for (const key of listStoredKeys()) if (key.startsWith(resetPrefix)) deleteStoredValue(key)
  }
  if (action === 'update') {
    if (!settings) throw new Error('settings is required')
    const next = communitySettingsSchema.parse({ ...loadCommunitySettings(), ...settings })
    setStoredValue(COMMUNITY_SETTINGS_KEY, JSON.stringify(next))
  }
  return loadCommunitySettings()
}
