const key = 'GOOGLE_CONTACTS_CLIENT_JSON'

export function googleContactsClient(raw = process.env[key]) {
  if (!raw) throw new Error(`Missing ${key}`)
  let client
  try {
    client = JSON.parse(raw)?.installed
  } catch {
    // JSON parser errors can include the secret.
    throw new Error(`Invalid JSON in ${key}`)
  }
  if (
    typeof client?.client_id !== 'string' ||
    !client.client_id.endsWith('.apps.googleusercontent.com') ||
    typeof client.client_secret !== 'string' ||
    !client.client_secret.trim() ||
    client.token_uri !== 'https://oauth2.googleapis.com/token' ||
    client.auth_uri !== 'https://accounts.google.com/o/oauth2/auth'
  ) {
    throw new Error(`Expected Google desktop OAuth credentials in ${key}`)
  }
  return {
    clientId: client.client_id,
    clientSecret: client.client_secret,
    authorizationUrl: client.auth_uri,
    tokenUrl: client.token_uri,
  }
}

if (import.meta.main) {
  googleContactsClient()
  console.log('Google Contacts desktop OAuth client configuration is valid.')
}
