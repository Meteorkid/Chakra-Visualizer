// Chakra Visualizer 官方版授权：7 天试用 + 激活码（最多 3 台）+ 离线宽限。
//
// 许可证说明（诚实口径）：本项目源码以 MIT 许可证开源，任何人可自行
// 部署源码版，不受本授权门限制（自部署时可设
// VITE_SOFTWARE_LICENSE_ENABLED=false 关闭）。收费对应的是官方构建 /
// 官方托管、激活授权与支持服务，而不是源码本身。
//
// 授权服务 API（base URL 可通过 VITE_SOFTWARE_LICENSE_API_BASE 配置，
// 不硬编码任何密钥）：
//   POST {base}/trial       { productId, deviceId, deviceName }
//   POST {base}/activate    { productId, deviceId, deviceName, licenseKey }
//   POST {base}/refresh     { productId, deviceId, licenseKey?, activationToken? }
//   POST {base}/deactivate  { productId, deviceId, licenseKey?, activationToken? }

export const PRODUCT_ID = 'chakra-visualizer';
export const TRIAL_DAYS = 7;
export const MAX_DEVICES = 3;
export const OFFLINE_GRACE_DAYS = 3;
// 建议价（待 Meteorkid 确认定版，勿当作已定价对外承诺）。
export const SUGGESTED_PRICE_CNY = '¥6.9';
export const DEFAULT_API_BASE = 'https://www.imagentx.top/api/software-licenses';

export const LICENSE_STORAGE_KEY = 'chakra-visualizer:license:v1';
export const DEVICE_ID_STORAGE_KEY = 'chakra-visualizer:device-id:v1';

const DAY_MS = 24 * 60 * 60 * 1000;

export class LicenseError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'LicenseError';
    this.status = status;
    this.code = code;
  }
}

function viteEnv() {
  try {
    return import.meta.env || {};
  } catch {
    return {};
  }
}

/** 解析授权 API base URL：显式传入 > 环境变量 > 默认官方地址。 */
export function resolveApiBase(explicit, env = viteEnv()) {
  const raw = explicit || env.VITE_SOFTWARE_LICENSE_API_BASE || DEFAULT_API_BASE;
  return String(raw).trim().replace(/\/+$/, '');
}

/**
 * 授权门是否启用。官方构建/托管默认启用；MIT 源码自部署可设
 * VITE_SOFTWARE_LICENSE_ENABLED=false 关闭，不受限制。
 */
export function isLicenseEnabled(env = viteEnv()) {
  const raw = env.VITE_SOFTWARE_LICENSE_ENABLED;
  if (raw === undefined || raw === null || raw === '') return true;
  return !['false', '0', 'off', 'no'].includes(String(raw).trim().toLowerCase());
}

function defaultStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function getOrCreateDeviceId(storage = defaultStorage(), randomUUID) {
  try {
    const existing = storage?.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
  } catch { /* 存储不可用时退回临时 ID */ }
  const uuid = randomUUID
    || (typeof globalThis.crypto?.randomUUID === 'function'
      ? () => globalThis.crypto.randomUUID()
      : () => `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const id = uuid();
  try { storage?.setItem(DEVICE_ID_STORAGE_KEY, id); } catch { /* ignore */ }
  return id;
}

export function loadLicenseState(storage = defaultStorage()) {
  try {
    const raw = storage?.getItem(LICENSE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function saveLicenseState(state, storage = defaultStorage()) {
  try {
    if (state) storage?.setItem(LICENSE_STORAGE_KEY, JSON.stringify(state));
    else storage?.removeItem(LICENSE_STORAGE_KEY);
  } catch { /* 存储不可用时仅保留内存状态 */ }
  return state;
}

function toTime(value) {
  if (!value) return null;
  const t = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

function iso(time) {
  return new Date(time).toISOString();
}

/** 首次启动的本地试用记录（服务端不可达时兜底，之后与服务端取较早到期日）。 */
export function startLocalTrial(now = Date.now()) {
  return {
    status: 'trial',
    source: 'local',
    trialStartedAt: iso(now),
    trialEndsAt: iso(now + TRIAL_DAYS * DAY_MS),
    lastVerifiedAt: null,
    offlineGraceEndsAt: null,
  };
}

/**
 * 纯函数判定当前授权是否放行。
 * 返回 { allowed, phase, daysRemaining, endsAt, message }
 * phase: none | trial | active | offline-grace | expired | locked
 */
export function evaluateLicense(state, now = Date.now()) {
  if (!state) {
    return { allowed: false, phase: 'none', daysRemaining: 0, endsAt: null, message: '尚未开始试用。' };
  }

  if (state.status === 'active') {
    const expiresAt = toTime(state.expiresAt);
    if (expiresAt && now >= expiresAt) {
      return { allowed: false, phase: 'expired', daysRemaining: 0, endsAt: state.expiresAt, message: '授权已到期，请输入新的激活码继续使用。你的本地设置与数据已保留。' };
    }
    const graceEndsAt = toTime(state.offlineGraceEndsAt);
    // 已成功联网验证过、且离线宽限已过：需重新联网验证（联网时 refresh 会先刷新宽限）。
    if (graceEndsAt && now > graceEndsAt && state.needsOnlineVerification) {
      return { allowed: false, phase: 'locked', daysRemaining: 0, endsAt: state.offlineGraceEndsAt, message: '离线宽限期已结束，请联网后重新验证授权。你的本地设置与数据已保留。' };
    }
    if (graceEndsAt && now <= graceEndsAt && state.offline) {
      return {
        allowed: true, phase: 'offline-grace',
        daysRemaining: Math.max(0, Math.ceil((graceEndsAt - now) / DAY_MS)),
        endsAt: state.offlineGraceEndsAt,
        message: '当前处于离线宽限期，请尽快联网验证授权。',
      };
    }
    return { allowed: true, phase: 'active', daysRemaining: null, endsAt: state.expiresAt || null, message: '已激活。' };
  }

  // trial / expired / locked 均以试用到期时间为准
  const trialEndsAt = toTime(state.trialEndsAt);
  if (trialEndsAt && now < trialEndsAt) {
    return {
      allowed: true, phase: 'trial',
      daysRemaining: Math.max(1, Math.ceil((trialEndsAt - now) / DAY_MS)),
      endsAt: state.trialEndsAt,
      message: '免费试用中。',
    };
  }
  return {
    allowed: false, phase: 'expired', daysRemaining: 0,
    endsAt: state.trialEndsAt || null,
    message: '7 天免费试用已结束，请输入激活码继续使用。你的本地设置与数据已保留，不会被删除。',
  };
}

const ERROR_MESSAGES = [
  [/device.*(limit|exceed|max)|too many devices/i, `该激活码绑定的设备已达上限（最多 ${MAX_DEVICES} 台），请先在其他设备上解绑后再试。`],
  [/expired|expiry/i, '该激活码已到期，请确认后重试或联系支持。'],
  [/revoked|disabled|banned/i, '该激活码已被停用，请联系支持确认。'],
  [/not found|invalid|incorrect/i, '激活码无效，请检查输入是否正确（注意区分大小写与连字符）。'],
  [/rate|too many requests/i, '尝试次数过多，请稍后再试。'],
];

export function chineseErrorMessage(error, fallback = '授权服务暂时不可用，请稍后重试。') {
  if (!error) return fallback;
  if (error instanceof LicenseError && error.message) return error.message;
  // 已是中文的用户提示直接保留，不被 fallback 吞掉。
  if (error.message && /[一-鿿]/.test(error.message)) return error.message;
  const text = `${error.code || ''} ${error.message || ''}`;
  for (const [pattern, message] of ERROR_MESSAGES) {
    if (pattern.test(text)) return message;
  }
  if (error.status === 409) return `该激活码绑定的设备已达上限（最多 ${MAX_DEVICES} 台），请先在其他设备上解绑后再试。`;
  if (error.status === 400 || error.status === 404 || error.status === 422) return '激活码无效，请检查输入是否正确（注意区分大小写与连字符）。';
  if (error.status === 403 || error.status === 410) return '该激活码已到期或被停用，请联系支持确认。';
  if (error.status === 429) return '尝试次数过多，请稍后再试。';
  return fallback;
}

function unwrap(payload) {
  if (!payload || typeof payload !== 'object') return {};
  return payload.data && typeof payload.data === 'object' ? { ...payload, ...payload.data } : payload;
}

/** 把服务端响应归一化进本地状态；容忍字段命名差异，不臆造服务端未给的权益。 */
export function normalizeServerState(payload, previous, now = Date.now(), kind = 'refresh') {
  const data = unwrap(payload);
  const prev = previous || {};
  const serverStatus = String(data.status || data.state || '').toLowerCase();

  const trialEndsAt = data.trialEndsAt || data.trialExpiresAt || prev.trialEndsAt || null;
  const base = {
    ...prev,
    trialStartedAt: data.trialStartedAt || prev.trialStartedAt || null,
    // 本地兜底试用与服务端试用取较早到期日，避免离线重连后试用被延长。
    trialEndsAt: [trialEndsAt, prev.trialEndsAt]
      .filter(Boolean)
      .sort((a, b) => toTime(a) - toTime(b))[0] || null,
    maxDevices: data.maxDevices ?? data.deviceLimit ?? prev.maxDevices ?? MAX_DEVICES,
    deviceCount: data.deviceCount ?? data.devicesUsed ?? data.boundDevices ?? prev.deviceCount ?? null,
    lastVerifiedAt: iso(now),
    offlineGraceEndsAt: iso(now + OFFLINE_GRACE_DAYS * DAY_MS),
    offline: false,
    needsOnlineVerification: false,
    source: 'server',
  };

  const isActive = serverStatus === 'active' || serverStatus === 'activated'
    || kind === 'activate'
    || Boolean(data.activationToken || data.token) && kind !== 'trial';
  if (isActive && serverStatus !== 'trial' && serverStatus !== 'expired') {
    return {
      ...base,
      status: 'active',
      activatedAt: data.activatedAt || prev.activatedAt || iso(now),
      expiresAt: data.expiresAt || data.licenseExpiresAt || prev.expiresAt || null,
      activationToken: data.activationToken || data.token || prev.activationToken || null,
      licenseKey: prev.licenseKey || null,
    };
  }
  if (serverStatus === 'expired' || serverStatus === 'locked') {
    return { ...base, status: 'expired' };
  }
  return {
    ...base,
    status: 'trial',
    trialStartedAt: base.trialStartedAt || iso(now),
    trialEndsAt: base.trialEndsAt || iso(now + TRIAL_DAYS * DAY_MS),
  };
}

export function createLicenseApi({ baseUrl, fetchFn, env } = {}) {
  const base = resolveApiBase(baseUrl, env);
  const doFetch = fetchFn || ((...args) => globalThis.fetch(...args));

  async function post(path, body) {
    let response;
    try {
      response = await doFetch(`${base}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: PRODUCT_ID, ...body }),
      });
    } catch {
      throw new LicenseError('网络连接失败，请检查网络后重试。', { code: 'network' });
    }
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok) {
      const raw = unwrap(payload);
      const serverText = raw.message || raw.error || raw.code || '';
      const err = new LicenseError('', { status: response.status, code: raw.code || null });
      err.message = chineseErrorMessage({ ...err, message: serverText });
      throw err;
    }
    return payload || {};
  }

  return {
    baseUrl: base,
    trial: (device) => post('trial', device),
    activate: (device, licenseKey) => post('activate', { ...device, licenseKey }),
    refresh: (device, credential) => post('refresh', { ...device, ...credential }),
    deactivate: (device, credential) => post('deactivate', { ...device, ...credential }),
  };
}

