import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LicenseGate from '../license/LicenseGate';

const trialResult = {
  state: { status: 'trial', maxDevices: 3 },
  evaluation: { allowed: true, phase: 'trial', daysRemaining: 5, endsAt: '2026-12-24T00:00:00.000Z' },
};
const lockedResult = {
  state: { status: 'expired', maxDevices: 3 },
  evaluation: {
    allowed: false, phase: 'expired', daysRemaining: 0,
    message: '7 天免费试用已结束，请输入激活码继续使用。你的本地设置与数据已保留，不会被删除。',
  },
};
const activeResult = {
  state: { status: 'active', licenseKey: 'ABCD-1234', maxDevices: 3 },
  evaluation: { allowed: true, phase: 'active', daysRemaining: null, endsAt: null },
};

describe('LicenseGate', () => {
  it('试用期内显示剩余天数并放行内容', async () => {
    const service = { ensure: vi.fn(async () => trialResult), activate: vi.fn(), deactivate: vi.fn() };
    render(<LicenseGate service={service}><div>忍术内容</div></LicenseGate>);
    expect(await screen.findByText(/免费试用剩余 5 天/)).toBeInTheDocument();
    expect(screen.getByText('忍术内容')).toBeInTheDocument();
  });

  it('到期锁定：不渲染内容，保留数据提示与激活入口，MIT 说明与待确认价可见', async () => {
    const service = { ensure: vi.fn(async () => lockedResult), activate: vi.fn(), deactivate: vi.fn() };
    render(<LicenseGate service={service}><div>忍术内容</div></LicenseGate>);
    expect(await screen.findByText(/7 天免费试用已结束/)).toBeInTheDocument();
    expect(screen.queryByText('忍术内容')).not.toBeInTheDocument();
    expect(screen.getByLabelText('激活码')).toBeInTheDocument();
    expect(screen.getByText(/MIT 许可证开源/)).toBeInTheDocument();
    expect(screen.getByText(/¥6\.9（待确认）/)).toBeInTheDocument();
    expect(screen.getByText(/最多绑定 3 台设备/)).toBeInTheDocument();
  });

  it('输入激活码激活成功后解锁', async () => {
    const service = {
      ensure: vi.fn(async () => lockedResult),
      activate: vi.fn(async () => activeResult),
      deactivate: vi.fn(),
    };
    render(<LicenseGate service={service}><div>忍术内容</div></LicenseGate>);
    fireEvent.change(await screen.findByLabelText('激活码'), { target: { value: 'ABCD-1234' } });
    fireEvent.click(screen.getByRole('button', { name: '激活' }));
    expect(await screen.findByText('忍术内容')).toBeInTheDocument();
    expect(service.activate).toHaveBeenCalledWith('ABCD-1234');
    expect(screen.getByText(/已激活（激活码 \*\*\*\*1234）/)).toBeInTheDocument();
  });

  it('激活失败显示中文错误且仍锁定', async () => {
    const service = {
      ensure: vi.fn(async () => lockedResult),
      activate: vi.fn(async () => { throw new Error('激活码无效，请检查输入是否正确（注意区分大小写与连字符）。'); }),
      deactivate: vi.fn(),
    };
    render(<LicenseGate service={service}><div>忍术内容</div></LicenseGate>);
    fireEvent.change(await screen.findByLabelText('激活码'), { target: { value: 'BAD' } });
    fireEvent.click(screen.getByRole('button', { name: '激活' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('激活码无效');
    expect(screen.queryByText('忍术内容')).not.toBeInTheDocument();
  });

  it('已激活可解绑本设备（二次确认）', async () => {
    const service = {
      ensure: vi.fn(async () => activeResult),
      activate: vi.fn(),
      deactivate: vi.fn(async () => lockedResult),
    };
    render(<LicenseGate service={service}><div>忍术内容</div></LicenseGate>);
    fireEvent.click(await screen.findByRole('button', { name: '解绑本设备' }));
    fireEvent.click(screen.getByRole('button', { name: '确认解绑' }));
    await waitFor(() => expect(service.deactivate).toHaveBeenCalled());
    expect(await screen.findByText(/已解绑本设备/)).toBeInTheDocument();
  });

  it('授权门关闭（MIT 自部署）时直接放行', () => {
    const service = { ensure: vi.fn(), activate: vi.fn(), deactivate: vi.fn() };
    render(<LicenseGate service={service} enabled={false}><div>忍术内容</div></LicenseGate>);
    expect(screen.getByText('忍术内容')).toBeInTheDocument();
    expect(service.ensure).not.toHaveBeenCalled();
  });
});
