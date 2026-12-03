import 'reflect-metadata';
import tls from 'node:tls';
import { configureSecurityBaseline } from '@aahar/auth';
import { installProcessHandlers } from '@aahar/logging';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

// The OTP SMS (Airtel) and mail (Microsoft Graph) go out over HTTPS. Trust the computer's own
// certificate store too, as organization-service does: on Max's network a proxy re-signs
// iqsms.airtel.in (seen 2026-12-02) with Max's own root, which Windows trusts and Node alone does
// not, so every OTP failed "Could not send the OTP".
tls.setDefaultCACertificates([
  ...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]),
]);

// A crash is logged as one fatal JSON line before the process exits.
installProcessHandlers();

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);
  const port = Number(config.get<string>('PORT') ?? 4001);
  // Unset = Node's default: every address, IPv6 and IPv4. Binding 0.0.0.0 alone made each new
  // connection to localhost wait ~0.2 s on Windows while ::1 was tried first.
  const host = process.env.HOST || undefined;

  configureSecurityBaseline(app, config, {
    serviceName: 'auth-service',
    swaggerDescription: 'Authentication, JWT, and RBAC foundation service.',
    swaggerTitle: 'AAHAR Auth Service',
  });

  await (host ? app.listen(port, host) : app.listen(port));
}

void bootstrap();
