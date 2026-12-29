/** Official Sign in with ChatGPT (OSS token sharing) endpoints and parameters. */

export const CHATGPT_APP_NAME = 'HWP/HWPX AI Editor'

export const CHATGPT_ISSUER = 'https://auth.openai.com'
export const CHATGPT_DISCOVERY_URL = 'https://auth.openai.com/.well-known/openid-configuration'
export const CHATGPT_AUTHORIZATION_ENDPOINT = 'https://auth.openai.com/api/accounts/authorize'
export const CHATGPT_TOKEN_ENDPOINT = 'https://auth.openai.com/api/accounts/oauth/token'
export const CHATGPT_JWKS_URI = 'https://auth.openai.com/.well-known/jwks.json'

export const CHATGPT_RESOURCE = 'https://api.openai.com/v1'
export const CHATGPT_MODELS_URL = 'https://api.openai.com/v1/models'
export const CHATGPT_RESPONSES_URL = 'https://api.openai.com/v1/responses'

export const CHATGPT_DYNAMIC_CLIENT_ID = 'dynamic_agent_client'
export const CHATGPT_CALLBACK_PATH = '/auth/callback'
export const CHATGPT_CALLBACK_HOST = '127.0.0.1'
export const CHATGPT_PREFERRED_CALLBACK_PORT = 1455

export const CHATGPT_IDENTITY_SCOPES = ['openid', 'profile', 'email'] as const
export const CHATGPT_PLAN_SCOPES = ['offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'] as const
export const CHATGPT_REQUESTED_SCOPE = [...CHATGPT_IDENTITY_SCOPES, ...CHATGPT_PLAN_SCOPES].join(' ')
export const CHATGPT_PLAN_SCOPE = 'chatgpt.tokens.use.direct'

export const CHATGPT_USAGE_SETTINGS_URL = 'https://chatgpt.com/settings/usage'

export const CHATGPT_SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000
export const CHATGPT_REFRESH_SKEW_MS = 60_000

export const CHATGPT_TERMINAL_REFRESH_ERRORS = [
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused'
] as const
