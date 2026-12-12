import { APIConnectionError, APIConnectionTimeoutError, APIError, APIUserAbortError } from 'openai'

export class RoleChatFailure extends Error {}

const discordStatusReasons = new Map<number, string>([
  [400, 'Discord가 요청을 거부했습니다.'],
  [401, 'Discord 인증에 실패했습니다.'],
  [403, 'Discord의 접근 또는 작업 권한이 부족합니다.'],
  [404, 'Discord에서 대상 메시지나 채널을 찾지 못했습니다.'],
  [429, 'Discord 요청 한도에 도달했습니다.']
])

export function roleChatDiscordFailure(error: unknown, action: string): RoleChatFailure {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
    const reason = discordStatusReasons.get(status) ?? 'Discord가 HTTP 오류를 반환했습니다.'
    return new RoleChatFailure(`${action} ${reason} (HTTP ${status})`)
  }
  return new RoleChatFailure(action)
}

const providerReasons = new Map<string, string>([
  ['server_error', '모델 서비스 내부 오류'],
  ['rate_limit_exceeded', '모델 서비스 요청 한도 초과'],
  ['insufficient_quota', '모델 서비스 사용량 또는 결제 한도 초과'],
  ['billing_hard_limit_reached', '모델 서비스 결제 한도 초과'],
  ['model_not_found', '설정된 모델을 찾을 수 없거나 사용할 권한이 없음'],
  ['invalid_api_key', '모델 서비스 인증 실패'],
  ['context_length_exceeded', '요청이 모델의 입력 길이 한도를 초과함'],
  ['invalid_prompt', '모델 서비스가 입력을 거부함'],
  ['data_residency_mismatch', '모델 서비스의 데이터 처리 지역 조건 불일치'],
  ['bio_policy', '모델 서비스 안전 정책에 따라 중단됨'],
  ['safety_system', '모델 서비스 안전 정책에 따라 중단됨'],
  ['content_filter', '모델 서비스 콘텐츠 필터에 의해 중단됨'],
  ['vector_store_timeout', '모델 서비스의 자료 검색 시간 초과'],
  ['timeout', '모델 서비스 처리 시간 초과'],
  ['invalid_image', '모델 서비스가 입력 이미지를 읽을 수 없음'],
  ['invalid_image_format', '입력 이미지 형식이 올바르지 않음'],
  ['invalid_base64_image', '입력 이미지 인코딩이 올바르지 않음'],
  ['invalid_image_url', '입력 이미지 URL이 올바르지 않음'],
  ['image_too_large', '입력 이미지가 너무 큼'],
  ['image_file_too_large', '입력 이미지 파일이 너무 큼'],
  ['image_too_small', '입력 이미지가 너무 작음'],
  ['image_parse_error', '모델 서비스가 입력 이미지를 해석하지 못함'],
  ['image_content_policy_violation', '입력 이미지가 콘텐츠 정책에 따라 거부됨'],
  ['invalid_image_mode', '입력 이미지 모드가 지원되지 않음'],
  ['unsupported_image_media_type', '입력 이미지의 미디어 형식이 지원되지 않음'],
  ['empty_image_file', '입력 이미지 파일이 비어 있음'],
  ['failed_to_download_image', '모델 서비스가 입력 이미지를 다운로드하지 못함'],
  ['image_file_not_found', '모델 서비스가 입력 이미지 파일을 찾지 못함']
])

export function roleChatProviderReason(code: unknown): string | undefined {
  if (typeof code !== 'string') return
  const reason = providerReasons.get(code)
  if (reason) return `${reason} (\`${code}\`)`
}

export function incompleteRoleChatReason(reason: unknown, maxOutputTokens: number): string {
  switch (reason) {
    case 'max_output_tokens':
      return `출력 토큰 한도(${maxOutputTokens.toLocaleString('ko-KR')}개)에 도달했습니다. 이 한도에는 모델의 추론 토큰도 포함됩니다.`
    case 'content_filter':
      return '모델 서비스의 콘텐츠 필터가 응답 생성을 중단했습니다.'
    case 'max_messages':
      return '모델 서비스의 메시지 수 한도에 도달했습니다.'
    case 'steered':
      return '모델 서비스가 새 입력을 처리하기 위해 이 응답을 중단했습니다.'
    default:
      return '모델 서비스가 응답을 미완료로 종료했으며, 표시할 수 있는 세부 사유가 없습니다.'
  }
}

export function roleChatTimeout(timeout: number): RoleChatFailure {
  return new RoleChatFailure(`응답 생성 제한 시간(${timeout / 1000}초)을 초과했습니다.`)
}

export function roleChatProviderFailure(
  error: unknown,
  signal: AbortSignal,
  timeout: number,
  fallback: string
): RoleChatFailure {
  if (error instanceof RoleChatFailure) return error
  if (signal.aborted) return roleChatTimeout(timeout)
  if (error && typeof error === 'object') {
    const { name, status, code } = error as { name?: unknown; status?: unknown; code?: unknown }
    if (error instanceof APIConnectionTimeoutError || name === 'TimeoutError')
      return roleChatTimeout(timeout)
    if (error instanceof APIUserAbortError || name === 'AbortError')
      return new RoleChatFailure('모델 서비스 연결이 취소되었습니다.')
    if (error instanceof APIConnectionError)
      return new RoleChatFailure('모델 서비스에 연결할 수 없습니다.')
    const reason = roleChatProviderReason(code)
    if (reason) return new RoleChatFailure(reason)
    if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
      const detail =
        status === 400 || status === 422
          ? '모델 서비스가 요청 형식이나 입력을 거부했습니다.'
          : status === 401 || status === 403
            ? '모델 서비스 인증 또는 접근 권한을 확인할 수 없습니다.'
            : status === 404
              ? '모델 서비스에서 요청한 모델이나 경로를 찾지 못했습니다.'
              : status === 408 || status === 504
                ? '모델 서비스의 요청 처리 시간이 초과되었습니다.'
                : status === 429
                  ? '모델 서비스의 요청 또는 사용량 한도에 도달했습니다.'
                  : status >= 500
                    ? '모델 서비스에서 서버 오류가 발생했습니다.'
                    : '모델 서비스가 요청을 거부했습니다.'
      return new RoleChatFailure(`${detail} (HTTP ${status})`)
    }
    if (error instanceof APIError)
      return new RoleChatFailure(
        '모델 서비스가 오류를 보고했으며, 표시할 수 있는 세부 사유가 없습니다.'
      )
  }
  return new RoleChatFailure(fallback)
}
