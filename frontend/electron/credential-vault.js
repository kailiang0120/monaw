const SECRET_FIELDS = Object.freeze({
  openai: { storeKey: 'openai_api_key', backendField: 'openai_api_key' },
  google: { storeKey: 'google_api_key', backendField: 'google_api_key' },
  tavily: { storeKey: 'tavily_api_key', backendField: 'tavily_api_key' },
  keenable: { storeKey: 'keenable_api_key', backendField: 'keenable_api_key' },
  telegramBot: { storeKey: 'telegram_bot_token', backendField: 'telegram_bot_token' },
})

const ENCRYPTED_PREFIX = 'safe:v1:'

// Each local model service has its own key, "local:<service id>". They share one entry in
// the store, a map from service ID to a separately encrypted value.
const LOCAL_KEYS = 'local_api_keys'
const LOCAL_CREDENTIAL = /^local:([a-z0-9]{1,32})$/
// Before Monaw could hold several services, the only one had this entry. It is now "default".
const FIRST_LOCAL_KEY = 'local_api_key'

/** Whether an ID names a credential this vault may hold. */
function isCredentialId(id) {
  return typeof id === 'string' && (Object.hasOwn(SECRET_FIELDS, id) || LOCAL_CREDENTIAL.test(id))
}

function assertCredentialId(id) {
  if (!isCredentialId(id)) throw new Error(`Unsupported credential id: ${String(id)}`)
  return id
}

/** The settings change that gives the backend one credential, or removes it with ''. */
function backendUpdate(id, value) {
  const service = LOCAL_CREDENTIAL.exec(assertCredentialId(id))
  return service ? { [LOCAL_KEYS]: { [service[1]]: value } } : { [SECRET_FIELDS[id].backendField]: value }
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX)
}

function assertCredentialValue(value) {
  if (typeof value !== 'string') throw new Error('Credential values must be strings')
  if (value.length > 64 * 1024) throw new Error('Credential value is too large')
  return value
}

function createCredentialVault({
  safeStorage,
  store,
  legacyData = {},
  deleteLegacyValue = () => {},
}) {
  function requireEncryption() {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS-backed credential encryption is unavailable')
    }
  }

  function encrypt(value) {
    requireEncryption()
    const encrypted = safeStorage.encryptString(value)
    return `${ENCRYPTED_PREFIX}${Buffer.from(encrypted).toString('base64')}`
  }

  function decrypt(storedValue) {
    requireEncryption()
    if (typeof storedValue !== 'string' || !storedValue.startsWith(ENCRYPTED_PREFIX)) {
      throw new Error('Credential is not stored in the encrypted format')
    }
    return safeStorage.decryptString(
      Buffer.from(storedValue.slice(ENCRYPTED_PREFIX.length), 'base64'),
    )
  }

  function localKeys() {
    const saved = store.get(LOCAL_KEYS)
    return saved && typeof saved === 'object' ? { ...saved } : {}
  }

  function setLocalKey(service, storedValue) {
    const keys = localKeys()
    if (storedValue) keys[service] = storedValue
    else delete keys[service]
    if (Object.keys(keys).length > 0) store.set(LOCAL_KEYS, keys)
    else store.delete(LOCAL_KEYS)
  }

  function migrate() {
    requireEncryption()
    const firstLocalKey = store.get(FIRST_LOCAL_KEY)
    if (isEncrypted(firstLocalKey)) {
      if (!localKeys().default) setLocalKey('default', firstLocalKey)
      store.delete(FIRST_LOCAL_KEY)
    }
    for (const { storeKey } of Object.values(SECRET_FIELDS)) {
      const currentValue = store.get(storeKey)
      if (typeof currentValue === 'string' && currentValue.startsWith(ENCRYPTED_PREFIX)) {
        deleteLegacyValue(storeKey)
        continue
      }
      const plaintext = typeof currentValue === 'string' && currentValue
        ? currentValue
        : typeof legacyData[storeKey] === 'string'
          ? legacyData[storeKey]
          : ''
      if (!plaintext) continue
      const encrypted = encrypt(plaintext)
      if (decrypt(encrypted) !== plaintext) {
        throw new Error(`Credential migration verification failed for ${storeKey}`)
      }
      store.set(storeKey, encrypted)
      deleteLegacyValue(storeKey)
    }
    for (const key of Object.keys(legacyData)) {
      legacyData[key] = ''
    }
  }

  function status() {
    return {
      ...Object.fromEntries(
        Object.entries(SECRET_FIELDS).map(([id, { storeKey }]) => [id, isEncrypted(store.get(storeKey))]),
      ),
      localServices: Object.entries(localKeys()).filter(([, value]) => isEncrypted(value)).map(([id]) => id),
    }
  }

  function setCredential(id, value) {
    const service = LOCAL_CREDENTIAL.exec(assertCredentialId(id))
    const plaintext = assertCredentialValue(value)
    if (service) {
      setLocalKey(service[1], plaintext && encrypt(plaintext))
      return
    }
    const { storeKey } = SECRET_FIELDS[id]
    if (!plaintext) {
      store.delete(storeKey)
      deleteLegacyValue(storeKey)
      return
    }
    store.set(storeKey, encrypt(plaintext))
    deleteLegacyValue(storeKey)
  }

  function deleteCredential(id) {
    const service = LOCAL_CREDENTIAL.exec(assertCredentialId(id))
    if (service) {
      setLocalKey(service[1], '')
      return
    }
    const { storeKey } = SECRET_FIELDS[id]
    store.delete(storeKey)
    deleteLegacyValue(storeKey)
  }

  function backendPayload() {
    const payload = {}
    for (const { storeKey, backendField } of Object.values(SECRET_FIELDS)) {
      const storedValue = store.get(storeKey)
      if (typeof storedValue === 'string' && storedValue.startsWith(ENCRYPTED_PREFIX)) {
        payload[backendField] = decrypt(storedValue)
      }
    }
    const local = Object.entries(localKeys()).filter(([, value]) => isEncrypted(value))
    if (local.length > 0) {
      payload[LOCAL_KEYS] = Object.fromEntries(local.map(([id, value]) => [id, decrypt(value)]))
    }
    return payload
  }

  return {
    migrate,
    status,
    setCredential,
    deleteCredential,
    backendPayload,
  }
}

module.exports = {
  ENCRYPTED_PREFIX,
  SECRET_FIELDS,
  backendUpdate,
  createCredentialVault,
  isCredentialId,
}
