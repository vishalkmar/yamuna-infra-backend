-- Security hardening (applied automatically at runtime too; kept here for record).
ALTER TABLE otps MODIFY COLUMN code VARCHAR(64) NOT NULL;   -- OTPs stored as HMAC hashes

CREATE TABLE IF NOT EXISTS auth_revocations (
  k           VARCHAR(160) NOT NULL PRIMARY KEY,   -- 'jti:<id>' or 'sub:<domain>:<id>'
  valid_after BIGINT       NULL,                   -- tokens with iat < this are dead
  expires_at  DATETIME     NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_rev_exp (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS admin_security (
  admin_id         INT UNSIGNED NOT NULL PRIMARY KEY,
  totp_enabled     TINYINT(1)   NOT NULL DEFAULT 0,
  totp_secret_enc  VARCHAR(255) NULL,
  totp_pending_enc VARCHAR(255) NULL,
  totp_last_step   BIGINT       NULL,
  failed_count     INT          NOT NULL DEFAULT 0,
  locked_until     DATETIME     NULL,
  updated_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS admin_otps (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admin_id   INT UNSIGNED NOT NULL,
  purpose    VARCHAR(32)  NOT NULL,
  code_hash  CHAR(64)     NOT NULL,
  attempts   INT          NOT NULL DEFAULT 0,
  consumed   TINYINT(1)   NOT NULL DEFAULT 0,
  expires_at DATETIME     NOT NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_admin_otp (admin_id, purpose, consumed)
) ENGINE=InnoDB;
