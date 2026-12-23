import { createApiClient, type ApiClientOptions, type ApiResponse } from './http';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface SendOtpRequest {
  email?: string;
  mobile?: string;
}

export interface VerifyOtpRequest extends SendOtpRequest {
  otp: string;
}

export interface RefreshTokenRequest {
  refreshToken: string;
}

export interface LogoutRequest {
  refreshToken: string;
}

/** One sign-in code send, as the OTP desk lists it: never the code itself. */
export interface OtpDeskSend {
  at: string;
  channel: 'email' | 'mobile';
  id: string;
  reason: string | null;
  sentTo: string;
  status: 'FAILED' | 'SENT';
  user: { employeeCode: string; id: string; name: string } | null;
  waiting: boolean;
}

export function createAuthApi(options: ApiClientOptions) {
  const client = createApiClient(options);

  return {
    logout(body: LogoutRequest) {
      return client.request<ApiResponse<{ loggedOut: boolean }>>('/auth/logout', {
        body,
        method: 'POST',
      });
    },
    refresh(body: RefreshTokenRequest) {
      return client.request<ApiResponse<AuthTokens>>('/auth/refresh', {
        body,
        method: 'POST',
      });
    },
    sendOtp(body: SendOtpRequest) {
      return client.request<ApiResponse<{ channel: 'email' | 'mobile' }>>('/auth/send-otp', {
        body,
        method: 'POST',
      });
    },
    verifyOtp(body: VerifyOtpRequest) {
      return client.request<ApiResponse<AuthTokens>>('/auth/verify-otp', {
        body,
        method: 'POST',
      });
    },
    otpDeskCodes(token: string) {
      return client.request<ApiResponse<OtpDeskSend[]>>('/auth/otp-desk/codes', {
        headers: { Authorization: `Bearer ${token}` },
      });
    },
    otpDeskShow(token: string, body: { channel: 'email' | 'mobile'; userId: string }) {
      return client.request<ApiResponse<{ code: string; expiresAt: number }>>(
        '/auth/otp-desk/codes/show',
        { body, headers: { Authorization: `Bearer ${token}` }, method: 'POST' },
      );
    },
    otpDeskSignIn(body: { email: string; password: string }) {
      return client.request<ApiResponse<{ email: string; expiresAt: number; token: string }>>(
        '/auth/otp-desk/sign-in',
        { body, method: 'POST' },
      );
    },
  };
}
