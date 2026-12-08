export interface AuthenticatedUser {
  userId: string;
  email: string;
  sessionId: string;
  mfaVerified: boolean;
  roles: string[];
  permissions: string[];
  /** Empty / includes null means global scope; otherwise restricted to listed divisions */
  scopeDivisions: Array<string | null>;
}

export interface JwtPayload {
  sub: string;
  email: string;
  sessionId: string;
  mfaVerified: boolean;
}
