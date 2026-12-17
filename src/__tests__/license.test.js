import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  PRODUCT_ID,
  TRIAL_DAYS,
  MAX_DEVICES,
  OFFLINE_GRACE_DAYS,
  LICENSE_STORAGE_KEY,
  resolveApiBase,
  isLicenseEnabled,
  evaluateLicense,
  startLocalTrial,
  createLicenseApi,
  ensureLicense,
  activateLicense,
  deactivateLicense,
  loadLicenseState,
  saveLicenseState,
} from '../license/license';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-17T12:00:00.000Z');

function jsonResponse(body, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('授权配置', () => {
  it('productId 与默认 API base 正确，base 可配置且去尾斜杠', () => {
    expect(PRODUCT_ID).toBe('chakra-visualizer');
    expect(resolveApiBase(undefined, {})).toBe('https://www.imagentx.top/api/software-licenses');
    expect(resolveApiBase('https://example.com/api/', {})).toBe('https://example.com/api');
    expect(resolveApiBase(undefined, { VITE_SOFTWARE_LICENSE_API_BASE: 'https://x.test/lic' }))
      .toBe('https://x.test/lic');
  });

  it('授权门默认启用，MIT 自部署可关闭', () => {
    expect(isLicenseEnabled({})).toBe(true);
    expect(isLicenseEnabled({ VITE_SOFTWARE_LICENSE_ENABLED: 'true' })).toBe(true);
    expect(isLicenseEnabled({ VITE_SOFTWARE_LICENSE_ENABLED: 'false' })).toBe(false);
    expect(isLicenseEnabled({ VITE_SOFTWARE_LICENSE_ENABLED: 'off' })).toBe(false);
  });
});

describe('试用判定', () => {
  it('首次启动本地试用为 7 天，期内放行并报剩余天数', () => {
    const state = startLocalTrial(NOW);
    expect(Date.parse(state.trialEndsAt) - NOW).toBe(TRIAL_DAYS * DAY);
    const result = evaluateLicense(state, NOW + DAY);
    expect(result.allowed).toBe(true);
    expect(result.phase).toBe('trial');
    expect(result.daysRemaining).toBe(6);
  });

  it('试用到期锁定，提示保留数据', () => {
    const state = startLocalTrial(NOW);
    const result = evaluateLicense(state, NOW + TRIAL_DAYS * DAY + 1);
    expect(result.allowed).toBe(false);
    expect(result.phase).toBe('expired');
    expect(result.message).toContain('数据已保留');
  });
});

describe('授权 API 客户端', () => {
  it('trial/activate/refresh/deactivate 打到正确端点并带 productId', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ status: 'trial' }));
    const api = createLicenseApi({ baseUrl: 'https://lic.test/api', fetchFn });
    await api.trial({ deviceId: 'd1' });
    await api.activate({ deviceId: 'd1' }, 'KEY-1234');
    await api.refresh({ deviceId: 'd1' }, { licenseKey: 'KEY-1234' });
    await api.deactivate({ deviceId: 'd1' }, { licenseKey: 'KEY-1234' });
    const urls = fetchFn.mock.calls.map((c) => c[0]);
    expect(urls).toEqual([
      'https://lic.test/api/trial',
      'https://lic.test/api/activate',
      'https://lic.test/api/refresh',
      'https://lic.test/api/deactivate',
    ]);
    const activateBody = JSON.parse(fetchFn.mock.calls[1][1].body);
    expect(activateBody).toMatchObject({ productId: 'chakra-visualizer', deviceId: 'd1', licenseKey: 'KEY-1234' });
  });

  it('设备超限与无效码返回中文提示', async () => {
    const limitApi = createLicenseApi({
      baseUrl: 'https://lic.test/api',
      fetchFn: async () => jsonResponse({ code: 'device_limit_exceeded' }, false, 409),
    });
    await expect(limitApi.activate({ deviceId: 'd1' }, 'K')).rejects.toThrow(`最多 ${MAX_DEVICES} 台`);

    const invalidApi = createLicenseApi({
      baseUrl: 'https://lic.test/api',
      fetchFn: async () => jsonResponse({ error: 'invalid license key' }, false, 400),
    });
    await expect(invalidApi.activate({ deviceId: 'd1' }, 'K')).rejects.toThrow('激活码无效');

    const offlineApi = createLicenseApi({
      baseUrl: 'https://lic.test/api',
      fetchFn: async () => { throw new TypeError('fetch failed'); },
    });
    await expect(offlineApi.trial({ deviceId: 'd1' })).rejects.toThrow('网络连接失败');
  });
});

