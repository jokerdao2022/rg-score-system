'use strict';

// 状态推导层：把散落在各处的隐式状态收敛成一份快照。
// 纯函数，不查库、不写库、无副作用，便于单独验算与接手。

const GROUPS = ['DA', 'DC', 'DB', 'A', 'E'];

function groupOf(seat) {
  const s = String(seat || '');
  if (/^DA\d$/.test(s)) return 'DA';
  if (/^DC\d$/.test(s)) return 'DC';
  if (/^DB\d$/.test(s)) return 'DB';
  if (/^A\d$/.test(s)) return 'A';
  if (/^E\d$/.test(s)) return 'E';
  return 'CHIEF';
}

function toCenti(v10) {
  return Math.round((Number(v10) || 0) * 10);
}

function sumCellsCenti(cells) {
  let s = 0;
  const arr = cells || [];
  for (let i = 0; i < arr.length; i++) s += (arr[i] || 0);
  return s * 10;
}

function aeAvgCenti(values) {
  const arr = (values || []).slice().sort((a, b) => a - b);
  if (arr.length < 4) return null;
  const mid = arr.slice(1, arr.length - 1);
  let sum = 0;
  for (let i = 0; i < mid.length; i++) sum += toCenti(mid[i]);
  return Math.round(sum / mid.length);
}

// 赛事阶段：只有三态，没有 ended
// draft  → 建赛但还没开始第一位选手
// running→ 至少推进过一位选手
// locked → 高裁锁定
function matchPhase(match, routineCount) {
  if (match.status === 'locked') return 'locked';
  if ((match.config || {}).currentRoutineId) return 'running';
  if (routineCount > 0) return 'running';
  return 'draft';
}

// 单个选手的完成度
function routineReadiness(groups, aReady, eReady) {
  const blocking = [];
  const d = {};

  const dKeys = ['DA', 'DC'].filter((g) => groups[g]);
  const dKey = dKeys[0] || null;

  function dState(g) {
    if (!g) return null;
    if (g.agreed) return 'agreed';
    const total = g.members.length;
    const done = g.members.filter((m) => m.submitted).length;
    if (done === 0) return 'empty';
    if (done < total) return 'partial';
    return 'comparing';
  }

  if (dKey) {
    const st = dState(groups[dKey]);
    d.d1 = { group: dKey, state: st };
    if (st !== 'agreed') {
      blocking.push({ code: 'D1', group: dKey, state: st, label: dKey + ' 尚未商定' });
    }
  }

  if (groups.DB) {
    const st = dState(groups.DB);
    d.d2 = { group: 'DB', state: st };
    if (st !== 'agreed') {
      blocking.push({ code: 'D2', group: 'DB', state: st, label: 'DB 尚未商定' });
    }
  }

  d.a = { ready: aReady, need: 4, state: aReady >= 4 ? 'ready' : 'partial' };
  if (aReady < 4) blocking.push({ code: 'A', state: 'partial', label: 'A 已交 ' + aReady + '/4' });

  d.e = { ready: eReady, need: 4, state: eReady >= 4 ? 'ready' : 'partial' };
  if (eReady < 4) blocking.push({ code: 'E', state: 'partial', label: 'E 已交 ' + eReady + '/4' });

  return { d, blocking, complete: blocking.length === 0 };
}

// 主入口
// input = { match, routines, judges, sessions, submissions, agreed, penalty }
//   submissions: { [seat]: payload }
//   agreed: { [group]: payload }
//   penalty: { timeout, outOfBounds }  (centi)
function derive(input) {
  const match = input.match;
  const routines = input.routines || [];
  const judges = input.judges || [];
  const sessions = input.sessions || [];
  const submissions = input.submissions || {};
  const agreed = input.agreed || {};
  const penalty = input.penalty || { timeout: 0, outOfBounds: 0 };

  const phase = matchPhase(match, routines.length);
  const curId = (match.config || {}).currentRoutineId || null;
  const cur = curId ? routines.find((r) => r.id === curId) || null : null;

  const takenSet = new Set(sessions.filter((s) => !s.revoked).map((s) => s.judge_id));

  // 席位状态
  const seats = judges.map((j) => {
    let state = 'available';
    if (j.fail_count >= 3) state = 'locked';
    else if (takenSet.has(j.id)) state = 'taken';
    return {
      id: j.id,
      seat: j.seat,
      name: j.name,
      group: groupOf(j.seat),
      state,
      submitted: !!(cur && submissions[j.seat])
    };
  });

  // 分组汇总
  const groups = {};
  for (const g of GROUPS) {
    const members = seats.filter((s) => s.group === g);
    if (!members.length) continue;
    groups[g] = {
      members: members.map((m) => ({
        seat: m.seat,
        name: m.name,
        submitted: m.submitted,
        payload: m.submitted ? submissions[m.seat] : null
      })),
      agreed: agreed[g] || null
    };
  }

  const aReady = groups.A ? groups.A.members.filter((m) => m.submitted).length : 0;
  const eReady = groups.E ? groups.E.members.filter((m) => m.submitted).length : 0;

  const readiness = routineReadiness(groups, aReady, eReady);

  // 总分
  const dKey = groups.DA ? 'DA' : (groups.DC ? 'DC' : null);
  const d1 = dKey ? groups[dKey] : null;
  const d2 = groups.DB || null;
  const aVals = groups.A ? groups.A.members.filter((m) => m.submitted).map((m) => m.payload.deduction) : [];
  const eVals = groups.E ? groups.E.members.filter((m) => m.submitted).map((m) => m.payload.deduction) : [];
  const aAvg = aeAvgCenti(aVals);
  const eAvg = aeAvgCenti(eVals);
  const penaltyC = Math.round(Number(penalty.timeout) || 0) + Math.round(Number(penalty.outOfBounds) || 0);

  let final = null;
  if (d1 && d1.agreed && d2 && d2.agreed && aAvg !== null && eAvg !== null) {
    const d1c = sumCellsCenti(d1.agreed.cells) - (dKey === 'DA' ? toCenti(d1.agreed.other || 0) : 0);
    const d2c = sumCellsCenti(d2.agreed.cells);
    final = {
      d1: d1c,
      d2: d2c,
      dKey: dKey,
      aDeduction: aAvg,
      eDeduction: eAvg,
      aScore: 1000 - aAvg,
      eScore: 1000 - eAvg,
      penalty: penaltyC,
      total: d1c + d2c + (1000 - aAvg) + (1000 - eAvg) - penaltyC
    };
  }

  return {
    match: {
      id: match.id,
      name: match.name,
      type: match.type,
      phase: phase,
      loginOpen: !!(match.config || {}).loginOpen,
      locked: phase === 'locked'
    },
    routine: cur ? {
      id: cur.id,
      seq: cur.seq,
      team: cur.team,
      athlete: cur.athlete,
      apparatus: cur.apparatus,
      status: cur.status
    } : null,
    routineCount: routines.length,
    seats: seats,
    groups: groups,
    aReady: aReady,
    eReady: eReady,
    readiness: readiness,
    penalty: penalty,
    final: final
  };
}

module.exports = {
  GROUPS,
  groupOf,
  derive,
  toCenti,
  sumCellsCenti,
  aeAvgCenti,
  matchPhase,
  routineReadiness
};
