import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ScopeGuard } from './scope.guard';

describe('ScopeGuard', () => {
  const reflector = {
    getAllAndOverride: jest.fn(),
  } as unknown as Reflector;

  const guard = new ScopeGuard(reflector);

  function createContext(
    userScopeDivisions: Array<string | null>,
    params: Record<string, string>,
  ): ExecutionContext {
    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          user: { scopeDivisions: userScopeDivisions },
          params,
          query: {},
          body: {},
        }),
      }),
    } as unknown as ExecutionContext;
  }

  it('denies cross-scope access when user lacks target division', () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue('division');
    const ctx = createContext(['Finance'], { division: 'Engineering' });

    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('allows global-scope users (null division) across divisions', () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue('division');
    const ctx = createContext([null], { division: 'Engineering' });

    expect(guard.canActivate(ctx)).toBe(true);
  });
});