function credentialOf(state) {
  const credential = {};
  if (state?.activationToken) credential.activationToken = state.activationToken;
  if (state?.licenseKey) credential.licenseKey = state.licenseKey;
  return credential;
}

function deviceInfo(storage) {
  let deviceName = 'Web 浏览器';
  try {
    deviceName = (globalThis.navigator?.userAgent || deviceName).slice(0, 120);
  } catch { /* ignore */ }
  return { deviceId: getOrCreateDeviceId(storage), deviceName };
}

/**
 * 启动时确保授权状态：
 * - 已激活：联网 refresh 续宽限；离线则在 3 天宽限内放行，超宽限锁定（保留数据与激活入口）。
 * - 未激活：向服务端登记/查询 7 天试用；服务端不可达且本地无记录时本地兜底开始试用。
 */
export async function ensureLicense({ api, storage = defaultStorage(), now = Date.now() } = {}) {
  const client = api || createLicenseApi();
  const device = deviceInfo(storage);
  let state = loadLicenseState(storage);

  if (state?.status === 'active') {
    try {
      const payload = await client.refresh(device, credentialOf(state));
      state = saveLicenseState(normalizeServerState(payload, state, now, 'refresh'), storage);
    } catch (error) {
      if (error?.code === 'network') {
        const graceEndsAt = toTime(state.offlineGraceEndsAt)
          || (toTime(state.lastVerifiedAt) ? toTime(state.lastVerifiedAt) + OFFLINE_GRACE_DAYS * DAY_MS : null);
        state = {
          ...state,
          offline: true,
          offlineGraceEndsAt: graceEndsAt ? iso(graceEndsAt) : null,
          needsOnlineVerification: Boolean(graceEndsAt && now > graceEndsAt),
        };
        saveLicenseState(state, storage);
      } else {
        // 服务端明确拒绝（到期/停用等）：锁定但保留本地数据与激活入口。
        state = saveLicenseState({ ...state, status: 'expired', offline: false }, storage);
        return { state, evaluation: evaluateLicense(state, now), error };
      }
    }
    return { state, evaluation: evaluateLicense(state, now) };
  }

  try {
    const payload = await client.trial(device);
    state = saveLicenseState(normalizeServerState(payload, state, now, 'trial'), storage);
  } catch {
    // 离线/服务不可达：已有本地试用记录则沿用；首次启动本地兜底开始 7 天试用。
    if (!state) state = saveLicenseState(startLocalTrial(now), storage);
  }
  return { state, evaluation: evaluateLicense(state, now) };
}

