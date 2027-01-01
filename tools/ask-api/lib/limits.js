// 提问次数限制：每位访客和全站各有每日、每周、每月三层。按纽约时间换日，每周从周一开始
export const LIMITS = {
  visitor: { day: 10, week: 30, month: 60 },
  site: { day: 50, week: 200, month: 600 }
};
const PERIODS = ['day', 'week', 'month'];
const NAMES = { day: '今天', week: '本周', month: '本月' };
const RETRIES = 6;

export function periods(now) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  const monday = new Date(`${day}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return { day, week: monday.toISOString().slice(0, 10), month: day.slice(0, 7) };
}

const zero = () => ({ day: 0, week: 0, month: 0 });

// 换了日、周或月，就把对应的计数清零
export function roll(saved, current) {
  const state = structuredClone(saved || { periods: current, site: zero(), visitors: {} });
  for (const period of PERIODS) {
    if (state.periods[period] === current[period]) continue;
    for (const counts of [state.site, ...Object.values(state.visitors)]) counts[period] = 0;
  }
  state.periods = current;
  for (const [id, counts] of Object.entries(state.visitors)) {
    if (PERIODS.every(period => !counts[period])) delete state.visitors[id];
  }
  return state;
}

export function blocked(state, visitor, limits = LIMITS, what = '提问') {
  const mine = state.visitors[visitor] || zero();
  // 先看最长的周期，免得提示“明天再来”，明天却还是不行
  for (const period of [...PERIODS].reverse()) {
    if (mine[period] >= limits.visitor[period]) return `你${NAMES[period]}的${what}次数用完了。`;
    if (state.site[period] >= limits.site[period]) return `${NAMES[period]}全站的${what}次数用完了。`;
  }
  return null;
}

export function count(state, visitor) {
  const mine = state.visitors[visitor] ||= zero();
  for (const period of PERIODS) {
    mine[period]++;
    state.site[period]++;
  }
  return mine;
}

// store.read() 返回 { state, version } 或 null；store.write(state, version) 在别人先写过时返回 null，否则返回新版本
export function createLimiter(store) {
  let cached = null;
  let tail = Promise.resolve();

  async function attempt(visitor, now) {
    const current = periods(now);
    for (let i = 0; i < RETRIES; i++) {
      // 次数在一个周期内只增不减，所以内存里已经到上限就一定到了，不必再读存储
      if (!cached) cached = await store.read();
      const state = roll(cached?.state, current);
      const reason = blocked(state, visitor);
      if (reason) return { ok: false, reason };
      const mine = count(state, visitor);
      const version = await store.write(state, cached?.version);
      if (version) {
        cached = { state, version };
        const left = Math.min(...PERIODS.flatMap(p => [LIMITS.visitor[p] - mine[p], LIMITS.site[p] - state.site[p]]));
        return { ok: true, left };
      }
      cached = null;
      await new Promise(resolve => setTimeout(resolve, Math.random() * 50 * (i + 1)));
    }
    throw new Error('usage store is busy');
  }

  // 同一个实例里排队，避免自己和自己冲突
  return (visitor, now = new Date()) => {
    const result = tail.then(() => attempt(visitor, now));
    tail = result.catch(() => { cached = null; });
    return result;
  };
}