describe('ensureLicense 流程', () => {
  it('首次启动向服务端登记试用并持久化', async () => {
    const api = {
      trial: vi.fn(async () => ({
        status: 'trial',
        trialStartedAt: new Date(NOW).toISOString(),
        trialEndsAt: new Date(NOW + TRIAL_DAYS * DAY).toISOString(),
      })),
    };
    const { state, evaluation } = await ensureLicense({ api, now: NOW });
    expect(api.trial).toHaveBeenCalledWith(expect.objectContaining({ deviceId: expect.any(String) }));
    expect(evaluation.allowed).toBe(true);
    expect(loadLicenseState().trialEndsAt).toBe(state.trialEndsAt);
  });

  it('服务端不可达时首次启动本地兜底试用，不锁死用户', async () => {
    const api = { trial: vi.fn(async () => { throw new Error('down'); }) };
    const { evaluation } = await ensureLicense({ api, now: NOW });
    expect(evaluation.phase).toBe('trial');
    expect(evaluation.allowed).toBe(true);
  });

  it('已激活离线时在宽限内放行，超宽限锁定但保留数据', async () => {
    localStorage.setItem('chakra-lang', 'zh');
    saveLicenseState({
      status: 'active',
      licenseKey: 'KEY-1234',
      lastVerifiedAt: new Date(NOW).toISOString(),
      offlineGraceEndsAt: new Date(NOW + OFFLINE_GRACE_DAYS * DAY).toISOString(),
    });
    const api = {
      refresh: vi.fn(async () => {
        const err = new Error('网络连接失败，请检查网络后重试。');
        err.code = 'network';
        throw err;
      }),
    };
    const within = await ensureLicense({ api, now: NOW + DAY });
    expect(within.evaluation.allowed).toBe(true);
    expect(within.evaluation.phase).toBe('offline-grace');

    const beyond = await ensureLicense({ api, now: NOW + (OFFLINE_GRACE_DAYS + 1) * DAY });
    expect(beyond.evaluation.allowed).toBe(false);
    expect(beyond.evaluation.message).toContain('离线宽限期已结束');
    expect(localStorage.getItem('chakra-lang')).toBe('zh');
  });

  it('已激活联网 refresh 成功续宽限', async () => {
    saveLicenseState({ status: 'active', licenseKey: 'KEY-1234' });
    const api = { refresh: vi.fn(async () => ({ status: 'active', maxDevices: 3, deviceCount: 1 })) };
    const { state, evaluation } = await ensureLicense({ api, now: NOW });
    expect(evaluation.phase).toBe('active');
    expect(Date.parse(state.offlineGraceEndsAt) - NOW).toBe(OFFLINE_GRACE_DAYS * DAY);
  });
});

describe('激活与解绑', () => {
  it('激活成功保存状态，空码中文报错', async () => {
    const api = { activate: vi.fn(async () => ({ status: 'active', activationToken: 'tok', maxDevices: 3 })) };
    const { state, evaluation } = await activateLicense(' KEY-9999 ', { api, now: NOW });
    expect(api.activate).toHaveBeenCalledWith(expect.anything(), 'KEY-9999');
    expect(state.status).toBe('active');
    expect(evaluation.allowed).toBe(true);
    await expect(activateLicense('  ', { api, now: NOW })).rejects.toThrow('请输入激活码');
  });

  it('解绑释放名额、保留试用记录与用户数据', async () => {
    localStorage.setItem('chakra-mode', 'master');
    saveLicenseState({
      status: 'active',
      licenseKey: 'KEY-1234',
      trialStartedAt: new Date(NOW - 10 * DAY).toISOString(),
      trialEndsAt: new Date(NOW - 3 * DAY).toISOString(),
    });
    const api = { deactivate: vi.fn(async () => ({ ok: true })) };
    const { state, evaluation } = await deactivateLicense({ api, now: NOW });
    expect(api.deactivate).toHaveBeenCalled();
    expect(state.licenseKey).toBeUndefined();
    expect(state.trialEndsAt).toBe(new Date(NOW - 3 * DAY).toISOString());
    expect(evaluation.allowed).toBe(false); // 试用已过，解绑后回到锁定而非新试用
    expect(localStorage.getItem('chakra-mode')).toBe('master');
    expect(localStorage.getItem(LICENSE_STORAGE_KEY)).toBeTruthy();
  });
});
