import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY, PUBLIC_KEY } from '../common/auth-user';
import { AuthService, SESSION_COOKIE } from './auth.service';

/** Global guard: every endpoint needs an active session unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) throw new UnauthorizedException('Sign in required');
    const user = await this.auth.resolve(token);
    if (!user) throw new UnauthorizedException('Session expired');
    user.readOnly = req.method === 'GET';
    req.user = user;
    // A temporary password allows nothing but reading the session and changing the password.
    if (user.mustChangePassword && !/\/auth\/(me|password|logout)$/.test(req.path))
      throw new ForbiddenException({
        message: 'Password change required',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
    // A Viewer never receives confidential numbers, even through a direct API request.
    const path = String(req.path)
      .replace(/^\/api\/v1/, '')
      .replace(/\/$/, '');
    const accountRoute = /^\/auth\/(me|password|logout)$/.test(path) || path === '/me/preferences';
    if (
      user.role === 'viewer' &&
      !accountRoute &&
      !(req.method === 'GET' && ['/workflows/viewer', '/workflows/viewer-panel'].includes(path))
    )
      throw new ForbiddenException('Viewer: məlumatlar məhdudlaşdırılıb');
    // Platform users can manage company identities, not browse internal data without an approved request.
    if (
      user.scope === 'platform' &&
      !accountRoute &&
      !/^\/companies(?:\/logo)?$/.test(path) &&
      !/^\/workflows\/access(?:\/[0-9a-f-]+\/overview)?$/i.test(path)
    )
      throw new ForbiddenException('Şirkət məlumatları üçün giriş icazəsi tələb olunur');
    const needed = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ?? [];
    const missing = needed.filter((p) => !user.permissions.has(p));
    if (missing.length) throw new ForbiddenException({ message: 'Missing permission', missing });
    return true;
  }
}
