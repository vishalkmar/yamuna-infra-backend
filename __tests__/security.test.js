// Security primitives: token domains + revocation, CSRF, TOTP, OTP hashing,
// upload sniffing and the SSRF guard. Uses an in-memory fake of the DB pool.
const jwt = require('jsonwebtoken');

function fakePool() {
  const rev = new Map();
  return {
    rev,
    query: jest.fn(async (sql, params = []) => {
      if (/^CREATE TABLE/i.test(sql.trim())) return [[]];
      if (/INSERT INTO auth_revocations/i.test(sql)) {
        const [k, va, exp] = params;
        const cur = rev.get(k) || {};
        rev.set(k, { ...cur, valid_after: va ?? cur.valid_after ?? null, expires_at: exp ?? null });
        return [{ affectedRows: 1 }];
      }
      if (/SELECT k, valid_after FROM auth_revocations/i.test(sql)) {
        return [params.filter(k => rev.has(k)).map(k => ({ k, valid_after: rev.get(k).valid_after }))];
      }
      return [[]];
    }),
  };
}

function load() {
  let sessions; let pool;
  jest.isolateModules(() => {
    pool = fakePool();
    jest.doMock('../src/config/db', () => ({ pool }));
    jest.doMock('../src/config/env', () => ({
      env: 'test',
      jwt: { secret: 'u'.repeat(40), expiresIn: '7d' },
      adminJwt: { secret: 'a'.repeat(40), expiresIn: '12h' },
      agentJwt: { secret: 'g'.repeat(40), expiresIn: '7d' },
      keys: { otp: 'o'.repeat(64), csrf: 'c'.repeat(64), totp: 'ab'.repeat(32) },
    }));
    sessions = require('../src/services/authSessions');
  });
  return { sessions, pool };
}

describe('tokens', () => {
  it('signs HS256 with jti/iss/aud and verifies in its own domain', async () => {
    const { sessions } = load();
    const t = sessions.sign('user', { sub: 7 });
    const p = await sessions.verify('user', t);
    expect(p.sub).toBe(7);
    expect(p.jti).toMatch(/^[0-9a-f]{32}$/);
    expect(jwt.decode(t, { complete: true }).header.alg).toBe('HS256');
  });

  it('a resident token is never accepted as admin or agent', async () => {
    const { sessions } = load();
    const t = sessions.sign('user', { sub: 1 });
    await expect(sessions.verify('admin', t)).rejects.toThrow();
    await expect(sessions.verify('agent', t)).rejects.toThrow();
  });

  it('rejects alg:none and tampered tokens', async () => {
    const { sessions } = load();
    const none = jwt.sign({ sub: 1, type: 'admin' }, null, { algorithm: 'none' });
    await expect(sessions.verify('admin', none)).rejects.toThrow();
    const t = sessions.sign('admin', { sub: 1, role: 'support' });
    const [h, , s] = t.split('.');
    const body = Buffer.from(JSON.stringify({ sub: 1, role: 'superadmin' })).toString('base64url');
    await expect(sessions.verify('admin', `${h}.${body}.${s}`)).rejects.toThrow();
  });

  it('decoding without verifying gives nothing: a forged secret fails', async () => {
    const { sessions } = load();
    const forged = jwt.sign({ sub: 1, type: 'admin', role: 'superadmin' }, 'guess', { algorithm: 'HS256' });
    await expect(sessions.verify('admin', forged)).rejects.toThrow();
  });

  it('logout revokes exactly that token', async () => {
    const { sessions } = load();
    const a = sessions.sign('user', { sub: 5 });
    const b = sessions.sign('user', { sub: 5 });
    await sessions.revokeToken(await sessions.verify('user', a));
    await expect(sessions.verify('user', a)).rejects.toThrow(/revoked/);
    await expect(sessions.verify('user', b)).resolves.toBeTruthy();
  });

  it('revokeAll (password change/reset) kills every older session', async () => {
    const { sessions } = load();
    const old = jwt.sign({ sub: 9, type: 'admin', iat: Math.floor(Date.now() / 1000) - 60 }, 'a'.repeat(40), { algorithm: 'HS256', expiresIn: '1h' });
    await sessions.revokeAll('admin', 9);
    await expect(sessions.verify('admin', old)).rejects.toThrow(/revoked/);
    const fresh = sessions.sign('admin', { sub: 9, type: 'admin' });
    await expect(sessions.verify('admin', fresh)).resolves.toBeTruthy();
  });

  it('CSRF token is bound to one session', async () => {
    const { sessions } = load();
    const p1 = await sessions.verify('admin', sessions.sign('admin', { sub: 1 }));
    const p2 = await sessions.verify('admin', sessions.sign('admin', { sub: 1 }));
    expect(sessions.csrfValid(p1, sessions.csrfFor(p1))).toBe(true);
    expect(sessions.csrfValid(p1, sessions.csrfFor(p2))).toBe(false);
    expect(sessions.csrfValid(p1, undefined)).toBe(false);
  });
});

describe('TOTP (RFC 6238 vectors)', () => {
  let t;
  beforeAll(() => {
    jest.isolateModules(() => {
      jest.doMock('../src/config/db', () => ({ pool: fakePool() }));
      jest.doMock('../src/config/env', () => ({ env: 'test', keys: { otp: 'o'.repeat(64), totp: 'ab'.repeat(32) } }));
      t = require('../src/services/adminMfa')._totp;
    });
  });
  it('matches the published SHA-1 vectors', () => {
    const key = Buffer.from('12345678901234567890');
    expect(t.hotp(key, Math.floor(59 / 30))).toBe('287082');
    expect(t.hotp(key, Math.floor(1111111109 / 30))).toBe('081804');
    expect(t.hotp(key, Math.floor(2000000000 / 30))).toBe('279037');
  });
  it('base32 round-trips and accepts ±1 step only', () => {
    const b32 = t.base32Encode(Buffer.from('12345678901234567890'));
    expect(b32).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(t.totpMatch(b32, '287082', 59 * 1000)).toBe(1);
    expect(t.totpMatch(b32, '287082', 59 * 1000 + 90 * 1000)).toBeNull();
    expect(t.totpMatch(b32, 'abcdef', 59 * 1000)).toBeNull();
  });
  it('encrypts secrets at rest', () => {
    const enc = t.encrypt('SECRET');
    expect(enc).not.toContain('SECRET');
    expect(t.decrypt(enc)).toBe('SECRET');
  });
});

describe('resident OTP storage', () => {
  it('stores only a hash, bound to the identifier', () => {
    let hashCode;
    jest.isolateModules(() => {
      jest.doMock('../src/config/env', () => ({ env: 'test', otp: { length: 6, ttlSeconds: 300 }, jwt: { secret: 'x'.repeat(40) }, keys: { otp: 'k'.repeat(64) }, demoLogin: {} }));
      jest.doMock('../src/models/OtpModel', () => ({}));
      jest.doMock('../src/models/UserModel', () => ({}));
      jest.doMock('../src/services/smsService', () => ({}));
      jest.doMock('../src/services/emailService', () => ({}));
      jest.doMock('../src/middleware/auth', () => ({ signToken: () => 't' }));
      ({ hashCode } = require('../src/services/authService'));
    });
    const h = hashCode('a@x.com', '123456');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain('123456');
    expect(hashCode('b@x.com', '123456')).not.toBe(h);
  });
});
