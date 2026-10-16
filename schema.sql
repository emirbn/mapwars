-- Map Wars veritabanı şeması (MySQL 8+).
-- Kurulum: `npm run db:init` (.env'deki DB_NAME veritabanına uygular)
-- veya:    mysql -u <kullanıcı> -p <DB_NAME> < schema.sql
-- Bütün tablolar IF NOT EXISTS; tekrar çalıştırmak güvenli.

CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(16)  NOT NULL,
  email         VARCHAR(254) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,          -- bcrypt
  gold          INT UNSIGNED NOT NULL DEFAULT 0,
  rr            INT          NOT NULL DEFAULT 0,
  wins          INT UNSIGNED NOT NULL DEFAULT 0, -- 1. bitirilen maçlar
  losses        INT UNSIGNED NOT NULL DEFAULT 0, -- kazanılmayan maçlar (elenme ve çıkma dahil)
  deaths        INT UNSIGNED NOT NULL DEFAULT 0, -- elenmeler
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Oturum token'ları: istemci düz token'ı saklar, burada sadece SHA-256 özeti durur.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64)     NOT NULL PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP    NOT NULL,
  KEY ix_sessions_user (user_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS matches (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  map_id      VARCHAR(32)  NOT NULL,
  players     TINYINT UNSIGNED NOT NULL,          -- botlar dahil katılımcı sayısı
  winner_name VARCHAR(40)  NULL,                  -- bot da kazanabilir
  duration_ms INT UNSIGNED NULL,
  started_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at    TIMESTAMP    NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS match_players (
  match_id    INT UNSIGNED NOT NULL,
  user_id     INT UNSIGNED NOT NULL,
  place       TINYINT UNSIGNED NOT NULL,
  land_pct    DECIMAL(5,2) NOT NULL,              -- zirve toprak yüzdesi
  max_troops  INT UNSIGNED NOT NULL DEFAULT 0,
  nations     SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  gold_earned INT UNSIGNED NOT NULL DEFAULT 0,
  outcome     ENUM('won', 'survived', 'eliminated', 'left') NOT NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (match_id, user_id),
  KEY ix_match_players_user (user_id, created_at),
  CONSTRAINT fk_mp_match FOREIGN KEY (match_id) REFERENCES matches (id) ON DELETE CASCADE,
  CONSTRAINT fk_mp_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Arkadaşlık: istek gönderen -> alan; kabul edilince status = 'accepted'.
CREATE TABLE IF NOT EXISTS friendships (
  requester_id INT UNSIGNED NOT NULL,
  addressee_id INT UNSIGNED NOT NULL,
  status       ENUM('pending', 'accepted') NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  accepted_at  TIMESTAMP NULL,
  PRIMARY KEY (requester_id, addressee_id),
  KEY ix_friendships_addressee (addressee_id),
  CONSTRAINT fk_fr_requester FOREIGN KEY (requester_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_fr_addressee FOREIGN KEY (addressee_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Hesap parasıyla (gold) dükkandan açılan kalıcı eşyalar (ör. silahlar).
CREATE TABLE IF NOT EXISTS user_unlocks (
  user_id  INT UNSIGNED NOT NULL,
  item_id  VARCHAR(32)  NOT NULL,
  bought_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, item_id),
  CONSTRAINT fk_unlocks_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
