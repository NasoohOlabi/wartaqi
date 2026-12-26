import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { z } from 'zod'
import { googleContactsClient } from './google-contacts-client.mjs'

const project = 'c6fef2bc-da82-436b-b359-7a6bff9ff753'
const service = 'wartaqi'
const environment = 'production'
const target = ['--project', project, '--environment', environment, '--service', service]
const scope = 'https://www.googleapis.com/auth/contacts'

export function hasContactsScope(grantedScopes) {
  return grantedScopes.split(' ').some((granted) => granted === scope)
}

export function verifyWartaqiGoogleContactsTarget(variables) {
  if (
    variables.RAILWAY_PROJECT_ID !== project ||
    variables.RAILWAY_SERVICE_NAME !== service ||
    variables.RAILWAY_ENVIRONMENT_NAME !== environment ||
    variables.GOOGLE_CONTACTS_REFRESH_TOKEN
  ) {
    throw new Error('Expected Wartaqi production without an existing Google Contacts grant.')
  }
}

function railway(args, input) {
  return execFileSync(process.env.RAILWAY_CLI || 'railway', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 45_000,
    windowsHide: true,
  })
}

function verifiedVariables() {
  const variables = JSON.parse(railway(['variable', 'list', ...target, '--json']))
  verifyWartaqiGoogleContactsTarget(variables)
  return variables
}

function openConsent(url) {
  console.log(
    'Choose the shared mosque account to connect to Wartaqi production. Open the consent link on this computer.',
  )
  if (process.platform !== 'win32') {
    console.log(url)
    return
  }
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', 'Start-Process -FilePath $env:WARTAQI_CONTACTS_CONSENT_URL'],
    {
      env: { ...process.env, WARTAQI_CONTACTS_CONSENT_URL: url },
      stdio: 'ignore',
      timeout: 10_000,
      windowsHide: true,
    },
  )
}

async function authorize(client) {
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const redirect = `http://127.0.0.1:${server.address().port}`
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: `openid email ${scope}`,
    access_type: 'offline',
    prompt: 'select_account consent',
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })

  const timer = setTimeout(() => server.close(), 300_000)
  try {
    const code = await new Promise((resolve, reject) => {
      server.once('close', () => reject(new Error('Consent timed out.')))
      server.on('request', (req, res) => {
        const query = new URLSearchParams(req.url?.slice(2))
        if (req.method !== 'GET' || !req.url?.startsWith('/?') || query.get('state') !== state) {
          res.writeHead(400).end()
          return
        }
        res
          .writeHead(200, {
            'Content-Type': 'text/plain',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          })
          .end('Return to the terminal to check the connection.')
        const code = query.get('code')
        if (code) resolve(code)
        else reject(new Error('Consent was denied.'))
      })
      openConsent(`${client.authorizationUrl}?${params}`)
    })
    return { redirect, code, verifier }
  } finally {
    clearTimeout(timer)
    server.close()
  }
}

async function googleResponse(url, options) {
  const response = await fetch(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error('Google authorization failed.')
  return response.json()
}

async function connect() {
  const credentials = verifiedVariables().GOOGLE_CONTACTS_CLIENT_JSON
  const client = googleContactsClient(credentials ?? '')
  const { redirect, code, verifier } = await authorize(client)
  const token = z
    .object({
      refresh_token: z.string().min(1),
      access_token: z.string().min(1),
      scope: z.string(),
    })
    .parse(
      await googleResponse(client.tokenUrl, {
        method: 'POST',
        body: new URLSearchParams({
          client_id: client.clientId,
          client_secret: client.clientSecret,
          redirect_uri: redirect,
          code,
          code_verifier: verifier,
          grant_type: 'authorization_code',
        }),
      }),
    )
  if (!hasContactsScope(token.scope)) throw new Error('Contacts scope was not granted.')

  const { email } = z.object({ email_verified: z.literal(true), email: z.email() }).parse(
    await googleResponse('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token.access_token}` },
    }),
  )
  if (verifiedVariables().GOOGLE_CONTACTS_CLIENT_JSON !== credentials) {
    throw new Error('The Wartaqi OAuth client changed during consent.')
  }
  railway(
    ['variable', 'set', ...target, '--stdin', '--skip-deploys', 'GOOGLE_CONTACTS_EMAIL'],
    email,
  )
  railway(
    ['variable', 'set', ...target, '--stdin', 'GOOGLE_CONTACTS_REFRESH_TOKEN'],
    token.refresh_token,
  )
  console.log(
    'Shared Google Contacts connected. Check the account shown in Wartaqi Community before creating a contact.',
  )
}

if (import.meta.main) {
  connect().catch(() => {
    console.error(
      'Connection failed. Check the Wartaqi production target, Railway CLI, existing grant, OAuth consent and People API access.',
    )
    process.exitCode = 1
  })
}
