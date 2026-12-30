// Como as chaves de API do Boby ficam guardadas.
//
// Preferência: chaveiro do sistema via safeStorage do Electron.
// No Linux, o backend "basic_text" NÃO é chaveiro de verdade (usa
// senha fixa conhecida), então ele conta como indisponível aqui.
//
// Sem chaveiro seguro, fallback local: AES-256-GCM com uma
// chave-mestra aleatória de 32 bytes guardada FORA do banco, em
// arquivo próprio no userData com permissão 600. O banco sozinho
// não revela a chave; quem já tem acesso à conta/arquivos do
// usuário, sim — a UI avisa isso sem rodeio. Nunca texto puro.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const MASTER_KEY_FILENAME = 'boby-secret.key'
const MASTER_KEY_BYTES = 32
const LOCAL_PREFIX = 'local:v1:'
const SYSTEM_PREFIX = 'system:v1:'

export function systemEncryptionAvailable(safeStorage, platform = process.platform) {
  try {
    if (!safeStorage?.isEncryptionAvailable()) return false
    if (platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
      const backend = safeStorage.getSelectedStorageBackend()
      // basic_text = senha fixa, não protege nada. unknown = não dá
      // pra afirmar que protege; nos dois casos usa o fallback local.
      if (backend === 'basic_text' || backend === 'unknown') return false
    }
    return true
  } catch {
    return false
  }
}

export function storedKeyStorage(value) {
  if (!value) return null
  if (String(value).startsWith(LOCAL_PREFIX)) return 'local'
  if (String(value).startsWith(SYSTEM_PREFIX)) return 'system'
  // Formato antigo, antes dos prefixos: safeStorage puro em base64.
  return 'system'
}

function masterKeyPath(userDataDir) {
  return path.join(userDataDir, MASTER_KEY_FILENAME)
}

function parseMasterKey(raw) {
  const text = String(raw ?? '').trim()
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) return null
  const key = Buffer.from(text, 'base64')
  return key.length === MASTER_KEY_BYTES && key.toString('base64') === text ? key : null
}

function restrictPermissions(filePath) {
  if (process.platform === 'win32') return
  fs.chmodSync(filePath, 0o600)
  const mode = fs.statSync(filePath).mode & 0o777
  if (mode & 0o077) {
    throw new Error(
      'Não consegui restringir a permissão do arquivo da chave-mestra do Boby (precisa ser 600). ' +
        'Confere as permissões da pasta de dados do Home Lab e tenta de novo.'
    )
  }
}

function readMasterKey(userDataDir, { repairInvalid = false } = {}) {
  const filePath = masterKeyPath(userDataDir)
  let stat
  try {
    stat = fs.lstatSync(filePath)
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }

  // Symlink ou qualquer coisa que não seja arquivo comum: não segue.
  // Na hora de salvar, afasta o inválido (preservado) e cria um novo,
  // pra nunca recusar salvar a chave por causa de arquivo quebrado.
  const key = stat.isFile() ? parseMasterKey(fs.readFileSync(filePath, 'utf8')) : null
  if (!key) {
    if (!repairInvalid) return null
    const aside = `${filePath}.invalid-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    fs.renameSync(filePath, aside)
    if (stat.isFile()) {
      try { restrictPermissions(aside) } catch { /* arquivo afastado, já não é usado */ }
    }
    return null
  }

  restrictPermissions(filePath)
  return key
}

function ensureMasterKey(userDataDir) {
  fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    try { fs.chmodSync(userDataDir, 0o700) } catch { /* pasta do app; o arquivo 600 é a barreira */ }
  }

  const existing = readMasterKey(userDataDir, { repairInvalid: true })
  if (existing) return existing

  const key = crypto.randomBytes(MASTER_KEY_BYTES)
  const filePath = masterKeyPath(userDataDir)
  let fd
  try {
    fd = fs.openSync(filePath, 'wx', 0o600)
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
    // Outra gravação criou entre a leitura e agora: usa a que existe.
    const raced = readMasterKey(userDataDir, { repairInvalid: true })
    if (raced) return raced
    return ensureMasterKey(userDataDir)
  }
  try {
    fs.writeFileSync(fd, `${key.toString('base64')}\n`, 'utf8')
    fs.fsyncSync(fd)
  } catch (err) {
    try { fs.closeSync(fd) } catch { /* já fechado */ }
    try { fs.unlinkSync(filePath) } catch { /* parcial removido ou já sumiu */ }
    throw err
  }
  fs.closeSync(fd)
  restrictPermissions(filePath)
  return key
}

function encryptLocal(apiKey, userDataDir) {
  const masterKey = ensureMasterKey(userDataDir)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv)
  const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${LOCAL_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`
}

function decryptLocal(value, userDataDir) {
  const parts = String(value).slice(LOCAL_PREFIX.length).split(':')
  if (parts.length !== 3) return null
  const masterKey = readMasterKey(userDataDir)
  if (!masterKey) return null
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, Buffer.from(parts[0], 'base64url'))
    decipher.setAuthTag(Buffer.from(parts[1], 'base64url'))
    return Buffer.concat([
      decipher.update(Buffer.from(parts[2], 'base64url')),
      decipher.final()
    ]).toString('utf8')
  } catch {
    return null
  }
}

/**
 * Criptografa pra guardar no banco. Chaveiro do sistema quando ele é
 * de verdade; senão, fallback local. Nunca devolve texto puro.
 * @returns {{ value: string, storage: 'system' | 'local' }}
 */
export function encryptApiKey(apiKey, { safeStorage, userDataDir }) {
  if (systemEncryptionAvailable(safeStorage)) {
    try {
      return {
        value: SYSTEM_PREFIX + safeStorage.encryptString(apiKey).toString('base64'),
        storage: 'system'
      }
    } catch {
      // Chaveiro disse que dava mas falhou na hora: cai pro local em
      // vez de recusar salvar.
    }
  }
  return { value: encryptLocal(apiKey, userDataDir), storage: 'local' }
}

/**
 * @returns {{ apiKey: string, storage: 'system' | 'local', needsMigration: boolean } | null}
 * needsMigration: valor antigo protegido só pelo basic_text (senha
 * fixa) — quem chamou deve regravar com encryptApiKey.
 */
export function decryptApiKey(value, { safeStorage, userDataDir }) {
  if (!value) return null
  const text = String(value)

  if (text.startsWith(LOCAL_PREFIX)) {
    const apiKey = decryptLocal(text, userDataDir)
    return apiKey ? { apiKey, storage: 'local', needsMigration: false } : null
  }

  const legacy = !text.startsWith(SYSTEM_PREFIX)
  const payload = legacy ? text : text.slice(SYSTEM_PREFIX.length)
  const secureSystem = systemEncryptionAvailable(safeStorage)
  // Valor novo do chaveiro só abre no chaveiro de verdade. Valor
  // antigo pode ter sido gravado pelo basic_text; tenta abrir uma
  // vez pra migrar pro fallback local, sem continuar dependendo dele.
  if (!secureSystem && !(legacy && safeStorage?.isEncryptionAvailable?.())) return null
  try {
    const apiKey = safeStorage.decryptString(Buffer.from(payload, 'base64'))
    if (!apiKey) return null
    return { apiKey, storage: 'system', needsMigration: legacy && !secureSystem }
  } catch {
    return null
  }
}
