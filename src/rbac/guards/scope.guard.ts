import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AuthenticatedUser } from '../auth-user.interface';
import { SCOPE_KEY } from '../decorators';

/**
 * Enforces division-level scope isolation.
 * Users with a global role (scopeDivision === null) bypass division restriction.
 */
@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const scopeField = this.reflector.getAllAndOverride<string>(SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!scopeField) {
      return true;
    }

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedUser }>();
    const user = request.user;
    if (!user) {
      throw new ForbiddenException('Missing authenticated user context');
    }

    if (user.scopeDivisions.includes(null)) {
      return true;
    }

    const targetDivision =
      (request.params?.[scopeField] as string | undefined) ??
      (request.query?.[scopeField] as string | undefined) ??
      (request.body?.[scopeField] as string | undefined);

    if (!targetDivision) {
      throw new ForbiddenException(`Scope field "${scopeField}" is required`);
    }

    const allowed = user.scopeDivisions.some(
      (div) => div !== null && div.toLowerCase() === targetDivision.toLowerCase(),
    );
    if (!allowed) {
      throw new ForbiddenException('Cross-scope access is denied');
    }

    return true;
  }
}
