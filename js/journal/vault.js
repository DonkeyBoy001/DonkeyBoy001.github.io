/* 令牌用密码加密后存在这台设备上；解开的令牌只留在内存里，关掉页面就要重新登录 */
const KEY = 'journal-vault';
const ITERATIONS = 600000;

const toText = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const toBytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export const hasVault = () => localStorage.getItem(KEY) !== null;
export const clearVault = () => localStorage.removeItem(KEY);

export async function lock(token, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
  localStorage.setItem(KEY, JSON.stringify({ iterations: ITERATIONS, salt: toText(salt), iv: toText(iv), data: toText(data) }));
}

// 密码不对时返回 null
export async function unlock(password) {
  const vault = JSON.parse(localStorage.getItem(KEY));
  const key = await deriveKey(password, toBytes(vault.salt), vault.iterations);
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toBytes(vault.iv) }, key, toBytes(vault.data)));
  } catch (e) {
    return null;
  }
}
