// 数据库结构。所有语句都必须可重复执行（IF NOT EXISTS）。
// 容器不存任何业务数据，全部落在 MySQL。

module.exports = [
  `CREATE TABLE IF NOT EXISTS matches (
    id VARCHAR(32) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    type ENUM('individual','group') NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'draft',
    config MEDIUMTEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS judges (
    id VARCHAR(32) PRIMARY KEY,
    match_id VARCHAR(32) NOT NULL,
    seat VARCHAR(12) NOT NULL,
    name VARCHAR(60) NOT NULL,
    id_tail_enc VARCHAR(255) NULL,
    id_tail_iv VARCHAR(64) NULL,
    id_tail_tag VARCHAR(64) NULL,
    fail_count INT NOT NULL DEFAULT 0,
    locked_until BIGINT NOT NULL DEFAULT 0,
    sort_order INT NOT NULL DEFAULT 0,
    UNIQUE KEY uk_match_seat (match_id, seat),
    KEY idx_match (match_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS routines (
    id VARCHAR(32) PRIMARY KEY,
    match_id VARCHAR(32) NOT NULL,
    seq INT NOT NULL,
    team VARCHAR(80) NULL,
    athlete VARCHAR(80) NULL,
    apparatus VARCHAR(40) NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    KEY idx_match_seq (match_id, seq)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS sessions (
    token VARCHAR(64) PRIMARY KEY,
    match_id VARCHAR(32) NOT NULL,
    judge_id VARCHAR(32) NOT NULL,
    openid VARCHAR(64) NULL,
    device VARCHAR(160) NULL,
    created_at BIGINT NOT NULL,
    last_seen BIGINT NOT NULL,
    revoked TINYINT NOT NULL DEFAULT 0,
    KEY idx_judge (judge_id),
    KEY idx_match (match_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS events (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    match_id VARCHAR(32) NOT NULL,
    routine_id VARCHAR(32) NULL,
    type VARCHAR(40) NOT NULL,
    actor VARCHAR(40) NULL,
    seat VARCHAR(12) NULL,
    payload MEDIUMTEXT NULL,
    created_at BIGINT NOT NULL,
    KEY idx_match_routine (match_id, routine_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // 迁移：早期把 status 定义成 ENUM，加值需 ALTER；改成 VARCHAR 后可自由扩展。
  // 幂等，重复执行无副作用。
  `ALTER TABLE matches MODIFY COLUMN status VARCHAR(16) NOT NULL DEFAULT 'draft'`,
  `ALTER TABLE routines MODIFY COLUMN status VARCHAR(16) NOT NULL DEFAULT 'pending'`,

  // 迁移：旧的"整场锁定"语义作废，锁的粒度改为单个选手。
  // 历史数据里 status='locked' 的赛事一律回落为进行中(空表时无影响)。
  `UPDATE matches SET status = 'running' WHERE status = 'locked'`
];
