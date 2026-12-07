import { createSecretKey } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AccessResolver, isSessionCurrent } from './access-resolver';
import type { JwtPayload, JwtRequestUser } from './types';

interface AuthorizationHeaderRequest {
  headers?: Record<string, string | string[] | undefined>;
}

function extractBearerToken(request: AuthorizationHeaderRequest): string | null {
  const headerValue = request.headers?.authorization ?? request.headers?.Authorization;
  const authorization = Array.isArray(headerValue) ? headerValue[0] : headerValue;

  if (!authorization) {
    return null;
  }

  const [scheme, token, ...extraParts] = authorization.trim().split(/\s+/);

  if (scheme?.toLowerCase() !== 'bearer' || !token || extraParts.length > 0) {
    return null;
  }

  return token;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly access: AccessResolver,
  ) {
    super({
      algorithms: ['HS256'],
      ignoreExpiration: false,
      jwtFromRequest: ExtractJwt.fromExtractors([extractBearerToken]),
      // A KeyObject, made once: given the text, jsonwebtoken first tries it as a PEM public key
      // (which throws) on every request before making the secret key, ~5x the verify time.
      // passport-jwt passes it through untouched; its types only list string and Buffer.
      secretOrKey: createSecretKey(
        Buffer.from(config.getOrThrow<string>('JWT_ACCESS_SECRET')),
      ) as unknown as string,
    });
  }

  async validate(payload: JwtPayload): Promise<JwtRequestUser> {
    // Refresh tokens are signed with their own secret, but if the two secrets were ever set to
    // the same value a refresh token would verify here; its type claim is what tells them apart.
    if (!payload.sub || payload.type === 'refresh') {
      throw new UnauthorizedException('Invalid JWT payload');
    }

    // Authority is the database, not the token's frozen claims, so a revoked right stops
    // working on the next request instead of surviving until the token expires.
    let access = await this.access.resolve(payload.sub);

    // Session versions only go up, so a token newer than the cached access means the user just
    // signed in again: the cache is stale. Without this a fresh sign-in was refused for up to
    // ACCESS_CACHE_MS and the new browser was sent back to the login page.
    if (access && (payload.sv ?? 0) > access.sessionVersion) {
      this.access.forget(payload.sub);
      access = await this.access.resolve(payload.sub);
    }

    if (!access) {
      throw new UnauthorizedException('User is not registered or active');
    }

    // An admin changed this user after the token was issued; they must sign in again.
    if (!isSessionCurrent(payload.sv, access.sessionVersion)) {
      throw new UnauthorizedException('Your account was updated. Please sign in again.');
    }

    this.access.recordActivity(payload.sub, payload.sv ?? 0);

    return {
      allowedHospitalIds: access.allowedHospitalIds,
      email: payload.email,
      id: payload.sub,
      locationScope: access.locationScope,
      mobile: payload.mobile,
      permissions: access.permissions,
      roles: access.roles,
    };
  }
}
