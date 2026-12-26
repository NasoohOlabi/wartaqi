import assert from 'node:assert/strict'
import test from 'node:test'
import { hasContactsScope, verifyWartaqiGoogleContactsTarget } from './connect-google-contacts.mjs'
import { googleContactsClient } from './google-contacts-client.mjs'

const desktop = {
  client_id: 'synthetic.apps.googleusercontent.com',
  client_secret: 'synthetic-secret',
  token_uri: 'https://oauth2.googleapis.com/token',
  auth_uri: 'https://accounts.google.com/o/oauth2/auth',
}

test('requires a complete Google Contacts scope in the OAuth grant', () => {
  const contacts = 'https://www.googleapis.com/auth/contacts'
  assert.equal(hasContactsScope(contacts), true)
  assert.equal(hasContactsScope(`openid ${contacts} email`), true)
  for (const grant of [
    '',
    'openid email',
    `${contacts}.readonly`,
    `https://example.org/${contacts}`,
    'https://www.googleapis.com.example.org/auth/contacts',
  ]) {
    assert.equal(hasContactsScope(grant), false)
  }
})

test('accepts only a Google desktop client with the expected Google endpoints', () => {
  assert.deepEqual(googleContactsClient(JSON.stringify({ installed: desktop })), {
    clientId: desktop.client_id,
    clientSecret: desktop.client_secret,
    authorizationUrl: desktop.auth_uri,
    tokenUrl: desktop.token_uri,
  })
  assert.throws(() => googleContactsClient(JSON.stringify({ web: desktop })))
  for (const override of [
    { token_uri: 'https://example.org/token' },
    { auth_uri: 'https://example.org/authorize' },
    { client_secret: ' ' },
  ]) {
    assert.throws(() =>
      googleContactsClient(JSON.stringify({ installed: { ...desktop, ...override } })),
    )
  }
  assert.throws(() => googleContactsClient('malformed synthetic-secret'), {
    message: 'Invalid JSON in GOOGLE_CONTACTS_CLIENT_JSON',
  })
})

test('allows an initial connection only for the Wartaqi production web service', () => {
  const wartaqi = {
    RAILWAY_PROJECT_ID: 'c6fef2bc-da82-436b-b359-7a6bff9ff753',
    RAILWAY_SERVICE_NAME: 'wartaqi',
    RAILWAY_ENVIRONMENT_NAME: 'production',
  }
  assert.doesNotThrow(() => verifyWartaqiGoogleContactsTarget(wartaqi))
  for (const override of [
    { RAILWAY_PROJECT_ID: 'synthetic-other-project' },
    { RAILWAY_SERVICE_NAME: 'ashbal' },
    { RAILWAY_ENVIRONMENT_NAME: 'preview' },
    { GOOGLE_CONTACTS_REFRESH_TOKEN: 'synthetic-existing-grant' },
  ]) {
    assert.throws(() => verifyWartaqiGoogleContactsTarget({ ...wartaqi, ...override }))
  }
})