export async function activateLicense(licenseKey, { api, storage = defaultStorage(), now = Date.now() } = {}) {
  const key = String(licenseKey || '').trim();
  if (!key) throw new LicenseError('请输入激活码。');
  const client = api || createLicenseApi();
  const device = deviceInfo(storage);
  const previous = loadLicenseState(storage);
  const payload = await client.activate(device, key);
  const state = saveLicenseState(
    { ...normalizeServerState(payload, previous, now, 'activate'), licenseKey: key },
    storage,
  );
  return { state, evaluation: evaluateLicense(state, now) };
}

/** 解绑本设备：通知服务端释放名额；本地保留试用记录与全部用户数据，不清其他设置。 */
export async function deactivateLicense({ api, storage = defaultStorage(), now = Date.now() } = {}) {
  const client = api || createLicenseApi();
  const device = deviceInfo(storage);
  const previous = loadLicenseState(storage);
  await client.deactivate(device, credentialOf(previous));
  const trialStillValid = previous?.trialEndsAt && now < toTime(previous.trialEndsAt);
  const state = saveLicenseState({
    status: trialStillValid ? 'trial' : 'expired',
    source: previous?.source || 'server',
    trialStartedAt: previous?.trialStartedAt || null,
    trialEndsAt: previous?.trialEndsAt || null,
    maxDevices: previous?.maxDevices ?? MAX_DEVICES,
    deviceCount: null,
    lastVerifiedAt: iso(now),
    offlineGraceEndsAt: null,
    offline: false,
    needsOnlineVerification: false,
  }, storage);
  return { state, evaluation: evaluateLicense(state, now) };
}

export function maskLicenseKey(key) {
  if (!key) return '';
  const text = String(key);
  return text.length <= 4 ? '****' : `****${text.slice(-4)}`;
}
