import { AuthController } from './auth.controller';

describe('AuthController', () => {
  const mockAuthService = {
    login: jest.fn(),
    enrollMfa: jest.fn(),
    verifyMfa: jest.fn(),
    logout: jest.fn(),
    requestPasswordReset: jest.fn(),
    confirmPasswordReset: jest.fn(),
    activateAccount: jest.fn(),
  };
  let controller: AuthController;

  const reqWith = (extra: Record<string, unknown> = {}) =>
    ({ ip: '127.0.0.1', headers: { 'user-agent': 'jest' }, ...extra } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AuthController(mockAuthService as never);
  });

  it('login forwards the dto, ip, and user-agent to the service', async () => {
    mockAuthService.login.mockResolvedValue({ accessToken: 'token' });
    const dto = { email: 'a@b.com', password: 'secret' };

    await controller.login(dto as never, reqWith());

    expect(mockAuthService.login).toHaveBeenCalledWith(dto, '127.0.0.1', 'jest');
  });

  it('enrollMfa forwards the dto to the service', async () => {
    mockAuthService.enrollMfa.mockResolvedValue({ secret: 'abc' });
    const dto = { userId: 'user-1' };

    await controller.enrollMfa(dto as never);

    expect(mockAuthService.enrollMfa).toHaveBeenCalledWith(dto);
  });

  it('verifyMfa forwards the dto, ip, and user-agent to the service', async () => {
    mockAuthService.verifyMfa.mockResolvedValue({ accessToken: 'token' });
    const dto = { userId: 'user-1', code: '123456' };

    await controller.verifyMfa(dto as never, reqWith());

    expect(mockAuthService.verifyMfa).toHaveBeenCalledWith(dto, '127.0.0.1', 'jest');
  });

  it('logout forwards the authenticated user id and session id to the service', async () => {
    mockAuthService.logout.mockResolvedValue({ success: true });

    await controller.logout(reqWith({ user: { userId: 'user-1', sessionId: 'session-1' } }));

    expect(mockAuthService.logout).toHaveBeenCalledWith('user-1', 'session-1');
  });

  it('requestPasswordReset forwards the dto to the service', async () => {
    mockAuthService.requestPasswordReset.mockResolvedValue({ success: true });
    const dto = { email: 'a@b.com' };

    await controller.requestPasswordReset(dto as never);

    expect(mockAuthService.requestPasswordReset).toHaveBeenCalledWith(dto);
  });

  it('confirmPasswordReset forwards the dto to the service', async () => {
    mockAuthService.confirmPasswordReset.mockResolvedValue({ success: true });
    const dto = { token: 'reset-token', newPassword: 'test-fixture-value' };

    await controller.confirmPasswordReset(dto as never);

    expect(mockAuthService.confirmPasswordReset).toHaveBeenCalledWith(dto);
  });

  it('activate forwards the dto to the service', async () => {
    mockAuthService.activateAccount.mockResolvedValue({ success: true });
    const dto = { token: 'invite-token', password: 'test-fixture-value' };

    await controller.activate(dto as never);

    expect(mockAuthService.activateAccount).toHaveBeenCalledWith(dto);
  });
});
