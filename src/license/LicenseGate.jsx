import React, { useCallback, useEffect, useState } from 'react';
import {
  MAX_DEVICES,
  SUGGESTED_PRICE_CNY,
  activateLicense,
  chineseErrorMessage,
  deactivateLicense,
  ensureLicense,
  isLicenseEnabled,
  maskLicenseKey,
} from './license';
import './LicenseGate.css';

const defaultService = {
  ensure: () => ensureLicense(),
  activate: (key) => activateLicense(key),
  deactivate: () => deactivateLicense(),
};

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('zh-CN');
}

/**
 * 官方版授权门：7 天试用 → 到期锁定（保留本地数据与激活入口）→ 激活码解锁。
 * MIT 源码自部署可通过 VITE_SOFTWARE_LICENSE_ENABLED=false 关闭本门。
 * service 可注入以便测试。
 */
export default function LicenseGate({ children, service = defaultService, enabled }) {
  const gateEnabled = enabled ?? isLicenseEnabled();
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(gateEnabled);
  const [keyInput, setKeyInput] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);

  useEffect(() => {
    if (!gateEnabled) return undefined;
    let cancelled = false;
    service.ensure()
      .then((res) => { if (!cancelled) setResult(res); })
      .catch((err) => { if (!cancelled) setError(chineseErrorMessage(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [gateEnabled, service]);

  const handleActivate = useCallback(async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await service.activate(keyInput);
      setResult(res);
      setKeyInput('');
      setShowForm(false);
      setNotice('激活成功，本设备已绑定。');
    } catch (err) {
      setError(chineseErrorMessage(err, '激活失败，请检查激活码后重试。'));
    } finally {
      setBusy(false);
    }
  }, [keyInput, service]);

  const handleDeactivate = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await service.deactivate();
      setResult(res);
      setConfirmDeactivate(false);
      setNotice('已解绑本设备，激活名额已释放。你的本地设置与数据已保留。');
    } catch (err) {
      setError(chineseErrorMessage(err, '解绑失败，请联网后重试。'));
    } finally {
      setBusy(false);
    }
  }, [service]);

  if (!gateEnabled) return children;

  if (loading) {
    return <div className="license-gate__loading" role="status">正在检查授权状态…</div>;
  }

  const evaluation = result?.evaluation;
  const state = result?.state;
  const allowed = Boolean(evaluation?.allowed);

  const activationForm = (
    <form className="license-gate__form" onSubmit={handleActivate}>
      <label htmlFor="chakra-license-key">激活码</label>
      <input
        id="chakra-license-key"
        type="text"
        autoComplete="off"
        placeholder="请输入激活码"
        value={keyInput}
        onChange={(e) => setKeyInput(e.target.value)}
        disabled={busy}
      />
      <button type="submit" disabled={busy || !keyInput.trim()}>
        {busy ? '正在激活…' : '激活'}
      </button>
    </form>
  );

  const mitNote = (
    <p className="license-gate__note">
      本项目源码以 MIT 许可证开源，可自行部署源码版且不受此限制；
      官方版收费对应官方托管/构建、激活授权与支持。建议价 {SUGGESTED_PRICE_CNY}（待确认），
      一个激活码最多绑定 {state?.maxDevices ?? MAX_DEVICES} 台设备。
    </p>
  );

  if (!allowed) {
    return (
      <main className="license-gate__locked">
        <section className="license-gate__card" aria-label="授权激活">
          <h1>Chakra Visualizer</h1>
          <p>{evaluation?.message || '免费试用已结束，请输入激活码继续使用。'}</p>
          <p>你的本地设置与数据已保留，不会被删除；激活后即可继续使用。</p>
          {activationForm}
          {error && <p className="license-gate__error" role="alert">{error}</p>}
          {notice && <p className="license-gate__notice" role="status">{notice}</p>}
          {mitNote}
        </section>
      </main>
    );
  }

  let bannerText = '';
  if (evaluation.phase === 'trial') {
    bannerText = `免费试用剩余 ${evaluation.daysRemaining} 天（至 ${formatDate(evaluation.endsAt)}）`;
  } else if (evaluation.phase === 'offline-grace') {
    bannerText = `已激活 · 当前离线，宽限至 ${formatDate(evaluation.endsAt)}，请尽快联网验证`;
  } else if (evaluation.phase === 'active') {
    const masked = maskLicenseKey(state?.licenseKey);
    bannerText = `已激活${masked ? `（激活码 ${masked}）` : ''} · 本设备已绑定，最多 ${state?.maxDevices ?? MAX_DEVICES} 台`;
  }

  return (
    <>
      <div className="license-gate__banner" role="status">
        <span>{bannerText}</span>
        {evaluation.phase === 'trial' && (
          <button type="button" onClick={() => setShowForm((v) => !v)}>
            {showForm ? '收起' : '输入激活码'}
          </button>
        )}
        {evaluation.phase !== 'trial' && !confirmDeactivate && (
          <button type="button" onClick={() => setConfirmDeactivate(true)} disabled={busy}>
            解绑本设备
          </button>
        )}
        {confirmDeactivate && (
          <>
            <span>确认解绑本设备？</span>
            <button type="button" onClick={handleDeactivate} disabled={busy}>
              {busy ? '正在解绑…' : '确认解绑'}
            </button>
            <button type="button" onClick={() => setConfirmDeactivate(false)} disabled={busy}>
              取消
            </button>
          </>
        )}
      </div>
      {showForm && evaluation.phase === 'trial' && (
        <div className="license-gate__panel">
          {activationForm}
          {mitNote}
        </div>
      )}
      {error && <p className="license-gate__error license-gate__toast" role="alert">{error}</p>}
      {notice && <p className="license-gate__notice license-gate__toast" role="status">{notice}</p>}
      {children}
    </>
  );
}
