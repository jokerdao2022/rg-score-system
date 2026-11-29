'use strict';

// 状态推导层：把散落在各处的隐式状态收敛成一份快照。
// 纯函数，不查库、不写库、无副作用，便于单独验算与接手。
//
// 三条互不干扰的状态轴：
//   赛事 match.phase      draft | running | ended      与高裁锁定无关
//   选手 routine.status   pending | scoring | locked | skipped
//   席位 seats[].state    available | taken | blocked  （blocked = 连错后冻结，不是分数锁定）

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

// 赛事阶段与选手锁定完全解耦：锁定某位选手不会改变赛事阶段。
function matchPhase(match) {
  const s = String((match && match.status) || '');
  if (s === 'ended') return 'ended';
  if (s === 'running') return 'running';
  return 'draft';
}

// 商定有效性：任一同组裁判在商定之后重新提交过原始分，这次商定即作废，
// 组内退回"比对中"状态。不需要写额外的作废事件，纯靠时间戳推导。
function effectiveAgreed(agreedEntry, members, submissions) {
  if (!agreedEntry) return null;
  const at = Number(agreedEntry.at) || 0;
  for (const m of members) {
    const s = submissions[m.seat];
    if (s && Number(s.at) > at) return null;
  }
  return agreedEntry.payload;
}

function dState(members, agreed) {
  if (agreed) return 'agreed';
  const total = members.length;
  const done = members.filter((m) => m.submitted).length;
  if (done === 0) return 'empty';
  if (done < total) return 'partial';
  return 'comparing';
}

// 给裁判看的文案用组名，不出现 d1 / d2 这类内部编号
function dLabel(name, state, done, total) {
  if (state === 'empty') return name + ' 已交 0/' + total;
  if (state === 'partial') return name + ' 已交 ' + done + '/' + total;
  if (state === 'comparing') return name + ' 两人已交，待商定';
  return name + ' 已商定';
}

function aeLabel(name, ready, need) {
  if (ready >= need) return name + ' 已齐 ' + need + '/' + need;
  return name + ' 已交 ' + ready + '/' + need;
}

// input = { match, routines, judges, sessions, submissions, agreed, penalty }
//   submissions: { [seat]: { payload, at } }
//   agreed:      { [group]: { payload, at } }
//   penalty:     { timeout, outOfBounds }  centi
function derive(input) {
  const match = input.match;
  const routines = input.routines || [];
  const judges = input.judges || [];
  const sessions = input.sessions || [];
  const submissions = input.submissions || {};
  const agreedInput = input.agreed || {};
  const penalty = input.penalty || { timeout: 0, outOfBounds: 0 };

  const phase = matchPhase(match);
  const curId = (match.config || {}).currentRoutineId || null;
  const cur = curId ? routines.find((r) => r.id === curId) || null : null;

  const takenSet = new Set(sessions.filter((s) => !s.revoked).map((s) => s.judge_id));

  const seats = judges.map((j) => {
    let state = 'available';
    if (j.fail_count >= 3) state = 'blocked';
    else if (takenSet.has(j.id)) state = 'taken';
    return {
      id: j.id,
      seat: j.seat,
      name: j.name,
      group: groupOf(j.seat),
      state: state,
      submitted: !!(cur && submissions[j.seat])
    };
  });

  const groups = {};
  for (const g of GROUPS) {
    const members = seats.filter((s) => s.group === g);
    if (!members.length) continue;
    const agreed = effectiveAgreed(agreedInput[g], members, submissions);
    groups[g] = {
      members: members.map((m) => ({
        seat: m.seat,
        name: m.name,
        submitted: m.submitted,
        payload: m.submitted ? submissions[m.seat].payload : null
      })),
      agreed: agreed
    };
  }

  const aReady = groups.A ? groups.A.members.filter((m) => m.submitted).length : 0;
  const eReady = groups.E ? groups.E.members.filter((m) => m.submitted).length : 0;

  // ---- 完成度 ----
  const blocking = [];
  const d = {};

  const dKey = groups.DA ? 'DA' : (groups.DC ? 'DC' : null);

  if (dKey) {
    const g = groups[dKey];
    const st = dState(g.members, g.agreed);
    const done = g.members.filter((m) => m.submitted).length;
    const label = dLabel(dKey, st, done, g.members.length);
    d.d1 = { group: dKey, state: st, label: label };
    if (st !== 'agreed') {
      blocking.push({ code: dKey, group: dKey, state: st, label: label });
    }
  }

  if (groups.DB) {
    const g = groups.DB;
    const st = dState(g.members, g.agreed);
    const done = g.members.filter((m) => m.submitted).length;
    const label = dLabel('DB', st, done, g.members.length);
    d.d2 = { group: 'DB', state: st, label: label };
    if (st !== 'agreed') {
      blocking.push({ code: 'DB', group: 'DB', state: st, label: label });
    }
  }

  const aLabel = aeLabel('A', aReady, 4);
  d.a = { ready: aReady, need: 4, state: aReady >= 4 ? 'ready' : 'partial', label: aLabel };
  if (aReady < 4) blocking.push({ code: 'A', state: 'partial', label: aLabel });

  const eLabel = aeLabel('E', eReady, 4);
  d.e = { ready: eReady, need: 4, state: eReady >= 4 ? 'ready' : 'partial', label: eLabel };
  if (eReady < 4) blocking.push({ code: 'E', state: 'partial', label: eLabel });

  const complete = blocking.length === 0;

  // ---- 总分 ----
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

  // ---- 可执行动作 ----
  const routineStatus = cur ? String(cur.status || 'pending') : null;
  const canLock = !!(cur && routineStatus === 'scoring' && complete && phase !== 'ended');
  const canUnlock = !!(cur && routineStatus === 'locked');
  const canNext = !!(phase !== 'ended' && routines.some((r) => r.status === 'pending'));

  return {
    match: {
      id: match.id,
      name: match.name,
      type: match.type,
      phase: phase,
      loginOpen: !!(match.config || {}).loginOpen,
      ended: phase === 'ended'
    },
    routine: cur ? {
      id: cur.id,
      seq: cur.seq,
      team: cur.team,
      athlete: cur.athlete,
      apparatus: cur.apparatus,
      status: routineStatus
    } : null,
    routineCount: routines.length,
    seats: seats,
    groups: groups,
    aReady: aReady,
    eReady: eReady,
    readiness: { d: d, blocking: blocking, complete: complete },
    penalty: penalty,
    final: final,
    actions: { canLock: canLock, canUnlock: canUnlock, canNext: canNext }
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
  effectiveAgreed,
  dState,
  dLabel
};
