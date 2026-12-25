import {
  GetBucketPolicyCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3'
import { isDeepStrictEqual } from 'node:util'
import type { HtmlHostingSettings } from './settings.js'

export const COMMUNITY_HTML_PREFIX = 'community-html/'

export function createHtmlStorage(settings: HtmlHostingSettings): S3Client {
  return new S3Client({
    endpoint: settings.endpoint,
    region: settings.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    maxAttempts: 1
  })
}

export async function ensurePublicHtmlPolicy(client: S3Client, bucket: string): Promise<void> {
  let policy: { Version?: string; Statement: unknown }
  try {
    const result = await client.send(new GetBucketPolicyCommand({ Bucket: bucket }), {
      abortSignal: AbortSignal.timeout(10_000)
    })
    policy = JSON.parse(result.Policy ?? '')
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'NoSuchBucketPolicy') throw error
    policy = { Version: '2012-10-17', Statement: [] }
  }

  const statements = Array.isArray(policy?.Statement) ? policy.Statement : [policy?.Statement]
  if (
    statements.some(
      (statement) => !statement || typeof statement !== 'object' || Array.isArray(statement)
    )
  )
    throw new Error('Invalid bucket policy')

  const publicRead = {
    Sid: 'SolverCommunityHtmlRead',
    Effect: 'Allow',
    Principal: { AWS: ['*'] },
    Action: ['s3:GetObject'],
    Resource: [`arn:aws:s3:::${bucket}/${COMMUNITY_HTML_PREFIX}*`]
  }
  const existing = statements.find((statement) => statement.Sid === publicRead.Sid)
  if (existing) {
    if (isDeepStrictEqual(existing, publicRead)) return
    throw new Error('Bucket policy statement ID already in use')
  }

  await client.send(
    new PutBucketPolicyCommand({
      Bucket: bucket,
      Policy: JSON.stringify({ ...policy, Statement: [...statements, publicRead] })
    }),
    { abortSignal: AbortSignal.timeout(10_000) }
  )
}

export async function uploadPublicHtml(
  client: S3Client,
  settings: HtmlHostingSettings,
  id: string,
  html: Buffer,
  contentType = 'text/html'
): Promise<string> {
  const key = `${COMMUNITY_HTML_PREFIX}${id}.html`
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: settings.bucket,
        Key: key,
        Body: html,
        ContentType: contentType,
        // The dedicated public gateway can serve inline with CSP. Other S3 URLs download.
        ContentDisposition: 'attachment',
        IfNoneMatch: '*'
      }),
      { abortSignal: AbortSignal.timeout(10_000) }
    )
  } catch (error) {
    // A duplicate event can reuse the same object without rewriting it.
    if (!(error instanceof Error) || error.name !== 'PreconditionFailed') throw error
  }

  const url = `${settings.publicBaseUrl}/${key}`
  const response = await fetch(url, {
    method: 'HEAD',
    redirect: 'error',
    signal: AbortSignal.timeout(5_000)
  })
  const disposition = response.headers.get('content-disposition')?.split(';', 1)[0]?.trim()
  const sandboxed = response.headers
    .get('content-security-policy')
    ?.toLowerCase()
    .split(',')
    .some((policy) => {
      const sandbox = policy
        .split(';')
        .map((directive) => directive.trim())
        .find((directive) => /^sandbox(?:\s|$)/.test(directive))
      return sandbox !== undefined && !sandbox.split(/\s+/).includes('allow-same-origin')
    })
  if (
    response.status !== 200 ||
    response.headers.get('content-type')?.split(';', 1)[0]?.trim() !== 'text/html' ||
    (disposition !== 'attachment' && !sandboxed)
  ) {
    throw new Error('HTML object did not pass the anonymous URL check')
  }
  return url
}
